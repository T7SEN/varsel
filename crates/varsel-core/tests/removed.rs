//! When somebody else takes the player out of a lobby. League's own window looks for `KICKED`.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{Game, lobby};
use serde_json::{Value, json};
use varsel_core::{LOBBY, NOTICES};

fn notice(id: &str, reason: &str) -> Value {
    json!({ "notificationId": id, "notificationReason": reason, "summonerIds": [], "timestamp": 1 })
}

fn in_a_lobby() -> Game {
    let mut game = Game::in_phase("Lobby");
    game.hear(NOTICES, json!([]));
    game.hear(LOBBY, lobby(400));
    game
}

#[test]
fn being_kicked_shows_once_the_lobby_is_gone_until_the_next_one() {
    let mut game = in_a_lobby();
    game.hear(NOTICES, json!([notice("1", "KICKED")]));
    assert!(!game.state().removed);
    // League's own window deletes the notice as soon as it has it.
    game.hear(NOTICES, json!([]));
    game.hear(LOBBY, None);
    game.phase("None");
    assert!(game.state().removed);
    assert_eq!(game.phone, game.state());

    game.phase("Lobby");
    game.hear(LOBBY, lobby(420));
    game.hear(LOBBY, None);
    game.phase("None");
    assert!(!game.state().removed);
}

#[test]
fn the_notice_can_come_after_the_lobby_is_gone() {
    let mut game = in_a_lobby();
    game.hear(LOBBY, None);
    game.phase("None");
    game.hear(NOTICES, json!([notice("1", "KICKED")]));
    assert!(game.state().removed);
}

#[test]
fn it_goes_away_after_five_minutes() {
    let mut game = in_a_lobby();
    game.phase("None");
    game.hear(NOTICES, json!([notice("1", "KICKED")]));
    game.wait(299_000);
    assert!(game.state().removed);
    game.wait(2_000);
    assert!(!game.state().removed);
    assert_eq!(game.phone, game.state());
}

/// League can use the same number again. The time tells them apart.
#[test]
fn a_second_time_counts_as_well_and_so_does_another_spelling() {
    let mut game = in_a_lobby();
    let at = |time: u64, reason: &str| {
        let mut notice = notice("0", reason);
        notice["timestamp"] = json!(time);
        json!([notice])
    };
    game.hear(NOTICES, at(1, "PartyDodged"));
    game.hear(NOTICES, at(2, "Kicked"));
    game.hear(LOBBY, None);
    game.phase("None");
    assert!(game.state().removed);
}

#[test]
fn an_old_notice_or_another_one_says_nothing() {
    let mut game = Game::in_phase("None");
    game.hear(NOTICES, json!([notice("1", "KICKED")]));
    game.hear(
        NOTICES,
        json!([notice("1", "KICKED"), notice("2", "PARTY_DODGED")]),
    );
    assert!(!game.state().removed);
    game.hear(NOTICES, None);
    game.hear(NOTICES, json!([notice("3", "KICKED")]));
    assert!(game.state().removed);
}
