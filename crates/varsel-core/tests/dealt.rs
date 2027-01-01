//! Champion select in ARAM, where League deals each player a few champions.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{
    Game, chosen, dealt, finish, lobby, perks, pick_turn, recording, styles, swaps, timer,
};
use serde_json::{Value, json};
use varsel_core::{
    CARDS, CURRENT_PAGE, GAMEFLOW, LOBBY, PAGES, QUEUES, RUNES, SELECT, SPELLS, TREES,
};
use varsel_lcu::Map;
use varsel_protocol::{
    Action, ActionStatus, ChampSelectView, Late, Phase, SwapKind, SwapState, SwapView, Turn,
};

fn selecting(session: Value) -> Game {
    let mut game = Game::in_phase("ChampSelect");
    game.hear(SELECT, session);
    game
}

fn view(game: &Game) -> ChampSelectView {
    game.state().champ_select.unwrap()
}

fn cards(game: &Game) -> Vec<i64> {
    view(game).dealt.unwrap().cards
}

fn bench(game: &Game) -> Vec<i64> {
    view(game).dealt.unwrap().bench
}

fn ready(game: &Game, action: Action) -> bool {
    game.state().actions[&action] == ActionStatus::Ready
}

/// Which of select, ban, lock and take can be used.
fn picks(game: &Game) -> [bool; 4] {
    use Action::*;
    [
        ChampSelectSelect,
        ChampSelectBan,
        ChampSelectLock,
        ChampSelectTake,
    ]
    .map(|action| ready(game, action))
}

fn in_lobby(mode: &str) -> Value {
    let mut body = lobby(450);
    body["gameConfig"]["gameMode"] = json!(mode);
    body
}

/// What League says about the game, and whether it's played without runes.
fn gameflow(suppressed: Option<bool>) -> Value {
    let properties = suppressed.map(|off| json!({ "suppressRunesMasteriesPerks": off }));
    json!({ "map": { "properties": properties } })
}

// Turns

#[test]
fn a_recorded_mode_with_cards_has_its_turns_in_order() {
    let choose = (Turn::Pick, [false, false, true, false]);
    let wait = (Turn::Wait, [false; 4]);
    let finish = (Turn::Finish, [false, false, false, true]);
    // In the second one, the time ran out and League chose a card itself.
    let cases = [
        (
            "mayhem-select",
            vec![choose, wait, finish],
            vec![25, 421, 77],
            266,
        ),
        ("aram-select", vec![choose, finish], vec![268, 121], 112),
    ];
    for (name, expected, dealt, last) in cases {
        let mut game = Game::closed();
        let mut turns = Vec::new();
        let mut end = None;
        game.replay(&recording(name), |game, _| {
            let Some(select) = game.state().champ_select else {
                return;
            };
            assert!(game.state().champ_select_on_phone);
            let turn = (select.turn, picks(game));
            // The champions are gone from League's list just before the game loads.
            if turns.last() != Some(&turn) && select.remaining_ms != Some(0) {
                turns.push(turn);
            }
            let me = select.mine.iter().find(|seat| seat.is_me).unwrap();
            assert_eq!(me.locked, select.turn != Turn::Pick);
            assert_eq!(me.locked, me.champion.is_some());
            let cards = select.dealt.unwrap().cards;
            assert!(cards == dealt || cards.is_empty(), "{cards:?}");
            end = me.champion;
        });
        assert_eq!(turns, expected, "{name}");
        assert_eq!(end, Some(last), "{name}");
    }
}

#[test]
fn the_cards_can_come_before_or_after_the_session() {
    let mut game = Game::in_phase("ReadyCheck");
    game.hear(CARDS, json!([25, 77]));
    game.hear(SELECT, dealt());
    game.phase("ChampSelect");
    assert_eq!(cards(&game), [25, 77]);

    let mut game = selecting(dealt());
    assert!(cards(&game).is_empty());
    assert_eq!(view(&game).late, Late::Unknown);
    game.hear(CARDS, json!([25, 77]));
    assert_eq!(cards(&game), [25, 77]);
    // The next champion select starts without the ones from this one.
    game.phase("None");
    game.hear(SELECT, dealt());
    game.phase("ChampSelect");
    assert!(cards(&game).is_empty());
}

#[test]
fn a_card_league_chose_itself_counts_as_locked() {
    let mut body = chosen(&[25]);
    for step in body["actions"][0].as_array_mut().unwrap() {
        step["championId"] = json!(0);
    }
    let game = selecting(body);
    let select = view(&game);
    let seats: Vec<_> = select
        .mine
        .iter()
        .map(|seat| (seat.champion, seat.locked))
        .collect();
    assert_eq!(seats, [(Some(3), true), (Some(29), true)]);
    assert_eq!(select.chosen, Some(29));
}

#[test]
fn a_champion_can_be_taken_once_everyone_has_chosen() {
    let mut body = dealt();
    body["benchChampions"] = json!([{ "championId": 25 }]);
    assert_eq!(bench(&selecting(body.clone())), [25]);
    assert!(!ready(&selecting(body), Action::ChampSelectTake));
    let mut waiting = chosen(&[25, 77]);
    waiting["timer"] = timer("BAN_PICK", 5_000, 2);
    let mut game = selecting(waiting);
    assert_eq!(view(&game).turn, Turn::Wait);
    assert!(!ready(&game, Action::ChampSelectTake));
    game.hear(SELECT, chosen(&[25, 77]));
    assert_eq!(bench(&game), [25, 77]);
    assert!(ready(&game, Action::ChampSelectTake));
    game.hear(SELECT, chosen(&[]));
    assert!(!ready(&game, Action::ChampSelectTake));
    let mut body = chosen(&[25]);
    body["timer"] = timer("GAME_STARTING", 0, 9);
    game.hear(SELECT, body);
    assert!(!ready(&game, Action::ChampSelectTake));
}

// Trades

fn trades(list: &[(i64, i64, &str)]) -> Value {
    let mut body = chosen(&[25]);
    body["trades"] = swaps(list);
    body
}

fn trade(game: &Game) -> Option<(i64, SwapState)> {
    let swaps = &view(game).mine[0].swaps;
    assert!(swaps.iter().all(|swap| swap.kind == SwapKind::Champion));
    swaps
        .first()
        .map(|SwapView { id, state, .. }| (*id, *state))
}

#[test]
fn a_teammate_who_said_no_is_marked_until_a_champion_changes() {
    let mut game = selecting(trades(&[(0, 9, "AVAILABLE")]));
    game.hear(SELECT, trades(&[(0, 9, "SENT")]));
    assert_eq!(trade(&game), Some((9, SwapState::Asked)));
    game.hear(SELECT, trades(&[(0, 9, "INVALID")]));
    assert_eq!(trade(&game), Some((9, SwapState::Declined)));
    assert!(!ready(&game, Action::SwapAsk));
    // Something else happens.
    let mut body = trades(&[(0, 9, "INVALID")]);
    body["benchChampions"] = json!([]);
    game.hear(SELECT, body);
    assert_eq!(trade(&game), Some((9, SwapState::Declined)));
    // Another champion on either side brings a new number.
    game.hear(SELECT, trades(&[(0, 12, "INVALID")]));
    assert_eq!(trade(&game), None);
    game.hear(SELECT, trades(&[(0, 12, "AVAILABLE")]));
    assert_eq!(trade(&game), Some((12, SwapState::Ready)));
    // One that was taken back can be asked for again.
    game.hear(SELECT, trades(&[(0, 12, "SENT")]));
    game.hear(SELECT, trades(&[(0, 12, "AVAILABLE")]));
    assert_eq!(trade(&game), Some((12, SwapState::Ready)));
    // The ones that are only waiting said nothing.
    game.hear(SELECT, trades(&[(0, 12, "INVALID")]));
    assert_eq!(trade(&game), None);
}

// Runes and spells

fn with_runes(mode: &str, suppressed: Option<bool>) -> Game {
    let mut game = Game::in_phase("Lobby");
    game.hear(LOBBY, in_lobby(mode));
    game.phase("ChampSelect");
    game.hear(SELECT, chosen(&[]));
    game.hear(RUNES, perks());
    game.hear(TREES, styles());
    game.hear(PAGES, json!([common::page(7, "Azir poke", &[])]));
    game.hear(CURRENT_PAGE, json!({ "id": 7 }));
    game.hear(GAMEFLOW, gameflow(suppressed));
    game
}

#[test]
fn a_mode_without_runes_offers_none() {
    let cases = [
        ("KIWI", Some(true), false),
        ("ARAM", Some(false), true),
        // League can leave this out. Then the mode tells.
        ("KIWI", None, false),
        ("ARAM", None, true),
        // Riot can change its mind.
        ("KIWI", Some(false), true),
        ("ARAM", Some(true), false),
    ];
    for (mode, suppressed, runes) in cases {
        let game = with_runes(mode, suppressed);
        let state = game.state();
        assert_eq!(view(&game).has_runes, runes, "{mode} {suppressed:?}");
        assert_eq!(!state.runes.pages.is_empty(), runes);
        assert_eq!(!state.rune_book.trees.is_empty(), runes);
        assert_eq!(ready(&game, Action::RunesSave), runes);
        assert_eq!(ready(&game, Action::RunesPick), runes);
        assert_eq!(game.tracker.wants_recommended().is_some(), runes);
    }
}

#[test]
fn runes_on_the_abyss_are_their_own() {
    let mut game = with_runes("ARAM", Some(false));
    assert_eq!(game.tracker.wants_recommended(), Some((29, None)));
    assert_eq!(game.tracker.map(), Map::Abyss);
    let mut body = pick_turn();
    finish(&mut body, common::MY_PICK, 29);
    game.hear(LOBBY, in_lobby("CLASSIC"));
    game.hear(SELECT, body);
    assert_eq!(game.tracker.map(), Map::Rift);
}

#[test]
fn each_mode_has_its_own_spells() {
    let spell = |id: i64, modes: &[&str]| json!({ "id": id, "name": "Spell", "gameModes": modes, "summonerLevel": 1 });
    let all = json!([
        spell(3, &["ARAM", "CLASSIC"]),
        spell(4, &["ARAM", "CLASSIC", "KIWI"]),
        spell(11, &["CLASSIC"]),
        spell(32, &["ARAM", "KIWI"]),
    ]);
    let spells = |mode: Option<&str>| -> Vec<i64> {
        let mut game = Game::in_phase("Lobby");
        if let Some(mode) = mode {
            game.hear(LOBBY, in_lobby(mode));
        }
        game.phase("ChampSelect");
        game.hear(SELECT, dealt());
        game.hear(SPELLS, all.clone());
        assert_eq!(game.state().phase, Phase::ChampSelect);
        assert!(ready(&game, Action::ChampSelectSpells));
        let spells = game.state().spells;
        spells.iter().map(|spell| spell.id).collect()
    };
    assert_eq!(spells(Some("ARAM")), [3, 4, 32]);
    assert_eq!(spells(Some("KIWI")), [4, 32]);
    // Without a word from League about the mode, the cards say enough.
    assert_eq!(spells(None), [3, 4, 32]);
}

// Modes

#[test]
fn a_custom_game_with_other_rules_stays_on_the_pc() {
    type Change = fn(&mut Value);
    let cases: [(&str, Change); 6] = [
        ("no bench", |s| s["benchEnabled"] = json!(false)),
        ("no cards", |s| s["allowSubsetChampionPicks"] = json!(false)),
        ("the same pick twice", |s| {
            s["allowDuplicatePicks"] = json!(true)
        }),
        ("watching", |s| s["isSpectating"] = json!(true)),
        ("bans", |s| s["actions"][0][0]["type"] = json!("ban")),
        ("no pick", |s| {
            s["actions"][0][1]["actorCellId"] = json!(0);
        }),
    ];
    for (name, change) in cases {
        let mut body = dealt();
        change(&mut body);
        let game = selecting(body);
        assert!(!game.state().champ_select_on_phone, "{name}");
        assert_eq!(game.state().champ_select, None, "{name}");
        assert_eq!(picks(&game), [false; 4], "{name}");
    }
}

#[test]
fn the_mode_has_to_fit_the_kind_of_champion_select() {
    let on_phone = |mode: &str, session: Option<Value>| {
        let mut game = Game::in_phase("Lobby");
        game.hear(LOBBY, in_lobby(mode));
        if let Some(session) = session {
            game.phase("ChampSelect");
            game.hear(SELECT, session);
        }
        game.state().champ_select_on_phone
    };
    for mode in ["ARAM", "KIWI"] {
        assert!(on_phone(mode, None), "{mode}");
        assert!(on_phone(mode, Some(dealt())), "{mode}");
        // A draft on the Howling Abyss.
        assert!(!on_phone(mode, Some(pick_turn())), "{mode}");
    }
    assert!(!on_phone("CLASSIC", Some(dealt())));
    // Nobody knows the rules of a custom one before it starts.
    let mut game = Game::in_phase("Lobby");
    let mut body = in_lobby("ARAM");
    body["gameConfig"]["isCustom"] = json!(true);
    game.hear(LOBBY, body);
    assert!(!game.state().champ_select_on_phone);
    // The list of modes knows it too.
    let mut modes = common::queues(&[(450, "ARAM")]);
    modes[0]["gameMode"] = json!("ARAM");
    let mut game = Game::in_phase("Lobby");
    game.hear(QUEUES, modes);
    game.hear(LOBBY, lobby(450));
    assert!(game.state().champ_select_on_phone);
}
