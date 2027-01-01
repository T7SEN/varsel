//! Spells, skins and swaps in champion select: what the phone is told about them.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{
    Game, MY_PICK, ban_turn, champions, finish, pick_turn, recording, session, skin, spells, swaps,
    timer,
};
use serde_json::{Value, json};
use varsel_core::{CHAMPIONS, PLAYER, SELECT, SKINS, SPELLS, in_parts};
use varsel_protocol::{
    Action, ActionStatus, ChampSelectView, Change, Lane, MAX_MESSAGE, PcMsg, RuneView, Spells,
    SwapKind, SwapState, SwapView, Turn,
};

fn selecting(session: Value) -> Game {
    let mut game = Game::in_phase("ChampSelect");
    game.hear(SELECT, session);
    game
}

fn view(game: &Game) -> ChampSelectView {
    game.state().champ_select.unwrap()
}

fn ready(game: &Game, action: Action) -> bool {
    game.state().actions[&action] == ActionStatus::Ready
}

/// The player has locked in Twitch, and somebody else is choosing.
fn locked() -> Value {
    let mut body = pick_turn();
    finish(&mut body, MY_PICK, 29);
    body["myTeam"][1]["championId"] = json!(29);
    body["myTeam"][1]["selectedSkinId"] = json!(29_000);
    body["allowSkinSelection"] = json!(true);
    body
}

fn skins() -> Value {
    json!([
        skin(29_000, "Twitch", true, &[]),
        skin(29_002, "Whistler Village Twitch", false, &[]),
        skin(
            29_055,
            "Cheddar Chief Twitch",
            true,
            &[(29_056, true), (29_057, false)]
        ),
    ])
}

// Spells

#[test]
fn both_spells_of_a_teammate_are_shown() {
    let mut body = ban_turn();
    for (seat, first, second) in [(0, 4, 11), (1, 21, 4)] {
        body["myTeam"][seat]["spell1Id"] = json!(first);
        body["myTeam"][seat]["spell2Id"] = json!(second);
    }
    body["theirTeam"][0]["spell1Id"] = json!(4);
    body["theirTeam"][0]["spell2Id"] = json!(14);
    let select = view(&selecting(body));
    let spells = |first, second| Some(Spells { first, second });
    assert_eq!(select.mine[0].spells, spells(4, 11));
    assert_eq!(select.mine[1].spells, spells(21, 4));
    // The other team's stay between them and League.
    assert_eq!(select.theirs[0].spells, None);
    // League has 0 when it doesn't know them.
    assert_eq!(view(&selecting(ban_turn())).mine[1].spells, None);
}

#[test]
fn only_the_spells_of_this_mode_and_level_are_offered() {
    let mut game = selecting(ban_turn());
    assert!(!ready(&game, Action::ChampSelectSpells));
    game.hear(SPELLS, spells());
    let ids = |game: &Game| -> Vec<i64> {
        let spells = game.state().spells;
        spells.iter().map(|spell| spell.id).collect()
    };
    // Until League says the level, nothing is ruled out.
    assert_eq!(ids(&game), [4, 7, 11, 14]);
    game.hear(PLAYER, json!({ "summonerLevel": 8, "gameName": "private" }));
    assert_eq!(ids(&game), [4, 7, 11]);
    let flash = &game.state().spells[0];
    assert_eq!((flash.name.as_str(), flash.cooldown), ("Flash", 300));
    assert_eq!(flash.text, "About Flash");
    assert!(ready(&game, Action::ChampSelectSpells));
    // It's over, and the match is about to load.
    let mut body = locked();
    body["timer"] = timer("GAME_STARTING", 0, 9);
    game.hear(SELECT, body);
    assert!(!ready(&game, Action::ChampSelectSpells));
    game.phase("InProgress");
    assert!(ids(&game).is_empty());
}

// Skins

#[test]
fn skins_wait_for_the_lock_in() {
    let mut body = pick_turn();
    body["allowSkinSelection"] = json!(true);
    body["myTeam"][1]["championPickIntent"] = json!(29);
    let mut game = selecting(body);
    game.hear(SKINS, skins());
    assert_eq!(game.state().skins, []);
    assert!(!ready(&game, Action::ChampSelectSkin));

    game.hear(SELECT, locked());
    assert!(ready(&game, Action::ChampSelectSkin));
    assert_eq!(view(&game).skin, Some(29_000));
    let skins = game.state().skins;
    let seen: Vec<_> = skins
        .iter()
        .map(|skin| (skin.id, skin.owned, skin.chromas.len()))
        .collect();
    // The ones the player has come first, and chromas they don't have are left out.
    assert_eq!(
        seen,
        [(29_000, true, 0), (29_055, true, 1), (29_002, false, 0)]
    );
    assert_eq!(skins[1].chromas[0].id, 29_056);
    assert_eq!(skins[1].chromas[0].colors, ["#D33528", "#DF9117"]);

    for change in [
        |body: &mut Value| body["allowSkinSelection"] = json!(false),
        |body: &mut Value| body["timer"] = timer("GAME_STARTING", 0, 9),
    ] {
        let mut body = locked();
        change(&mut body);
        game.hear(SELECT, body);
        assert!(!ready(&game, Action::ChampSelectSkin));
    }
    game.phase("InProgress");
    assert_eq!(game.state().skins, []);
}

#[test]
fn skins_of_another_champion_are_not_shown() {
    let mut game = selecting(locked());
    game.hear(SKINS, skins());
    assert_eq!(game.state().skins.len(), 3);
    // After a champion swap, League sends the new list a moment later.
    let mut body = locked();
    body["myTeam"][1]["championId"] = json!(3);
    game.hear(SELECT, body);
    assert_eq!(game.state().skins, []);
    assert!(!ready(&game, Action::ChampSelectSkin));
}

/// A phone that connects now gets all of it. No message can be longer than `MAX_MESSAGE`.
#[test]
fn a_phone_gets_everything_in_messages_that_fit() {
    let mut game = selecting(locked());
    let names: Vec<_> = (1..=250).map(|id| (id, "Aurelion Sol the Star")).collect();
    game.hear(CHAMPIONS, champions(&names));
    game.hear(SPELLS, spells());
    // In December 2026, the longest list was Akali's, with 24 skins and 86 chromas.
    let chromas: Vec<_> = (100..104).map(|id| (29_000 + id, true)).collect();
    let name = "Prestige Battle Bunny Twitch (2022)";
    let all: Vec<_> = (0..45)
        .map(|id| skin(29_000 + id, name, true, &chromas))
        .collect();
    game.hear(SKINS, json!(all));
    let state = game.state();
    assert_eq!((state.champions.len(), state.skins.len()), (250, 45));
    let mut whole = state.clone();
    // In Thai, League's 69 runes take up 27 KB.
    whole.rune_book.runes = (0..69)
        .map(|id| RuneView {
            id,
            name: "ก".repeat(10),
            text: "ก".repeat(110),
            icon: "Styles/Domination/RelentlessHunter/RelentlessHunter.png".into(),
        })
        .collect();
    let snapshot = PcMsg::Snapshot {
        seq: 3,
        state: Box::new(whole.clone()),
    };
    let sizes = |messages: &[PcMsg]| -> Vec<usize> {
        let texts = messages.iter().map(serde_json::to_string);
        texts.map(|text| text.unwrap().len()).collect()
    };
    let parts = in_parts(snapshot.clone());
    assert!(sizes(&[snapshot])[0] > MAX_MESSAGE);
    let sizes = sizes(&parts);
    assert!(sizes.iter().all(|size| *size < MAX_MESSAGE), "{sizes:?}");

    // The snapshot is the last one, and nothing is missing or sent twice.
    let mut parts = parts;
    let Some(PcMsg::Snapshot { seq: 3, state }) = parts.pop() else {
        panic!("{parts:?}");
    };
    let mut put_together = *state;
    assert_eq!(
        (put_together.champions.len(), put_together.skins.len()),
        (0, 0)
    );
    for part in parts {
        match part {
            PcMsg::Part { change } => match change {
                Change::Champions(list) => put_together.champions = list,
                Change::Spells(list) => put_together.spells = list,
                Change::Skins(list) => put_together.skins = list,
                Change::RuneBook(book) => put_together.rune_book = book,
                other => panic!("{other:?}"),
            },
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(put_together, whole);
}

// Swaps

const fn swap(kind: SwapKind, id: i64, state: SwapState) -> SwapView {
    SwapView { kind, id, state }
}

#[test]
fn only_swaps_that_can_be_used_reach_the_phone() {
    let mut body = ban_turn();
    body["pickOrderSwaps"] = swaps(&[(0, 4, "AVAILABLE")]);
    body["positionSwaps"] = swaps(&[(0, 4, "RECEIVED")]);
    body["trades"] = swaps(&[(0, 9, "SENT")]);
    let game = selecting(body.clone());
    let offered = [
        swap(SwapKind::PickOrder, 4, SwapState::Ready),
        swap(SwapKind::Lane, 4, SwapState::Offered),
        swap(SwapKind::Champion, 9, SwapState::Asked),
    ];
    assert_eq!(view(&game).mine[0].swaps, offered);
    use Action::*;
    assert!(
        [SwapAsk, SwapAccept, SwapDecline, SwapCancel].map(|action| ready(&game, action))
            == [true; 4]
    );
    for state in [
        "BUSY",
        "INVALID",
        "DECLINED",
        "CANCELLED",
        "ACCEPTED",
        "NEW",
    ] {
        for list in ["pickOrderSwaps", "positionSwaps", "trades"] {
            body[list] = swaps(&[(0, 4, state)]);
        }
        let game = selecting(body.clone());
        assert_eq!(view(&game).mine[0].swaps, [], "{state}");
        assert!(
            [SwapAsk, SwapAccept, SwapDecline, SwapCancel].map(|action| ready(&game, action))
                == [false; 4]
        );
    }
}

/// League still offers these, and then does nothing.
#[test]
fn nobody_can_trade_a_pick_that_is_over() {
    let kinds = |body: &Value| -> Vec<_> {
        let select = view(&selecting(body.clone()));
        let swaps = select.mine.into_iter().flat_map(|seat| seat.swaps);
        swaps.map(|swap| (swap.kind, swap.state)).collect()
    };
    let mut body = pick_turn();
    body["pickOrderSwaps"] = swaps(&[(0, 4, "AVAILABLE")]);
    body["positionSwaps"] = swaps(&[(0, 5, "AVAILABLE")]);
    // The teammate has picked.
    assert_eq!(kinds(&body), [(SwapKind::Lane, SwapState::Ready)]);
    // One that was asked for before that can still be answered.
    body["pickOrderSwaps"] = swaps(&[(0, 4, "RECEIVED")]);
    assert_eq!(kinds(&body).len(), 2);
    // Now the player has picked.
    let mut body = locked();
    body["pickOrderSwaps"] = swaps(&[(0, 4, "AVAILABLE")]);
    assert_eq!(kinds(&body), []);
}

#[test]
fn a_pick_order_swap_moves_the_player_to_the_other_seat() {
    let mut game = selecting(ban_turn());
    assert!(view(&game).mine[1].is_me);
    // The way it looked for two teammates in a recorded draft.
    let mut body = ban_turn();
    let (first, second) = (body["myTeam"][0].take(), body["myTeam"][1].take());
    body["myTeam"] = json!([second, first]);
    body["myTeam"][0]["cellId"] = json!(0);
    body["myTeam"][1]["cellId"] = json!(1);
    body["localPlayerCellId"] = json!(0);
    game.hear(SELECT, body);
    let select = view(&game);
    assert!(select.mine[0].is_me && !select.mine[1].is_me);
    assert_eq!(select.mine[0].lane, Some(Lane::Bottom));
    // The ban of that seat is the player's now.
    assert_eq!((select.turn, select.action), (Turn::Ban, Some(0)));
}

#[test]
fn a_champion_swap_shows_the_new_champion() {
    let mut body = locked();
    body["timer"] = timer("FINALIZATION", 20_000, 5);
    // The picks stay the way they were locked in: 3 for the teammate and 29 for the player.
    body["myTeam"][0]["championId"] = json!(29);
    body["myTeam"][1]["championId"] = json!(3);
    let select = view(&selecting(body));
    let champions: Vec<_> = select.mine.iter().map(|seat| seat.champion).collect();
    assert_eq!(champions, [Some(29), Some(3)]);
    assert_eq!(select.chosen, Some(3));
}

#[test]
fn a_recorded_draft_shows_its_swaps() {
    let mut game = Game::closed();
    let mut most = [0, 0, 0];
    game.replay(&recording("queue-accept"), |game, _| {
        let Some(select) = game.state().champ_select else {
            return;
        };
        let all: Vec<_> = select.mine.iter().flat_map(|seat| &seat.swaps).collect();
        assert!(all.iter().all(|swap| swap.state == SwapState::Ready));
        let kinds = [SwapKind::PickOrder, SwapKind::Lane, SwapKind::Champion];
        for (most, kind) in most.iter_mut().zip(kinds) {
            *most = all
                .iter()
                .filter(|swap| swap.kind == kind)
                .count()
                .max(*most);
        }
        let me = select.mine.iter().find(|seat| seat.is_me).unwrap();
        assert_eq!(me.swaps, []);
    });
    assert_eq!(most, [4, 4, 0]);
}

#[test]
fn nothing_can_be_changed_before_champion_select() {
    let mut game = Game::in_phase("Lobby");
    game.hear(SPELLS, spells());
    game.hear(SKINS, skins());
    let state = game.state();
    assert_eq!((state.spells, state.skins), (vec![], vec![]));
    for action in Action::ALL
        .into_iter()
        .filter(|action| action.needs_check())
    {
        assert!(!ready(&game, action));
    }
    let mut body = session();
    body["pickOrderSwaps"] = swaps(&[(0, 4, "AVAILABLE")]);
    game.hear(SELECT, body);
    assert!(!ready(&game, Action::SwapAsk));
}
