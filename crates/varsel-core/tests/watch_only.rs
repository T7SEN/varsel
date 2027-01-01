//! The switch on the PC that lets phones see everything and tap nothing.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::collections::BTreeSet;

use common::{Game, ban_turn, check, friend, lobby};
use serde_json::json;
use varsel_core::{FRIENDS, LOBBY, READY_CHECK, SELECT};
use varsel_protocol::{Action, ActionStatus, Phase};

fn ready(game: &Game) -> usize {
    let actions = game.state().actions;
    let ready = actions.values().filter(|it| **it == ActionStatus::Ready);
    ready.count()
}

#[test]
fn a_phone_that_only_watches_sees_the_same_and_can_do_nothing() {
    for (phase, path, body) in [
        ("Lobby", LOBBY, lobby(400)),
        ("ReadyCheck", READY_CHECK, check("InProgress", "None", 2)),
        ("ChampSelect", SELECT, ban_turn()),
    ] {
        let mut game = Game::in_phase(phase);
        game.hear(path, body);
        let before = game.state();
        assert!(ready(&game) > 0, "{phase}");
        let changes = game.tracker.watch_only(true);
        game.note(changes);
        assert_eq!(ready(&game), 0, "{phase}");
        let state = game.state();
        assert!(state.watch_only);
        assert_eq!(game.phone, state);
        assert_eq!(state.phase, before.phase);
        assert_eq!(state.moment, before.moment);
        assert_eq!(state.lobby, before.lobby);
        assert_eq!(state.champ_select, before.champ_select);
        assert_eq!(state.ready_check, before.ready_check);
        let changes = game.tracker.watch_only(false);
        game.note(changes);
        assert_eq!(game.state(), before);
    }
}

#[test]
fn nobody_can_be_invited_from_a_phone_that_only_watches() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.hear(FRIENDS, json!([friend(7, "Juniper", "chat", "outOfGame")]));
    assert_eq!(game.state().friends.len(), 1);
    game.tracker.watch_only(true);
    assert!(!game.tracker.wants_friends());
    assert!(game.state().friends.is_empty());
}

#[test]
fn what_is_broken_in_this_patch_still_says_so() {
    let mut game = Game::in_phase("NoLobby");
    let off = BTreeSet::from([Action::QueueStart]);
    game.tracker.switch_off(off, None);
    game.tracker.watch_only(true);
    let status = game.state().actions[&Action::QueueStart];
    assert_eq!(status, ActionStatus::OffThisPatch);
}

/// The switch belongs to Varsel, so it stays when League opens again.
#[test]
fn it_stays_when_league_closes() {
    let mut game = Game::in_phase("Lobby");
    game.tracker.watch_only(true);
    game.close();
    assert_eq!(game.state().phase, Phase::LeagueClosed);
    assert!(game.state().watch_only);
}
