//! What Varsel says about the game that's running: who the player plays, where, and for how long.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{Game, MY_PICK, champions, finish, lobby, pick_turn, queues, replayed};
use serde_json::{Value, json};
use varsel_core::{CHAMPIONS, LOBBY, QUEUES, SELECT};
use varsel_lcu::LinkEvent;
use varsel_protocol::{Change, GameView, Lane, Phase, PlayedView};

/// The end of a draft, in which this player locked in Jinx.
fn locked_in() -> Game {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(QUEUES, queues(&[(400, "Draft Pick")]));
    game.hear(LOBBY, lobby(400));
    game.phase("ChampSelect");
    game.hear(CHAMPIONS, champions(&[(222, "Jinx"), (86, "Garen")]));
    let mut session = pick_turn();
    session["myTeam"][1]["championId"] = json!(222);
    finish(&mut session, MY_PICK, 222);
    game.hear(SELECT, session);
    game
}

fn jinx(elapsed_ms: u64) -> GameView {
    GameView {
        champion: Some(PlayedView {
            id: 222,
            name: "Jinx".into(),
            alias: "Jinx".into(),
        }),
        lane: Some(Lane::Bottom),
        mode: Some("Draft Pick".into()),
        elapsed_ms: Some(elapsed_ms),
        over: false,
    }
}

#[test]
fn a_game_has_the_champion_the_lane_the_mode_and_its_time() {
    let mut game = locked_in();
    assert_eq!(game.state().game, None);
    // League takes the champion select and the lobby away around the time the game starts.
    game.hear(SELECT, None::<Value>);
    game.hear(LOBBY, None::<Value>);
    game.phase("GameStart");
    assert_eq!(game.state().game, Some(jinx(0)));
    assert_eq!(game.phone.game, Some(jinx(0)));
    game.wait(65_000);
    game.phase("InProgress");
    assert_eq!(game.state().game, Some(jinx(65_000)));
}

#[test]
fn time_passing_is_no_change() {
    let mut game = locked_in();
    game.phase("InProgress");
    game.wait(65_000);
    let changes = game.phase("Reconnect");
    assert!(!changes.iter().any(|it| matches!(it, Change::Game(_))));
}

#[test]
fn it_ends_with_the_game() {
    for after in ["Lobby", "None", "Matchmaking"] {
        let mut game = locked_in();
        game.phase("InProgress");
        game.phase(after);
        assert_eq!(game.state().game, None, "{after}");
        assert_eq!(game.phone.game, None, "{after}");
    }
}

/// The phone shows how it went on the screens after it.
#[test]
fn its_time_stands_still_until_the_player_goes_back() {
    for after in ["PreEndOfGame", "WaitingForStats"] {
        let mut game = locked_in();
        game.phase("InProgress");
        game.wait(1_868_000);
        game.phase(after);
        let done = GameView {
            over: true,
            ..jinx(1_868_000)
        };
        assert_eq!(game.phone.game, Some(done.clone()), "{after}");
        game.wait(30_000);
        let changes = game.phase("EndOfGame");
        assert!(!changes.iter().any(|it| matches!(it, Change::Game(_))));
        assert_eq!(game.state().game, Some(done), "{after}");
        game.phase("Lobby");
        assert_eq!(game.phone.game, None, "{after}");
    }
}

#[test]
fn the_end_of_a_game_that_varsel_never_saw_has_nothing_to_say() {
    assert_eq!(Game::in_phase("EndOfGame").state().game, None);
}

/// League can close its client while the game runs, and open it again after.
#[test]
fn it_outlives_a_client_that_closes_during_the_game() {
    let mut game = locked_in();
    game.phase("InProgress");
    game.wait(60_000);
    game.close();
    assert_eq!(game.state().phase, Phase::LeagueClosed);
    game.wait(60_000);
    let version = String::new();
    game.apply(&LinkEvent::Connected { version });
    game.phase("InProgress");
    assert_eq!(game.state().game, Some(jinx(120_000)));
    game.close();
    let version = String::new();
    game.apply(&LinkEvent::Connected { version });
    game.phase("None");
    game.phase("InProgress");
    assert_eq!(game.state().game, Some(GameView::default()));
}

#[test]
fn a_game_that_was_running_already_has_nothing_to_say() {
    let mut game = Game::in_phase("InProgress");
    game.wait(60_000);
    assert_eq!(game.state().game, Some(GameView::default()));
}

/// The one before was dodged, so what was picked there doesn't count.
#[test]
fn a_pick_from_an_earlier_champion_select_is_gone() {
    let mut game = locked_in();
    game.phase("Matchmaking");
    game.phase("ReadyCheck");
    game.phase("ChampSelect");
    game.phase("InProgress");
    let state = game.state().game.unwrap();
    assert_eq!((state.champion, state.lane), (None, None));
    assert_eq!(state.mode.as_deref(), Some("Draft Pick"));
}

#[test]
fn the_recorded_game_starts_and_ends_once() {
    let changes = replayed("full-game").changes.into_iter();
    let games = changes.filter_map(|change| match change {
        Change::Game(game) => Some(game.map(|game| game.over)),
        _ => None,
    });
    assert_eq!(games.collect::<Vec<_>>(), [Some(false), Some(true), None]);
}
