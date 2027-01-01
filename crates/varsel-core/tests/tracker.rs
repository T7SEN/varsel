#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::collections::HashSet;

use common::{
    FRIEND, FRIEND_ID, Game, ME, MY_ID, RECORDINGS, check, friend, lobby, lobby_with_friend,
    lobby_with_invites, queue, queues, received, recording, replayed, search, without_times,
};
use proptest::prelude::*;
use serde_json::{Value, json};
use varsel_core::{FRIENDS, LOBBY, PHASE, QUEUES, READY_CHECK, RECEIVED, SEARCH, WATCH};
use varsel_lcu::LinkEvent;
use varsel_protocol::{
    Action, ActionStatus, Answer, BlockView, Change, FriendStatus, Lane, LanesView, ModeSection,
    Phase,
};

/// The ones about queues and matches.
const ACTIONS: [Action; 5] = [
    Action::QueueStart,
    Action::QueueCancel,
    Action::ReadyAccept,
    Action::ReadyDecline,
    Action::LobbyReturn,
];

fn ready(game: &Game) -> Vec<Action> {
    let actions = game.state().actions;
    assert_eq!(actions.len(), Action::ALL.len());
    let ready = ACTIONS.into_iter();
    ready
        .filter(|action| actions[action] == ActionStatus::Ready)
        .collect()
}

fn can(game: &Game, action: Action) -> bool {
    game.state().actions[&action] == ActionStatus::Ready
}

fn mode(game: &Game) -> String {
    game.state().lobby.unwrap().mode
}

fn blocks(game: &Game) -> Vec<BlockView> {
    game.state().lobby.unwrap().blocks
}

// Phases and moments

#[test]
fn replays_queue_accept() {
    let game = replayed("queue-accept");
    // The recorded player let the pick timer run out, so League closed the champion select.
    let phases = [
        Phase::Lobby,
        Phase::InQueue,
        Phase::MatchFound,
        Phase::ChampSelect,
        Phase::Lobby,
    ];
    assert_eq!(game.phases(), phases);
}

#[test]
fn replays_a_full_game_with_two_lost_matches() {
    let game = replayed("full-game");
    use Phase::*;
    let phases = [
        Lobby,
        // Started and canceled twice.
        InQueue,
        Lobby,
        InQueue,
        Lobby,
        InQueue,
        MatchFound,
        // Someone dodged, then someone didn't accept.
        ChampSelect,
        InQueue,
        MatchFound,
        InQueue,
        MatchFound,
        ChampSelect,
        InGame,
        // The honor screen came between waiting for the results and the results.
        AfterGame,
        Honor,
        AfterGame,
        Lobby,
    ];
    assert_eq!(game.phases(), phases);
    let moments: HashSet<_> = game.moments().into_iter().map(|(_, m)| m.0).collect();
    assert_eq!(
        moments.len(),
        game.moments().len(),
        "every phase has its own moment"
    );
}

#[test]
fn a_moment_is_named_after_its_phase() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    let moment = game.state().moment.0;
    let (phase, random) = moment.split_once('-').unwrap();
    assert_eq!(phase, "matchFound");
    assert_eq!(random.len(), 8);
    let hex = |c: char| c.is_ascii_digit() || ('a'..='f').contains(&c);
    assert!(random.chars().all(hex), "{moment}");
}

#[test]
fn second_match_gets_a_new_moment() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "Accepted", 5));
    let first = game.state().moment;
    game.phase("Matchmaking");
    game.hear(READY_CHECK, check("StrangerNotReady", "Accepted", 12));
    game.phase("ReadyCheck");
    let second = game.state().moment;
    assert_ne!(first, second);
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    assert_eq!(game.state().moment, second, "one match is one moment");
    assert_eq!(game.state().ready_check.unwrap().answer, Answer::None);
}

#[test]
fn second_match_is_noticed_even_if_the_phase_in_between_was_missed() {
    for gap in [Some(check("StrangerNotReady", "Accepted", 12)), None] {
        let mut game = Game::in_phase("ReadyCheck");
        game.hear(READY_CHECK, check("InProgress", "Accepted", 12));
        let first = game.state().moment;
        if let Some(gap) = gap {
            game.hear(READY_CHECK, gap);
            assert_eq!(game.state().moment, first);
        }
        let changes = game.hear(READY_CHECK, check("InProgress", "None", 0));
        assert_ne!(game.state().moment, first);
        assert!(matches!(changes[0], Change::Phase { .. }), "{changes:?}");
        assert_eq!(game.state().ready_check.unwrap().remaining_ms, 12_000);
    }
}

#[test]
fn a_match_whose_end_was_missed_does_not_come_back() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "Accepted", 5));
    game.phase("Matchmaking");
    game.phase("ReadyCheck");
    assert_eq!(game.state().ready_check, None);
    let moment = game.state().moment;
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    assert_eq!(game.state().moment, moment, "one match is one moment");
}

#[test]
fn answering_keeps_the_moment() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    let moment = game.state().moment;
    game.wait(1_000);
    game.hear(READY_CHECK, check("InProgress", "Accepted", 1));
    game.hear(READY_CHECK, check("EveryoneReady", "Accepted", 1));
    game.hear(READY_CHECK, None);
    assert_eq!(game.state().moment, moment);
}

#[test]
fn custom_games_never_show_a_match_to_accept() {
    for name in ["custom-no-lock", "custom-select", "custom-skin"] {
        let phases = replayed(name).phases();
        let expected = [Phase::Lobby, Phase::ChampSelect, Phase::NoLobby];
        assert_eq!(phases, expected, "{name}");
    }
}

#[test]
fn unrecognized_phase_is_unsupported() {
    for phase in [
        json!("CheckedIntoTournament"),
        json!("New in 2027"),
        json!(7),
    ] {
        let mut game = Game::in_phase("Lobby");
        game.hear(LOBBY, lobby(400));
        game.hear(PHASE, phase);
        assert_eq!(game.state().phase, Phase::Unsupported);
        assert_eq!(ready(&game), []);
    }
}

#[test]
fn a_phase_that_cannot_be_read_is_unsupported_not_closed() {
    let mut game = Game::closed();
    game.apply(&LinkEvent::Connected {
        version: String::new(),
    });
    assert_eq!(game.phases(), [], "nothing is known yet");
    game.hear(LOBBY, lobby(400));
    assert_eq!(game.state().phase, Phase::Unsupported);
    assert_eq!(ready(&game), []);
}

#[test]
fn the_phase_is_watched_first() {
    // Otherwise every connection would start with a moment of "unsupported".
    assert_eq!(WATCH[0], PHASE);
}

#[test]
fn closing_league_clears_everything() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(QUEUES, queues(&[(400, "Normal")]));
    game.hear(LOBBY, lobby(400));
    game.hear(SEARCH, search(3));
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    let state = game.state();
    assert!(state.lobby.is_some() && state.queue.is_some() && state.ready_check.is_some());

    game.close();
    let state = game.state();
    assert_eq!(state.phase, Phase::LeagueClosed);
    assert_eq!(
        (state.lobby, state.queue, state.ready_check),
        (None, None, None)
    );
    assert_eq!(ready(&game), []);

    // Nothing from before comes back with the next client.
    game.apply(&LinkEvent::Connected {
        version: String::new(),
    });
    game.phase("ReadyCheck");
    let state = game.state();
    assert_eq!(
        (state.lobby, state.queue, state.ready_check),
        (None, None, None)
    );
}

// Times

#[test]
fn remaining_time_counts_down() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    assert_eq!(game.state().ready_check.unwrap().remaining_ms, 12_000);
    game.wait(4_000);
    assert_eq!(game.state().ready_check.unwrap().remaining_ms, 8_000);
    game.wait(9_000);
    assert_eq!(game.state().ready_check.unwrap().remaining_ms, 0);
}

#[test]
fn a_match_already_running_shows_the_time_that_is_left() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 7));
    assert_eq!(game.state().ready_check.unwrap().remaining_ms, 5_000);
}

#[test]
fn the_countdown_follows_league_when_they_disagree() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    game.wait(1_000);
    let changes = game.hear(READY_CHECK, check("InProgress", "None", 5));
    assert!(matches!(changes[..], [Change::ReadyCheck(Some(_))]));
    assert_eq!(game.state().ready_check.unwrap().remaining_ms, 7_000);
}

#[test]
fn running_times_stay_close_to_league_in_every_recording() {
    for name in RECORDINGS {
        let mut game = Game::closed();
        game.replay(&recording(name), |game, (at, path, body)| {
            let (state, Some(body)) = (game.state(), body) else {
                return;
            };
            if path == READY_CHECK
                && let Some(check) = state.ready_check
                && body["state"] == "InProgress"
            {
                let said = body["timer"].as_u64().unwrap() * 1_000;
                let shown = 12_000 - check.remaining_ms;
                assert!(
                    shown + 500 >= said.min(12_000),
                    "{name} at {at}: {shown}, {said}"
                );
                assert!(shown <= said + 1_500, "{name} at {at}: {shown}, {said}");
            }
            if path == SEARCH
                && let Some(queue) = state.queue
                && body["searchState"] == "Searching"
                && state.phase == Phase::InQueue
                // After a match falls through, League repeats the old number for a second.
                && !(588_000..589_139).contains(at)
            {
                let said = body["timeInQueue"].as_u64().unwrap() * 1_000;
                let shown = queue.elapsed_ms;
                assert!(
                    shown.abs_diff(said) <= 1_500,
                    "{name} at {at}: {shown}, {said}"
                );
            }
        });
    }
}

#[test]
fn time_in_queue_does_not_jump_back_after_a_lost_match() {
    let mut game = Game::closed();
    let mut last = 0;
    game.replay(&recording("full-game"), |game, (at, ..)| {
        // From the dodge until the second champion select.
        if (574_800..592_600).contains(at) {
            let elapsed = game.state().queue.unwrap().elapsed_ms;
            assert!(elapsed >= last, "{elapsed} after {last} at {at}");
            last = elapsed;
        }
    });
    assert!((86_000..91_000).contains(&last), "{last}");
}

#[test]
fn ticking_alone_sends_nothing() {
    let mut game = Game::in_phase("Matchmaking");
    game.hear(SEARCH, search(0));
    for second in 1..60 {
        game.wait(1_000);
        assert_eq!(game.hear(SEARCH, search(second)), []);
    }
    game.phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    for second in 1..12 {
        game.wait(1_000);
        let same = check("InProgress", "None", second);
        assert_eq!(game.hear(READY_CHECK, same), []);
    }
}

/// League's clock went on during champion select, so its next second can come after half of one.
#[test]
fn time_in_queue_follows_league_when_a_second_comes_early() {
    let mut game = Game::in_phase("Matchmaking");
    game.hear(SEARCH, search(15));
    game.wait(500);
    game.hear(SEARCH, search(16));
    assert_eq!(game.state().queue.unwrap().elapsed_ms, 16_000);
    assert_eq!(game.phone.queue, game.state().queue);
    // A late one says nothing about the time.
    game.wait(1_700);
    assert_eq!(game.hear(SEARCH, search(17)), []);
    assert_eq!(game.state().queue.unwrap().elapsed_ms, 17_700);
}

/// The way they came on 2026-12-31.
#[test]
fn seconds_that_are_a_little_off_send_nothing() {
    let mut game = Game::in_phase("Matchmaking");
    game.hear(SEARCH, search(0));
    let gaps = [1_016, 991, 1_009, 999, 992, 1_020, 993, 989, 1_019, 992];
    for (second, gap) in (1..).zip(gaps.into_iter().cycle().take(300)) {
        game.wait(gap);
        assert_eq!(game.hear(SEARCH, search(second)), [], "{second}");
    }
}

#[test]
fn a_full_game_takes_few_updates() {
    // Each one goes through the relay, which has a daily limit. In this recording the leader also
    // kicked and invited a friend and opened and closed the lobby, a few times each.
    let game = replayed("full-game");
    let events = recording("full-game").len();
    println!("{} updates for {events} events", game.changes.len());
    assert!(game.changes.len() <= 91, "{}", game.changes.len());
}

#[test]
fn an_estimate_is_shown_only_when_league_has_one() {
    let mut game = Game::in_phase("Matchmaking");
    game.hear(SEARCH, search(3));
    let queue = game.state().queue.unwrap();
    assert_eq!((queue.elapsed_ms, queue.estimate_ms), (3_000, Some(98_845)));
    for none in [
        json!(0),
        json!(-1),
        json!(null),
        json!("soon"),
        json!(1e300),
    ] {
        game.hear(
            SEARCH,
            json!({ "timeInQueue": 3, "estimatedQueueTime": none }),
        );
        assert_eq!(game.state().queue.unwrap().estimate_ms, None, "{none}");
    }
}

// Lobby

#[test]
fn shows_the_lobby() {
    let mut game = Game::in_phase("Lobby");
    game.hear(QUEUES, queues(&[(400, "Normal"), (420, "Ranked Solo/Duo")]));
    game.hear(LOBBY, lobby_with_friend(420));
    let lobby = game.state().lobby.unwrap();
    assert_eq!(lobby.mode, "Ranked Solo/Duo");
    assert_eq!(lobby.queue, Some(420));
    let lanes = LanesView {
        first: Some(Lane::Middle),
        second: Some(Lane::Top),
    };
    assert_eq!(lobby.lanes, Some(lanes));
    assert!(lobby.is_leader);
    assert_eq!(lobby.blocks, []);
    let members = lobby.members.iter().map(|m| (m.is_me, m.is_leader));
    assert_eq!(members.collect::<Vec<_>>(), [(true, true), (false, false)]);
    let [me, friend] = &lobby.members[..] else {
        panic!("{:?}", lobby.members);
    };
    assert_eq!(me.icon, Some(29));
    assert_eq!(me.lanes, [Lane::Middle, Lane::Top]);
    assert_eq!((friend.icon, &friend.lanes[..]), (None, &[][..]));
    assert_eq!(ready(&game), [Action::QueueStart]);

    game.hear(LOBBY, None);
    assert_eq!(game.state().lobby, None);
    assert_eq!(ready(&game), []);
}

#[test]
fn lanes_nobody_picked_are_missing() {
    for none in [
        json!("UNSELECTED"),
        json!(""),
        json!("ROAMING"),
        json!(null),
    ] {
        let mut game = Game::in_phase("Lobby");
        let mut body = lobby(400);
        body["localMember"]["secondPositionPreference"] = none.clone();
        body["members"][0]["secondPositionPreference"] = none.clone();
        game.hear(LOBBY, body);
        let lobby = game.state().lobby.unwrap();
        let lanes = LanesView {
            first: Some(Lane::Middle),
            second: None,
        };
        assert_eq!(lobby.lanes, Some(lanes), "{none}");
        assert_eq!(lobby.members[0].lanes, [Lane::Middle], "{none}");
    }
}

#[test]
fn the_lobby_shows_lanes_only_in_a_mode_that_has_them() {
    for selector in [json!(false), json!(null)] {
        let mut game = Game::in_phase("Lobby");
        // League can still know the lanes from the mode before.
        let mut body = lobby(450);
        body["gameConfig"]["showPositionSelector"] = selector;
        game.hear(LOBBY, body);
        let lobby = game.state().lobby.unwrap();
        assert_eq!(lobby.lanes, None);
        assert_eq!(lobby.members[0].lanes, []);
        assert!(!can(&game, Action::LobbyLanes));
    }
}

#[test]
fn a_profile_picture_needs_a_real_number() {
    for none in [json!(-1), json!("29"), json!(null)] {
        let mut game = Game::in_phase("Lobby");
        let mut body = lobby(400);
        body["members"][0]["summonerIconId"] = none;
        game.hear(LOBBY, body);
        assert_eq!(game.state().lobby.unwrap().members[0].icon, None);
    }
}

// Modes

/// The IDs of the modes the phone can choose from.
fn modes(game: &Game) -> Vec<i64> {
    let modes = game.state().league.modes;
    modes.iter().map(|mode| mode.queue).collect()
}

#[test]
fn only_modes_against_players_are_listed_in_leagues_order() {
    let mut game = Game::in_phase("None");
    let mut list = vec![
        queue(440, "Ranked Flex", "kSummonersRift", 10),
        queue(420, "Ranked Solo/Duo", "kSummonersRift", 20),
        queue(2400, "ARAM: Mayhem", "kARAM", 40),
        queue(450, "ARAM", "kARAM", 40),
        queue(1750, "Arena 3x6", "kAlternativeLeagueGameModes", 0),
        queue(1090, "Teamfight Tactics (Normal)", "kTeamfightTactics", 60),
        queue(700, "Clash", "kSummonersRift", 0),
        queue(870, "Intro", "kSummonersRift", 70),
        queue(3100, "SR Blind Pick Custom", "kSummonersRift", 0),
        queue(430, "Normal", "kSummonersRift", 40),
        queue(490, "Quickplay", "kSummonersRift", 40),
        queue(4700, " ", "kSummonersRift", 0),
    ];
    // It has its own launcher, but League still lists it.
    list[5]["gameMode"] = json!("TFT");
    list[6]["isVisible"] = json!(false);
    list[7]["gameSelectCategory"] = json!("kVersusAI");
    list[8]["isCustom"] = json!(true);
    list[9]["queueAvailability"] = json!("PlatformDisabled");
    list[10]["isEnabled"] = json!(false);
    game.hear(QUEUES, json!(list));
    let modes = game.state().league.modes;
    let listed: Vec<_> = modes
        .iter()
        .map(|m| (m.queue, &*m.name, m.section))
        .collect();
    assert_eq!(
        listed,
        [
            (450, "ARAM", ModeSection::Aram),
            (2400, "ARAM: Mayhem", ModeSection::Aram),
            (420, "Ranked Solo/Duo", ModeSection::SummonersRift),
            (440, "Ranked Flex", ModeSection::SummonersRift),
            (1750, "Arena", ModeSection::Other),
        ]
    );
}

#[test]
fn the_real_list_gives_the_modes_the_client_shows() {
    let game = replayed("queue-accept");
    assert_eq!(modes(&game), [450, 480, 2400, 4310, 400, 420, 440, 1750]);
}

#[test]
fn the_phone_learns_the_version_and_the_modes_once() {
    let mut game = Game::closed();
    let version = "16.24.848.5056".to_owned();
    game.apply(&LinkEvent::Connected { version });
    assert_eq!(game.phone.league.version, "16.24.848.5056");
    game.phase("None");
    let list = json!([queue(450, "ARAM", "kARAM", 40)]);
    let changes = game.hear(QUEUES, list.clone());
    assert!(changes.iter().any(|c| matches!(c, Change::League(_))));
    assert_eq!(game.hear(QUEUES, list), []);
    game.close();
    assert_eq!(game.phone.league, Default::default());
}

#[test]
fn the_mode_can_change_without_a_lobby_or_alone_as_leader() {
    let list = json!([queue(450, "ARAM", "kARAM", 40)]);
    let mut game = Game::in_phase("None");
    assert!(!can(&game, Action::LobbyMode), "nothing to choose from");
    game.hear(QUEUES, list);
    assert!(can(&game, Action::LobbyMode));

    game.phase("Lobby");
    assert!(!can(&game, Action::LobbyMode), "the lobby isn't known yet");
    game.hear(LOBBY, lobby(400));
    assert!(can(&game, Action::LobbyMode));
    // It might break up the group, which nobody has tried.
    game.hear(LOBBY, lobby_with_friend(400));
    assert!(!can(&game, Action::LobbyMode));
    type Break = fn(&mut Value);
    let cases: [Break; 3] = [
        |body| body["gameConfig"]["isCustom"] = json!(true),
        |body| body["localMember"]["allowedChangeActivity"] = json!(false),
        |body| body["localMember"]["isLeader"] = json!(false),
    ];
    for change in cases {
        let mut body = lobby(400);
        change(&mut body);
        game.wait(1_000);
        game.hear(LOBBY, body);
        assert!(!can(&game, Action::LobbyMode));
    }
    game.wait(1_000);
    game.hear(LOBBY, lobby(400));
    for phase in ["Matchmaking", "ReadyCheck", "ChampSelect", "InProgress"] {
        game.phase(phase);
        assert!(!can(&game, Action::LobbyMode), "{phase}");
    }
}

/// On the way back from the honor screen, League said there was no lobby for 10 seconds before the
/// group's lobby came back.
#[test]
fn a_mode_cannot_take_the_player_out_of_a_group_that_is_coming_back() {
    for over in ["ChampSelect", "InProgress", "PreEndOfGame", "EndOfGame"] {
        let mut game = Game::in_phase(over);
        game.hear(QUEUES, json!([queue(450, "ARAM", "kARAM", 40)]));
        game.phase("None");
        assert!(!can(&game, Action::LobbyMode), "{over}");
        game.wait(10_000);
        assert!(!can(&game, Action::LobbyMode), "{over}");
        // Without a lobby by then, there's none to come back.
        let changes = game.wait(20_000);
        assert!(can(&game, Action::LobbyMode), "{over}");
        assert!(changes.iter().any(|c| matches!(c, Change::Actions(_))));
    }
}

#[test]
fn a_mode_can_be_chosen_right_after_leaving_a_lobby() {
    let mut game = Game::in_phase("Lobby");
    game.hear(QUEUES, json!([queue(450, "ARAM", "kARAM", 40)]));
    game.hear(LOBBY, lobby_with_friend(400));
    // League says that the phase is over a moment before the lobby is gone.
    game.phase("None");
    assert!(!can(&game, Action::LobbyMode));
    game.hear(LOBBY, None);
    assert!(can(&game, Action::LobbyMode));
}

/// Find match must not start a mode other than the one on the phone's screen.
#[test]
fn another_mode_in_the_same_lobby_is_a_new_moment() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    let first = game.phone.moment.clone();
    game.wait(1_000);
    game.hear(LOBBY, lobby_with_friend(400));
    assert_eq!(game.phone.moment, first);
    game.wait(1_000);
    game.hear(LOBBY, lobby(420));
    assert_ne!(game.phone.moment, first);
    assert_eq!(game.phone.phase, Phase::Lobby);
}

// The group

use Action::{LobbyInvite, LobbyKick, LobbyLeave, LobbyOpen, LobbyPermit, LobbyPromote};
const GROUP: [Action; 6] = [
    LobbyLeave,
    LobbyOpen,
    LobbyInvite,
    LobbyKick,
    LobbyPromote,
    LobbyPermit,
];

/// What can be done with the group now.
fn group_actions(game: &Game) -> Vec<Action> {
    let actions = GROUP.into_iter();
    actions.filter(|action| can(game, *action)).collect()
}

#[test]
fn a_leader_can_do_everything_with_the_group_and_others_little() {
    let mut game = Game::in_phase("Lobby");
    assert_eq!(group_actions(&game), [], "the lobby isn't known yet");
    game.hear(LOBBY, lobby(400));
    assert_eq!(group_actions(&game), [LobbyLeave, LobbyOpen, LobbyInvite]);
    game.hear(LOBBY, lobby_with_friend(400));
    assert_eq!(group_actions(&game), GROUP);

    let mut member = lobby_with_friend(400);
    member["localMember"]["isLeader"] = json!(false);
    member["localMember"]["allowedKickOthers"] = json!(false);
    member["localMember"]["allowedToggleInvite"] = json!(false);
    game.hear(LOBBY, member.clone());
    assert_eq!(group_actions(&game), [LobbyLeave, LobbyInvite]);
    member["localMember"]["allowedInviteOthers"] = json!(false);
    game.hear(LOBBY, member);
    assert_eq!(group_actions(&game), [LobbyLeave]);
}

#[test]
fn a_custom_game_can_only_be_left() {
    let mut game = Game::in_phase("Lobby");
    let mut custom = lobby_with_friend(3110);
    custom["gameConfig"]["isCustom"] = json!(true);
    game.hear(LOBBY, custom);
    assert_eq!(group_actions(&game), [LobbyLeave]);
    // It counts as a lobby while the game is already starting.
    game.phase("Matchmaking");
    assert_eq!(game.state().phase, Phase::Lobby);
    assert_eq!(group_actions(&game), []);
}

#[test]
fn a_teamfight_tactics_lobby_is_not_supported() {
    let mut game = Game::in_phase("Lobby");
    let mut other = lobby(1100);
    other["gameConfig"]["gameMode"] = json!("TFT");
    game.hear(LOBBY, other);
    for phase in ["Lobby", "Matchmaking", "ReadyCheck"] {
        game.phase(phase);
        assert_eq!(game.state().phase, Phase::Unsupported, "{phase}");
        assert!(!can(&game, Action::QueueStart) && !can(&game, Action::LobbyLeave));
    }
    game.phase("Lobby");
    let mut bots = lobby(890);
    bots["gameConfig"]["gameMode"] = json!("CLASSIC");
    game.hear(LOBBY, bots);
    assert_eq!(game.state().phase, Phase::Lobby);
}

#[test]
fn the_group_stays_as_it_is_outside_the_lobby() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    for phase in [
        "Matchmaking",
        "ReadyCheck",
        "ChampSelect",
        "InProgress",
        "None",
    ] {
        game.phase(phase);
        assert_eq!(group_actions(&game), [], "{phase}");
    }
}

#[test]
fn a_full_lobby_takes_no_invites() {
    let mut game = Game::in_phase("Lobby");
    let mut duo = queue(420, "Ranked Solo/Duo", "kSummonersRift", 40);
    duo["maximumParticipantListSize"] = json!(2);
    game.hear(QUEUES, json!([duo]));
    game.hear(LOBBY, lobby_with_invites(420, &[(3, "Pending")]));
    assert!(can(&game, LobbyInvite), "nobody has joined yet");
    game.hear(LOBBY, lobby_with_friend(420));
    assert!(!can(&game, LobbyInvite));
    // Without a size, League decides.
    game.hear(QUEUES, json!([]));
    assert!(can(&game, LobbyInvite));
}

#[test]
fn the_phone_learns_who_is_who_and_whether_the_lobby_is_open() {
    let mut game = Game::in_phase("Lobby");
    let mut body = lobby_with_friend(400);
    body["members"][1]["allowedInviteOthers"] = json!(false);
    game.hear(LOBBY, body.clone());
    let view = game.state().lobby.unwrap();
    let members: Vec<_> = view
        .members
        .iter()
        .map(|m| (m.player, m.can_invite))
        .collect();
    assert_eq!(members, [(Some(MY_ID), true), (Some(FRIEND_ID), false)]);
    assert!(!view.open);
    body["partyType"] = json!("open");
    // A bot or a hidden player has no ID to do anything with.
    body["members"][1]["summonerId"] = json!(0);
    game.hear(LOBBY, body);
    let view = game.state().lobby.unwrap();
    assert!(view.open);
    assert_eq!(view.members[1].player, None);
}

#[test]
fn invites_that_wait_or_were_declined_are_listed() {
    let mut game = Game::in_phase("Lobby");
    let states = [
        (2, "Pending"),
        (3, "Accepted"),
        (4, "Declined"),
        (5, "Kicked"),
        (6, "Error"),
        (0, "Pending"),
        (MY_ID.0, "Pending"),
    ];
    game.hear(LOBBY, lobby_with_invites(400, &states));
    let invites = game.state().lobby.unwrap().invites;
    let listed: Vec<_> = invites.iter().map(|i| (i.player.0, i.declined)).collect();
    assert_eq!(listed, [(2, false), (4, true)]);
}

#[test]
fn an_invited_player_gets_a_name_and_a_picture() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_invites(400, &[(2, "Pending")]));
    assert_eq!(game.tracker.lookups(), [ME, FRIEND]);
    let invite = |game: &Game| game.state().lobby.unwrap().invites[0].clone();
    assert_eq!(
        (invite(&game).name, invite(&game).icon),
        (String::new(), None)
    );
    game.hear(FRIENDS, json!([friend(2, "Kestrel", "chat", "outOfGame")]));
    assert_eq!(
        (&*invite(&game).name, invite(&game).icon),
        ("Kestrel", Some(29))
    );
    // Someone from outside the friends list.
    game.hear(FRIENDS, json!([]));
    let changes = game.tracker.named(FRIEND, Some("Old Moss".into()));
    game.note(changes);
    assert_eq!(
        (&*invite(&game).name, invite(&game).icon),
        ("Old Moss", None)
    );
}

// Invites from others

/// Who the invites on screen are from, and to what.
fn received_from(game: &Game) -> Vec<(String, String)> {
    let received = game.state().received.into_iter();
    received.map(|invite| (invite.name, invite.mode)).collect()
}

#[test]
fn invites_from_others_are_shown_in_a_lobby_and_without_one() {
    use Action::{InviteAccept, InviteDecline};
    let mut game = Game::in_phase("None");
    game.hear(QUEUES, queues(&[(440, "Ranked Flex")]));
    assert!(!can(&game, InviteAccept) && !can(&game, InviteDecline));
    assert!(!game.tracker.wants_friends());
    let changes = game.hear(RECEIVED, json!([received("i-1", 2, 440)]));
    assert!(
        matches!(changes[..], [Change::Actions(_), Change::Received(_)]),
        "{changes:?}"
    );
    assert!(can(&game, InviteAccept) && can(&game, InviteDecline));
    let invite = game.state().received[0].clone();
    assert_eq!((&*invite.id.0, invite.player), ("i-1", FRIEND_ID));
    assert_eq!((invite.queue, invite.can_accept), (Some(440), true));

    // The name comes from a lookup, or from the friends list, which has the picture too.
    assert_eq!(game.tracker.lookups(), [FRIEND]);
    assert_eq!(game.tracker.lookups(), [""; 0]);
    assert!(game.tracker.wants_friends());
    game.hear(FRIENDS, json!([friend(2, "Kestrel", "chat", "")]));
    assert_eq!(game.state().received[0].icon, Some(29));
    assert_eq!(game.state().friends, [], "nobody can be invited yet");
    assert_eq!(
        received_from(&game),
        [("Kestrel".into(), "Ranked Flex".into())]
    );

    for phase in ["Matchmaking", "ReadyCheck", "ChampSelect", "InProgress"] {
        game.phase(phase);
        assert_eq!(received_from(&game), [], "{phase}");
        assert!(!can(&game, InviteAccept) && !can(&game, InviteDecline));
        game.phase("Lobby");
        assert_eq!(received_from(&game).len(), 1);
    }
    game.hear(RECEIVED, json!([]));
    assert_eq!(received_from(&game), []);
    game.hear(RECEIVED, json!([received("i-2", 2, 440)]));
    game.close();
    assert_eq!(game.state().received, []);
}

#[test]
fn only_invites_that_can_be_answered_are_shown() {
    let mut game = Game::in_phase("None");
    let with = |key: &str, value: Value| {
        let mut invite = received("i-1", 3, 440);
        invite[key] = value;
        invite
    };
    for invite in [
        with("state", json!("Declined")),
        with("state", json!("Accepted")),
        with("fromSummonerId", json!(0)),
        with("isSelfInvite", json!(true)),
        with("invitationId", json!("")),
        with("invitationId", json!("../../lobby")),
        with("invitationId", json!("i".repeat(65))),
        with("gameConfig", json!({ "gameMode": "TFT", "queueId": 1100 })),
    ] {
        game.hear(RECEIVED, json!([invite]));
        assert_eq!(game.state().received, [], "{invite}");
    }
    // Shown, but it can only be turned down.
    game.hear(RECEIVED, json!([with("canAcceptInvitation", json!(false))]));
    assert!(!game.state().received[0].can_accept);
    assert!(!can(&game, Action::InviteAccept));
    assert!(can(&game, Action::InviteDecline));
    let many = (1..=30).map(|id| received(&format!("i-{id}"), id + 2, 440));
    game.hear(RECEIVED, json!(many.collect::<Vec<_>>()));
    assert_eq!(game.state().received.len(), 10);
}

#[test]
fn someone_elses_lobby_in_the_same_mode_is_another_moment() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, party("a"));
    let first = game.state().moment;
    game.wait(5_000);
    let mut open = party("a");
    open["partyType"] = json!("open");
    game.hear(LOBBY, open);
    assert_eq!(game.state().moment, first);
    game.wait(5_000);
    let changes = game.hear(LOBBY, party("b"));
    assert!(
        matches!(changes[..], [Change::Phase { .. }, Change::Lobby(_)]),
        "{changes:?}"
    );
    assert_ne!(game.state().moment, first);
}

/// A lobby with this party ID, in the same mode as every other one from here.
fn party(id: &str) -> Value {
    let mut lobby = lobby(400);
    lobby["partyId"] = json!(id);
    lobby
}

#[test]
fn another_lobby_is_another_moment_even_if_the_old_one_was_gone_for_a_moment() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, party("a"));
    let first = game.state().moment;
    game.wait(5_000);
    game.hear(LOBBY, None);
    game.hear(LOBBY, party("a"));
    assert_eq!(game.state().moment, first);
    game.wait(5_000);
    game.hear(LOBBY, None);
    game.hear(LOBBY, party("b"));
    assert_ne!(game.state().moment, first);
}

#[test]
fn a_lobby_after_no_lobby_starts_only_one_moment() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, party("a"));
    game.wait(5_000);
    game.phase("None");
    game.hear(LOBBY, None);
    game.phase("Lobby");
    let second = game.state().moment;
    game.hear(LOBBY, party("b"));
    assert_eq!(game.state().moment, second);
}

#[test]
fn someone_elses_lobby_shows_up_before_it_has_lanes() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, party("a"));
    let first = game.state().moment;
    game.wait(5_000);
    let mut theirs = party("b");
    theirs["localMember"]["firstPositionPreference"] = json!("UNSELECTED");
    theirs["localMember"]["secondPositionPreference"] = json!("UNSELECTED");
    theirs["localMember"]["isLeader"] = json!(false);
    game.hear(LOBBY, theirs);
    assert_ne!(game.state().moment, first);
    assert!(!game.state().lobby.unwrap().is_leader);
}

#[test]
fn someone_from_the_last_lobby_can_decline_an_invite_to_the_next() {
    let mut game = Game::in_phase("Lobby");
    let mut old = lobby_with_friend(400);
    old["partyId"] = json!("a");
    game.hear(LOBBY, old);
    game.wait(5_000);
    let mut next = lobby_with_invites(400, &[(2, "Declined")]);
    next["partyId"] = json!("b");
    game.hear(LOBBY, next);
    game.wait(5_000);
    let invites = game.state().lobby.unwrap().invites;
    assert!(matches!(invites[..], [ref invite] if invite.declined));
}

// Friends

fn friends(game: &Game) -> Vec<(String, FriendStatus)> {
    let friends = game.state().friends.into_iter();
    friends.map(|friend| (friend.name, friend.status)).collect()
}

#[test]
fn friends_are_listed_with_what_they_are_doing() {
    use FriendStatus::*;
    let mut game = inviting();
    let mut elsewhere = friend(9, "Wren", "chat", "");
    elsewhere["product"] = json!("valorant");
    let list = json!([
        friend(2, "sable", "chat", "outOfGame"),
        friend(3, "Harrow", "dnd", "inGame"),
        friend(4, "Pip", "dnd", "inQueue"),
        friend(5, "Juniper", "dnd", "championSelect"),
        friend(6, "Old Moss", "away", "outOfGame"),
        friend(7, "Fern", "offline", ""),
        friend(8, "Kestrel", "chat", "hosting_NORMAL"),
        elsewhere,
        friend(10, "Quill", "mobile", ""),
        friend(11, "Thistle", "dnd", "spectating"),
        friend(12, "Bramble", "sleeping", ""),
        friend(0, "Nobody", "chat", "outOfGame"),
    ]);
    game.hear(FRIENDS, list);
    let expected = [
        // Who can be invited comes first.
        ("Kestrel", Online),
        ("sable", Online),
        ("Old Moss", Away),
        ("Harrow", InGame),
        ("Juniper", ChampSelect),
        ("Pip", InQueue),
        ("Quill", Mobile),
        ("Thistle", Busy),
        ("Wren", OtherGame),
    ];
    let expected = expected.map(|(name, status)| (name.to_owned(), status));
    assert_eq!(friends(&game), expected);
}

/// A lobby where the player on this PC can invite others.
fn inviting() -> Game {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game
}

#[test]
fn friends_are_only_shown_to_someone_who_can_invite() {
    let mut game = Game::in_phase("Lobby");
    assert!(!game.tracker.wants_friends(), "no lobby yet");
    game.hear(LOBBY, lobby(400));
    assert!(game.tracker.wants_friends());
    let changes = game.hear(FRIENDS, json!([friend(2, "Kestrel", "chat", "")]));
    assert!(matches!(changes[..], [Change::Friends(_)]), "{changes:?}");
    for phase in [
        "None",
        "Matchmaking",
        "ReadyCheck",
        "ChampSelect",
        "InProgress",
    ] {
        game.phase("Lobby");
        assert_eq!(friends(&game).len(), 1);
        game.phase(phase);
        assert_eq!(friends(&game), [], "{phase}");
        assert!(!game.tracker.wants_friends(), "{phase}");
    }
    game.phase("Lobby");
    let mut member = lobby_with_friend(400);
    member["localMember"]["allowedInviteOthers"] = json!(false);
    game.hear(LOBBY, member);
    assert_eq!(friends(&game), [], "they can't invite");
    assert!(!game.tracker.wants_friends());
    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    assert_eq!(friends(&game).len(), 1);

    let changes = game.tracker.switch_off([Action::LobbyInvite].into(), None);
    assert!(
        matches!(&changes[..], [Change::Actions(_), Change::Friends(list)] if list.is_empty()),
        "{changes:?}"
    );
    assert!(
        !game.tracker.wants_friends(),
        "it doesn't work on this patch"
    );
    let changes = game.tracker.switch_off([].into(), None);
    assert!(
        matches!(&changes[..], [Change::Actions(_), Change::Friends(list)] if list.len() == 1),
        "{changes:?}"
    );

    game.close();
    game.apply(&LinkEvent::Connected {
        version: String::new(),
    });
    game.phase("Lobby");
    game.hear(LOBBY, lobby(400));
    assert_eq!(friends(&game), [], "from another run of League");
}

#[test]
fn a_friends_list_from_before_a_game_does_not_come_back() {
    let mut game = inviting();
    game.hear(FRIENDS, json!([friend(2, "Kestrel", "chat", "")]));
    game.phase("Matchmaking");
    game.wait(20_000);
    game.phase("Lobby");
    assert_eq!(friends(&game).len(), 1, "a queue that was canceled");
    game.phase("Matchmaking");
    game.phase("InProgress");
    game.wait(30 * 60_000);
    game.phase("Lobby");
    assert_eq!(friends(&game), []);
}

#[test]
fn friends_who_do_the_same_as_before_send_nothing() {
    let mut game = inviting();
    let list = |doing| {
        let others = (3..=100).map(|id| friend(id, &format!("Friend {id:03}"), "dnd", "inGame"));
        let others = others.chain([friend(2, "Kestrel", "chat", doing)]);
        json!(others.collect::<Vec<_>>())
    };
    assert_eq!(game.hear(FRIENDS, list("outOfGame")).len(), 1);
    for _ in 0..100 {
        game.wait(15_000);
        assert_eq!(game.hear(FRIENDS, list("outOfGame")), []);
        // League has many words for this.
        assert_eq!(game.hear(FRIENDS, list("hosting_NORMAL")), []);
    }
}

#[test]
fn someone_who_was_in_the_lobby_and_left_did_not_decline() {
    let mut game = inviting();
    game.hear(
        LOBBY,
        lobby_with_invites(400, &[(2, "Pending"), (4, "Declined")]),
    );
    let invites = |game: &Game| {
        let invites = game.state().lobby.unwrap().invites.into_iter();
        invites
            .map(|i| (i.player.0, i.declined))
            .collect::<Vec<_>>()
    };
    let mut joined = lobby_with_friend(400);
    joined["invitations"] =
        lobby_with_invites(400, &[(2, "Accepted"), (4, "Declined")])["invitations"].clone();
    game.hear(LOBBY, joined);
    game.wait(5_000);
    // League says the same for someone who leaves as for someone who said no.
    game.hear(
        LOBBY,
        lobby_with_invites(400, &[(2, "Declined"), (4, "Declined")]),
    );
    assert_eq!(invites(&game), [(4, true)]);
    game.wait(5_000);
    game.hear(
        LOBBY,
        lobby_with_invites(400, &[(2, "Pending"), (4, "Declined")]),
    );
    assert_eq!(invites(&game), [(2, false), (4, true)], "invited again");
    // In the next lobby, it's a no again.
    game.hear(LOBBY, None);
    game.hear(LOBBY, lobby_with_invites(400, &[(2, "Declined")]));
    assert_eq!(invites(&game), [(2, true)]);
}

#[test]
fn a_very_long_friends_list_is_cut_off() {
    let mut game = inviting();
    let list = (1..=150).map(|id| friend(id, &format!("Friend {id:03}"), "dnd", "inGame"));
    let list: Vec<_> = list.chain([friend(151, "Kestrel", "chat", "")]).collect();
    game.hear(FRIENDS, json!(list));
    let friends = friends(&game);
    assert_eq!(friends.len(), 100);
    assert_eq!(friends[0].0, "Kestrel");
}

#[test]
fn lanes_can_change_only_in_a_mode_that_has_them() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    assert!(can(&game, Action::LobbyLanes));
    let mut member = lobby_with_friend(400);
    member["localMember"]["isLeader"] = json!(false);
    member["localMember"]["allowedChangeActivity"] = json!(false);
    game.hear(LOBBY, member);
    assert!(can(&game, Action::LobbyLanes), "everyone picks their own");
    game.phase("Matchmaking");
    assert!(!can(&game, Action::LobbyLanes));
    game.phase("Lobby");
    let mut custom = lobby(3110);
    custom["gameConfig"]["isCustom"] = json!(true);
    game.hear(LOBBY, custom);
    assert!(!can(&game, Action::LobbyLanes));
}

#[test]
fn unknown_queue_shows_unknown_mode() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(9999));
    assert_eq!(
        mode(&game),
        "Unknown mode",
        "before the list of queues came"
    );
    game.hear(
        QUEUES,
        queues(&[(400, "Normal"), (1750, "Arena 3x6"), (4700, " ")]),
    );
    assert_eq!(mode(&game), "Unknown mode", "not in the list");
    game.hear(LOBBY, lobby(4700));
    assert_eq!(mode(&game), "Unknown mode", "a blank name");
    game.hear(LOBBY, lobby(400));
    // The client calls it that where the player chooses it.
    assert_eq!(mode(&game), "Draft Pick");
}

#[test]
fn a_queue_with_only_a_short_name_uses_it() {
    let mut game = Game::in_phase("Lobby");
    let list = json!([{ "id": 4310, "name": "", "shortName": "Classic" }]);
    game.hear(QUEUES, list);
    game.hear(LOBBY, lobby(4310));
    assert_eq!(mode(&game), "Classic");
}

#[test]
fn client_language_is_kept() {
    let mut game = Game::in_phase("Lobby");
    game.hear(QUEUES, queues(&[(420, "Classée en solo/duo")]));
    game.hear(LOBBY, lobby(420));
    assert_eq!(mode(&game), "Classée en solo/duo");
}

#[test]
fn a_change_that_comes_back_for_a_moment_is_not_shown() {
    // The friend left, joined and left again within half a second, but only the last one is true.
    let game = replayed("full-game");
    let mut sizes: Vec<_> = game
        .lobbies()
        .iter()
        .map(|lobby| lobby.as_ref().map_or(0, |lobby| lobby.members.len()))
        .collect();
    sizes.dedup();
    assert_eq!(sizes, [2, 1, 2, 1, 2, 0, 2]);
}

#[test]
fn an_old_lobby_message_is_ignored() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    game.wait(100);
    // The late echo of an earlier change, then the echo of the real one.
    assert_eq!(game.hear(LOBBY, lobby_with_friend(400)), []);
    game.wait(100);
    assert_eq!(game.hear(LOBBY, lobby(400)), []);
    assert_eq!(game.wait(5_000), []);
    assert_eq!(game.state().lobby.unwrap().members.len(), 1);
}

#[test]
fn a_change_that_is_really_undone_is_shown_soon_after() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    game.wait(300);
    assert_eq!(game.hear(LOBBY, lobby_with_friend(400)), []);
    let changes = game.wait(500);
    // With a friend in it, there's more the leader can do.
    assert!(
        matches!(changes[..], [Change::Lobby(Some(_)), Change::Actions(_)]),
        "{changes:?}"
    );
    assert_eq!(game.state().lobby.unwrap().members.len(), 2);

    // Much later, going back is an ordinary change.
    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    assert_eq!(game.state().lobby.unwrap().members.len(), 1);
}

/// The lanes in the player's own boxes.
fn my_lanes(game: &Game) -> (Option<Lane>, Option<Lane>) {
    let lanes = game.state().lobby.unwrap().lanes.unwrap();
    (lanes.first, lanes.second)
}

fn without_lanes(mut lobby: Value) -> Value {
    for player in ["/localMember", "/members/0"] {
        let player = lobby.pointer_mut(player).unwrap();
        player["firstPositionPreference"] = json!("UNSELECTED");
        player["secondPositionPreference"] = json!("UNSELECTED");
    }
    lobby
}

#[test]
fn lanes_that_go_missing_while_a_lobby_opens_stay_on_screen() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.wait(140);
    let picked = (Some(Lane::Middle), Some(Lane::Top));
    // It took 0.64 seconds on the real client. A second message doesn't start the wait again.
    for ms in [400, 240] {
        assert_eq!(game.hear(LOBBY, without_lanes(lobby(400))), []);
        assert_eq!(game.wait(ms), []);
        assert_eq!(my_lanes(&game), picked);
    }
    assert_eq!(game.hear(LOBBY, lobby(400)), []);
    assert_eq!(game.wait(5_000), []);
    assert_eq!(my_lanes(&game), picked);
}

#[test]
fn lanes_that_are_really_gone_are_shown_soon_after() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.wait(5_000);
    game.hear(LOBBY, without_lanes(lobby(400)));
    game.wait(900);
    game.hear(LOBBY, without_lanes(lobby_with_friend(400)));
    game.wait(599);
    assert_eq!(my_lanes(&game), (Some(Lane::Middle), Some(Lane::Top)));
    game.wait(1);
    assert_eq!(my_lanes(&game), (None, None));
    assert_eq!(game.state().lobby.unwrap().members.len(), 2);
}

#[test]
fn another_mode_without_lanes_is_shown_at_once() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.wait(5_000);
    game.hear(LOBBY, without_lanes(lobby(420)));
    assert_eq!(my_lanes(&game), (None, None));
}

#[test]
fn a_lobby_that_closes_forgets_a_waiting_change() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    game.hear(LOBBY, lobby(400));
    game.hear(LOBBY, lobby_with_friend(400));
    game.hear(LOBBY, None);
    assert_eq!(game.wait(5_000), []);
    assert_eq!(game.state().lobby, None);
}

// Names

#[test]
fn members_are_looked_up_once_and_named_when_the_answer_comes() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    let names = |game: &Game| {
        let members = game.state().lobby.unwrap().members;
        members.into_iter().map(|m| m.name).collect::<Vec<_>>()
    };
    assert_eq!(names(&game), ["", ""]);
    assert_eq!(game.tracker.lookups(), [ME, FRIEND]);
    assert_eq!(game.tracker.lookups(), Vec::<String>::new());

    let changes = game.tracker.named(FRIEND, Some("Friend".into()));
    assert!(matches!(changes[..], [Change::Lobby(Some(_))]));
    assert_eq!(names(&game), ["", "Friend"]);

    // The friend leaves and comes back.
    game.hear(LOBBY, lobby(400));
    game.wait(5_000);
    game.hear(LOBBY, lobby_with_friend(400));
    assert_eq!(game.tracker.lookups(), Vec::<String>::new());
    assert_eq!(names(&game), ["", "Friend"]);
}

#[test]
fn a_failed_lookup_is_tried_again_with_the_next_lobby_message() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    assert_eq!(game.tracker.lookups(), [ME]);
    assert_eq!(game.tracker.named(ME, None), []);
    assert_eq!(
        game.tracker.lookups(),
        Vec::<String>::new(),
        "not right away"
    );
    game.phase("Matchmaking");
    assert_eq!(game.tracker.lookups(), Vec::<String>::new());
    game.hear(LOBBY, lobby(400));
    assert_eq!(game.tracker.lookups(), [ME]);
}

#[test]
fn hidden_players_keep_leagues_placeholder_and_are_never_looked_up() {
    let mut game = Game::in_phase("Lobby");
    let mut body = lobby(400);
    let nobody = "00000000-0000-0000-0000-000000000000";
    body["members"] = json!([
        { "puuid": FRIEND, "summonerName": "Summoner 1" },
        { "puuid": "", "summonerName": "Summoner 2" },
        { "puuid": nobody, "summonerName": "" },
        { "summonerName": null },
    ]);
    game.hear(LOBBY, body);
    assert_eq!(game.tracker.lookups(), Vec::<String>::new());
    let members = game.state().lobby.unwrap().members;
    let names: Vec<_> = members.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, ["Summoner 1", "Summoner 2", "", ""]);
    assert!(members.iter().all(|member| !member.is_me));
}

// Actions and blocks

#[test]
fn penalty_is_a_block() {
    let mut game = Game::closed();
    let mut events = recording("penalty");
    let last = events.pop().unwrap();
    game.replay(&events, |_, _| {});
    game.changes.clear();
    let [BlockView::Penalty { remaining_ms }] = blocks(&game)[..] else {
        panic!("{:?}", blocks(&game));
    };
    // 1729.7 s when it was last heard, and `replay` waits 5 s at the end.
    assert!(
        (1_724_000..1_725_500).contains(&remaining_ms),
        "{remaining_ms}"
    );
    assert_eq!(ready(&game), []);

    let mut body = last.2.unwrap();
    body["errors"] = json!([]);
    game.hear(SEARCH, body);
    assert_eq!(blocks(&game), []);
    assert_eq!(ready(&game), [Action::QueueStart]);
}

#[test]
fn a_penalty_counts_down_without_sending_updates() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    let penalty = |left: f64| {
        let error = json!({ "errorType": "QUEUE_DODGER", "penaltyTimeRemaining": left });
        json!({ "errors": [error] })
    };
    game.hear(SEARCH, penalty(300.7));
    for second in 1..10 {
        game.wait(1_000);
        let same = penalty(300.7 - f64::from(second));
        assert_eq!(game.hear(SEARCH, same), []);
    }
    let left = BlockView::Penalty {
        remaining_ms: 291_700,
    };
    assert_eq!(blocks(&game), [left]);
    game.hear(SEARCH, penalty(0.0));
    assert_eq!(blocks(&game), []);
}

#[test]
fn a_leaver_penalty_is_a_block_too() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    let body = json!({ "errors": [], "lowPriorityData": { "penaltyTimeRemaining": 600.0 } });
    game.hear(SEARCH, body);
    let block = BlockView::Penalty {
        remaining_ms: 600_000,
    };
    assert_eq!(blocks(&game), [block]);
    assert_eq!(ready(&game), []);
}

#[test]
fn not_leader_cannot_start() {
    let mut game = Game::in_phase("Lobby");
    let mut body = lobby_with_friend(400);
    body["localMember"]["isLeader"] = json!(false);
    // League says this lobby can start. It means the leader can.
    body["canStartActivity"] = json!(true);
    body["localMember"]["allowedStartActivity"] = json!(false);
    game.hear(LOBBY, body.clone());
    assert_eq!(ready(&game), []);
    assert_eq!(blocks(&game), [BlockView::NotLeader]);
    assert!(!game.state().lobby.unwrap().is_leader);

    // Even if League stops saying who leads.
    body["localMember"]["isLeader"] = json!(null);
    game.hear(LOBBY, body);
    assert_eq!(ready(&game), []);
}

/// A lobby that can't queue, for these reasons.
fn stopped(codes: &[&str]) -> Value {
    let mut body = lobby(440);
    let restrictions = codes.iter().map(|code| json!({ "restrictionCode": code }));
    body["restrictions"] = restrictions.collect();
    body["canStartActivity"] = json!(false);
    body["localMember"]["allowedStartActivity"] = json!(false);
    body
}

fn reason(text: &str) -> BlockView {
    BlockView::Other { text: text.into() }
}

const LOOK: &str = "League can't start this queue. Look at your PC to see why.";

/// Why the last try to queue failed. League fills in every field, even the time of a penalty that
/// isn't there.
fn failed(kind: &str, message: &str, left: f64) -> Value {
    json!({ "errors": [{
        "errorType": kind,
        "id": 1,
        "message": message,
        "penalizedSummonerId": 0,
        "penaltyTimeRemaining": left,
    }] })
}

#[test]
fn a_penalty_ends_by_itself() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.hear(SEARCH, failed("QUEUE_DODGER", "QUEUE_DODGER", 5.7));
    game.wait(5_000);
    assert_eq!(blocks(&game).len(), 1);
    assert_eq!(ready(&game), []);
    let changes = game.wait(1_000);
    assert_eq!(changes.len(), 2, "{changes:?}");
    assert_eq!(blocks(&game), []);
    assert_eq!(ready(&game), [Action::QueueStart]);
    // League may go on listing it.
    game.hear(SEARCH, failed("QUEUE_DODGER", "QUEUE_DODGER", 0.0));
    assert_eq!(blocks(&game), []);
}

#[test]
fn a_name_that_could_not_be_read_is_asked_for_again() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby_with_friend(400));
    assert_eq!(game.tracker.lookups(), [ME, FRIEND]);
    game.tracker.named(ME, Some("Old Moss".into()));
    game.tracker.named(FRIEND, None);
    assert_eq!(game.tracker.lookups(), [""; 0]);
    game.wait(9_000);
    assert_eq!(game.tracker.lookups(), [""; 0]);
    game.wait(2_000);
    assert_eq!(game.tracker.lookups(), [FRIEND]);
    assert_eq!(game.tracker.lookups(), [""; 0]);
}

#[test]
fn a_reason_counts_once_league_cannot_start() {
    let low = "A player's level is too low for this mode.";
    let mut game = Game::in_phase("Lobby");
    let mut body = lobby(400);
    body["restrictions"] = json!([{ "restrictionCode": "PlayerMinLevelRestriction" }]);
    // While a friend joins, League lists a restriction for a moment but could still start.
    game.hear(LOBBY, body);
    assert_eq!(blocks(&game), []);
    assert_eq!(ready(&game), [Action::QueueStart]);

    game.hear(LOBBY, stopped(&["PlayerMinLevelRestriction"]));
    assert_eq!(blocks(&game), [reason(low)]);
    assert_eq!(ready(&game), []);

    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    game.hear(SEARCH, failed("PlayerMinLevelRestriction", "", 0.0));
    assert_eq!(blocks(&game), [reason(low)]);
    // League may list this until the next try, so it can't stop the player from trying.
    assert_eq!(ready(&game), [Action::QueueStart]);
}

#[test]
fn a_group_of_four_reads_why_flex_cannot_start() {
    let mut game = Game::in_phase("Lobby");
    let codes = [
        "QPInvalidPositionSelectionRestriction",
        "TeamSizeRestriction",
    ];
    game.hear(LOBBY, stopped(&codes));
    let expected = [
        reason("The roles your group picked don't work for this queue."),
        reason("This mode doesn't allow a group of this size."),
    ];
    assert_eq!(blocks(&game), expected);
}

#[test]
fn a_leader_cannot_start_when_the_lobby_cannot() {
    let mut game = Game::in_phase("Lobby");
    let mut body = stopped(&["TeamSizeRestriction"]);
    // League still says that the leader may start.
    body["localMember"]["allowedStartActivity"] = json!(true);
    game.hear(LOBBY, body);
    let size = reason("This mode doesn't allow a group of this size.");
    assert_eq!(blocks(&game), [size]);
    assert_eq!(ready(&game), []);
}

const WAITING: &str = "Waiting for everyone in your group to be ready.";

/// The leader's lobby with a friend, and who League says is ready.
fn group(me: bool, friend: bool) -> Value {
    let mut body = lobby_with_friend(440);
    body["members"][0]["ready"] = json!(me);
    body["members"][1]["ready"] = json!(friend);
    body["canStartActivity"] = json!(me && friend);
    body["localMember"]["allowedStartActivity"] = json!(me && friend);
    body
}

#[test]
fn a_friend_who_is_not_ready_is_a_reason() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, group(true, false));
    assert_eq!(blocks(&game), [reason(WAITING)]);
    assert_eq!(ready(&game), []);

    game.hear(LOBBY, group(true, true));
    assert_eq!(blocks(&game), []);
    assert_eq!(ready(&game), [Action::QueueStart]);
}

#[test]
fn starting_the_queue_is_not_waiting_for_the_group() {
    // League marks everyone as not ready for a moment.
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, group(false, false));
    assert_eq!(blocks(&game), []);

    // The same in real queues, with and without a friend.
    for name in RECORDINGS {
        let mut game = Game::closed();
        game.replay(&recording(name), |game, (at, ..)| {
            let lobby = game.state().lobby;
            let blocks = lobby.map(|lobby| lobby.blocks).unwrap_or_default();
            assert!(!blocks.contains(&reason(WAITING)), "{name} at {at}");
        });
    }
}

#[test]
fn a_code_varsel_does_not_know_never_reaches_the_phone() {
    let mut game = Game::in_phase("Lobby");
    // Two of them still make one line.
    game.hear(LOBBY, stopped(&["SomethingNew", "UnknownRestriction"]));
    assert_eq!(blocks(&game), [reason(LOOK)]);

    game.wait(5_000);
    game.hear(LOBBY, lobby(400));
    let error = |message: &str| failed("NEW", message, 0.0);
    game.hear(SEARCH, error("NEW"));
    assert_eq!(blocks(&game), [reason(LOOK)]);
    // A sentence from League itself is fine.
    game.hear(SEARCH, error("The queue is closed for an hour."));
    assert_eq!(blocks(&game), [reason("The queue is closed for an hour.")]);
}

#[test]
fn a_custom_lobby_cannot_start_a_queue() {
    let mut game = Game::in_phase("Lobby");
    let mut body = lobby(3100);
    body["gameConfig"]["isCustom"] = json!(true);
    game.hear(LOBBY, body);
    assert_eq!(ready(&game), []);
    let text = "You can only start a custom game on your PC.".to_owned();
    let blocks = game.state().lobby.unwrap().blocks;
    assert_eq!(blocks, [BlockView::Other { text }]);
}

#[test]
fn a_match_can_be_answered_once() {
    let mut game = Game::in_phase("ReadyCheck");
    assert_eq!(ready(&game), [], "nothing is known about the match yet");
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    assert_eq!(ready(&game), [Action::ReadyAccept, Action::ReadyDecline]);
    for answer in ["Accepted", "Declined"] {
        game.hear(READY_CHECK, check("InProgress", answer, 0));
        assert_eq!(ready(&game), []);
    }
    assert_eq!(game.state().ready_check.unwrap().answer, Answer::Declined);
}

#[test]
fn a_match_that_is_over_cannot_be_answered() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(READY_CHECK, check("InProgress", "None", 11));
    game.hear(READY_CHECK, check("PartyNotReady", "None", 12));
    assert_eq!(ready(&game), []);
    assert!(
        game.state().ready_check.is_some(),
        "until the phase changes"
    );
    game.phase("Lobby");
    assert_eq!(game.state().ready_check, None);
}

#[test]
fn back_to_lobby_starts_on_the_honor_screen() {
    let mut game = Game::in_phase("WaitingForStats");
    assert_eq!(game.state().phase, Phase::AfterGame);
    assert_eq!(ready(&game), []);

    // Its own phase, because the phone warns that going back now skips honoring.
    game.phase("PreEndOfGame");
    assert_eq!(game.state().phase, Phase::Honor);
    assert_eq!(ready(&game), [Action::LobbyReturn]);

    game.phase("EndOfGame");
    assert_eq!(game.state().phase, Phase::AfterGame);
    assert_eq!(ready(&game), [Action::LobbyReturn]);
}

#[test]
fn a_queue_can_be_canceled_only_while_searching() {
    let mut game = Game::in_phase("Matchmaking");
    assert_eq!(ready(&game), [Action::QueueCancel]);
    game.phase("ReadyCheck");
    assert_eq!(ready(&game), []);
}

// Nothing breaks

/// Removes a field from everywhere in a body.
fn strip(body: &mut Value, field: &str, with: Option<&Value>) {
    match body {
        Value::Object(map) => {
            if map.contains_key(field) {
                match with {
                    Some(other) => map.insert(field.to_owned(), other.clone()),
                    None => map.remove(field),
                };
            }
            map.values_mut().for_each(|v| strip(v, field, with));
        }
        Value::Array(list) => list.iter_mut().for_each(|v| strip(v, field, with)),
        _ => {}
    }
}

#[test]
fn missing_optional_fields_do_not_fail() {
    // Every field in the source, so a new one is covered too.
    let source = include_str!("../src/views.rs");
    let fields: HashSet<_> = source
        .split("[\"")
        .skip(1)
        .filter_map(|rest| rest.split_once("\"]"))
        .map(|(field, _)| field)
        .collect();
    assert!(fields.len() > 20, "{fields:?}");

    let wrong = [json!(null), json!([[]]), json!({}), json!("?"), json!(-1)];
    for name in RECORDINGS {
        let events = recording(name);
        let custom = name.starts_with("custom");
        let phases = replayed(name).phases();
        for field in &fields {
            for with in std::iter::once(None).chain(wrong.iter().map(Some)) {
                let mut events = events.clone();
                for body in events.iter_mut().filter_map(|(_, _, body)| body.as_mut()) {
                    strip(body, field, with);
                }
                let mut game = Game::closed();
                game.replay(&events, |_, _| {});
                if !custom {
                    assert_eq!(game.phases(), phases, "{name} without {field}");
                }
            }
        }
    }
}

#[test]
fn a_phone_that_follows_the_changes_knows_the_state() {
    for name in RECORDINGS {
        let mut game = Game::closed();
        game.replay(&recording(name), |game, (at, ..)| {
            let (phone, state) = (game.phone.clone(), game.state());
            assert_eq!(without_times(phone), without_times(state), "{name} at {at}");
        });
    }
}

fn any_event() -> impl Strategy<Value = Option<(String, Option<Value>)>> {
    let all: Vec<_> = RECORDINGS
        .iter()
        .flat_map(|name| recording(name))
        // The list of queues is large and never changes.
        .filter(|(_, path, _)| path != QUEUES)
        .map(|(_, path, body)| Some((path, body)))
        .chain([None])
        .collect();
    proptest::sample::select(all)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    #[test]
    fn any_order_of_events_keeps_the_phone_right(
        events in proptest::collection::vec((any_event(), 0u64..3_000), 1..40),
    ) {
        let mut game = Game::in_phase("None");
        for (event, wait) in events {
            match event {
                Some((path, body)) => game.hear(&path, body),
                None => game.close(),
            };
            prop_assert_eq!(
                without_times(game.phone.clone()),
                without_times(game.state())
            );
            game.wait(wait);
            let state = game.state();
            prop_assert_eq!(without_times(game.phone.clone()), without_times(state.clone()));
            prop_assert_eq!(state.ready_check.is_some() && state.phase != Phase::MatchFound, false);
            let accept = state.actions[&Action::ReadyAccept] == ActionStatus::Ready;
            prop_assert!(!accept || state.ready_check.is_some());
        }
    }
}
