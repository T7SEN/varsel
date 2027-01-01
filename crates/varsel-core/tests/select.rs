//! Champion select: what the phone is told about it, and when a turn starts and ends.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::time::{SystemTime, UNIX_EPOCH};

use common::{
    Game, MY_BAN, MY_PICK, RECORDINGS, ban_turn, champions, finish, lobby, pick_turn, queues,
    recording, session, step, timer,
};
use serde_json::{Value, json};
use varsel_core::{CHAMPIONS, GRID, LANES, LOBBY, PICKABLE, QUEUES, SELECT};
use varsel_protocol::{
    Action, ActionStatus, ChampSelectView, Doing, Lane, Late, MAX_MESSAGE, Phase, SeatView, Turn,
};

fn selecting(session: Value) -> Game {
    let mut game = Game::in_phase("ChampSelect");
    game.hear(SELECT, session);
    game
}

fn view(game: &Game) -> ChampSelectView {
    game.state().champ_select.unwrap()
}

/// Which of select, ban and lock can be used.
fn ready(game: &Game) -> [bool; 3] {
    let actions = game.state().actions;
    use Action::*;
    [ChampSelectSelect, ChampSelectBan, ChampSelectLock]
        .map(|action| actions[&action] == ActionStatus::Ready)
}

fn left(game: &Game) -> u64 {
    view(game).remaining_ms.unwrap()
}

// Turns

#[test]
fn a_recorded_draft_has_its_turns_in_order() {
    let mut game = Game::closed();
    let mut turns: Vec<(Turn, [bool; 3], String)> = Vec::new();
    game.replay(&recording("queue-accept"), |game, _| {
        let state = game.state();
        assert_eq!(
            state.champ_select.is_some(),
            state.champ_select_on_phone && ready(game).contains(&true),
        );
        let Some(select) = state.champ_select else {
            return;
        };
        let turn = (select.turn, ready(game), state.moment.0);
        if turns.last() != Some(&turn) {
            turns.push(turn);
        }
    });
    let expected = [
        (Turn::Plan, [true, false, false]),
        (Turn::Ban, [true, true, false]),
        (Turn::Wait, [true, false, false]),
        (Turn::Pick, [true, false, true]),
    ];
    let seen: Vec<_> = turns
        .iter()
        .map(|(turn, ready, _)| (*turn, *ready))
        .collect();
    assert_eq!(seen, expected);
    // A tap made for one of them is refused in the next.
    let mut moments: Vec<_> = turns.iter().map(|(.., moment)| moment).collect();
    moments.dedup();
    assert_eq!(moments.len(), expected.len());
    assert!(moments.iter().all(|m| m.starts_with("champSelect-")));
}

#[test]
fn planning_is_not_a_ban_turn() {
    // League says that the ban is in progress, but ignores one until the next phase.
    let mut game = selecting(session());
    assert_eq!(view(&game).turn, Turn::Plan);
    assert_eq!(view(&game).action, Some(MY_PICK));
    assert_eq!(view(&game).mine[0].doing, None);
    assert_eq!(ready(&game), [true, false, false]);
    game.hear(SELECT, ban_turn());
    assert_eq!(view(&game).turn, Turn::Ban);
    assert_eq!(view(&game).action, Some(MY_BAN));
    assert_eq!(view(&game).mine[0].doing, Some(Doing::Banning));
    assert_eq!(ready(&game), [true, true, false]);
}

#[test]
fn someone_elses_choice_starts_no_new_moment() {
    let mut game = selecting(ban_turn());
    let moment = game.state().moment;
    let mut body = ban_turn();
    finish(&mut body, 0, 1);
    game.hear(SELECT, body);
    assert_eq!(view(&game).mine[0].ban, Some(1));
    assert_eq!(game.state().moment, moment);
}

#[test]
fn a_session_just_before_its_phase_counts_from_the_start() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(SELECT, session());
    assert_eq!(game.state().champ_select, None);
    assert_eq!(ready(&game), [false; 3]);
    game.wait(50);
    game.phase("ChampSelect");
    assert_eq!(left(&game), 11_950);
    let moment = game.state().moment;
    // The same thing again, now for the phase.
    game.hear(SELECT, session());
    assert_eq!(game.state().moment, moment);
}

#[test]
fn an_empty_session_counts_as_none() {
    let mut game = selecting(pick_turn());
    assert!(game.state().champ_select.is_some());
    let empty = json!({
        "actions": [], "localPlayerCellId": -1, "myTeam": [], "theirTeam": [],
        "timer": timer("", 0, 9),
    });
    game.hear(SELECT, empty);
    let state = game.state();
    assert_eq!(
        (state.phase, state.champ_select),
        (Phase::ChampSelect, None)
    );
    assert_eq!(ready(&game), [false; 3]);
}

#[test]
fn the_next_champion_select_starts_with_nothing() {
    let mut game = selecting(pick_turn());
    game.hear(CHAMPIONS, champions(&[(5, "Xin Zhao")]));
    assert_eq!(game.state().champions.len(), 1);
    game.phase("Matchmaking");
    let state = game.state();
    assert_eq!((state.champ_select, state.champions), (None, vec![]));
    game.phase("ChampSelect");
    let state = game.state();
    assert_eq!((state.champ_select, state.champions), (None, vec![]));
}

#[test]
fn everyone_has_locked_in() {
    let mut body = pick_turn();
    finish(&mut body, MY_PICK, 29);
    body["timer"] = timer("FINALIZATION", 10_000, 4);
    let game = selecting(body);
    let select = view(&game);
    assert_eq!((select.turn, select.action), (Turn::Finish, None));
    assert_eq!(select.chosen, Some(29));
    assert!(select.mine[1].locked);
    assert_eq!(ready(&game), [false; 3]);
}

// The clock

#[test]
fn a_repeated_reading_does_not_turn_the_clock_back() {
    let mut game = selecting(ban_turn());
    game.wait(10_000);
    assert_eq!(left(&game), 15_000);
    // Someone banned, and League sent the old reading along.
    let mut body = ban_turn();
    finish(&mut body, 0, 1);
    game.hear(SELECT, body.clone());
    assert_eq!(left(&game), 15_000);
    body["timer"] = timer("BAN_PICK", 12_000, 13_002);
    game.hear(SELECT, body);
    assert_eq!(left(&game), 12_000);
}

/// League sends an old reading along if nothing happened since. Its clock is the PC's own.
#[test]
fn the_age_of_the_first_reading_counts() {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let now = now.as_millis() as u64;
    let left_at = |at: u64| {
        let mut body = ban_turn();
        body["timer"] = timer("BAN_PICK", 25_000, at);
        left(&selecting(body))
    };
    let left = left_at(now - 4_000);
    assert!((20_000..=21_000).contains(&left), "{left}");
    // A clock that can't be right says nothing.
    for at in [0, now - 60_000, now + 60_000] {
        assert_eq!(left_at(at), 25_000);
    }
}

#[test]
fn a_clock_that_drifts_a_little_is_no_news() {
    let mut game = selecting(ban_turn());
    game.wait(5_000);
    let mut body = ban_turn();
    body["timer"] = timer("BAN_PICK", 20_100, 5_002);
    assert_eq!(game.hear(SELECT, body.clone()), []);
    body["timer"] = timer("BAN_PICK", 19_000, 5_003);
    assert_eq!(game.hear(SELECT, body).len(), 1);
    game.wait(60_000);
    assert_eq!(left(&game), 0);
}

#[test]
fn league_does_not_always_count() {
    let mut body = ban_turn();
    body["timer"]["isInfinite"] = json!(true);
    assert_eq!(view(&selecting(body)).remaining_ms, None);
    let mut body = ban_turn();
    body["timer"] = json!({ "phase": "BAN_PICK" });
    assert_eq!(view(&selecting(body)).remaining_ms, None);
    // It can be a moment past the end.
    let mut body = ban_turn();
    body["timer"]["adjustedTimeLeftInPhase"] = json!(-300);
    assert_eq!(view(&selecting(body)).remaining_ms, Some(0));
}

// The teams

#[test]
fn the_teams_show_bans_picks_and_wishes() {
    let mut body = pick_turn();
    body["myTeam"][1]["championPickIntent"] = json!(39);
    body["theirTeam"][1]["championPickIntent"] = json!(40);
    step(&mut body, MY_PICK)["championId"] = json!(29);
    let select = view(&selecting(body));
    let sable = SeatView {
        name: "Sable".into(),
        lane: Some(Lane::Jungle),
        champion: Some(3),
        locked: true,
        ban: Some(1),
        doing: None,
        is_me: false,
        spells: None,
        swaps: vec![],
        cell: 0,
    };
    let me = SeatView {
        name: "Kestrel".into(),
        lane: Some(Lane::Bottom),
        champion: Some(29),
        locked: false,
        ban: Some(5),
        doing: Some(Doing::Picking),
        is_me: true,
        spells: None,
        swaps: vec![],
        cell: 1,
    };
    assert_eq!(select.mine, [sable, me]);
    assert_eq!(select.chosen, Some(29));
    let theirs = select.theirs.iter();
    let theirs: Vec<_> = theirs
        .map(|seat| (seat.champion, seat.locked, seat.ban))
        .collect();
    // The second one banned nobody, and hasn't locked in yet.
    assert_eq!(theirs, [(Some(4), true, Some(2)), (None, false, None)]);
    assert!(select.has_bans && select.ally_picks_safe);
}

#[test]
fn a_wish_for_the_pick_is_not_the_ban() {
    let mut body = ban_turn();
    body["myTeam"][1]["championPickIntent"] = json!(39);
    let mut game = selecting(body.clone());
    assert_eq!(view(&game).chosen, None);
    step(&mut body, MY_BAN)["championId"] = json!(84);
    game.hear(SELECT, body);
    assert_eq!(view(&game).chosen, Some(84));
    assert_eq!(view(&game).mine[1].ban, None, "not before it's final");
}

#[test]
fn what_happens_when_time_runs_out_depends_on_the_game() {
    let mut body = pick_turn();
    assert_eq!(view(&selecting(body.clone())).late, Late::LobbyEnds);
    body["isCustomGame"] = json!(true);
    assert_eq!(view(&selecting(body.clone())).late, Late::Unknown);
    body["hasSimultaneousPicks"] = json!(true);
    assert_eq!(view(&selecting(body)).late, Late::LocksIn);
}

// Privacy

#[test]
fn hidden_players_have_no_name() {
    let mut body = pick_turn();
    body["myTeam"][0]["nameVisibilityType"] = json!("HIDDEN");
    body["myTeam"][0]["gameName"] = json!("Real Name");
    assert_eq!(view(&selecting(body.clone())).mine[0].name, "");
    body["myTeam"][0]["playerAlias"] = json!("Krug");
    assert_eq!(view(&selecting(body)).mine[0].name, "Krug");
}

#[test]
fn nothing_private_from_the_session_reaches_the_phone() {
    let mut body = pick_turn();
    body["chatDetails"] =
        json!({ "mucJwtDto": { "jwt": "private-1" }, "multiUserChatId": "private-2" });
    for (team, seat) in [
        ("myTeam", 0),
        ("myTeam", 1),
        ("theirTeam", 0),
        ("theirTeam", 1),
    ] {
        let player = &mut body[team][seat];
        for name in ["internalName", "obfuscatedPuuid", "puuid", "tagLine"] {
            player[name] = json!("private-3");
        }
        player["summonerId"] = json!(987_654_321);
    }
    body["theirTeam"][0]["gameName"] = json!("private-4");
    let sent = serde_json::to_value(selecting(body).state()).unwrap();
    let text = sent.to_string();
    assert!(
        !text.contains("private") && !text.contains("987654321"),
        "{text}"
    );
    assert_eq!(sent["champSelect"].get("action"), None);
}

// Modes

#[test]
fn a_mode_without_a_pick_of_your_own_stays_on_the_pc() {
    type Change = fn(&mut Value);
    let cases: [(&str, Change); 7] = [
        ("a bench", |s| s["benchEnabled"] = json!(true)),
        ("rerolls", |s| s["allowRerolling"] = json!(true)),
        ("cards", |s| s["allowSubsetChampionPicks"] = json!(true)),
        ("the same pick twice", |s| {
            s["allowDuplicatePicks"] = json!(true)
        }),
        ("watching", |s| s["isSpectating"] = json!(true)),
        ("no pick", |s| step(s, MY_PICK)["actorCellId"] = json!(0)),
        ("a big team", |s| {
            let seat = s["theirTeam"][0].clone();
            s["theirTeam"] = json!([seat, seat, seat, seat, seat, seat]);
        }),
    ];
    for (name, change) in cases {
        let mut body = pick_turn();
        change(&mut body);
        let game = selecting(body);
        let state = game.state();
        assert!(!state.champ_select_on_phone, "{name}");
        assert_eq!(state.champ_select, None, "{name}");
        assert_eq!(ready(&game), [false; 3], "{name}");
        assert!(!game.tracker.wants_champions(), "{name}");
    }
}

#[test]
fn the_lobby_already_knows_where_champion_select_will_be() {
    let mut game = Game::in_phase("Lobby");
    let in_lobby = |mode: &str| {
        let mut body = lobby(450);
        body["gameConfig"]["gameMode"] = json!(mode);
        body
    };
    game.hear(LOBBY, in_lobby("CLASSIC"));
    assert!(game.state().champ_select_on_phone);
    for mode in ["CHERRY", "SWIFTPLAY", "URF"] {
        game.hear(LOBBY, in_lobby(mode));
        assert!(!game.state().champ_select_on_phone, "{mode}");
    }
    // Without a word from the lobby, the list of modes says it.
    game.hear(LOBBY, lobby(450));
    assert!(game.state().champ_select_on_phone);
    let mut modes = queues(&[(450, "ARAM")]);
    modes[0]["gameMode"] = json!("CHERRY");
    game.hear(QUEUES, modes);
    assert!(!game.state().champ_select_on_phone);
}

// The champions

#[test]
fn the_list_is_put_together_from_what_league_has() {
    let mut game = selecting(ban_turn());
    assert!(game.tracker.wants_champions());
    let names = [
        (-1, "None"),
        (29, "Twitch"),
        (84, "Akali"),
        (60_029, "Jade_Twitch"),
    ];
    game.hear(CHAMPIONS, champions(&names));
    let list = game.state().champions;
    // Nothing else is known yet, so nothing is ruled out.
    let ids: Vec<_> = list.iter().map(|champion| champion.id).collect();
    assert_eq!(ids, [29, 84]);
    assert!(
        list.iter()
            .all(|one| one.can_pick && !one.disabled && one.lanes.is_empty())
    );

    game.hear(
        GRID,
        json!([
            { "disabled": false, "id": 29, "masteryPoints": 12_345 },
            { "disabled": true, "id": 84, "masteryPoints": 0 },
        ]),
    );
    game.hear(
        LANES,
        json!({ "29": { "recommendedPositions": ["BOTTOM", "jungle", "x"] } }),
    );
    game.hear(PICKABLE, json!([29]));
    let list = game.state().champions;
    assert_eq!(list[0].lanes, [Lane::Bottom, Lane::Jungle]);
    assert_eq!((list[0].mastery, list[0].can_pick), (12_345, true));
    assert_eq!((list[1].disabled, list[1].can_pick), (true, false));
    // With nothing to pick from, it can't be right.
    game.hear(PICKABLE, json!([]));
    assert!(
        game.state()
            .champions
            .iter()
            .all(|champion| champion.can_pick)
    );
}

/// League's own list has copies of champions for another mode, seen in a draft on 16.24.
#[test]
fn copies_for_another_mode_stay_out_of_a_draft() {
    let mut game = selecting(ban_turn());
    let names = [(29, "Twitch"), (60_029, "Jade_Twitch")];
    game.hear(CHAMPIONS, champions(&names));
    let known = |id: i64| json!({ "disabled": false, "id": id, "masteryPoints": 0 });
    game.hear(GRID, json!([known(60_029), known(29)]));
    let ids = |game: &Game| -> Vec<_> {
        let list = game.state().champions;
        list.iter().map(|champion| champion.id).collect()
    };
    assert_eq!(ids(&game), [29]);
    game.hear(PICKABLE, json!([29]));
    assert_eq!(ids(&game), [29]);
    // In their own mode, they are what the player picks from.
    game.hear(PICKABLE, json!([60_029]));
    assert_eq!(ids(&game), [29, 60_029]);
}

#[test]
fn every_champion_fits_into_one_message() {
    let mut game = selecting(pick_turn());
    let names: Vec<_> = (1..=250).map(|id| (id, "Aurelion Sol the Star")).collect();
    game.hear(CHAMPIONS, champions(&names));
    let lanes = names.iter().map(|(id, _)| {
        let all = json!({ "recommendedPositions": ["TOP", "JUNGLE", "MIDDLE"] });
        (id.to_string(), all)
    });
    game.hear(LANES, Value::Object(lanes.collect()));
    let size = serde_json::to_string(&game.state()).unwrap().len();
    assert!(
        game.state().champions.len() == 250 && size < MAX_MESSAGE,
        "{size}"
    );
}

// Every recording

#[test]
fn the_phone_always_knows_what_the_pc_knows() {
    for name in RECORDINGS {
        let mut game = Game::closed();
        game.replay(&recording(name), |game, (at, path, _)| {
            let phone = common::without_times(game.phone.clone());
            let mut pc = common::without_times(game.state());
            // The numbers of the open action and the seats stay on the PC. Here they only came along
            // by accident.
            if let (Some(pc), Some(phone)) = (&mut pc.champ_select, &phone.champ_select) {
                pc.action = phone.action;
            }
            assert_eq!(phone, pc, "{name} at {at}: {path}");
        });
    }
}
