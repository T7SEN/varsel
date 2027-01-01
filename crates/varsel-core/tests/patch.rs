//! Buttons that a League patch broke: the signed file that lists them, and the check of what the
//! client on this PC says about itself.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

mod common;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::http::{StatusCode, header};
use axum::routing::get;
use common::lobby;
use ed25519_dalek::{Signer, SigningKey};
use futures_util::future::{BoxFuture, FutureExt};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::mpsc;
use tokio::time::sleep;
use varsel_core::{
    Early, LOBBY, Live, PATCH_KEY, PHASE, PatchError, PatchFile, PatchSource, Patches, Signed, Web,
    action_status, startup_check, verify_patch_file,
};
use varsel_lcu::{ClientApi, ClientCall, LcuError, LinkEvent, Lookup, Map};
use varsel_protocol::{Action, ActionStatus, Change, PcMsg};

const VERSION: &str = "16.24.848.5056";

fn key() -> SigningKey {
    SigningKey::from_bytes(&[7; 32])
}

fn public() -> [u8; 32] {
    key().verifying_key().to_bytes()
}

fn sign(file: &Value) -> Signed {
    let json = file.to_string().into_bytes();
    let sig = key().sign(&json).to_bytes();
    Signed { json, sig }
}

/// A file that switches these off in 16.24.
fn file(issued: u64, off: &[&str]) -> Value {
    json!({
        "issued": issued,
        "versions": { "16.24": { "off": off, "champSelectChecked": true } },
    })
}

fn read(file: &Value) -> PatchFile {
    let signed = sign(file);
    verify_patch_file(&signed.json, &signed.sig, &public()).unwrap()
}

// The file

#[test]
fn a_signed_file_is_read() {
    let file = read(&file(5, &["readyAccept"]));
    assert_eq!(file.issued, 5);
    let version = &file.versions["16.24"];
    assert_eq!(version.off, BTreeSet::from(["readyAccept".to_owned()]));
    assert!(version.champ_select_checked);
}

#[test]
fn changed_byte_is_refused() {
    let Signed { json, sig } = sign(&file(5, &["readyAccept"]));
    for i in 0..json.len() {
        let mut changed = json.clone();
        changed[i] ^= 1;
        let read = verify_patch_file(&changed, &sig, &public());
        assert_eq!(read, Err(PatchError::Signature), "byte {i}");
    }
    for i in 0..sig.len() {
        let mut changed = sig;
        changed[i] ^= 1;
        let read = verify_patch_file(&json, &changed, &public());
        assert_eq!(read, Err(PatchError::Signature), "signature byte {i}");
    }
}

#[test]
fn wrong_key_is_refused() {
    let Signed { json, sig } = sign(&file(5, &[]));
    let other = SigningKey::from_bytes(&[8; 32]).verifying_key().to_bytes();
    let read = verify_patch_file(&json, &sig, &other);
    assert_eq!(read, Err(PatchError::Signature));
    // Not every 32 bytes are a key.
    let read = verify_patch_file(&json, &sig, &[2; 32]);
    assert_eq!(read, Err(PatchError::Signature));
}

#[test]
fn a_signed_file_that_makes_no_sense_is_refused() {
    let signed = sign(&json!({ "versions": [] }));
    let read = verify_patch_file(&signed.json, &signed.sig, &public());
    assert_eq!(read, Err(PatchError::Content));
}

#[test]
fn a_file_for_a_newer_varsel_still_works() {
    let mut file = file(5, &["somethingNew", "readyDecline"]);
    file["note"] = json!("new");
    file["versions"]["16.24"]["note"] = json!("new");
    let file = read(&file);
    let status = |action| action_status(Some(&file), VERSION, &BTreeSet::new(), false, action);
    assert_eq!(status(Action::ReadyDecline), ActionStatus::OffThisPatch);
    assert_eq!(status(Action::ReadyAccept), ActionStatus::Ready);
}

#[test]
fn listed_action_is_off_only_for_that_version() {
    let file = read(&file(5, &["readyAccept"]));
    let off = |version| {
        let none = BTreeSet::new();
        let status = |action| action_status(Some(&file), version, &none, false, action);
        // Champion select has rules of its own.
        let all = Action::ALL
            .into_iter()
            .filter(|action| !action.needs_check());
        all.filter(|action| status(*action) == ActionStatus::OffThisPatch)
            .collect::<Vec<_>>()
    };
    assert_eq!(off(VERSION), [Action::ReadyAccept]);
    assert_eq!(off("16.24.900.1"), [Action::ReadyAccept]);
    for other in ["16.25.1.1", "16.2.4.1", "16.240.1.1", "6.24.1.1", "16", ""] {
        assert_eq!(off(other), [], "{other}");
    }
}

#[test]
fn unknown_version_keeps_queue_and_accept_on() {
    let file = read(&file(5, &["readyAccept"]));
    for (file, version) in [
        (Some(&file), "16.25.1.1"),
        (Some(&file), ""),
        (None, VERSION),
    ] {
        for action in Action::ALL {
            let status = action_status(file, version, &BTreeSet::new(), false, action);
            let expected = match action.needs_check() {
                true => ActionStatus::OffThisPatch,
                false => ActionStatus::Ready,
            };
            assert_eq!(status, expected, "{action:?}");
        }
    }
    assert!(file.champ_select_checked(VERSION));
    assert!(!file.champ_select_checked("16.25.1.1"));
}

#[test]
fn an_action_that_failed_the_check_is_off_without_a_file() {
    let failed = BTreeSet::from([Action::LobbyReturn]);
    let status = |action| action_status(None, VERSION, &failed, false, action);
    assert_eq!(status(Action::LobbyReturn), ActionStatus::OffThisPatch);
    assert_eq!(status(Action::QueueStart), ActionStatus::Ready);
}

/// Catches a file that was changed without signing it, and git changing its line endings.
#[test]
fn the_file_in_the_project_is_signed() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../relay/public");
    let json = std::fs::read(folder.join("patch.json")).unwrap();
    let sig = std::fs::read(folder.join("patch.sig")).unwrap();
    verify_patch_file(&json, &sig.try_into().unwrap(), &PATCH_KEY).unwrap();
}

// Keeping it current

/// A website whose answer the test sets. `None` is a failed download.
#[derive(Clone, Default)]
struct Site(Arc<SiteState>);

#[derive(Default)]
struct SiteState {
    answer: Mutex<Option<Signed>>,
    asked: AtomicUsize,
}

impl Site {
    fn with(file: &Value) -> Self {
        let site = Self::default();
        site.set(Some(sign(file)));
        site
    }

    fn set(&self, answer: Option<Signed>) {
        *self.0.answer.lock().unwrap() = answer;
    }

    fn asked(&self) -> usize {
        self.0.asked.load(Ordering::SeqCst)
    }
}

impl PatchSource for Site {
    fn download(&self) -> BoxFuture<'_, Option<Signed>> {
        async {
            self.0.asked.fetch_add(1, Ordering::SeqCst);
            self.0.answer.lock().unwrap().clone()
        }
        .boxed()
    }
}

struct Disk(TempDir);

impl Disk {
    fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }

    /// In a folder that doesn't exist yet, like the first time Varsel runs.
    fn path(&self) -> PathBuf {
        self.0.path().join("Varsel").join("patch")
    }

    fn start(&self, site: &Site) -> Patches {
        self.start_with(site, sign(&file(1, &[])))
    }

    fn start_with(&self, site: &Site, came_with: Signed) -> Patches {
        Patches::start(site.clone(), public(), self.path(), came_with)
    }
}

fn issued(patches: &Patches) -> Option<u64> {
    patches.file().borrow().as_ref().map(|file| file.issued)
}

/// Lets everything that's ready run.
async fn settle() {
    sleep(Duration::from_millis(1)).await;
}

const MINUTE: Duration = Duration::from_secs(60);

#[tokio::test(start_paused = true)]
async fn older_file_is_refused() {
    let disk = Disk::new();
    let site = Site::with(&file(5, &[]));
    let patches = disk.start(&site);
    settle().await;
    assert_eq!(issued(&patches), Some(5));
    for (next, kept) in [(4, 5), (6, 6), (5, 6)] {
        site.set(Some(sign(&file(next, &[]))));
        patches.refresh();
        settle().await;
        assert_eq!(issued(&patches), Some(kept));
    }
    // Even after a restart.
    drop(patches);
    let patches = disk.start(&site);
    settle().await;
    assert_eq!(issued(&patches), Some(6));
}

/// Someone in between could hold back a new file, but can't go back past the one Varsel came with.
#[tokio::test(start_paused = true)]
async fn the_file_varsel_came_with_is_the_oldest_it_takes() {
    let disk = Disk::new();
    let site = Site::with(&file(4, &[]));
    let patches = disk.start_with(&site, sign(&file(5, &[])));
    assert_eq!(issued(&patches), Some(5));
    settle().await;
    assert_eq!(issued(&patches), Some(5));
    site.set(Some(sign(&file(6, &[]))));
    patches.refresh();
    settle().await;
    drop(patches);
    let patches = disk.start_with(&site, sign(&file(5, &[])));
    assert_eq!(issued(&patches), Some(6));
}

#[tokio::test(start_paused = true)]
async fn download_failure_uses_the_saved_copy() {
    let disk = Disk::new();
    drop({
        let patches = disk.start(&Site::with(&file(5, &["readyAccept"])));
        settle().await;
        patches
    });
    let mut forged = sign(&file(9, &[]));
    forged.sig[0] ^= 1;
    for answer in [None, Some(forged)] {
        let site = Site::default();
        site.set(answer);
        let patches = disk.start(&site);
        // It's there before the first download ends.
        assert_eq!(issued(&patches), Some(5));
        settle().await;
        assert_eq!(site.asked(), 1);
        assert_eq!(issued(&patches), Some(5));
    }
}

#[tokio::test(start_paused = true)]
async fn a_damaged_saved_copy_is_not_used() {
    let disk = Disk::new();
    drop({
        let patches = disk.start(&Site::with(&file(5, &[])));
        settle().await;
        patches
    });
    let good = std::fs::read(disk.path()).unwrap();
    // Still readable, but not what was signed.
    let mut changed = good.clone();
    let digit = changed.iter().rposition(|byte| *byte == b'5').unwrap();
    changed[digit] = b'9';
    for damaged in [&changed[..], &good[..40], &[]] {
        std::fs::write(disk.path(), damaged).unwrap();
        assert_eq!(issued(&disk.start(&Site::default())), Some(1));
    }
}

#[tokio::test(start_paused = true)]
async fn it_works_without_a_place_to_save() {
    let disk = Disk::new();
    // A file where the folder should go.
    std::fs::write(disk.0.path().join("Varsel"), "").unwrap();
    let patches = disk.start(&Site::with(&file(5, &[])));
    settle().await;
    assert_eq!(issued(&patches), Some(5));
}

#[tokio::test(start_paused = true)]
async fn it_downloads_every_hour_and_sooner_after_a_failure() {
    let disk = Disk::new();
    let site = Site::with(&file(5, &[]));
    let patches = disk.start(&site);
    settle().await;
    assert_eq!(site.asked(), 1);
    sleep(59 * MINUTE).await;
    assert_eq!(site.asked(), 1);
    site.set(None);
    sleep(2 * MINUTE).await;
    assert_eq!(site.asked(), 2);
    site.set(Some(sign(&file(6, &[]))));
    sleep(5 * MINUTE).await;
    assert_eq!(site.asked(), 3);
    assert_eq!(issued(&patches), Some(6));
    sleep(54 * MINUTE).await;
    assert_eq!(site.asked(), 3);
    // Nobody needs the file anymore.
    drop(patches);
    sleep(180 * MINUTE).await;
    assert_eq!(site.asked(), 3);
}

/// Serves these two answers on this PC.
async fn site(json: (StatusCode, Vec<u8>), sig: (StatusCode, Vec<u8>)) -> String {
    let app = Router::new()
        .route("/patch.json", get(async move || json.clone()))
        .route("/patch.sig", get(async move || sig.clone()))
        .route(
            "/moved/patch.json",
            get(async || (StatusCode::FOUND, [(header::LOCATION, "/patch.json")])),
        )
        .route(
            "/moved/patch.sig",
            get(async || (StatusCode::FOUND, [(header::LOCATION, "/patch.sig")])),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}")
}

#[tokio::test]
async fn the_web_source_downloads_both_parts() {
    let signed = sign(&file(5, &[]));
    let (json, sig) = (signed.json.clone(), signed.sig.to_vec());
    let ok = StatusCode::OK;
    let address = site((ok, json.clone()), (ok, sig.clone())).await;
    let download = Web::new(&address).unwrap().download().await;
    assert_eq!(download, Some(signed.clone()));
    let with_slash = Web::new(&format!("{address}/")).unwrap().download().await;
    assert_eq!(with_slash, Some(signed));
    let moved = Web::new(&format!("{address}/moved")).unwrap();
    assert_eq!(moved.download().await, None, "redirects aren't followed");

    let missing = StatusCode::NOT_FOUND;
    for (json, sig) in [
        ((missing, json.clone()), (ok, sig.clone())),
        ((ok, json.clone()), (missing, sig.clone())),
        ((ok, json.clone()), (ok, sig[..63].to_vec())),
        ((ok, vec![b' '; 100_000]), (ok, sig.clone())),
    ] {
        let address = site(json, sig).await;
        assert_eq!(Web::new(&address).unwrap().download().await, None);
    }
}

// The check of the client

fn client_list() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/client-list.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn named<'a>(list: &'a mut Value, name: &str) -> &'a mut Value {
    let entries = list.as_array_mut().unwrap();
    entries.iter_mut().find(|x| x["name"] == name).unwrap()
}

fn remove(list: &mut Value, name: &str) {
    named(list, name);
    let entries = list.as_array_mut().unwrap();
    entries.retain(|x| x["name"] != name);
}

/// A client that only has its list of functions.
struct Client {
    list: Mutex<Result<Option<Value>, u16>>,
    asked: AtomicUsize,
}

impl Client {
    fn new(list: Result<Option<Value>, u16>) -> Arc<Self> {
        let list = Mutex::new(list);
        let asked = AtomicUsize::new(0);
        Arc::new(Self { list, asked })
    }

    fn set(&self, list: Value) {
        *self.list.lock().unwrap() = Ok(Some(list));
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

impl ClientApi for Client {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        if path != "/help?format=Full" {
            return async { Ok(None) }.boxed();
        }
        self.asked.fetch_add(1, Ordering::SeqCst);
        let list = self.list.lock().unwrap().clone();
        async move { list.map_err(LcuError::Status) }.boxed()
    }

    fn player_name<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        async { Ok(None) }.boxed()
    }

    fn recommended_runes(
        &self,
        _: Map,
        _: i64,
        _: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async { Ok(None) }.boxed()
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("{what:?}");
    }

    fn call(&self, _: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        panic!("a check sends nothing");
    }
}

async fn failed(list: Value) -> Option<BTreeSet<Action>> {
    startup_check(&*Client::new(Ok(Some(list)))).await
}

#[tokio::test]
async fn the_client_as_it_is_now_passes() {
    assert_eq!(failed(client_list()).await, Some(BTreeSet::new()));
}

fn field(list: &mut Value, kind: &str, name: &str) {
    remove(&mut named(&mut list["types"], kind)["fields"], name);
}

#[tokio::test]
async fn startup_check_turns_off_only_related_actions() {
    use Action::*;
    const CHECK: &str = "LolMatchmakingMatchmakingReadyCheckResource";
    const STATE: &str = "LolMatchmakingMatchmakingReadyCheckState";
    const ANSWER: &str = "LolMatchmakingMatchmakingReadyCheckResponse";
    const PHASES: &str = "LolGameflowGameflowPhase";
    type Break = fn(&mut Value);
    const SESSION: &str = "TeamBuilderDirect-ChampSelectSession";
    const PICKS: &[Action] = &[ChampSelectSelect, ChampSelectBan, ChampSelectLock];
    const SKIN: &str = "TeamBuilderDirect-SkinSelectorSkin";
    const PLAYER: &str = "TeamBuilderDirect-ChampSelectPlayerSelection";
    const SWAP_STATE: &str = "TeamBuilderDirect-ChampSelectSwapState";
    const ALL_SELECT: &[Action] = &[
        ChampSelectSelect,
        ChampSelectBan,
        ChampSelectLock,
        ChampSelectTake,
        ChampSelectSpells,
        ChampSelectSkin,
        SwapAsk,
        SwapAccept,
        SwapDecline,
        SwapCancel,
        RunesPick,
        RunesUse,
        RunesSave,
        RunesDelete,
    ];
    const PAGE: &str = "LolPerksPerkPageResource";
    const ALL_RUNES: &[Action] = &[RunesPick, RunesUse, RunesSave, RunesDelete];
    let cases: [(&str, Break, &[Action]); 63] = [
        (
            "no runes on a page",
            |l| field(l, PAGE, "selectedPerkIds"),
            ALL_RUNES,
        ),
        (
            "no picking a page",
            |l| remove(&mut l["functions"], "PutLolPerksV1Currentpage"),
            ALL_RUNES,
        ),
        (
            "no new page",
            |l| remove(&mut l["functions"], "PostLolPerksV1Pages"),
            &[RunesUse, RunesSave],
        ),
        (
            "no saving a page",
            |l| remove(&mut l["functions"], "PutLolPerksV1PagesById"),
            &[RunesSave],
        ),
        (
            "no deleting a page",
            |l| remove(&mut l["functions"], "DeleteLolPerksV1PagesById"),
            &[RunesDelete],
        ),
        (
            "no recommended trees",
            |l| field(l, "LolPerksPerkUIRecommendedPage", "secondaryPerkStyleId"),
            &[RunesUse],
        ),
        (
            "no room",
            |l| field(l, "LolPerksPlayerInventory", "canAddCustomPage"),
            &[RunesSave],
        ),
        (
            "no accept",
            |l| remove(&mut l["functions"], "PostLolMatchmakingV1ReadyCheckAccept"),
            &[ReadyAccept],
        ),
        (
            "no decline",
            |l| remove(&mut l["functions"], "PostLolMatchmakingV1ReadyCheckDecline"),
            &[ReadyDecline],
        ),
        (
            "no start",
            |l| remove(&mut l["functions"], "PostLolLobbyV2LobbyMatchmakingSearch"),
            &[QueueStart],
        ),
        (
            "no cancel",
            |l| {
                remove(
                    &mut l["functions"],
                    "DeleteLolLobbyV2LobbyMatchmakingSearch",
                )
            },
            &[QueueCancel],
        ),
        (
            "no return",
            |l| remove(&mut l["functions"], "PostLolLobbyV2PlayAgain"),
            &[LobbyReturn],
        ),
        (
            "no check",
            |l| remove(&mut l["functions"], "GetLolMatchmakingV1ReadyCheck"),
            &[ReadyAccept, ReadyDecline],
        ),
        (
            "no lobby",
            |l| remove(&mut l["functions"], "GetLolLobbyV2Lobby"),
            &[
                QueueStart,
                LobbyMode,
                LobbyLanes,
                LobbyOpen,
                LobbyInvite,
                LobbyInviteName,
                LobbyPicks,
                LobbyKick,
                LobbyPromote,
                LobbyPermit,
                InviteAccept,
            ],
        ),
        (
            "no state",
            |l| remove(&mut named(&mut l["types"], CHECK)["fields"], "state"),
            &[ReadyAccept, ReadyDecline],
        ),
        (
            "timer is text",
            |l| {
                named(&mut named(&mut l["types"], CHECK)["fields"], "timer")["type"]["type"] =
                    json!("string")
            },
            &[ReadyAccept, ReadyDecline],
        ),
        (
            "answer is a number",
            |l| {
                named(
                    &mut named(&mut l["types"], CHECK)["fields"],
                    "playerResponse",
                )["type"]["type"] = json!("int32")
            },
            &[ReadyAccept, ReadyDecline],
        ),
        (
            "other states",
            |l| remove(&mut named(&mut l["types"], STATE)["values"], "InProgress"),
            &[ReadyAccept, ReadyDecline],
        ),
        (
            "no accepted",
            |l| remove(&mut named(&mut l["types"], ANSWER)["values"], "Accepted"),
            &[ReadyAccept],
        ),
        (
            "no may start",
            |l| {
                remove(
                    &mut named(&mut l["types"], "LolLobbyLobbyParticipantDto")["fields"],
                    "allowedStartActivity",
                )
            },
            &[QueueStart],
        ),
        (
            "no lobby may start",
            |l| {
                remove(
                    &mut named(&mut l["types"], "LolLobbyLobbyDto")["fields"],
                    "canStartActivity",
                )
            },
            &[QueueStart],
        ),
        (
            "no custom flag",
            |l| {
                remove(
                    &mut named(&mut l["types"], "LolLobbyLobbyGameConfigDto")["fields"],
                    "isCustom",
                )
            },
            &[
                QueueStart,
                LobbyMode,
                LobbyLanes,
                LobbyOpen,
                LobbyInvite,
                LobbyInviteName,
                LobbyPicks,
                LobbyKick,
                LobbyPromote,
                LobbyPermit,
            ],
        ),
        (
            "no new lobby",
            |l| remove(&mut l["functions"], "PostLolLobbyV2Lobby"),
            &[LobbyMode],
        ),
        (
            "no lanes",
            |l| {
                remove(
                    &mut l["functions"],
                    "PutLolLobbyV2LobbyMembersLocalMemberPositionPreferences",
                )
            },
            &[LobbyLanes],
        ),
        (
            "no queue number",
            |l| field(l, "LolLobbyLobbyGameConfigDto", "queueId"),
            &[LobbyMode],
        ),
        (
            "no lane flag",
            |l| field(l, "LolLobbyLobbyGameConfigDto", "showPositionSelector"),
            &[LobbyLanes],
        ),
        (
            "no second lane",
            |l| field(l, "LolLobbyLobbyParticipantDto", "secondPositionPreference"),
            &[LobbyLanes],
        ),
        (
            "no queue phase",
            |l| remove(&mut named(&mut l["types"], PHASES)["values"], "Matchmaking"),
            &[QueueStart, QueueCancel],
        ),
        (
            "no results phase",
            |l| remove(&mut named(&mut l["types"], PHASES)["values"], "EndOfGame"),
            &[LobbyReturn],
        ),
        (
            "no leaving",
            |l| remove(&mut l["functions"], "DeleteLolLobbyV2Lobby"),
            &[LobbyLeave],
        ),
        (
            "no opening",
            |l| remove(&mut l["functions"], "PutLolLobbyV2LobbyPartyType"),
            &[LobbyOpen],
        ),
        (
            "no inviting",
            |l| remove(&mut l["functions"], "PostLolLobbyV2LobbyInvitations"),
            &[LobbyInvite, LobbyInviteName],
        ),
        (
            "no friends",
            |l| remove(&mut l["functions"], "GetLolChatV1Friends"),
            &[LobbyInvite],
        ),
        (
            "no kicking",
            |l| {
                let kick = "PostLolLobbyV2LobbyMembersBySummonerIdKick";
                remove(&mut l["functions"], kick)
            },
            &[LobbyKick],
        ),
        (
            "no promoting",
            |l| {
                let promote = "PostLolLobbyV2LobbyMembersBySummonerIdPromote";
                remove(&mut l["functions"], promote)
            },
            &[LobbyPromote],
        ),
        // The switch needs both.
        (
            "no allowing",
            |l| {
                let grant = "PostLolLobbyV2LobbyMembersBySummonerIdGrantInvite";
                remove(&mut l["functions"], grant)
            },
            &[LobbyPermit],
        ),
        (
            "no stopping",
            |l| {
                let revoke = "PostLolLobbyV2LobbyMembersBySummonerIdRevokeInvite";
                remove(&mut l["functions"], revoke)
            },
            &[LobbyPermit],
        ),
        (
            "no player number",
            |l| field(l, "LolLobbyLobbyParticipantDto", "summonerId"),
            &[
                LobbyInvite,
                LobbyKick,
                LobbyPromote,
                LobbyPermit,
                InviteAccept,
            ],
        ),
        (
            "no may kick",
            |l| field(l, "LolLobbyLobbyParticipantDto", "allowedKickOthers"),
            &[LobbyKick],
        ),
        (
            "one member instead of a list",
            |l| {
                let lobby = named(&mut l["types"], "LolLobbyLobbyDto");
                let members = &mut named(&mut lobby["fields"], "members")["type"];
                *members = json!({ "elementType": "", "type": "LolLobbyLobbyParticipantDto" });
            },
            &[
                LobbyInvite,
                LobbyKick,
                LobbyPromote,
                LobbyPermit,
                InviteAccept,
            ],
        ),
        (
            "no declining",
            |l| {
                let states = named(&mut l["types"], "LolLobbyLobbyInvitationState");
                remove(&mut states["values"], "Declined")
            },
            &[LobbyInvite],
        ),
        (
            "friends without a status",
            |l| field(l, "LolChatFriendResource", "availability"),
            &[LobbyInvite],
        ),
        (
            "no joining",
            |l| {
                let accept = "PostLolLobbyV2ReceivedInvitationsByInvitationIdAccept";
                remove(&mut l["functions"], accept)
            },
            &[InviteAccept],
        ),
        (
            "no turning down",
            |l| {
                let decline = "PostLolLobbyV2ReceivedInvitationsByInvitationIdDecline";
                remove(&mut l["functions"], decline)
            },
            &[InviteDecline],
        ),
        (
            "invites without an ID",
            |l| field(l, "LolLobbyReceivedInvitationDto", "invitationId"),
            &[InviteAccept, InviteDecline],
        ),
        (
            "invites that don't say who may accept",
            |l| field(l, "LolLobbyReceivedInvitationDto", "canAcceptInvitation"),
            &[InviteAccept],
        ),
        (
            "no open lobbies",
            |l| field(l, "LolLobbyLobbyDto", "partyType"),
            &[LobbyOpen],
        ),
        (
            "no picking",
            |l| {
                let choose = "PatchLolChampSelectV1SessionActionsById";
                remove(&mut l["functions"], choose)
            },
            PICKS,
        ),
        (
            "a champion select without this player",
            |l| field(l, SESSION, "localPlayerCellId"),
            ALL_SELECT,
        ),
        (
            "players without a place",
            |l| field(l, PLAYER, "cellId"),
            ALL_SELECT,
        ),
        (
            "no way to change a spell or a skin",
            |l| {
                let change = "PatchLolChampSelectV1SessionMySelection";
                remove(&mut l["functions"], change)
            },
            &[ChampSelectSpells, ChampSelectSkin],
        ),
        (
            "players without spells",
            |l| field(l, PLAYER, "spell2Id"),
            &[ChampSelectSpells],
        ),
        (
            "skins that nobody owns",
            |l| field(l, SKIN, "unlocked"),
            &[ChampSelectSkin],
        ),
        (
            "no way to take a champion",
            |l| {
                let take = "PostLolChampSelectV1SessionBenchSwapByChampionId";
                remove(&mut l["functions"], take)
            },
            &[ChampSelectTake],
        ),
        (
            "champions to take without a number",
            |l| field(l, "TeamBuilderDirect-BenchChampion", "championId"),
            &[ChampSelectTake],
        ),
        (
            "no way to ask for a lane",
            |l| {
                let ask = "PostLolChampSelectV1SessionPositionSwapsByIdRequest";
                remove(&mut l["functions"], ask)
            },
            &[SwapAsk],
        ),
        (
            "another word for a swap someone asked for",
            |l| {
                let states = named(&mut l["types"], SWAP_STATE);
                remove(&mut states["values"], "RECEIVED");
            },
            &[SwapAccept, SwapDecline],
        ),
        (
            "no champion swaps",
            |l| field(l, SESSION, "trades"),
            &[SwapAsk, SwapAccept, SwapDecline, SwapCancel],
        ),
        (
            "no putting picks",
            |l| {
                let put = "PutLolLobbyV1LobbyMembersLocalMemberPlayerSlots";
                remove(&mut l["functions"], put)
            },
            &[LobbyPicks],
        ),
        (
            "picks without runes",
            |l| field(l, "LolLobbyQuickPlayPresetSlotDto", "perks"),
            &[LobbyPicks],
        ),
        (
            "a lobby without picks",
            |l| field(l, "LolLobbyLobbyParticipantDto", "playerSlots"),
            &[LobbyPicks],
        ),
        (
            "no finding a Riot ID",
            |l| remove(&mut l["functions"], "GetLolSummonerV1AliasLookup"),
            &[LobbyInviteName],
        ),
        (
            "players found without their number",
            |l| field(l, "LolSummonerSummoner", "summonerId"),
            &[LobbyInviteName],
        ),
    ];
    for (name, change, off) in cases {
        let mut list = client_list();
        change(&mut list);
        let off = off.iter().copied().collect();
        assert_eq!(failed(list).await, Some(off), "{name}");
    }
}

#[tokio::test]
async fn only_a_clear_difference_counts() {
    // Text can hold the same words, and a type without a description says nothing.
    for unclear in ["string", "object", "SomethingNew"] {
        let mut list = client_list();
        let check = named(
            &mut list["types"],
            "LolMatchmakingMatchmakingReadyCheckResource",
        );
        named(&mut check["fields"], "state")["type"]["type"] = json!(unclear);
        assert_eq!(failed(list).await, Some(BTreeSet::new()), "{unclear}");
    }
    let mut list = client_list();
    remove(&mut list["types"], "LolLobbyLobbyDto");
    assert_eq!(failed(list).await, Some(BTreeSet::new()));
}

#[tokio::test]
async fn without_a_usable_list_nothing_is_known() {
    let mut loading = client_list();
    remove(&mut loading["functions"], "GetLolGameflowV1GameflowPhase");
    for list in [
        Ok(None),
        Err(503),
        Ok(Some(json!({}))),
        Ok(Some(json!("no"))),
        Ok(Some(loading)),
    ] {
        assert_eq!(startup_check(&*Client::new(list)).await, None);
    }
}

// What the phone gets

struct Desk {
    client: Arc<Client>,
    events: mpsc::Sender<LinkEvent>,
    live: Live,
}

impl Desk {
    fn new(list: Value, patches: Patches) -> Self {
        Self::with(list, patches, Early::default())
    }

    fn with(list: Value, patches: Patches, early: Early) -> Self {
        let client = Client::new(Ok(Some(list)));
        let (events, receiver) = mpsc::channel(16);
        let live = Live::start(client.clone(), receiver, patches, early);
        Self {
            client,
            events,
            live,
        }
    }

    /// League opens with a lobby that can queue.
    async fn open(&self, version: &str) {
        let version = version.to_owned();
        self.send(LinkEvent::Connected { version }).await;
        for (path, body) in [(PHASE, json!("Lobby")), (LOBBY, lobby(400))] {
            let (path, body) = (path.to_owned(), Some(body));
            self.send(LinkEvent::Data { path, body }).await;
        }
        settle().await;
    }

    async fn send(&self, event: LinkEvent) {
        self.events.send(event).await.unwrap();
    }

    fn status(&self, action: Action) -> ActionStatus {
        self.live.state().borrow().actions[&action]
    }
}

fn without_start() -> Value {
    let mut list = client_list();
    remove(
        &mut list["functions"],
        "PostLolLobbyV2LobbyMatchmakingSearch",
    );
    list
}

#[tokio::test(start_paused = true)]
async fn the_patch_file_switches_buttons_on_the_phone() {
    let disk = Disk::new();
    let site = Site::with(&file(5, &["queueStart", "readyAccept"]));
    let desk = Desk::new(client_list(), disk.start(&site));
    let (_, mut updates) = desk.live.join();
    desk.open(VERSION).await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::OffThisPatch);
    // Even while it couldn't be used anyway, so the phone can say so before a match.
    assert_eq!(desk.status(Action::ReadyAccept), ActionStatus::OffThisPatch);
    assert_eq!(desk.status(Action::ReadyDecline), ActionStatus::NotNow);
    // The button was never on, not even for a moment.
    while let Ok(PcMsg::Update { change, .. }) = updates.try_recv() {
        if let Change::Actions(actions) = change {
            assert_ne!(actions[&Action::QueueStart], ActionStatus::Ready);
        }
    }

    // It's fixed while League stays open.
    site.set(Some(sign(&file(6, &[]))));
    sleep(61 * MINUTE).await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
    let Ok(PcMsg::Update { change, .. }) = updates.try_recv() else {
        panic!("the phone wasn't told");
    };
    assert!(matches!(change, Change::Actions(_)));
}

#[tokio::test(start_paused = true)]
async fn a_version_that_comes_later_still_counts() {
    let disk = Disk::new();
    let site = Site::with(&file(5, &["queueStart"]));
    let desk = Desk::new(client_list(), disk.start(&site));
    desk.open("").await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
    desk.send(LinkEvent::Version(VERSION.into())).await;
    settle().await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::OffThisPatch);
    let state = desk.live.state().borrow().clone();
    assert_eq!(state.league.version, VERSION);
    assert!(state.lobby.is_some());
}

#[tokio::test(start_paused = true)]
async fn another_league_version_asks_for_the_file_again() {
    let disk = Disk::new();
    let site = Site::with(&file(5, &["queueStart"]));
    let desk = Desk::new(client_list(), disk.start(&site));
    desk.open(VERSION).await;
    let before = site.asked();
    desk.send(LinkEvent::Closed).await;
    desk.open(VERSION).await;
    assert_eq!(site.asked(), before, "the same version");
    desk.send(LinkEvent::Closed).await;
    desk.open("16.25.1.1").await;
    assert_eq!(site.asked(), before + 1);
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
}

#[tokio::test(start_paused = true)]
async fn a_failed_check_counts_once_it_failed_twice() {
    let desk = Desk::new(without_start(), Patches::none());
    desk.open(VERSION).await;
    // A client that's still starting may not list everything yet.
    assert_eq!(desk.client.asked(), 1);
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
    sleep(Duration::from_secs(6)).await;
    assert_eq!(desk.client.asked(), 2);
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::OffThisPatch);
    assert_eq!(desk.status(Action::LobbyReturn), ActionStatus::NotNow);
    // It's on again as soon as a check passes, and that was the last one.
    desk.client.set(client_list());
    sleep(Duration::from_secs(11)).await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
    assert_eq!(desk.client.asked(), 3);
    sleep(60 * MINUTE).await;
    assert_eq!(desk.client.asked(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_client_that_was_still_starting_never_loses_a_button() {
    let desk = Desk::new(without_start(), Patches::none());
    desk.open(VERSION).await;
    desk.client.set(client_list());
    let mut state = desk.live.state();
    state.borrow_and_update();
    sleep(60 * MINUTE).await;
    assert!(!state.has_changed().unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_client_without_a_list_is_asked_again_but_not_all_the_time() {
    let desk = Desk::new(json!({}), Patches::none());
    desk.open(VERSION).await;
    sleep(24 * 60 * MINUTE).await;
    let asked = desk.client.asked();
    assert!((100..200).contains(&asked), "{asked}");
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
}

#[tokio::test(start_paused = true)]
async fn a_failed_check_ends_with_that_client() {
    let desk = Desk::new(without_start(), Patches::none());
    desk.open(VERSION).await;
    sleep(Duration::from_secs(6)).await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::OffThisPatch);
    desk.send(LinkEvent::Closed).await;
    settle().await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::NotNow);
    let asked = desk.client.asked();
    sleep(60 * MINUTE).await;
    assert_eq!(desk.client.asked(), asked, "nobody is there to ask");
    desk.client.set(client_list());
    desk.open(VERSION).await;
    assert_eq!(desk.status(Action::QueueStart), ActionStatus::Ready);
}

// Champion select on a version nobody has checked

const PICKS: [Action; 3] = [
    Action::ChampSelectSelect,
    Action::ChampSelectBan,
    Action::ChampSelectLock,
];

fn unchecked(off: &[&str]) -> Value {
    let mut file = file(5, off);
    file["versions"]["16.24"]["champSelectChecked"] = json!(false);
    file
}

fn picking(desk: &Desk) -> (bool, Option<bool>) {
    let state = desk.live.state();
    let state = state.borrow();
    let off = PICKS.map(|action| state.actions[&action] == ActionStatus::OffThisPatch);
    assert_eq!(off, [!state.champ_select_on_phone; 3]);
    (state.champ_select_on_phone, state.early)
}

#[tokio::test(start_paused = true)]
async fn champion_select_is_off_until_the_version_is_checked() {
    let disk = Disk::new();
    let site = Site::with(&unchecked(&[]));
    let desk = Desk::new(client_list(), disk.start(&site));
    desk.open(VERSION).await;
    assert_eq!(picking(&desk), (false, Some(false)));
    site.set(Some(sign(&file(6, &[]))));
    sleep(61 * MINUTE).await;
    assert_eq!(picking(&desk), (true, None));

    // Without a file, nobody has checked anything.
    let desk = Desk::new(client_list(), Patches::none());
    desk.open(VERSION).await;
    assert_eq!(picking(&desk), (false, Some(false)));
    // Without a version, there's nothing to turn on.
    let desk = Desk::new(client_list(), Patches::none());
    desk.open("").await;
    assert_eq!(picking(&desk), (false, None));
}

#[tokio::test(start_paused = true)]
async fn turned_on_early_for_this_version_only() {
    let folder = tempfile::tempdir().unwrap();
    let saved = || Early::open(folder.path().join("Varsel").join("pick-early"));
    let desk = Desk::with(client_list(), Patches::none(), saved());
    desk.open(VERSION).await;
    desk.live.pick_early(true);
    settle().await;
    assert_eq!(picking(&desk), (true, Some(true)));

    // Even after Varsel starts again, and with another build of the same version.
    let desk = Desk::with(client_list(), Patches::none(), saved());
    desk.open("16.24.900.1").await;
    assert_eq!(picking(&desk), (true, Some(true)));
    desk.send(LinkEvent::Closed).await;
    desk.open("16.25.1.1").await;
    assert_eq!(picking(&desk), (false, Some(false)));

    desk.send(LinkEvent::Closed).await;
    desk.open(VERSION).await;
    desk.live.pick_early(false);
    settle().await;
    assert_eq!(picking(&desk), (false, Some(false)));
    let desk = Desk::with(client_list(), Patches::none(), saved());
    desk.open(VERSION).await;
    assert_eq!(picking(&desk), (false, Some(false)));
}

#[tokio::test(start_paused = true)]
async fn early_does_not_unlock_what_the_file_lists() {
    let disk = Disk::new();
    let site = Site::with(&unchecked(&["champSelectLock"]));
    let desk = Desk::new(client_list(), disk.start(&site));
    desk.open(VERSION).await;
    let early = || desk.live.state().borrow().early;
    // The phone shows no switch for it.
    assert_eq!(early(), None);
    desk.live.pick_early(true);
    settle().await;
    assert_eq!(early(), None);
    assert_eq!(
        desk.status(Action::ChampSelectLock),
        ActionStatus::OffThisPatch
    );
    assert!(!desk.live.state().borrow().champ_select_on_phone);
}

#[tokio::test(start_paused = true)]
async fn early_cannot_change_during_champion_select() {
    let desk = Desk::new(client_list(), Patches::none());
    desk.open(VERSION).await;
    let phase = |phase: &str| LinkEvent::Data {
        path: PHASE.to_owned(),
        body: Some(json!(phase)),
    };
    for on in [true, false] {
        desk.send(phase("ChampSelect")).await;
        settle().await;
        desk.live.pick_early(on);
        settle().await;
        assert_eq!(desk.live.state().borrow().early, Some(!on));
        desk.send(phase("Lobby")).await;
        settle().await;
        desk.live.pick_early(on);
        settle().await;
        assert_eq!(desk.live.state().borrow().early, Some(on));
    }
}

#[tokio::test(start_paused = true)]
async fn a_broken_swap_leaves_the_picks_alone() {
    let disk = Disk::new();
    let site = Site::with(&unchecked(&["swapAsk", "champSelectSkin"]));
    let desk = Desk::new(client_list(), disk.start(&site));
    desk.open(VERSION).await;
    assert_eq!(picking(&desk), (false, Some(false)));
    desk.live.pick_early(true);
    settle().await;
    assert_eq!(picking(&desk), (true, Some(true)));
    let off = |action| desk.status(action) == ActionStatus::OffThisPatch;
    assert!(off(Action::SwapAsk) && off(Action::ChampSelectSkin));
    assert!(!off(Action::SwapAccept) && !off(Action::ChampSelectSpells));
}
