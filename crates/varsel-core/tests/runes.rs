//! Rune pages in champion select: what the phone is told about them.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{
    Game, MY_PICK, RECOMMENDED, ban_turn, finish, page, perks, pick_turn, recommended, recording,
    styles,
};
use serde_json::{Value, json};
use varsel_core::{CURRENT_PAGE, PAGES, RUNES, SELECT, SLOTS, TREES};
use varsel_protocol::{Action, ActionStatus, Lane, Runes, RunesView};

const TWITCH: i64 = 29;
/// What `common::page` has in it.
const PICKS: [i64; 9] = [8005, 8009, 9104, 8017, 8236, 8233, 5005, 5008, 5011];

fn selecting(session: Value) -> Game {
    let mut game = Game::in_phase("ChampSelect");
    game.hear(RUNES, perks());
    game.hear(TREES, styles());
    game.hear(
        PAGES,
        json!([page(1, "Crit", &PICKS), page(2, "Poke", &PICKS)]),
    );
    game.hear(CURRENT_PAGE, page(2, "Poke", &PICKS));
    game.hear(SLOTS, json!({ "canAddCustomPage": true }));
    game.hear(SELECT, session);
    game
}

fn view(game: &Game) -> RunesView {
    game.state().runes
}

fn ready(game: &Game, action: Action) -> bool {
    game.state().actions[&action] == ActionStatus::Ready
}

/// The player shows Twitch as their pick.
fn wants_twitch() -> Value {
    let mut body = ban_turn();
    body["myTeam"][1]["championPickIntent"] = json!(TWITCH);
    body
}

#[test]
fn the_pages_are_only_sent_in_champion_select() {
    let mut game = selecting(ban_turn());
    let runes = view(&game);
    let pages: Vec<_> = (runes.pages.iter())
        .map(|page| (page.id, page.name.as_str(), page.valid))
        .collect();
    assert_eq!(pages, [(1, "Crit", true), (2, "Poke", true)]);
    assert_eq!((runes.current, runes.has_room), (Some(2), true));
    let picks = PICKS.to_vec();
    let (tree, second) = (8000, 8200);
    assert_eq!(
        runes.pages[0].runes,
        Runes {
            tree,
            second,
            picks
        }
    );
    for action in [Action::RunesPick, Action::RunesSave, Action::RunesDelete] {
        assert!(ready(&game, action), "{action:?}");
    }
    game.phase("InProgress");
    let state = game.state();
    assert_eq!(state.runes, RunesView::default());
    assert_eq!(state.rune_book, Default::default());
    assert!(!ready(&game, Action::RunesPick));
}

#[test]
fn the_current_page_comes_from_its_own_message() {
    let mut game = selecting(ban_turn());
    // League often sends the list first, with the old mark in it.
    let mut old = page(1, "Crit", &PICKS);
    old["current"] = json!(true);
    game.hear(PAGES, json!([old, page(2, "Poke", &PICKS)]));
    assert_eq!(view(&game).current, Some(2));
    game.hear(CURRENT_PAGE, page(1, "Crit", &PICKS));
    assert_eq!(view(&game).current, Some(1));
}

#[test]
fn a_recorded_page_change_is_followed() {
    let mut game = Game::closed();
    let mut seen = Vec::new();
    game.replay(&recording("custom-select"), |game, (_, path, body)| {
        let body = body.as_ref().filter(|_| path == CURRENT_PAGE);
        let current = game.state().runes.current;
        if let (Some(body), Some(current)) = (body, current) {
            assert_eq!(body["id"], current);
            seen.push(current);
        }
    });
    seen.dedup();
    assert!(seen.len() > 1, "{seen:?}");
}

#[test]
fn the_book_has_every_rune_without_tags() {
    let game = selecting(ban_turn());
    let book = game.state().rune_book;
    let precision = &book.trees[0];
    assert_eq!((precision.id, precision.name.as_str()), (8000, "Precision"));
    assert_eq!(precision.icon, "Styles/7201_Precision.png");
    assert_eq!(precision.seconds, [8200]);
    assert_eq!(precision.rows.len(), 7);
    assert_eq!(precision.rows[1], [8009, 9101]);
    let tempo = book.runes.iter().find(|rune| rune.id == 8005).unwrap();
    assert_eq!(tempo.name, "Press the Attack");
    assert_eq!(
        tempo.text,
        "Hit 3 times & deal 40\u{a0}more damage. Then wait."
    );
    // One that no tree has isn't sent.
    assert!(!book.runes.iter().any(|rune| rune.id == 7000));
    // Half a book counts as none.
    let mut game = Game::in_phase("ChampSelect");
    game.hear(TREES, styles());
    game.hear(SELECT, ban_turn());
    assert_eq!(game.state().rune_book, Default::default());
    assert!(!ready(&game, Action::RunesSave));
}

#[test]
fn the_trees_are_in_the_order_league_shows_them() {
    let mut list = styles();
    let tree = list["styles"][0].clone();
    // The order in League's file, with a new one at the end.
    let ids = [8400, 9000, 8100, 8000, 8200, 8300];
    let trees = ids.map(|id| {
        let mut tree = tree.clone();
        tree["id"] = json!(id);
        tree
    });
    list["styles"] = json!(trees);
    let mut game = Game::in_phase("ChampSelect");
    game.hear(RUNES, perks());
    game.hear(TREES, list);
    game.hear(SELECT, ban_turn());
    let trees = game.state().rune_book.trees;
    let ids: Vec<i64> = trees.iter().map(|tree| tree.id).collect();
    assert_eq!(ids, [8000, 8100, 8200, 8400, 8300, 9000]);
}

#[test]
fn a_picture_can_only_come_from_the_rune_folder() {
    let mut game = Game::in_phase("ChampSelect");
    let mut list = perks();
    let paths = [
        "/lol-game-data/assets/v1/perk-images/../../x.png",
        "https://example.com/x.png",
        "/lol-game-data/assets/v1/perk-images/a\"b.png",
    ];
    for (rune, path) in list.as_array_mut().unwrap().iter_mut().zip(paths) {
        rune["iconPath"] = json!(path);
    }
    game.hear(RUNES, list);
    game.hear(TREES, styles());
    game.hear(SELECT, ban_turn());
    let runes = game.state().rune_book.runes;
    let without = runes.iter().filter(|rune| rune.icon.is_empty()).count();
    assert_eq!(without, 3);
}

#[test]
fn a_page_that_cannot_be_used_is_marked() {
    let mut game = selecting(ban_turn());
    let mut broken = page(3, "Broken", &PICKS);
    broken["isValid"] = json!(false);
    let mut fixed = page(50, "Preset", &PICKS);
    fixed["isEditable"] = json!(false);
    fixed["isDeletable"] = json!(false);
    let mut temporary = page(4, "Recommended", &PICKS);
    temporary["isTemporary"] = json!(true);
    game.hear(PAGES, json!([broken, fixed, temporary]));
    let pages = view(&game).pages;
    let seen: Vec<_> = (pages.iter())
        .map(|page| (page.valid, page.can_edit, page.can_delete, page.recommended))
        .collect();
    assert_eq!(
        seen,
        [
            (false, true, true, false),
            (true, false, false, false),
            (true, true, true, true),
        ]
    );
}

// Recommended pages

#[test]
fn recommended_runes_are_for_the_champion_on_screen() {
    let mut game = selecting(ban_turn());
    assert_eq!(game.tracker.wants_recommended(), None);
    game.hear(SELECT, wants_twitch());
    let twitch = (TWITCH, Some(Lane::Bottom));
    assert_eq!(game.tracker.wants_recommended(), Some(twitch));
    assert!(!ready(&game, Action::RunesUse));

    let list = json!([recommended("BOTTOM", &RECOMMENDED)]);
    game.recommend(twitch, list.clone());
    assert_eq!(view(&game).recommended.len(), 1);
    assert_eq!(view(&game).recommended[0].picks, RECOMMENDED);
    assert!(ready(&game, Action::RunesUse));

    // The answer for the one before comes too late.
    let mut body = pick_turn();
    body["myTeam"][1]["championPickIntent"] = json!(3);
    game.hear(SELECT, body);
    assert_eq!(view(&game).recommended, []);
    game.recommend(twitch, list);
    assert_eq!(view(&game).recommended, []);
    assert!(!ready(&game, Action::RunesUse));
}

#[test]
fn recommended_runes_show_the_lane_league_answered_for() {
    let mut game = selecting(wants_twitch());
    let twitch = (TWITCH, Some(Lane::Bottom));
    assert_eq!(view(&game).recommended_lane, None);
    game.recommend(twitch, json!([recommended("MIDDLE", &RECOMMENDED)]));
    assert_eq!(view(&game).recommended_lane, Some(Lane::Middle));
}

#[test]
fn recommended_runes_that_do_not_fit_are_left_out() {
    let mut game = selecting(wants_twitch());
    let mut half = recommended("BOTTOM", &RECOMMENDED);
    half["perks"].as_array_mut().unwrap().pop();
    let good = recommended("BOTTOM", &RECOMMENDED);
    let list = json!([half, good, good]);
    game.recommend((TWITCH, Some(Lane::Bottom)), list);
    // The same one twice is shown once.
    assert_eq!(view(&game).recommended.len(), 1);
}

#[test]
fn when_the_match_loads_the_runes_are_closed() {
    let mut body = pick_turn();
    finish(&mut body, MY_PICK, TWITCH);
    body["timer"] = common::timer("GAME_STARTING", 0, 9);
    let mut game = selecting(body);
    let list = json!([recommended("BOTTOM", &RECOMMENDED)]);
    game.recommend((TWITCH, Some(Lane::Bottom)), list);
    for action in [
        Action::RunesPick,
        Action::RunesUse,
        Action::RunesSave,
        Action::RunesDelete,
    ] {
        assert!(!ready(&game, action), "{action:?}");
    }
}
