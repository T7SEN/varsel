//! The whole way from a client to the messages a phone gets.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{
    FRIEND, ME, RECOMMENDED, ban_turn, champions, chosen, empty_slot, friend, lobby,
    lobby_with_friend, owned_skin, page, perks, perks_text, recommended, spells, styles, swiftplay,
    twitch,
};
use futures_util::future::{BoxFuture, FutureExt};
use serde_json::{Value, json};
use tokio::sync::broadcast::Receiver;
use tokio::sync::mpsc;
use tokio::time::timeout;
use varsel_core::{
    CARDS, CHAMPIONS, Early, FRIENDS, GAMEFLOW, LANES, LOBBY, Live, PAGES, PHASE, PICKABLE,
    Patches, RUNES, SELECT, SPELLS, TREES, WATCH, startup_check,
};
use varsel_fake_client::FakeClient;
use varsel_lcu::{
    ClientApi, ClientCall, LcuError, Link, LinkConfig, LinkEvent, LockfileSource, Lookup, Map,
};
use varsel_protocol::{Action, ActionStatus, Change, Lane, LobbyView, PcMsg, Phase, RemoteState};

const WAIT: Duration = Duration::from_secs(10);

fn start(fake: &FakeClient) -> Live {
    let (api, events) = Link::start(LinkConfig {
        lockfile: LockfileSource::At(fake.lockfile()),
        process_name: FakeClient::process_name(),
        ..LinkConfig::new(WATCH.to_vec())
    });
    Live::start(api, events, Patches::none(), Early::default())
}

fn player(puuid: &str) -> String {
    format!("/lol-summoner/v2/summoners/puuid/{puuid}")
}

async fn wait_for(live: &Live, wanted: impl Fn(&RemoteState) -> bool) -> RemoteState {
    let mut state = live.state();
    let found = timeout(WAIT, state.wait_for(wanted)).await;
    found.expect("the state didn't come").unwrap().clone()
}

async fn next(updates: &mut Receiver<PcMsg>) -> (u64, Change) {
    match timeout(WAIT, updates.recv()).await {
        Ok(Ok(PcMsg::Update { seq, change })) => (seq, change),
        other => panic!("{other:?}"),
    }
}

fn names(lobby: &LobbyView) -> Vec<&str> {
    lobby.members.iter().map(|m| m.name.as_str()).collect()
}

#[tokio::test]
async fn a_phone_gets_a_snapshot_and_every_update_after_it() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    let live = start(&fake);
    wait_for(&live, |state| state.phase == Phase::Lobby).await;

    let (PcMsg::Snapshot { seq, state }, mut updates) = live.join() else {
        panic!("not a snapshot");
    };
    assert_eq!(state.phase, Phase::Lobby);
    fake.push(PHASE, Some(json!("Matchmaking")));
    let (first, change) = next(&mut updates).await;
    assert_eq!(first, seq + 1);
    let Change::Phase { phase, moment } = change else {
        panic!("{change:?}");
    };
    assert_eq!(phase, Phase::InQueue);
    assert_ne!(moment, state.moment);

    // A second phone joins later and is told the same thing.
    let (PcMsg::Snapshot { state, .. }, _) = live.join() else {
        panic!("not a snapshot");
    };
    assert_eq!((state.phase, state.moment), (phase, moment));
}

#[tokio::test]
async fn names_arrive_after_the_lobby_and_do_not_hold_it_up() {
    let fake = FakeClient::start().await;
    fake.push(
        &player(ME),
        Some(json!({ "gameName": "Me", "tagLine": "EUW" })),
    );
    fake.push(
        &player(FRIEND),
        Some(json!({ "gameName": "Friend", "tagLine": "1" })),
    );
    fake.push(PHASE, Some(json!("Lobby")));
    let live = start(&fake);
    wait_for(&live, |state| state.phase == Phase::Lobby).await;

    fake.delay_readings(Duration::from_millis(400));
    fake.push(LOBBY, Some(lobby_with_friend(400)));
    let state = wait_for(&live, |state| state.lobby.is_some()).await;
    assert_eq!(names(&state.lobby.unwrap()), ["", ""]);
    fake.push(PHASE, Some(json!("Matchmaking")));
    let state = wait_for(&live, |state| state.phase == Phase::InQueue).await;
    assert_eq!(names(&state.lobby.unwrap()), ["", ""]);

    let named = |state: &RemoteState| {
        let lobby = state.lobby.as_ref();
        lobby.is_some_and(|lobby| names(lobby) == ["Me", "Friend"])
    };
    wait_for(&live, named).await;
}

#[tokio::test]
async fn a_name_that_could_not_be_read_is_tried_again() {
    let fake = FakeClient::start().await;
    fake.fail_reading(&player(ME), Some(500));
    fake.push(PHASE, Some(json!("Lobby")));
    fake.push(LOBBY, Some(lobby(400)));
    let live = start(&fake);
    wait_for(&live, |state| state.lobby.is_some()).await;
    timeout(WAIT, fake.wait_for_reading(&player(ME)))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;

    fake.fail_reading(&player(ME), None);
    fake.push(&player(ME), Some(json!({ "gameName": "Me" })));
    fake.push(LOBBY, Some(lobby(420)));
    let named = |state: &RemoteState| state.lobby.as_ref().is_some_and(|l| names(l) == ["Me"]);
    wait_for(&live, named).await;
}

#[tokio::test]
async fn a_change_that_is_undone_quickly_is_shown_without_another_event() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    fake.push(LOBBY, Some(lobby(400)));
    let live = start(&fake);
    let size = |size| {
        move |state: &RemoteState| {
            state
                .lobby
                .as_ref()
                .is_some_and(|l| l.members.len() == size)
        }
    };
    wait_for(&live, size(1)).await;
    fake.push(LOBBY, Some(lobby_with_friend(400)));
    wait_for(&live, size(2)).await;
    fake.push(LOBBY, Some(lobby(400)));
    wait_for(&live, size(1)).await;
}

/// A client that only has a friends list.
struct Friends {
    list: Mutex<Result<Option<Value>, u16>>,
    asked: AtomicUsize,
}

impl ClientApi for Friends {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        if path != FRIENDS {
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
        panic!("reading friends sends nothing");
    }
}

#[tokio::test(start_paused = true)]
async fn friends_are_read_every_fifteen_seconds_in_a_lobby_and_never_outside_one() {
    let list = json!([friend(2, "Kestrel", "chat", "outOfGame")]);
    let api = Arc::new(Friends {
        list: Mutex::new(Ok(Some(list))),
        asked: AtomicUsize::new(0),
    });
    let (events, receiver) = mpsc::channel(16);
    let live = Live::start(api.clone(), receiver, Patches::none(), Early::default());
    let hear = async |path: &str, body: Value| {
        let (path, body) = (path.to_owned(), Some(body));
        events.send(LinkEvent::Data { path, body }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    let listed = || live.state().borrow().friends.len();
    let asked = || api.asked.load(Ordering::SeqCst);
    let set = |list| *api.list.lock().unwrap() = list;

    hear(PHASE, json!("None")).await;
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!((asked(), listed()), (0, 0));
    hear(PHASE, json!("Lobby")).await;
    hear(LOBBY, lobby(400)).await;
    assert_eq!((asked(), listed()), (1, 1));
    // A reading that fails changes nothing.
    set(Err(500));
    tokio::time::sleep(Duration::from_secs(15)).await;
    assert_eq!((asked(), listed()), (2, 1));
    set(Ok(Some(json!([]))));
    tokio::time::sleep(Duration::from_secs(15)).await;
    assert_eq!((asked(), listed()), (3, 0));
    hear(PHASE, json!("Matchmaking")).await;
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(asked(), 3);
}

#[tokio::test]
async fn closing_league_reaches_the_phone() {
    let mut fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    let live = start(&fake);
    wait_for(&live, |state| state.phase == Phase::Lobby).await;
    let (_, mut updates) = live.join();
    fake.stop();
    let (_, change) = next(&mut updates).await;
    let closed = matches!(&change, Change::Phase { phase, .. } if *phase == Phase::LeagueClosed);
    assert!(closed, "{change:?}");
}

#[tokio::test]
async fn a_recorded_match_reaches_the_phone_in_order() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("None")));
    let live = start(&fake);
    wait_for(&live, |state| state.phase == Phase::NoLobby).await;
    let (PcMsg::Snapshot { mut seq, .. }, mut updates) = live.join() else {
        panic!("not a snapshot");
    };
    fake.replay("queue-accept", 100.0).await;
    let mut phases = Vec::new();
    while phases.len() < 5 {
        let (number, change) = next(&mut updates).await;
        seq += 1;
        assert_eq!(number, seq);
        // Champion select has a moment for each turn.
        if let Change::Phase { phase, .. } = change
            && phases.last() != Some(&phase)
        {
            phases.push(phase);
        }
    }
    use Phase::*;
    assert_eq!(phases, [Lobby, InQueue, MatchFound, ChampSelect, Lobby]);
}

/// League has to be open: `cargo test -p varsel-core --test live -- --ignored --nocapture`. It
/// only reads, and prints no names.
#[tokio::test]
#[ignore = "needs League open on this PC"]
async fn shows_the_real_client() {
    let (api, events) = Link::start(LinkConfig::new(WATCH.to_vec()));
    let live = Live::start(api.clone(), events, Patches::none(), Early::default());
    let mut state = live.state();
    let open = state.wait_for(|state| state.phase != Phase::LeagueClosed);
    let open = timeout(Duration::from_secs(5), open).await;
    drop(open.expect("League didn't answer in time").unwrap());
    // Long enough for the names.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let (PcMsg::Snapshot { state, .. }, mut updates) = live.join() else {
        panic!("not a snapshot");
    };
    let failed = startup_check(&*api).await;
    println!("failed the startup check: {failed:?}");
    println!("{:?}, {:?}", state.phase, state.moment);
    println!("{:?}, {:?}", state.queue, state.ready_check);
    println!("{:?}", state.actions);
    println!("{:?}", state.league);
    if let Some(lobby) = state.lobby {
        let named = names(&lobby).iter().filter(|name| !name.is_empty()).count();
        println!(
            "{}, lanes {:?}, {:?}",
            lobby.mode, lobby.lanes, lobby.blocks
        );
        println!("{named} of {} members have a name", lobby.members.len());
        assert_eq!(named, lobby.members.len());
    }
    println!("Watching for 15 seconds");
    while let Ok(update) = timeout(Duration::from_secs(15), updates.recv()).await {
        match update.unwrap() {
            PcMsg::Update { seq, change } => match change {
                Change::Phase { phase, .. } => println!("{seq}: {phase:?}"),
                Change::Lobby(_) => println!("{seq}: the lobby changed"),
                other => println!("{seq}: {other:?}"),
            },
            other => panic!("{other:?}"),
        }
    }
}

#[tokio::test]
async fn the_champions_are_read_until_all_lists_are_there() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    fake.push(
        CHAMPIONS,
        Some(champions(&[(29, "Twitch"), (39, "Irelia")])),
    );
    fake.push(PICKABLE, Some(json!([29])));
    let live = start(&fake);
    // Nobody has checked this version, so the player turns it on.
    wait_for(&live, |state| state.early == Some(false)).await;
    live.pick_early(true);
    wait_for(&live, |state| state.champ_select_on_phone).await;
    assert_eq!(live.state().borrow().champions, []);

    fake.push(PHASE, Some(json!("ChampSelect")));
    fake.push(SELECT, Some(ban_turn()));
    let state = wait_for(&live, |state| !state.champions.is_empty()).await;
    let can_pick = |state: &RemoteState| {
        let list = state.champions.iter();
        list.map(|one| (one.id, one.can_pick)).collect::<Vec<_>>()
    };
    assert_eq!(can_pick(&state), [(29, true), (39, false)]);
    assert!(state.champ_select.is_some());

    // League needed longer for this one.
    let lanes = json!({ "29": { "recommendedPositions": ["BOTTOM"] } });
    fake.push(LANES, Some(lanes));
    wait_for(&live, |state| state.champions[0].lanes == [Lane::Bottom]).await;
    fake.push(PHASE, Some(json!("Lobby")));
    let state = wait_for(&live, |state| state.phase == Phase::Lobby).await;
    assert_eq!((state.champions, state.champ_select), (vec![], None));
}

#[tokio::test]
async fn recommended_runes_are_read_for_each_champion_the_player_shows() {
    let fake = FakeClient::start().await;
    let wants = |champion: i64| {
        let mut body = ban_turn();
        body["myTeam"][1]["championPickIntent"] = json!(champion);
        body
    };
    let path = |champion| {
        format!("/lol-perks/v1/recommended-pages/champion/{champion}/position/BOTTOM/map/11")
    };
    let mut other = RECOMMENDED;
    other[0] = 8005;
    fake.push(
        &path(29),
        Some(json!([recommended("BOTTOM", &RECOMMENDED)])),
    );
    fake.push(RUNES, Some(perks()));
    fake.push(TREES, Some(styles()));
    fake.push(PAGES, Some(json!([page(1, "Crit", &RECOMMENDED)])));
    let live = start(&fake);
    wait_for(&live, |state| state.early == Some(false)).await;
    live.pick_early(true);
    wait_for(&live, |state| state.champ_select_on_phone).await;
    fake.push(PHASE, Some(json!("ChampSelect")));
    fake.push(SELECT, Some(wants(29)));
    let first = |keystone: i64| {
        move |state: &RemoteState| {
            let runes = state.runes.recommended.first();
            runes.is_some_and(|runes| runes.picks[0] == keystone)
        }
    };
    let state = wait_for(&live, first(8008)).await;
    assert_eq!(state.runes.pages.len(), 1);
    assert_eq!(state.rune_book.trees.len(), 2);

    // League needs longer for this one, and Twitch's runes are gone until then.
    fake.push(SELECT, Some(wants(39)));
    wait_for(&live, |state| state.runes.recommended.is_empty()).await;
    fake.push(&path(39), Some(json!([recommended("BOTTOM", &other)])));
    wait_for(&live, first(8005)).await;
}

#[tokio::test]
async fn aram_has_its_cards_and_its_own_runes_if_it_has_any() {
    for (mode, suppressed) in [("ARAM", false), ("KIWI", true)] {
        let fake = FakeClient::start().await;
        let mut body = lobby(450);
        body["gameConfig"]["gameMode"] = json!(mode);
        fake.push(LOBBY, Some(body));
        fake.push(PHASE, Some(json!("Lobby")));
        fake.push(RUNES, Some(perks()));
        fake.push(TREES, Some(styles()));
        fake.push(PAGES, Some(json!([page(1, "Crit", &RECOMMENDED)])));
        let runes = "/lol-perks/v1/recommended-pages/champion/29/position/NONE/map/12";
        let list = json!([recommended("NONE", &RECOMMENDED)]);
        fake.push(runes, Some(list));
        let properties = json!({ "suppressRunesMasteriesPerks": suppressed });
        fake.push(
            GAMEFLOW,
            Some(json!({ "map": { "properties": properties } })),
        );
        let live = start(&fake);
        wait_for(&live, |state| state.early == Some(false)).await;
        live.pick_early(true);
        wait_for(&live, |state| state.champ_select_on_phone).await;
        fake.push(CARDS, Some(json!([29, 77])));
        fake.push(PHASE, Some(json!("ChampSelect")));
        fake.push(SELECT, Some(chosen(&[77])));
        let state = wait_for(&live, |state| {
            let select = state.champ_select.as_ref();
            let there = select.and_then(|select| select.dealt.as_ref());
            there.is_some_and(|dealt| dealt.cards == [29, 77])
                && state.runes.recommended.is_empty() == suppressed
        })
        .await;
        assert_eq!(state.champ_select.unwrap().has_runes, !suppressed);
    }
}

#[tokio::test]
async fn a_swiftplay_lobby_gets_the_champions_of_its_queue_and_what_the_player_looks_at() {
    let fake = FakeClient::start().await;
    fake.push(
        CHAMPIONS,
        Some(champions(&[(29, "Twitch"), (39, "Irelia")])),
    );
    fake.push(SPELLS, Some(spells()));
    fake.push(RUNES, Some(perks()));
    fake.push(TREES, Some(styles()));
    let me = "/lol-summoner/v1/current-summoner";
    fake.push(me, Some(json!({ "summonerId": 7 })));
    let nothing = json!({ "owned": false, "rental": { "rented": false } });
    let playable = json!([
        { "id": 29, "freeToPlay": true, "ownership": nothing },
        { "id": 39, "freeToPlay": false, "ownership": nothing },
    ]);
    let mine = "/lol-champions/v1/inventories/7";
    let list = format!("{mine}/480/champions-minimal-per-queue");
    fake.push(&list, Some(playable));
    let skins = json!([owned_skin(29_000, "Twitch", true, &[])]);
    fake.push(&format!("{mine}/champions/29/skins"), Some(skins));
    let bottom = "champion/29/position/BOTTOM";
    fake.push(
        &format!("/lol-perks/v1/recommended-pages/{bottom}/map/11"),
        Some(json!([recommended("BOTTOM", &RECOMMENDED)])),
    );

    let live = start(&fake);
    fake.push(PHASE, Some(json!("Lobby")));
    fake.push(LOBBY, Some(swiftplay(&[twitch(), empty_slot("MIDDLE")])));
    let ready = |state: &RemoteState| {
        state.champions.iter().any(|one| !one.can_pick) && !state.rune_book.trees.is_empty()
    };
    let state = wait_for(&live, ready).await;
    assert_eq!(state.champions[0].id, 29);
    assert!(state.champions[0].can_pick && state.skins.is_empty());
    // Champion select itself isn't on for this version, and that doesn't matter here.
    assert!(!state.champ_select_on_phone);

    live.look_at(Some((29, Some(Lane::Bottom))));
    let state = wait_for(&live, |state| !state.skins.is_empty()).await;
    assert_eq!(state.runes.usual, None);
    // League needed longer for these.
    let usual = format!("/lol-perks/v1/quick-play-selections/{bottom}");
    fake.push(&usual, Some(perks_text(&RECOMMENDED)));
    let state = wait_for(&live, |state| state.runes.usual.is_some()).await;
    assert_eq!((state.runes.recommended.len(), state.skins.len()), (1, 1));

    live.look_at(None);
    wait_for(&live, |state| state.skins.is_empty()).await;
}

#[tokio::test]
async fn phones_can_be_kept_from_tapping_anything() {
    let fake = FakeClient::start().await;
    fake.push(LOBBY, Some(lobby(400)));
    fake.push(PHASE, Some(json!("Lobby")));
    let live = start(&fake);
    let ready =
        |state: &RemoteState| state.actions.get(&Action::QueueStart) == Some(&ActionStatus::Ready);
    wait_for(&live, ready).await;
    live.watch_only(true);
    let state = wait_for(&live, |state| state.watch_only).await;
    assert!(!ready(&state));
    live.watch_only(false);
    wait_for(&live, ready).await;
}
