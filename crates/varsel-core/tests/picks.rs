//! The two picks of a Swiftplay lobby, the way League described them on 2026-12-30.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{
    FRIEND, FRIEND_ID, Game, MY_ID, PICKS_OF_TWITCH, SWIFTPLAY, champions, empty_slot, lobby,
    owned_skin, page, perks, perks_text, queue, recommended, slot, spells, styles, swiftplay,
    twitch,
};
use serde_json::{Value, json};
use varsel_core::{CHAMPIONS, LOBBY, PAGES, PICKABLE, QUEUES, RUNES, SPELLS, TREES};
use varsel_protocol::{Action, ActionStatus, BlockView, Lane, LobbyPick, Runes, Spells};

fn runes(picks: &[i64]) -> Runes {
    Runes {
        tree: 8000,
        second: 8200,
        picks: picks.to_vec(),
    }
}

fn ahri() -> Value {
    slot(103, "JUNGLE", 103_001, [11, 4], json!(""))
}

/// A Swiftplay lobby with everything read.
fn opened(slots: &[Value]) -> Game {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, swiftplay(slots));
    game.hear(CHAMPIONS, champions(&[(29, "Twitch"), (103, "Ahri")]));
    game.hear(PICKABLE, json!([29, 103]));
    game.hear(SPELLS, spells());
    game.hear(RUNES, perks());
    game.hear(TREES, styles());
    game
}

fn picks(game: &Game) -> Option<Vec<LobbyPick>> {
    game.state().lobby.unwrap().picks
}

fn status(game: &Game, action: Action) -> ActionStatus {
    game.state().actions[&action]
}

fn blocks(game: &Game) -> Vec<String> {
    let blocks = game.state().lobby.unwrap().blocks.into_iter();
    let blocks = blocks.map(|block| match block {
        BlockView::Other { text } => text,
        other => panic!("{other:?}"),
    });
    blocks.collect()
}

fn restricted(slots: &[Value], codes: &[(&str, &[u64])]) -> Value {
    let mut lobby = swiftplay(slots);
    let codes = codes
        .iter()
        .map(|(code, who)| json!({ "restrictionCode": code, "summonerIds": who }));
    lobby["restrictions"] = codes.collect();
    lobby
}

#[test]
fn the_lobby_shows_both_picks_with_everything_on_them() {
    let game = opened(&[twitch(), ahri()]);
    let twitch = LobbyPick {
        champion: Some(29),
        lane: Some(Lane::Bottom),
        spells: Some(Spells {
            first: 7,
            second: 4,
        }),
        runes: Some(runes(&PICKS_OF_TWITCH)),
        skin: Some(29_000),
    };
    let ahri = LobbyPick {
        champion: Some(103),
        lane: Some(Lane::Jungle),
        spells: Some(Spells {
            first: 11,
            second: 4,
        }),
        runes: None,
        skin: Some(103_001),
    };
    assert_eq!(picks(&game).unwrap(), [twitch, ahri]);
    // Next to the player's name, like the lanes in any other mode.
    let lanes = &game.state().lobby.unwrap().members[0].lanes;
    assert_eq!(*lanes, [Lane::Bottom, Lane::Jungle]);
}

#[test]
fn a_pick_nobody_made_is_empty_and_there_are_always_two() {
    let empty = LobbyPick {
        lane: Some(Lane::Middle),
        ..LobbyPick::default()
    };
    let game = opened(&[empty_slot("MIDDLE")]);
    assert_eq!(picks(&game).unwrap(), [empty, LobbyPick::default()]);
    let odd = slot(29, "FILL", -1, [4, 0], json!("not runes"));
    let game = opened(&[odd]);
    let read = &picks(&game).unwrap()[0];
    assert_eq!((read.champion, read.skin), (Some(29), None));
    assert_eq!((read.spells, read.runes.clone()), (None, None));
}

#[test]
fn other_modes_have_no_picks_even_if_league_still_lists_them() {
    let mut game = Game::in_phase("Lobby");
    let mut lobby = lobby(400);
    lobby["localMember"]["playerSlots"] = json!([twitch()]);
    game.hear(LOBBY, lobby);
    assert_eq!(picks(&game), None);
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::NotNow);
    assert!(!game.tracker.wants_champions());
}

#[test]
fn what_there_is_to_pick_shows_in_a_swiftplay_lobby_and_is_gone_with_it() {
    let mut game = opened(&[twitch(), ahri()]);
    assert!(game.tracker.wants_champions());
    assert_eq!(game.tracker.pick_queue(), Some(SWIFTPLAY));
    let state = game.state();
    assert_eq!(state.champions.len(), 2);
    let names: Vec<_> = state.spells.iter().map(|spell| &spell.name).collect();
    assert_eq!(names, ["Flash", "Heal", "Smite", "Ignite"]);
    assert_eq!(state.rune_book.trees.len(), 2);
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::Ready);
    // The pages can be used here, but not changed.
    game.hear(PAGES, json!([page(1, "Mine", &PICKS_OF_TWITCH)]));
    assert_eq!(game.state().runes.pages.len(), 1);
    assert_eq!(status(&game, Action::RunesPick), ActionStatus::NotNow);

    game.phase("Matchmaking");
    let state = game.state();
    assert!(state.champions.is_empty() && state.spells.is_empty());
    assert!(state.runes.pages.is_empty() && state.rune_book.trees.is_empty());
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::NotNow);
    assert_eq!(game.tracker.pick_queue(), None);
    // They are read again in the next one, because the player may have more by then.
    game.phase("Lobby");
    assert!(game.state().champions.is_empty());
    assert_eq!(game.tracker.pick_queue(), Some(SWIFTPLAY));
    assert_eq!(game.phone, game.state());
}

#[test]
fn a_pick_cannot_change_before_everything_is_read() {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, swiftplay(&[twitch(), ahri()]));
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::NotNow);
    game.hear(CHAMPIONS, champions(&[(29, "Twitch")]));
    game.hear(PICKABLE, json!([29]));
    game.hear(SPELLS, spells());
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::NotNow);
    game.hear(RUNES, perks());
    game.hear(TREES, styles());
    assert_eq!(status(&game, Action::LobbyPicks), ActionStatus::Ready);
}

#[test]
fn what_the_player_looks_at_gets_its_runes_and_skins() {
    let mut game = opened(&[twitch(), ahri()]);
    assert_eq!(game.tracker.wants_recommended(), None);
    let looks = (29, Some(Lane::Bottom));
    let changes = game.tracker.look_at(Some(looks));
    game.note(changes);
    assert_eq!(game.tracker.wants_recommended(), Some(looks));
    game.recommend(looks, json!([recommended("BOTTOM", &PICKS_OF_TWITCH)]));
    let skins = json!([
        owned_skin(29_000, "Twitch", true, &[]),
        owned_skin(29_001, "Kingpin Twitch", false, &[]),
        owned_skin(
            29_002,
            "Whistler Village Twitch",
            true,
            &[(29_010, true), (29_011, false)]
        ),
    ]);
    let usual = perks_text(&PICKS_OF_TWITCH);
    let changes = game.tracker.dress(looks, &usual, &skins);
    game.note(changes);

    let state = game.state();
    assert_eq!(state.runes.recommended, [runes(&PICKS_OF_TWITCH)]);
    assert_eq!(state.runes.usual, Some(runes(&PICKS_OF_TWITCH)));
    let skins: Vec<_> = state
        .skins
        .iter()
        .map(|skin| (skin.id, skin.owned))
        .collect();
    assert_eq!(skins, [(29_000, true), (29_002, true), (29_001, false)]);
    let chromas: Vec<_> = state.skins[1].chromas.iter().map(|one| one.id).collect();
    assert_eq!(chromas, [29_010]);

    // Another champion has other ones.
    let changes = game.tracker.look_at(Some((103, Some(Lane::Middle))));
    game.note(changes);
    let state = game.state();
    assert!(state.skins.is_empty() && state.runes.recommended.is_empty());
    assert_eq!(state.runes.usual, None);
    // An answer that comes too late is for something nobody looks at anymore.
    let changes = game.tracker.dress(
        looks,
        &usual,
        &json!([owned_skin(29_000, "Twitch", true, &[])]),
    );
    game.note(changes);
    assert!(game.state().skins.is_empty());
    assert_eq!(game.phone, game.state());
}

#[test]
fn looking_at_something_ends_with_the_lobby() {
    let mut game = opened(&[twitch(), ahri()]);
    game.tracker.look_at(Some((29, Some(Lane::Bottom))));
    game.phase("Matchmaking");
    game.phase("Lobby");
    assert_eq!(game.tracker.wants_recommended(), None);
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, lobby(400));
    game.tracker.look_at(Some((29, None)));
    assert_eq!(game.tracker.wants_recommended(), None);
}

/// League says that a Swiftplay queue can start while it lists what is wrong with the picks.
#[test]
fn picks_league_does_not_want_stop_the_queue_and_say_why() {
    let mut game = opened(&[twitch(), ahri()]);
    assert_eq!(status(&game, Action::QueueStart), ActionStatus::Ready);
    let me: &[u64] = &[MY_ID.0];
    let friend: &[u64] = &[FRIEND_ID.0];
    let says = [
        (
            "QPPlayerScarcePositionCoverageRestriction",
            me,
            "One of your lanes has to be Jungle or Support right now.",
        ),
        (
            "QPPlayerScarcePositionCoverageRestriction",
            friend,
            "Everyone needs Jungle or Support as one of their lanes right now.",
        ),
        (
            "QPPlayerPositionCoverageRestriction",
            me,
            "Your two picks need different lanes.",
        ),
        (
            "QPInvalidNumberOfPlayerSlotsRestriction",
            friend,
            "Someone in your group hasn't made both picks yet.",
        ),
        (
            "QPInvalidChampionSelectionRestriction",
            friend,
            "Someone in your group hasn't made both picks yet.",
        ),
    ];
    for (code, who, text) in says {
        game.hear(LOBBY, restricted(&[twitch(), ahri()], &[(code, who)]));
        game.wait(600);
        assert_eq!(status(&game, Action::QueueStart), ActionStatus::NotNow);
        assert_eq!(blocks(&game), [text], "{code}");
    }
    // With no list of lanes, it can't name them.
    let mut unknown = restricted(&[twitch(), ahri()], &[(says[0].0, me)]);
    unknown["scarcePositions"] = json!([]);
    game.hear(LOBBY, unknown);
    assert_eq!(
        blocks(&game),
        ["One of your lanes has to be one that's in demand right now."]
    );
}

/// The button already says so.
#[test]
fn a_missing_pick_of_the_player_gives_no_other_reason() {
    let codes: &[(&str, &[u64])] = &[
        ("QPInvalidNumberOfPlayerSlotsRestriction", &[MY_ID.0]),
        ("QPInvalidChampionSelectionRestriction", &[MY_ID.0]),
    ];
    let mut game = opened(&[twitch(), empty_slot("MIDDLE")]);
    game.hear(LOBBY, restricted(&[twitch(), empty_slot("MIDDLE")], codes));
    assert!(blocks(&game).is_empty());
    assert_eq!(status(&game, Action::QueueStart), ActionStatus::NotNow);
}

/// Before League has listed anything, the player's own picks can tell.
#[test]
fn the_queue_waits_for_both_picks() {
    let game = opened(&[twitch(), empty_slot("MIDDLE")]);
    assert_eq!(status(&game, Action::QueueStart), ActionStatus::NotNow);
    let game = opened(&[]);
    assert_eq!(status(&game, Action::QueueStart), ActionStatus::NotNow);
}

#[test]
fn a_friends_lanes_come_from_their_picks() {
    let mut lobby = swiftplay(&[twitch(), ahri()]);
    let friend = json!({
        "puuid": FRIEND,
        "summonerId": FRIEND_ID.0,
        "summonerName": "",
        "playerSlots": [slot(29, "TOP", 0, [4, 7], json!("")), empty_slot("")],
    });
    lobby["members"].as_array_mut().unwrap().push(friend);
    let mut game = Game::in_phase("Lobby");
    game.hear(
        QUEUES,
        json!([queue(SWIFTPLAY, "Swiftplay", "kSummonersRift", 1)]),
    );
    game.hear(LOBBY, lobby);
    assert_eq!(game.state().lobby.unwrap().members[1].lanes, [Lane::Top]);
}
