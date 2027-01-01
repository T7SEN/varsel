//! What the log for reports keeps, and what it must never keep.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::time::Duration;

use flate2::read::GzDecoder;
use serde_json::{Value, json};
use tempfile::TempDir;
use varsel_app::log::{Event, Log, crashed};
use varsel_core::AlertResult;
use varsel_protocol::*;

const WEEK: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const DAY: u64 = 24 * 60 * 60 * 1000;

/// The first line says what sent it, and the others are the log.
fn unpack(packed: &[u8]) -> (Value, Vec<Value>) {
    let mut text = String::new();
    GzDecoder::new(packed).read_to_string(&mut text).unwrap();
    let mut lines = text.lines().map(|line| serde_json::from_str(line).unwrap());
    (lines.next().unwrap(), lines.collect())
}

fn lines(log: &Log) -> Vec<Value> {
    unpack(&log.pack(WEEK, json!({}))).1
}

fn texts(log: &Log) -> Vec<String> {
    let lines = lines(log).into_iter();
    lines
        .filter_map(|line| Some(line["text"].as_str()?.to_owned()))
        .collect()
}

fn on_disk(folder: &Path) -> String {
    let files = fs::read_dir(folder.join("log")).unwrap();
    files
        .map(|file| fs::read_to_string(file.unwrap().path()).unwrap())
        .collect()
}

fn phase(phase: Phase, moment: &str) -> Change {
    Change::Phase {
        phase,
        moment: MomentId(moment.into()),
    }
}

#[test]
fn the_log_survives_a_restart() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::PhoneHere);
    drop(log);
    let log = Log::open(folder.path());
    log.add(&Event::PhoneLeft);
    assert_eq!(texts(&log), ["A phone connected", "A phone disconnected"]);
}

#[test]
fn a_report_says_what_the_pc_is_and_when_it_was_sent() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    let (info, _) = unpack(&log.pack(WEEK, json!({ "varsel": "0.1.0" })));
    assert_eq!(info["varsel"], "0.1.0");
    assert!(info["now"].as_u64().unwrap() > 1_700_000_000_000);
}

#[test]
fn a_report_only_goes_back_as_far_as_it_was_asked_to() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::PhoneHere);
    std::thread::sleep(Duration::from_millis(60));
    log.add(&Event::PhoneLeft);
    let (_, lines) = unpack(&log.pack(Duration::from_millis(40), json!({})));
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["text"], "A phone disconnected");
}

#[test]
fn nothing_older_than_a_week_stays() {
    let folder = TempDir::new().unwrap();
    let days = folder.path().join("log");
    fs::create_dir_all(&days).unwrap();
    let now = unpack(&Log::open(folder.path()).pack(WEEK, json!({}))).0["now"].as_u64();
    let today = now.unwrap() / DAY;
    for day in [today - 30, today - 7, today - 6] {
        let line = json!({ "at": day * DAY + DAY - 1, "kind": "phone", "text": day.to_string() });
        fs::write(days.join(format!("{day}.jsonl")), format!("{line}\n")).unwrap();
    }
    fs::write(days.join("notes.txt"), "somebody else's").unwrap();
    let log = Log::open(folder.path());
    assert_eq!(texts(&log), [(today - 6).to_string()]);
    assert!(!days.join(format!("{}.jsonl", today - 7)).exists());
    assert!(days.join("notes.txt").exists());
}

#[test]
fn a_line_that_was_cut_off_does_not_spoil_the_rest() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::PhoneHere);
    drop(log);
    let file = fs::read_dir(folder.path().join("log")).unwrap().next();
    let file = file.unwrap().unwrap().path();
    let whole = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{whole}{{\"at\":17")).unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::PhoneLeft);
    assert_eq!(texts(&log), ["A phone connected", "A phone disconnected"]);
}

#[test]
fn a_crash_is_in_the_log_and_waits_for_an_answer() {
    let folder = TempDir::new().unwrap();
    assert_eq!(Log::open(folder.path()).crashed(), None);
    crashed(
        folder.path(),
        "link.rs:12",
        Some("called `Option::unwrap()`"),
    );
    let log = Log::open(folder.path());
    let at = log.crashed().unwrap();
    assert!(at > 1_700_000_000_000);
    assert_eq!(texts(&log), ["Varsel crashed"]);
    let line = &lines(&log)[0];
    assert_eq!(line["bad"], true);
    assert_eq!(line["data"]["place"], "link.rs:12");
    drop(log);

    // Until the player answers, it's still asked, and the log has it once.
    let log = Log::open(folder.path());
    assert_eq!(log.crashed(), Some(at));
    assert_eq!(texts(&log), ["Varsel crashed"]);
    log.forget_crash();
    assert_eq!(log.crashed(), None);
    assert_eq!(Log::open(folder.path()).crashed(), None);
}

#[test]
fn league_reads_as_a_story() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    for (at, now) in [
        Phase::NoLobby,
        Phase::Lobby,
        Phase::InQueue,
        Phase::MatchFound,
        Phase::ChampSelect,
        Phase::InGame,
        Phase::LeagueClosed,
        Phase::Lobby,
    ]
    .into_iter()
    .enumerate()
    {
        log.add(&Event::Change(&phase(now, &at.to_string())));
    }
    assert_eq!(
        texts(&log),
        [
            "League opened",
            "In a lobby",
            "Queue started",
            "Match found",
            "Champion select started",
            "Game started",
            "League closed",
            "League opened",
            "In a lobby",
        ]
    );
}

#[test]
fn a_tap_says_what_it_was_and_how_it_ended() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::Change(&phase(Phase::ChampSelect, "one")));
    log.add(&Event::Tap {
        ask: &Ask::ChampSelectLock(84),
        moment: &MomentId("one".into()),
    });
    log.add(&Event::Answer {
        action: Action::ChampSelectLock,
        outcome: Outcome::Confirmed,
        took: Duration::from_millis(210),
    });
    let late = Outcome::Refused {
        reason: RefuseReason::MomentPassed,
    };
    log.add(&Event::Tap {
        ask: &Ask::ReadyAccept,
        moment: &MomentId("before".into()),
    });
    log.add(&Event::Answer {
        action: Action::ReadyAccept,
        outcome: late,
        took: Duration::from_millis(1),
    });
    let all = lines(&log);
    let all = &all[all.len() - 4..];
    assert_eq!(all[0]["text"], "Lock in reached the PC");
    assert_eq!(all[0]["data"]["value"], 84);
    assert_eq!(all[0]["data"]["onTime"], true);
    assert_eq!(all[1]["text"], "Lock in worked");
    assert_eq!(all[1]["data"]["ms"], 210);
    assert_eq!(all[2]["data"]["onTime"], false);
    assert_eq!(all[3]["text"], "Accept came too late");
    assert_eq!(all[3]["bad"], true);
}

#[test]
fn an_alert_says_whether_it_went_out() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    for result in [AlertResult::Sent, AlertResult::Failed] {
        log.add(&Event::Alert {
            kind: Some(AlertKind::Match),
            result,
            status: 201,
        });
    }
    let failed = "The alert for a match didn't go out";
    assert_eq!(texts(&log), ["Alert for a match sent", failed]);
}

#[test]
fn a_request_keeps_its_path_without_anyones_number() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    let event = |path| Event::Request {
        method: "POST",
        path,
        answer: Ok(500),
        took: Duration::from_millis(3),
    };
    log.add(&event("/lol-lobby/v2/lobby/members/8675309/kick"));
    log.add(&event("/lol-lobby/v2/received-invitations/ab-cd_ef/accept"));
    log.add(&event(
        "/lol-summoner/v1/alias/lookup?gameName=Fern&tagLine=EUW",
    ));
    let paths: Vec<_> = lines(&log)
        .iter()
        .map(|line| line["data"]["path"].clone())
        .collect();
    assert_eq!(
        paths,
        [
            "/lol-lobby/v2/lobby/members/*/kick",
            "/lol-lobby/v2/received-invitations/*/accept",
            "/lol-summoner/v1/alias/lookup",
        ]
    );
    assert_eq!(lines(&log)[0]["data"]["status"], 500);
    assert_eq!(lines(&log)[0]["bad"], true);
}

/// Every text and number below that belongs to a person.
const PRIVATE: &str = "secret";
const PRIVATE_NUMBER: i64 = 987_654_321;

fn secret() -> String {
    PRIVATE.into()
}

fn private_changes() -> Vec<Change> {
    let player = || PlayerId(PRIVATE_NUMBER as u64);
    let runes = Runes {
        tree: 8000,
        second: 8100,
        picks: vec![8005],
    };
    let member = MemberView {
        player: Some(player()),
        name: secret(),
        icon: Some(PRIVATE_NUMBER),
        lanes: vec![Lane::Top],
        is_leader: true,
        is_me: true,
        can_invite: true,
    };
    let seat = SeatView {
        name: secret(),
        lane: Some(Lane::Top),
        champion: Some(84),
        locked: true,
        ban: Some(24),
        doing: Some(Doing::Picking),
        is_me: true,
        spells: None,
        swaps: vec![],
        cell: 3,
    };
    vec![
        phase(Phase::Lobby, PRIVATE),
        Change::Lobby(Some(LobbyView {
            queue: Some(440),
            mode: "Ranked Flex".into(),
            lanes: None,
            picks: None,
            members: vec![member],
            invites: vec![InviteView {
                player: player(),
                name: secret(),
                icon: Some(PRIVATE_NUMBER),
                declined: true,
            }],
            open: true,
            is_leader: true,
            blocks: vec![BlockView::Other { text: secret() }],
        })),
        Change::Friends(vec![FriendView {
            player: player(),
            name: secret(),
            icon: Some(PRIVATE_NUMBER),
            status: FriendStatus::Online,
        }]),
        Change::Received(vec![ReceivedView {
            id: InviteId(secret()),
            player: player(),
            name: secret(),
            icon: Some(PRIVATE_NUMBER),
            queue: Some(440),
            mode: "Ranked Flex".into(),
            can_accept: true,
        }]),
        Change::Dodged(Some(Dodged::Friend { name: secret() })),
        Change::ChampSelect(Some(ChampSelectView {
            turn: Turn::Pick,
            remaining_ms: Some(1000),
            total_ms: 30_000,
            chosen: Some(84),
            mine: vec![seat.clone()],
            theirs: vec![seat],
            has_bans: true,
            ally_picks_safe: true,
            late: Late::LobbyEnds,
            skin: None,
            dealt: None,
            has_runes: true,
            action: Some(5),
        })),
        Change::Runes(RunesView {
            current: Some(1),
            pages: vec![RunePageView {
                id: 1,
                name: secret(),
                runes,
                valid: true,
                can_edit: true,
                can_delete: true,
                recommended: false,
            }],
            ..RunesView::default()
        }),
        Change::Actions(BTreeMap::from([(Action::QueueStart, ActionStatus::Ready)])),
    ]
}

fn private_asks() -> Vec<Ask> {
    let player = || PlayerId(PRIVATE_NUMBER as u64);
    vec![
        Ask::LobbyInvite(player()),
        Ask::LobbyInviteName(RiotId {
            name: secret(),
            tag: secret(),
        }),
        Ask::LobbyKick(player()),
        Ask::LobbyPromote(player()),
        Ask::LobbyPermit(Permit {
            player: player(),
            allowed: true,
        }),
        Ask::InviteAccept(InviteId(secret())),
        Ask::InviteDecline(InviteId(secret())),
        Ask::RunesSave(RuneSave {
            page: Some(1),
            name: Some(secret()),
            runes: Runes {
                tree: 8000,
                second: 8100,
                picks: vec![],
            },
        }),
    ]
}

#[test]
fn nothing_private_is_ever_written_down() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    let changes = private_changes();
    for change in &changes {
        log.add(&Event::Change(change));
    }
    let asks = private_asks();
    for ask in &asks {
        let moment = &MomentId(secret());
        log.add(&Event::Tap { ask, moment });
    }
    let saved = on_disk(folder.path());
    assert_eq!(saved.lines().count(), changes.len() + 1 + asks.len());
    assert!(!saved.contains(PRIVATE), "{saved}");
    assert!(!saved.contains(&PRIVATE_NUMBER.to_string()), "{saved}");
    // What helps to find a mistake is still there.
    for useful in ["Ranked Flex", "\"champion\":84", "\"ban\":24", "8005"] {
        assert!(saved.contains(useful), "{useful}: {saved}");
    }
}

#[test]
fn the_mode_of_the_last_lobby_is_in_the_report() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    for change in &private_changes() {
        log.add(&Event::Change(change));
    }
    log.add(&Event::Change(&Change::Lobby(None)));
    let (info, _) = unpack(&log.pack(WEEK, json!({})));
    assert_eq!(info["mode"], "Ranked Flex");
}

fn note(id: &str, ago_ms: u64, kind: &str) -> Note {
    Note {
        id: id.into(),
        ago_ms,
        kind: kind.into(),
        text: Some(id.into()),
        bad: true,
        data: json!({ "browser": "Chrome" }),
    }
}

#[test]
fn a_phone_adds_what_it_wrote_down_at_the_time_it_happened() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    let mut huge = note("huge", 0, "error");
    huge.data = json!("x".repeat(100_000));
    let notes = [
        note("a", 5000, "about"),
        note("old", 8 * DAY, "error"),
        huge,
    ];
    log.add_notes(&notes);
    let (info, lines) = unpack(&log.pack(WEEK, json!({})));
    assert_eq!(info["phone"]["browser"], "Chrome");
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(lines[0]["from"], "phone");
    assert_eq!(lines[0]["id"], "a");
    assert_eq!(lines[0]["bad"], true);
    let ago = info["now"].as_u64().unwrap() - lines[0]["at"].as_u64().unwrap();
    assert!((5000..6000).contains(&ago), "{ago}");
}

#[test]
fn a_click_on_open_league_says_whether_it_worked() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add(&Event::OpenLeague(Ok(())));
    log.add(&Event::OpenLeague(Err(ErrorKind::NotFound)));
    log.add(&Event::OpenLeague(Err(ErrorKind::PermissionDenied)));
    let lines = lines(&log);
    let said = |line: &Value| (line["text"].clone(), line["bad"] == true);
    assert_eq!(
        lines.iter().map(said).collect::<Vec<_>>(),
        [
            (
                json!("Open League clicked, and the Riot Client was asked"),
                false
            ),
            (
                json!("Open League clicked, but Varsel couldn't find League"),
                true
            ),
            (
                json!("Open League clicked, but Windows couldn't open it"),
                true
            ),
        ]
    );
    assert_eq!(lines[2]["data"]["error"], "permission denied");
}

/// A phone that someone took over could write lines forever.
#[test]
fn a_day_has_an_end_for_every_kind_of_line() {
    let folder = TempDir::new().unwrap();
    let log = Log::open(folder.path());
    log.add_notes(&[note("first", 0, "error")]);
    let file = fs::read_dir(folder.path().join("log")).unwrap().next();
    let file = file.unwrap().unwrap().path();
    drop(log);
    let line = format!("{}\n", "x".repeat(999));
    fs::write(&file, line.repeat(26 * 1024)).unwrap();
    let before = fs::metadata(&file).unwrap().len();
    let log = Log::open(folder.path());
    log.add_notes(&[note("a", 0, "error")]);
    log.add(&Event::Started);
    assert_eq!(fs::metadata(&file).unwrap().len(), before);
}

#[test]
fn the_third_crash_in_a_row_is_one_too_many() {
    let folder = TempDir::new().unwrap();
    let crash = || crashed(folder.path(), "link.rs:12", None);
    for too_many in [false, false, true] {
        assert_eq!(crash(), too_many);
        Log::open(folder.path());
    }
    // An old one has nothing to do with it.
    let old = json!({ "at": 1_700_000_000_000_u64, "again": 2 });
    fs::write(folder.path().join("crash-told.json"), old.to_string()).unwrap();
    assert!(!crash());
}
