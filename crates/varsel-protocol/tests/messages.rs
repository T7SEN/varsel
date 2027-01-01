use std::collections::BTreeMap;

use serde_json::{from_value, json, to_value};
use varsel_protocol::*;

#[test]
fn a_command_round_trips_as_camel_case_json() {
    let command = PhoneMsg::Command(Command {
        id: CommandId("c1".into()),
        moment: MomentId("matchFound-0a1b2c3d".into()),
        ask: Ask::ReadyAccept,
    });
    let sent = json!({
        "type": "command", "id": "c1",
        "moment": "matchFound-0a1b2c3d", "action": "readyAccept",
    });
    assert_eq!(to_value(&command).unwrap(), sent);
    assert_eq!(from_value::<PhoneMsg>(sent).unwrap(), command);
}

/// One more than JavaScript can count to.
const PLAYER: PlayerId = PlayerId(9_007_199_254_740_993);

const fn swap(kind: SwapKind) -> Swap {
    Swap { kind, id: 4 }
}

fn runes() -> Runes {
    Runes {
        tree: 8000,
        second: 8200,
        picks: vec![8005, 9111, 9104, 8014, 8233, 8236, 5005, 5008, 5011],
    }
}

#[test]
fn what_the_player_chose_travels_with_the_command() {
    let fill = Lanes {
        first: Lane::Fill,
        second: None,
    };
    let both = Lanes {
        first: Lane::Middle,
        second: Some(Lane::Utility),
    };
    for (ask, action, sent) in [
        (Ask::LobbyMode(420), "lobbyMode", json!(420)),
        (
            Ask::LobbyLanes(both),
            "lobbyLanes",
            json!({ "first": "MIDDLE", "second": "UTILITY" }),
        ),
        (
            Ask::LobbyLanes(fill),
            "lobbyLanes",
            json!({ "first": "FILL", "second": null }),
        ),
        (Ask::LobbyOpen(true), "lobbyOpen", json!(true)),
        (Ask::ChampSelectSelect(29), "champSelectSelect", json!(29)),
        (Ask::ChampSelectBan(518), "champSelectBan", json!(518)),
        (Ask::ChampSelectLock(29), "champSelectLock", json!(29)),
        (Ask::ChampSelectTake(29), "champSelectTake", json!(29)),
        (
            Ask::ChampSelectSpells(Spells {
                first: 4,
                second: 7,
            }),
            "champSelectSpells",
            json!({ "first": 4, "second": 7 }),
        ),
        (
            Ask::ChampSelectSkin(29_056),
            "champSelectSkin",
            json!(29_056),
        ),
        (
            Ask::SwapAsk(swap(SwapKind::PickOrder)),
            "swapAsk",
            json!({ "kind": "pickOrder", "id": 4 }),
        ),
        (
            Ask::SwapAccept(swap(SwapKind::Lane)),
            "swapAccept",
            json!({ "kind": "lane", "id": 4 }),
        ),
        (
            Ask::SwapDecline(swap(SwapKind::Champion)),
            "swapDecline",
            json!({ "kind": "champion", "id": 4 }),
        ),
        (
            Ask::SwapCancel(swap(SwapKind::Lane)),
            "swapCancel",
            json!({ "kind": "lane", "id": 4 }),
        ),
        (Ask::RunesPick(7), "runesPick", json!(7)),
        (
            Ask::RunesUse(runes()),
            "runesUse",
            json!({ "tree": 8000, "second": 8200, "picks": [8005, 9111, 9104, 8014, 8233, 8236, 5005, 5008, 5011] }),
        ),
        (
            Ask::RunesSave(RuneSave {
                page: None,
                name: Some("Late game".into()),
                runes: runes(),
            }),
            "runesSave",
            json!({ "page": null, "name": "Late game", "runes": runes() }),
        ),
        (Ask::RunesDelete(7), "runesDelete", json!(7)),
        (
            Ask::InviteAccept(InviteId("i-1".into())),
            "inviteAccept",
            json!("i-1"),
        ),
        (
            Ask::InviteDecline(InviteId("i-1".into())),
            "inviteDecline",
            json!("i-1"),
        ),
        (
            Ask::LobbyInvite(PLAYER),
            "lobbyInvite",
            json!("9007199254740993"),
        ),
        (
            Ask::LobbyInviteName(RiotId {
                name: "Old Moss".into(),
                tag: "EUW".into(),
            }),
            "lobbyInviteName",
            json!({ "name": "Old Moss", "tag": "EUW" }),
        ),
        (
            Ask::LobbyPicks(vec![Some(pick()), None]),
            "lobbyPicks",
            json!([{
                "champion": 29, "lane": "BOTTOM", "spells": { "first": 7, "second": 4 },
                "runes": runes(), "skin": null,
            }, null]),
        ),
        (
            Ask::LobbyKick(PLAYER),
            "lobbyKick",
            json!("9007199254740993"),
        ),
        (
            Ask::LobbyPromote(PLAYER),
            "lobbyPromote",
            json!("9007199254740993"),
        ),
        (
            Ask::LobbyPermit(Permit {
                player: PLAYER,
                allowed: false,
            }),
            "lobbyPermit",
            json!({ "player": "9007199254740993", "allowed": false }),
        ),
    ] {
        assert_eq!(to_value(ask.action()).unwrap(), action);
        let command = PhoneMsg::Command(Command {
            id: CommandId("c1".into()),
            moment: MomentId("m1".into()),
            ask,
        });
        let sent = json!({
            "type": "command", "id": "c1", "moment": "m1", "action": action, "value": sent,
        });
        assert_eq!(to_value(&command).unwrap(), sent);
        assert_eq!(from_value::<PhoneMsg>(sent).unwrap(), command);
    }
}

#[test]
fn a_choice_varsel_does_not_know_is_an_error() {
    for (action, value) in [
        ("lobbyMode", json!("420")),
        ("lobbyMode", json!(null)),
        ("lobbyLanes", json!({ "first": "ROAMING", "second": "TOP" })),
        ("lobbyLanes", json!({ "second": "TOP" })),
        ("lobbyOpen", json!("open")),
        ("champSelectBan", json!("518")),
        ("champSelectLock", json!(null)),
        ("champSelectTake", json!("29/../30")),
        ("champSelectSpells", json!({ "first": 4 })),
        ("champSelectSpells", json!({ "first": 4, "second": "7" })),
        ("champSelectSkin", json!("29000")),
        ("swapAsk", json!(4)),
        ("swapAsk", json!({ "kind": "bench", "id": 4 })),
        ("swapAccept", json!({ "kind": "lane", "id": "4/../5" })),
        ("runesPick", json!("7/../8")),
        ("runesUse", json!({ "tree": 8000, "second": 8200 })),
        ("runesSave", json!({ "page": 7 })),
        ("runesDelete", json!(null)),
        ("lobbyKick", json!(12)),
        ("lobbyKick", json!("")),
        ("lobbyKick", json!("-1")),
        ("lobbyKick", json!("+1")),
        ("lobbyKick", json!("1/promote")),
        ("lobbyKick", json!("18446744073709551616")),
        ("lobbyPermit", json!({ "player": "12" })),
        ("inviteAccept", json!("i".repeat(65))),
        ("inviteDecline", json!(null)),
        (
            "lobbyInviteName",
            json!({ "name": "a".repeat(65), "tag": "EUW" }),
        ),
        ("lobbyInviteName", json!({ "name": "Fern" })),
        ("lobbyPicks", json!([{ "champion": "29/../30" }, null])),
        ("lobbyPicks", json!({ "champion": 29 })),
    ] {
        let command = json!({
            "type": "command", "id": "c1", "moment": "m1", "action": action, "value": value,
        });
        assert!(
            from_value::<PhoneMsg>(command.clone()).is_err(),
            "{command}"
        );
    }
    let none = json!({ "type": "command", "id": "c1", "moment": "m1", "action": "lobbyMode" });
    assert!(from_value::<PhoneMsg>(none).is_err());
}

#[test]
fn an_endless_id_is_an_error() {
    let id = |length| serde_json::to_string(&"a".repeat(length)).unwrap();
    assert!(serde_json::from_str::<CommandId>(&id(64)).is_ok());
    assert!(serde_json::from_str::<CommandId>(&id(65)).is_err());
    assert!(serde_json::from_str::<MomentId>(&id(64)).is_ok());
    assert!(serde_json::from_str::<MomentId>(&id(65)).is_err());
}

#[test]
fn an_unknown_action_is_an_error() {
    assert!(serde_json::from_str::<Action>("\"clientQuit\"").is_err());
    let command = json!({
        "type": "command", "id": "c1", "moment": "m1", "action": "/lol-login/v1/session",
    });
    assert!(from_value::<PhoneMsg>(command).is_err());
}

#[test]
fn an_unknown_message_is_an_error() {
    assert!(from_value::<PhoneMsg>(json!({ "type": "shutdown" })).is_err());
    assert!(from_value::<PhoneMsg>(json!({})).is_err());
}

#[test]
fn every_phone_message_round_trips() {
    let address = PushAddress {
        endpoint: "https://push.example/abc".into(),
        p256dh: "key".into(),
        auth: "auth".into(),
    };
    for message in [
        PhoneMsg::Hello { protocol: 1 },
        PhoneMsg::SnapshotRequest,
        PhoneMsg::Check { n: 7 },
        PhoneMsg::Alerts {
            address: Some(address),
            match_found: true,
            invites: false,
            turns: true,
        },
        PhoneMsg::Alerts {
            address: None,
            match_found: false,
            invites: false,
            turns: false,
        },
        PhoneMsg::LookAt {
            champion: Some(29),
            lane: Some(Lane::Bottom),
        },
        PhoneMsg::LookAt {
            champion: None,
            lane: None,
        },
        PhoneMsg::TestAlert,
    ] {
        let sent = serde_json::to_string(&message).unwrap();
        assert_eq!(serde_json::from_str::<PhoneMsg>(&sent).unwrap(), message);
    }
}

fn pick() -> LobbyPick {
    LobbyPick {
        champion: Some(29),
        lane: Some(Lane::Bottom),
        spells: Some(Spells {
            first: 7,
            second: 4,
        }),
        runes: Some(runes()),
        skin: None,
    }
}

fn full_state() -> RemoteState {
    RemoteState {
        phase: Phase::MatchFound,
        moment: MomentId("matchFound-0a1b2c3d".into()),
        league: LeagueView {
            version: "16.24.848.5056".into(),
            modes: vec![ModeView {
                queue: 440,
                name: "Ranked Flex".into(),
                section: ModeSection::SummonersRift,
            }],
        },
        lobby: Some(LobbyView {
            queue: Some(440),
            mode: "Ranked Flex".into(),
            lanes: Some(LanesView {
                first: Some(Lane::Middle),
                second: None,
            }),
            picks: Some(vec![pick(), LobbyPick::default()]),
            members: vec![MemberView {
                player: Some(PLAYER),
                name: "Player One".into(),
                icon: Some(29),
                lanes: vec![Lane::Middle],
                is_leader: true,
                is_me: true,
                can_invite: true,
            }],
            invites: vec![InviteView {
                player: PLAYER,
                name: "Player Two".into(),
                icon: None,
                declined: true,
            }],
            open: true,
            is_leader: true,
            blocks: vec![
                BlockView::Penalty {
                    remaining_ms: 300_000,
                },
                BlockView::NotLeader,
                BlockView::Other {
                    text: "Busy".into(),
                },
            ],
        }),
        queue: Some(QueueView {
            elapsed_ms: 5_000,
            estimate_ms: None,
        }),
        ready_check: Some(ReadyCheckView {
            remaining_ms: 9_000,
            answer: Answer::None,
        }),
        actions: BTreeMap::from([
            (Action::ReadyAccept, ActionStatus::Ready),
            (Action::LobbyReturn, ActionStatus::OffThisPatch),
        ]),
        champ_select_on_phone: true,
        early: Some(true),
        champ_select: Some(ChampSelectView {
            turn: Turn::Pick,
            remaining_ms: Some(24_000),
            total_ms: 30_000,
            chosen: Some(29),
            mine: vec![SeatView {
                name: "Player One".into(),
                lane: Some(Lane::Bottom),
                champion: Some(29),
                locked: false,
                ban: Some(518),
                doing: Some(Doing::Picking),
                is_me: true,
                spells: Some(Spells {
                    first: 4,
                    second: 7,
                }),
                swaps: vec![SwapView {
                    kind: SwapKind::Lane,
                    id: 5,
                    state: SwapState::Offered,
                }],
                // This stays on the PC as well.
                cell: 0,
            }],
            theirs: Vec::new(),
            has_bans: true,
            ally_picks_safe: true,
            late: Late::LobbyEnds,
            skin: Some(29_056),
            dealt: Some(DealtView {
                cards: vec![25, 29],
                bench: vec![77],
            }),
            has_runes: true,
            // It stays on the PC, so the phone's side of this test wouldn't get it either.
            action: None,
        }),
        champions: vec![ChampionView {
            id: 29,
            name: "Twitch".into(),
            alias: "Twitch".into(),
            lanes: vec![Lane::Bottom, Lane::Jungle],
            mastery: 12_345,
            can_pick: true,
            disabled: false,
        }],
        spells: vec![SpellView {
            id: 4,
            name: "Flash".into(),
            text: "Teleports you a short distance.".into(),
            cooldown: 300,
        }],
        skins: vec![SkinView {
            id: 29_055,
            name: "Cheddar Chief Twitch".into(),
            owned: true,
            chromas: vec![ChromaView {
                id: 29_056,
                name: "Cheddar Chief Twitch (Ruby)".into(),
                colors: vec!["#D33528".into()],
            }],
        }],
        runes: RunesView {
            previous: None,
            current: Some(7),
            pages: vec![RunePageView {
                id: 7,
                name: "Twitch".into(),
                runes: runes(),
                valid: true,
                can_edit: true,
                can_delete: false,
                recommended: true,
            }],
            has_room: true,
            recommended: vec![runes()],
            recommended_lane: Some(Lane::Bottom),
            usual: Some(runes()),
        },
        rune_book: RuneBook {
            runes: vec![RuneView {
                id: 8005,
                name: "Press the Attack".into(),
                text: "Hit a champion 3 times.".into(),
                icon: "Styles/Precision/PressTheAttack/PressTheAttack.png".into(),
            }],
            trees: vec![TreeView {
                id: 8000,
                name: "Precision".into(),
                text: "Improved attacks and sustained damage".into(),
                icon: "Styles/7201_Precision.png".into(),
                seconds: vec![8200],
                rows: vec![vec![8005]],
            }],
        },
        friends: vec![FriendView {
            player: PLAYER,
            name: "Player Two".into(),
            icon: Some(29),
            status: FriendStatus::InGame,
        }],
        received: vec![ReceivedView {
            id: InviteId("i-1".into()),
            player: PLAYER,
            name: "Player Two".into(),
            icon: None,
            queue: Some(440),
            mode: "Ranked Flex".into(),
            can_accept: true,
        }],
        removed: true,
        dodged: Some(Dodged::Friend {
            name: "Player Two".into(),
        }),
        game: Some(GameView {
            champion: Some(PlayedView {
                id: 222,
                name: "Jinx".into(),
                alias: "Jinx".into(),
            }),
            lane: Some(Lane::Bottom),
            mode: Some("Ranked Flex".into()),
            elapsed_ms: Some(872_000),
            over: false,
        }),
        watch_only: true,
    }
}

#[test]
fn every_pc_message_round_trips() {
    let state = full_state();
    let changes = [
        Change::Phase {
            phase: Phase::InQueue,
            moment: MomentId("inQueue-1".into()),
        },
        Change::League(state.league.clone()),
        Change::Lobby(state.lobby.clone()),
        Change::Lobby(None),
        Change::Queue(state.queue.clone()),
        Change::ReadyCheck(state.ready_check.clone()),
        Change::ReadyCheck(None),
        Change::Actions(state.actions.clone()),
        Change::Friends(state.friends.clone()),
        Change::Received(state.received.clone()),
        Change::Removed(state.removed),
        Change::Dodged(state.dodged.clone()),
        Change::Dodged(Some(Dodged::Stranger)),
        Change::Dodged(None),
        Change::Game(state.game.clone()),
        Change::Game(None),
        Change::WatchOnly(state.watch_only),
        Change::Picking {
            champ_select_on_phone: true,
            early: None,
        },
        Change::ChampSelect(state.champ_select.clone()),
        Change::ChampSelect(None),
        Change::Champions(state.champions.clone()),
        Change::Spells(state.spells.clone()),
        Change::Skins(state.skins.clone()),
        Change::Runes(state.runes.clone()),
        Change::RuneBook(state.rune_book.clone()),
    ];
    let outcomes = [
        Outcome::Confirmed,
        Outcome::NotConfirmed,
        Outcome::Refused {
            reason: RefuseReason::AlreadyAnswered,
        },
        Outcome::Refused {
            reason: RefuseReason::NoSuchPlayer,
        },
    ];
    let mut messages = vec![
        PcMsg::Hello {
            protocol: PROTOCOL_VERSION,
            pc_name: "Desk".into(),
        },
        PcMsg::UpdateNeeded { side: Side::Phone },
        PcMsg::Snapshot {
            seq: 1,
            state: Box::new(state),
        },
        PcMsg::CheckReply { n: 7 },
        PcMsg::AlertsGone {
            endpoint: "https://alerts.invalid/one".into(),
        },
    ];
    let parts = changes.clone().map(|change| PcMsg::Part { change });
    messages.extend(parts);
    messages.extend(changes.map(|change| PcMsg::Update { seq: 2, change }));
    messages.extend(outcomes.map(|outcome| PcMsg::Result {
        id: CommandId("c1".into()),
        outcome,
    }));
    for message in messages {
        let sent = serde_json::to_string(&message).unwrap();
        assert_eq!(serde_json::from_str::<PcMsg>(&sent).unwrap(), message);
    }
}

#[test]
fn the_snapshot_reads_naturally_in_the_web_app() {
    let sent = to_value(PcMsg::Snapshot {
        seq: 1,
        state: Box::new(full_state()),
    })
    .unwrap();
    assert_eq!(sent["type"], "snapshot");
    let state = &sent["state"];
    assert_eq!(state["phase"], "matchFound");
    assert_eq!(state["readyCheck"]["remainingMs"], 9_000);
    assert_eq!(state["actions"]["readyAccept"], "ready");
    assert_eq!(state["champSelectOnPhone"], true);
    let seat = json!({
        "name": "Player One", "lane": "BOTTOM", "champion": 29, "locked": false, "ban": 518,
        "doing": "picking", "isMe": true, "spells": { "first": 4, "second": 7 },
        "swaps": [{ "kind": "lane", "id": 5, "state": "offered" }],
    });
    let select = json!({
        "turn": "pick", "remainingMs": 24_000, "totalMs": 30_000, "chosen": 29, "mine": [seat],
        "theirs": [], "hasBans": true, "allyPicksSafe": true, "late": "lobbyEnds",
        "skin": 29_056, "dealt": { "cards": [25, 29], "bench": [77] }, "hasRunes": true,
    });
    assert_eq!(state["champSelect"], select);
    let picking = to_value(Change::Picking {
        champ_select_on_phone: false,
        early: Some(false),
    });
    let expected = json!({
        "type": "picking", "value": { "champSelectOnPhone": false, "early": false },
    });
    assert_eq!(picking.unwrap(), expected);
    let friend = json!({
        "player": "9007199254740993", "name": "Player Two", "icon": 29, "status": "inGame",
    });
    assert_eq!(state["friends"], json!([friend]));
    assert_eq!(
        state["lobby"]["blocks"][0],
        json!({ "type": "penalty", "remainingMs": 300_000 })
    );
    let refused = to_value(Outcome::Refused {
        reason: RefuseReason::MomentPassed,
    });
    let expected = json!({ "type": "refused", "reason": "momentPassed" });
    assert_eq!(refused.unwrap(), expected);
}
