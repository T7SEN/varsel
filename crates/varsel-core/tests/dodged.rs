//! What the phone says after somebody left champion select. League's search data still says who
//! it was, even long after that.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{FRIEND_ID, Game, MY_ID, lobby, lobby_with_friend, recording, search};
use serde_json::{Value, json};
use varsel_core::{LOBBY, SEARCH};
use varsel_protocol::{Dodged, Phase};

fn after(seconds: u64, who: &str, player: u64) -> Value {
    let mut search = search(seconds);
    search["dodgeData"] = json!({ "dodgerId": player, "state": who });
    search
}

/// The lobby is in champion select, after 15 seconds in the queue.
fn selecting(lobby: Value) -> Game {
    let mut game = Game::in_phase("Matchmaking");
    game.hear(LOBBY, lobby);
    game.hear(SEARCH, after(15, "Invalid", 0));
    game.phase("ReadyCheck");
    game.phase("ChampSelect");
    game
}

#[test]
fn a_stranger_who_left_shows_in_the_queue_for_a_minute() {
    let mut game = selecting(lobby(400));
    game.phase("Matchmaking");
    game.hear(SEARCH, after(15, "StrangerDodged", 0));
    assert_eq!(game.state().dodged, Some(Dodged::Stranger));
    assert_eq!(game.phone.dodged, game.state().dodged);
    game.wait(59_000);
    assert!(game.state().dodged.is_some());
    game.wait(2_000);
    assert_eq!(game.state().dodged, None);
    assert_eq!(game.phone.dodged, None);
    // League goes on saying it.
    game.hear(SEARCH, after(77, "StrangerDodged", 0));
    assert_eq!(game.state().dodged, None);
}

#[test]
fn a_friend_who_left_is_named_in_the_lobby() {
    let mut lobby = lobby_with_friend(400);
    lobby["members"][1]["summonerName"] = json!("Old Thistlewood");
    let mut game = selecting(lobby);
    game.phase("Lobby");
    game.hear(SEARCH, after(15, "PartyDodged", FRIEND_ID.0));
    let name = "Old Thistlewood".to_owned();
    assert_eq!(game.state().dodged, Some(Dodged::Friend { name }));
    game.phase("Matchmaking");
    assert_eq!(game.state().dodged, None);
}

#[test]
fn league_can_say_it_before_the_phase() {
    let mut game = selecting(lobby_with_friend(400));
    game.hear(SEARCH, after(15, "PartyDodged", FRIEND_ID.0));
    assert_eq!(game.state().dodged, None);
    game.phase("Lobby");
    assert!(matches!(game.state().dodged, Some(Dodged::Friend { .. })));
}

#[test]
fn players_who_left_themselves_know_it() {
    let mut game = selecting(lobby(400));
    game.phase("Lobby");
    game.hear(SEARCH, after(15, "PartyDodged", MY_ID.0));
    assert_eq!(game.state().dodged, None);
}

/// The match after a dodge is often not accepted, or gets as far as the game.
#[test]
fn an_old_dodge_is_not_said_again() {
    let mut game = selecting(lobby(400));
    game.phase("Matchmaking");
    game.hear(SEARCH, after(15, "StrangerDodged", 0));
    game.phase("ReadyCheck");
    assert_eq!(game.state().dodged, None);
    game.hear(SEARCH, after(20, "StrangerDodged", 0));
    game.phase("Matchmaking");
    game.hear(SEARCH, after(21, "StrangerDodged", 0));
    assert_eq!(game.state().dodged, None);

    game.phase("ReadyCheck");
    game.phase("ChampSelect");
    for phase in ["InProgress", "EndOfGame", "Lobby"] {
        game.phase(phase);
        game.hear(SEARCH, after(21, "StrangerDodged", 0));
        assert_eq!(game.state().dodged, None, "{phase}");
    }
}

#[test]
fn the_recorded_dodge_is_said_once() {
    let mut game = Game::closed();
    let mut said = Vec::new();
    game.replay(&recording("full-game"), |game, _| {
        let state = game.state();
        if state.dodged.is_some() && said.last() != Some(&(state.phase, state.moment.clone())) {
            said.push((state.phase, state.moment));
        }
    });
    let phases: Vec<_> = said.into_iter().map(|(phase, _)| phase).collect();
    assert_eq!(phases, [Phase::InQueue]);
}
