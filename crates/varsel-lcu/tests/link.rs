// Helpers outside the tests themselves may also stop a test.
#![allow(clippy::panic, clippy::unwrap_used)]

use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::mpsc::Receiver;
use tokio::time::timeout;
use varsel_fake_client::{FakeClient, FakeResponse, VERSION};
use varsel_lcu::{
    ClientApi, ClientCall, LcuError, Link, LinkConfig, LinkEvent, LockfileSource, Lookup, Map,
    SwapList, SwapStep,
};

const PHASE: &str = "/lol-gameflow/v1/gameflow-phase";
const LOBBY: &str = "/lol-lobby/v2/lobby";
const CHECK: &str = "/lol-matchmaking/v1/ready-check";

type Events = Receiver<LinkEvent>;

fn config(fake: &FakeClient) -> LinkConfig {
    LinkConfig {
        lockfile: LockfileSource::At(fake.lockfile()),
        process_name: FakeClient::process_name(),
        poll: Duration::from_millis(50),
        ..LinkConfig::new(vec![PHASE, LOBBY, CHECK])
    }
}

fn start(fake: &FakeClient) -> (Arc<dyn ClientApi>, Events) {
    Link::start(config(fake))
}

#[track_caller]
fn next(events: &mut Events) -> impl Future<Output = LinkEvent> {
    let caller = std::panic::Location::caller();
    async move {
        match timeout(Duration::from_secs(10), events.recv()).await {
            Ok(Some(event)) => event,
            other => panic!("no event at {caller}: {other:?}"),
        }
    }
}

fn data(path: &str, body: Option<Value>) -> LinkEvent {
    LinkEvent::Data {
        path: path.to_owned(),
        body,
    }
}

fn connected() -> LinkEvent {
    LinkEvent::Connected {
        version: VERSION.to_owned(),
    }
}

/// Starts following and drops the four events every new connection begins with.
async fn follow(fake: &FakeClient) -> (Arc<dyn ClientApi>, Events) {
    let (api, mut events) = start(fake);
    assert_eq!(next(&mut events).await, connected());
    for _ in 0..3 {
        assert!(matches!(next(&mut events).await, LinkEvent::Data { .. }));
    }
    (api, events)
}

async fn stays_quiet(events: &mut Events) {
    let event = timeout(Duration::from_secs(1), events.recv()).await;
    assert!(event.is_err(), "{event:?}");
}

#[tokio::test]
async fn connects_and_sends_current_data_first() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    fake.push(LOBBY, Some(json!({ "partyType": "open" })));

    let (_api, mut events) = start(&fake);
    assert_eq!(next(&mut events).await, connected());
    assert_eq!(next(&mut events).await, data(PHASE, Some(json!("Lobby"))));
    let lobby = json!({ "partyType": "open" });
    assert_eq!(next(&mut events).await, data(LOBBY, Some(lobby)));
    assert_eq!(next(&mut events).await, data(CHECK, None));
}

#[tokio::test]
async fn events_arrive_in_order() {
    let fake = FakeClient::start().await;
    let (_api, mut events) = follow(&fake).await;
    for n in 0..100 {
        fake.push(LOBBY, Some(json!(n)));
    }
    for n in 0..100 {
        assert_eq!(next(&mut events).await, data(LOBBY, Some(json!(n))));
    }
}

#[tokio::test]
async fn paths_nobody_watches_are_left_out() {
    let fake = FakeClient::start().await;
    let (_api, mut events) = follow(&fake).await;
    fake.push("/lol-chat/v1/me", Some(json!("private")));
    fake.push("/lol-lobby/v2/lobby/members", Some(json!([])));
    fake.push(PHASE, Some(json!("Lobby")));
    assert_eq!(next(&mut events).await, data(PHASE, Some(json!("Lobby"))));
}

#[tokio::test]
async fn a_deleted_item_has_no_body() {
    let fake = FakeClient::start().await;
    fake.push(CHECK, Some(json!({ "state": "InProgress" })));
    let (_api, mut events) = follow(&fake).await;
    fake.push(CHECK, None);
    assert_eq!(next(&mut events).await, data(CHECK, None));
}

#[tokio::test]
async fn an_event_during_the_first_reading_wins() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    fake.delay_readings(Duration::from_millis(300));

    let (_api, mut events) = start(&fake);
    fake.wait_for_listener().await;
    fake.wait_for_reading(PHASE).await;
    fake.push(PHASE, Some(json!("Matchmaking")));

    assert_eq!(next(&mut events).await, connected());
    let phase = data(PHASE, Some(json!("Matchmaking")));
    assert_eq!(next(&mut events).await, phase);
    assert_eq!(next(&mut events).await, data(LOBBY, None));
    assert_eq!(next(&mut events).await, data(CHECK, None));
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn a_failed_reading_is_not_shown_as_empty() {
    let fake = FakeClient::start().await;
    fake.fail_reading(LOBBY, Some(500));
    let (_api, mut events) = start(&fake);
    stays_quiet(&mut events).await;

    fake.fail_reading(LOBBY, None);
    assert_eq!(next(&mut events).await, connected());
}

#[tokio::test]
async fn one_broken_path_does_not_hide_league() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    fake.fail_reading(LOBBY, Some(500));
    let (_api, mut events) = Link::start(LinkConfig {
        patience: Duration::from_millis(200),
        ..config(&fake)
    });
    assert_eq!(next(&mut events).await, connected());
    assert_eq!(next(&mut events).await, data(PHASE, Some(json!("Lobby"))));
    assert_eq!(next(&mut events).await, data(CHECK, None));
    stays_quiet(&mut events).await;

    fake.fail_reading(LOBBY, None);
    assert_eq!(next(&mut events).await, data(LOBBY, None));
}

#[tokio::test]
async fn a_version_that_could_not_be_read_comes_later() {
    let fake = FakeClient::start().await;
    fake.fail_reading("/system/v1/builds", Some(500));
    let patience = Duration::from_millis(100);
    let (_api, mut events) = Link::start(LinkConfig {
        patience,
        ..config(&fake)
    });
    let version = String::new();
    assert_eq!(next(&mut events).await, LinkEvent::Connected { version });
    for _ in 0..3 {
        next(&mut events).await;
    }
    stays_quiet(&mut events).await;
    fake.fail_reading("/system/v1/builds", None);
    let version = LinkEvent::Version(VERSION.to_owned());
    assert_eq!(next(&mut events).await, version);
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn a_client_without_a_version_still_connects() {
    let fake = FakeClient::start().await;
    fake.fail_reading("/system/v1/builds", Some(404));
    let (_api, mut events) = Link::start(LinkConfig {
        patience: Duration::from_millis(200),
        ..config(&fake)
    });
    let version = String::new();
    assert_eq!(next(&mut events).await, LinkEvent::Connected { version });
}

#[tokio::test]
async fn a_client_that_reads_nothing_never_connects() {
    let fake = FakeClient::start().await;
    for path in ["/system/v1/builds", PHASE, LOBBY, CHECK] {
        fake.fail_reading(path, Some(500));
    }
    let (_api, mut events) = Link::start(LinkConfig {
        patience: Duration::from_millis(100),
        ..config(&fake)
    });
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn a_change_missed_while_connecting_is_found() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Matchmaking")));
    fake.delay_subscription(Duration::from_millis(500));
    let (_api, mut events) = follow(&fake).await;
    fake.push(PHASE, Some(json!("ReadyCheck")));
    let phase = data(PHASE, Some(json!("ReadyCheck")));
    assert_eq!(next(&mut events).await, phase);
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn a_frozen_client_counts_as_closed_until_it_answers_again() {
    let fake = FakeClient::start().await;
    let (api, mut events) = follow(&fake).await;
    fake.freeze(true);
    let closed = timeout(Duration::from_secs(7), events.recv()).await;
    assert_eq!(closed.unwrap(), Some(LinkEvent::Closed));
    let call = api.call(ClientCall::ReadyAccept).await;
    assert!(matches!(call, Err(LcuError::Closed)));

    fake.freeze(false);
    let back = timeout(Duration::from_secs(7), events.recv()).await;
    assert_eq!(back.unwrap(), Some(connected()));
}

/// Loading champion select can keep the client from answering for a while.
#[tokio::test]
async fn a_slow_client_is_not_closed_while_its_events_still_come() {
    let fake = FakeClient::start().await;
    let (_api, mut events) = follow(&fake).await;
    fake.delay_readings(Duration::from_secs(60));
    for _ in 0..14 {
        fake.push("/lol-chat/v1/me", Some(json!({})));
        let event = timeout(Duration::from_millis(500), events.recv()).await;
        assert!(event.is_err(), "{event:?}");
    }
    fake.push(PHASE, Some(json!("ReadyCheck")));
    let ready = data(PHASE, Some(json!("ReadyCheck")));
    assert_eq!(next(&mut events).await, ready);
}

#[tokio::test]
async fn client_restart_reconnects() {
    let mut fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Matchmaking")));
    let (api, mut events) = Link::start(LinkConfig {
        poll: LinkConfig::new(vec![]).poll,
        ..config(&fake)
    });
    for _ in 0..4 {
        next(&mut events).await;
    }

    fake.restart().await;
    assert_eq!(next(&mut events).await, LinkEvent::Closed);
    assert_eq!(next(&mut events).await, connected());
    assert_eq!(next(&mut events).await, data(PHASE, None));
    assert_eq!(api.call(ClientCall::QueueStart).await.unwrap(), 204);
    assert_eq!(fake.calls().len(), 1);
}

#[tokio::test]
async fn stale_lockfile_is_closed() {
    let fake = FakeClient::start().await;
    let mut ended = Command::new("cmd").args(["/C", "exit"]).spawn().unwrap();
    ended.wait().unwrap();
    fake.set_lockfile_pid(ended.id());
    let (_api, mut events) = start(&fake);
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn a_wrong_password_never_connects() {
    let fake = FakeClient::start().await;
    fake.set_lockfile_password("wrong");
    let (_api, mut events) = start(&fake);
    stays_quiet(&mut events).await;
}

#[tokio::test]
async fn reading_returns_the_body_or_nothing() {
    let fake = FakeClient::start().await;
    fake.push(PHASE, Some(json!("Lobby")));
    let (api, _events) = follow(&fake).await;
    assert_eq!(api.get(PHASE).await.unwrap(), Some(json!("Lobby")));
    assert_eq!(api.get(CHECK).await.unwrap(), None);
    fake.fail_reading(CHECK, Some(500));
    assert!(matches!(api.get(CHECK).await, Err(LcuError::Status(500))));
}

#[tokio::test]
async fn a_player_name_is_looked_up_by_id() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let id = "00000000-0000-4000-8000-000000000001";
    let path = format!("/lol-summoner/v2/summoners/puuid/{id}");
    assert_eq!(api.player_name(id).await.unwrap(), None);
    fake.push(
        &path,
        Some(json!({ "gameName": "Kestrel", "tagLine": "0000" })),
    );
    assert_eq!(api.player_name(id).await.unwrap().unwrap(), "Kestrel");
    fake.push(&path, Some(json!({ "gameName": " " })));
    assert_eq!(api.player_name(id).await.unwrap(), None);
}

#[tokio::test]
async fn an_id_cannot_change_the_path() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let elsewhere = "/lol-login/v1/session";
    fake.push(elsewhere, Some(json!({ "gameName": "secret" })));
    let long = "a".repeat(200);
    for id in [
        "",
        "../../../../lol-login/v1/session",
        "a?b",
        "a#b",
        "a%2e",
        "é",
        &long,
    ] {
        let name = api.player_name(id).await;
        assert!(matches!(name, Err(LcuError::Id)), "{id}: {name:?}");
        let invite = id.to_owned();
        let call = api.call(ClientCall::InviteAccept { invite }).await;
        assert!(matches!(call, Err(LcuError::Id)), "{id}: {call:?}");
    }
}

#[tokio::test]
async fn a_choice_in_champion_select_names_the_action_and_the_champion() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    for (action, champion, done) in [(7, 84, true), (15, 39, false)] {
        let choose = ClientCall::Choose {
            action,
            champion,
            done,
        };
        assert_eq!(api.call(choose).await.unwrap(), 204);
    }
    let path = |action| format!("/lol-champ-select/v1/session/actions/{action}");
    let calls = fake.calls().into_iter();
    let calls: Vec<_> = calls
        .map(|(method, path)| (method.to_string(), path))
        .collect();
    assert_eq!(calls, [7, 15].map(|id| ("PATCH".to_owned(), path(id))));
    let bodies = [
        Some(json!({ "championId": 84, "completed": true })),
        Some(json!({ "championId": 39 })),
    ];
    assert_eq!(fake.bodies(), bodies);
}

#[tokio::test]
async fn spells_skins_and_swaps_have_paths_of_their_own() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let swap = |list, step| ClientCall::Swap {
        list,
        swap: 26,
        step,
    };
    let calls = [
        ClientCall::Spells {
            first: 4,
            second: 7,
        },
        ClientCall::Skin { skin: 29_056 },
        ClientCall::Bench { champion: 112 },
        swap(SwapList::PickOrder, SwapStep::Request),
        swap(SwapList::Lane, SwapStep::Accept),
        swap(SwapList::Champion, SwapStep::Decline),
        swap(SwapList::Champion, SwapStep::Cancel),
    ];
    for call in calls {
        assert_eq!(api.call(call).await.unwrap(), 204);
    }
    let sent = fake.calls().into_iter();
    let sent: Vec<_> = sent
        .map(|(method, path)| {
            let end = path.strip_prefix("/lol-champ-select/v1/session/").unwrap();
            format!("{method} {end}")
        })
        .collect();
    let expected = [
        "PATCH my-selection",
        "PATCH my-selection",
        "POST bench/swap/112",
        "POST pick-order-swaps/26/request",
        "POST position-swaps/26/accept",
        "POST champion-swaps/26/decline",
        "POST champion-swaps/26/cancel",
    ];
    assert_eq!(sent, expected);
    let bodies = [
        Some(json!({ "spell1Id": 4, "spell2Id": 7 })),
        Some(json!({ "selectedSkinId": 29_056 })),
        None,
        None,
        None,
        None,
        None,
    ];
    assert_eq!(fake.bodies(), bodies);
}

#[tokio::test]
async fn rune_pages_are_picked_made_saved_and_deleted() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let page = json!({ "name": "Twitch" });
    let calls = [
        ClientCall::RunesPick { page: 7 },
        ClientCall::RunesAdd { page: page.clone() },
        ClientCall::RunesSave {
            id: 7,
            page: page.clone(),
        },
        ClientCall::RunesDelete { page: 7 },
    ];
    for call in calls {
        assert_eq!(api.call(call).await.unwrap(), 204);
    }
    let sent = fake.calls().into_iter();
    let sent: Vec<_> = sent.map(|(how, path)| format!("{how} {path}")).collect();
    let expected = [
        "PUT /lol-perks/v1/currentpage",
        "POST /lol-perks/v1/pages",
        "PUT /lol-perks/v1/pages/7",
        "DELETE /lol-perks/v1/pages/7",
    ];
    assert_eq!(sent, expected);
    let bodies = [Some(json!(7)), Some(page.clone()), Some(page), None];
    assert_eq!(fake.bodies(), bodies);
}

#[tokio::test]
async fn recommended_runes_are_asked_for_by_champion_and_lane() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let start = "/lol-perks/v1/recommended-pages/champion/29/position";
    fake.push(&format!("{start}/BOTTOM/map/11"), Some(json!([1])));
    fake.push(&format!("{start}/NONE/map/11"), Some(json!([2])));
    fake.push(&format!("{start}/NONE/map/12"), Some(json!([3])));
    let bottom = api.recommended_runes(Map::Rift, 29, Some("BOTTOM")).await;
    assert_eq!(bottom.unwrap(), Some(json!([1])));
    let none = api.recommended_runes(Map::Rift, 29, None).await;
    assert_eq!(none.unwrap(), Some(json!([2])));
    let abyss = api.recommended_runes(Map::Abyss, 29, None).await;
    assert_eq!(abyss.unwrap(), Some(json!([3])));
}

#[tokio::test]
async fn commands_use_the_tested_paths_and_are_sent_once() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    fake.respond(ClientCall::QueueCancel, FakeResponse::status(400));

    assert_eq!(api.call(ClientCall::QueueStart).await.unwrap(), 204);
    assert_eq!(api.call(ClientCall::QueueCancel).await.unwrap(), 400);
    assert_eq!(api.call(ClientCall::ReadyAccept).await.unwrap(), 204);
    assert_eq!(api.call(ClientCall::ReadyDecline).await.unwrap(), 204);
    assert_eq!(api.call(ClientCall::LobbyReturn).await.unwrap(), 204);
    let mode = ClientCall::LobbyMode { queue: 420 };
    assert_eq!(api.call(mode).await.unwrap(), 204);
    let lanes = ClientCall::LobbyLanes {
        first: "MIDDLE",
        second: "TOP",
    };
    assert_eq!(api.call(lanes).await.unwrap(), 204);
    let player = 2_345_678_901;
    for call in [
        ClientCall::LobbyLeave,
        ClientCall::LobbyOpen { open: true },
        ClientCall::LobbyOpen { open: false },
        ClientCall::LobbyInvite { player },
        ClientCall::LobbyKick { player },
        ClientCall::LobbyPromote { player },
        ClientCall::LobbyPermit {
            player,
            allowed: true,
        },
        ClientCall::LobbyPermit {
            player,
            allowed: false,
        },
        ClientCall::InviteAccept {
            invite: "0a-1B".into(),
        },
        ClientCall::InviteDecline {
            invite: "0a-1B".into(),
        },
    ] {
        assert_eq!(api.call(call).await.unwrap(), 204);
    }

    let calls = fake.calls();
    let calls: Vec<_> = calls.iter().map(|(m, p)| (m.as_str(), &**p)).collect();
    assert_eq!(
        calls,
        [
            ("POST", "/lol-lobby/v2/lobby/matchmaking/search"),
            ("DELETE", "/lol-lobby/v2/lobby/matchmaking/search"),
            ("POST", "/lol-matchmaking/v1/ready-check/accept"),
            ("POST", "/lol-matchmaking/v1/ready-check/decline"),
            ("POST", "/lol-lobby/v2/play-again"),
            ("POST", "/lol-lobby/v2/lobby"),
            (
                "PUT",
                "/lol-lobby/v2/lobby/members/localMember/position-preferences"
            ),
            ("DELETE", "/lol-lobby/v2/lobby"),
            ("PUT", "/lol-lobby/v2/lobby/partyType"),
            ("PUT", "/lol-lobby/v2/lobby/partyType"),
            ("POST", "/lol-lobby/v2/lobby/invitations"),
            ("POST", "/lol-lobby/v2/lobby/members/2345678901/kick"),
            ("POST", "/lol-lobby/v2/lobby/members/2345678901/promote"),
            (
                "POST",
                "/lol-lobby/v2/lobby/members/2345678901/grant-invite"
            ),
            (
                "POST",
                "/lol-lobby/v2/lobby/members/2345678901/revoke-invite"
            ),
            ("POST", "/lol-lobby/v2/received-invitations/0a-1B/accept"),
            ("POST", "/lol-lobby/v2/received-invitations/0a-1B/decline"),
        ]
    );
    // Only these send anything along.
    let mut bodies = vec![None; 5];
    bodies.push(Some(json!({ "queueId": 420 })));
    bodies.push(Some(
        json!({ "firstPreference": "MIDDLE", "secondPreference": "TOP" }),
    ));
    bodies.extend([
        None,
        Some(json!("open")),
        Some(json!("closed")),
        Some(json!([{ "toSummonerId": player }])),
    ]);
    bodies.extend([None, None, None, None, None, None]);
    assert_eq!(fake.bodies(), bodies);
}

#[tokio::test]
async fn nothing_is_sent_while_league_is_closed() {
    let mut fake = FakeClient::start().await;
    let (api, mut events) = follow(&fake).await;
    fake.stop();
    assert_eq!(next(&mut events).await, LinkEvent::Closed);
    let call = api.call(ClientCall::ReadyAccept).await;
    assert!(matches!(call, Err(LcuError::Closed)));
    assert!(matches!(api.get(PHASE).await, Err(LcuError::Closed)));
}

#[tokio::test]
async fn a_redirect_is_not_followed() {
    let fake = FakeClient::start().await;
    let other = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let redirect = FakeResponse {
        status: 307,
        location: Some(other.url("/lol-lobby/v2/play-again")),
    };
    fake.respond(ClientCall::LobbyReturn, redirect);
    assert_eq!(api.call(ClientCall::LobbyReturn).await.unwrap(), 307);
}

#[tokio::test]
async fn follows_a_recorded_match() {
    let fake = FakeClient::start().await;
    let (_api, mut events) = follow(&fake).await;
    // About 150 seconds of real events in a second and a half.
    let watch = async {
        let mut phases = Vec::new();
        while phases.len() < 5 {
            if let LinkEvent::Data { path, body } = next(&mut events).await
                && path == PHASE
            {
                phases.push(body.unwrap());
            }
        }
        phases
    };
    let (phases, ()) = tokio::join!(watch, fake.replay("queue-accept", 100.0));
    assert_eq!(
        phases,
        ["Lobby", "Matchmaking", "ReadyCheck", "ChampSelect", "Lobby"]
    );
}

#[tokio::test]
async fn what_a_swiftplay_pick_needs_is_looked_up_for_this_player() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let playable = Lookup::Playable { queue: 480 };
    assert_eq!(api.look_up(playable.clone()).await.unwrap(), None);
    let me = "/lol-summoner/v1/current-summoner";
    fake.push(me, Some(json!({ "summonerId": 7 })));
    let mine = "/lol-champions/v1/inventories/7";
    let list = format!("{mine}/480/champions-minimal-per-queue");
    fake.push(&list, Some(json!([1])));
    fake.push(&format!("{mine}/champions/29/skins"), Some(json!([2])));
    let usual = "/lol-perks/v1/quick-play-selections/champion/29/position/BOTTOM";
    fake.push(usual, Some(json!("runes")));

    assert_eq!(api.look_up(playable).await.unwrap(), Some(json!([1])));
    let skins = Lookup::Skins { champion: 29 };
    assert_eq!(api.look_up(skins).await.unwrap(), Some(json!([2])));
    let runes = Lookup::UsualRunes {
        champion: 29,
        lane: "BOTTOM",
    };
    assert_eq!(api.look_up(runes).await.unwrap(), Some(json!("runes")));
}

#[tokio::test]
async fn a_player_is_found_by_their_riot_id() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let find = |name: &str, tag: &str| {
        api.look_up(Lookup::Player {
            name: name.to_owned(),
            tag: tag.to_owned(),
        })
    };
    let id = "00000000-0000-4000-8000-000000000002";
    let path = "/lol-summoner/v1/alias/lookup?gameName=Old%20Moss&tagLine=%C3%9C%26x%3D1";
    fake.push(path, Some(json!({ "puuid": id })));
    let player = json!({ "summonerId": 9 });
    fake.push(
        &format!("/lol-summoner/v2/summoners/puuid/{id}"),
        Some(player.clone()),
    );
    // Whatever somebody types stays a name and a tag.
    assert_eq!(find("Old Moss", "Ü&x=1").await.unwrap(), Some(player));

    // This is League's answer when there's nobody with that name.
    let nobody = "/lol-summoner/v1/alias/lookup?gameName=Wren&tagLine=0000";
    let empty = json!({ "alias": { "gameName": "", "tagLine": "" }, "puuid": "" });
    fake.push(nobody, Some(empty));
    assert_eq!(find("Wren", "0000").await.unwrap(), None);
}

#[tokio::test]
async fn swiftplay_picks_are_put_as_one_list() {
    let fake = FakeClient::start().await;
    let (api, _events) = follow(&fake).await;
    let picks = json!([{ "championId": 29 }, { "championId": 103 }]);
    let call = ClientCall::LobbyPicks {
        picks: picks.clone(),
    };
    assert_eq!(api.call(call).await.unwrap(), 204);
    let path = "/lol-lobby/v1/lobby/members/localMember/player-slots";
    let calls: Vec<_> = fake.calls().into_iter().collect();
    assert_eq!(calls, [("PUT".parse().unwrap(), path.to_owned())]);
    assert_eq!(fake.bodies().last(), Some(&Some(picks)));
}
