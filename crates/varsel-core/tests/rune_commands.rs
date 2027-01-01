//! Taps on rune pages, against a client that does what League did when this was tried on
//! 2026-12-30.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{Game, RECOMMENDED, ban_turn, champions, page, perks, recommended, spells, styles};
use futures_util::future::{BoxFuture, FutureExt};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{Instant, sleep};
use varsel_core::{
    CHAMPIONS, CURRENT_PAGE, CommandRunner, PAGES, RUNES, SELECT, SLOTS, SPELLS, TREES,
};
use varsel_lcu::{ClientApi, ClientCall, LcuError, Lookup, Map};
use varsel_protocol::{
    Ask, Command, CommandId, Lane, Outcome, RefuseReason, RemoteState, RuneSave, Runes, Spells,
};

const TWITCH: i64 = 29;
const PICKS: [i64; 9] = [8005, 8009, 9104, 8017, 8236, 8233, 5005, 5008, 5011];
const OTHER: [i64; 9] = [8008, 9101, 9105, 8014, 8224, 8210, 5008, 5010, 5013];

fn runes(picks: &[i64]) -> Runes {
    Runes {
        tree: 8000,
        second: 8200,
        picks: picks.to_vec(),
    }
}

/// What League does differently from usual.
#[derive(Clone, Copy, Default, PartialEq)]
struct Odd {
    /// It doesn't pick a changed page by itself.
    leaves_current: bool,
    /// It answers and does nothing.
    ignores: bool,
    /// It says no.
    refuses: bool,
    /// The connection breaks after it got the request.
    no_answer: bool,
    /// It takes this many milliseconds longer to answer anything about runes.
    slow: u64,
    /// It deletes a page, but doesn't pick one.
    refuses_picks: bool,
}

struct Table {
    game: Game,
    pages: Vec<Value>,
    current: i64,
    room: usize,
    next: i64,
    calls: Vec<ClientCall>,
}

impl Table {
    fn tell(&mut self) {
        let own = self
            .pages
            .iter()
            .filter(|page| page["isTemporary"] == false);
        let room = own.count() < self.room;
        let current = self.pages.iter().find(|page| page["id"] == self.current);
        let current = current.cloned();
        self.game.hear(PAGES, json!(self.pages));
        self.game.hear(SLOTS, json!({ "canAddCustomPage": room }));
        if let Some(current) = current {
            self.game.hear(CURRENT_PAGE, current);
        }
    }

    fn change(&mut self, call: ClientCall, odd: Odd) {
        match call {
            ClientCall::RunesPick { page } => self.current = page,
            ClientCall::RunesAdd { page: body } => {
                // League has one page for what it recommends, and changes that one.
                let temporary = body["isTemporary"] == true;
                let mut pages = self.pages.iter();
                let old = pages.position(|page| temporary && page["isTemporary"] == true);
                let id = old.map_or(self.next, |old| self.pages[old]["id"].as_i64().unwrap());
                self.next += 1;
                let mut new = page(id, body["name"].as_str().unwrap(), &[]);
                new["isTemporary"] = json!(temporary);
                for name in ["primaryStyleId", "subStyleId", "selectedPerkIds"] {
                    new[name] = body[name].clone();
                }
                match old {
                    Some(old) => self.pages[old] = new,
                    None => self.pages.push(new),
                }
                if !odd.leaves_current {
                    self.current = id;
                }
            }
            ClientCall::RunesSave { id, page } => {
                *self.pages.iter_mut().find(|one| one["id"] == id).unwrap() = page;
                if !odd.leaves_current {
                    self.current = id;
                }
            }
            ClientCall::RunesDelete { page } => {
                self.pages.retain(|one| one["id"] != page);
                self.current = self.pages[0]["id"].as_i64().unwrap();
            }
            other => panic!("{other:?}"),
        }
        self.tell();
    }
}

struct League {
    table: Mutex<Table>,
    state: watch::Sender<RemoteState>,
    odd: Odd,
}

impl ClientApi for League {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        assert_eq!(path, PAGES);
        async {
            sleep(Duration::from_millis(self.odd.slow)).await;
            Ok(Some(json!(self.table.lock().unwrap().pages)))
        }
        .boxed()
    }

    fn player_name<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        panic!("a command reads no names");
    }

    fn recommended_runes(
        &self,
        map: Map,
        champion: i64,
        lane: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        let expected = match map {
            Map::Rift => Some("BOTTOM"),
            Map::Abyss => None,
        };
        assert_eq!((champion, lane), (TWITCH, expected));
        let table = self.table.lock().unwrap();
        assert_eq!(map, table.game.tracker.map());
        let list = json!([
            recommended("BOTTOM", &PICKS),
            recommended("BOTTOM", &RECOMMENDED)
        ]);
        async move {
            sleep(Duration::from_millis(self.odd.slow)).await;
            Ok(Some(list))
        }
        .boxed()
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("{what:?}");
    }

    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        async move {
            let spells = matches!(call, ClientCall::Spells { .. });
            let slow = if spells { 0 } else { self.odd.slow };
            sleep(Duration::from_millis(12 + slow)).await;
            let mut table = self.table.lock().unwrap();
            table.calls.push(call.clone());
            let picks = matches!(call, ClientCall::RunesPick { .. });
            if self.odd.refuses || (picks && self.odd.refuses_picks) {
                return Ok(400);
            }
            if spells || self.odd.ignores {
                return Ok(204);
            }
            table.change(call, self.odd);
            self.state.send_replace(table.game.state());
            match self.odd.no_answer {
                true => Err(LcuError::NoAnswer),
                false => Ok(201),
            }
        }
        .boxed()
    }
}

struct Desk {
    league: Arc<League>,
    runner: CommandRunner,
}

impl Desk {
    /// The player wants Twitch and has two pages, the second one picked.
    fn new(odd: Odd) -> Self {
        Self::with(odd, |_| {})
    }

    fn with(odd: Odd, change: impl FnOnce(&mut Table)) -> Self {
        let mut game = Game::in_phase("ChampSelect");
        game.hear(RUNES, perks());
        game.hear(TREES, styles());
        game.hear(SPELLS, spells());
        game.hear(CHAMPIONS, champions(&[(TWITCH, "Twitch")]));
        let mut body = ban_turn();
        body["myTeam"][1]["championPickIntent"] = json!(TWITCH);
        game.hear(SELECT, body);
        let wanted = (TWITCH, Some(Lane::Bottom));
        let list = json!([
            recommended("BOTTOM", &PICKS),
            recommended("BOTTOM", &RECOMMENDED)
        ]);
        game.recommend(wanted, list);
        let mut table = Table {
            game,
            pages: vec![page(1, "Crit", &PICKS), page(2, "Twitch", &PICKS)],
            current: 2,
            room: 4,
            next: 100,
            calls: Vec::new(),
        };
        change(&mut table);
        table.tell();
        let (state, receiver) = watch::channel(table.game.state());
        let league = Arc::new(League {
            table: Mutex::new(table),
            state,
            odd,
        });
        let runner = CommandRunner::new(league.clone(), receiver);
        Self { league, runner }
    }

    async fn run(&self, id: &str, ask: Ask) -> Outcome {
        let moment = self.league.state.borrow().moment.clone();
        let id = CommandId(id.into());
        self.runner.run(Command { id, moment, ask }).await
    }

    fn calls(&self) -> Vec<ClientCall> {
        self.league.table.lock().unwrap().calls.clone()
    }

    fn state(&self) -> RemoteState {
        self.league.state.borrow().clone()
    }

    /// The page the player goes into the match with.
    fn current(&self) -> (i64, String, Vec<i64>) {
        let runes = self.state().runes;
        let mut pages = runes.pages.into_iter();
        let page = pages.find(|page| Some(page.id) == runes.current).unwrap();
        (page.id, page.name, page.runes.picks)
    }
}

fn save(page: Option<i64>, picks: &[i64]) -> Ask {
    let (name, runes) = (None, runes(picks));
    Ask::RunesSave(RuneSave { page, name, runes })
}

fn named(page: Option<i64>, name: &str, picks: &[i64]) -> Ask {
    let (name, runes) = (Some(name.to_owned()), runes(picks));
    Ask::RunesSave(RuneSave { page, name, runes })
}

const REFUSED: Outcome = Outcome::Refused {
    reason: RefuseReason::NotAllowedNow,
};

#[tokio::test(start_paused = true)]
async fn a_page_is_picked() {
    let desk = Desk::new(Odd::default());
    assert_eq!(desk.run("1", Ask::RunesPick(1)).await, Outcome::Confirmed);
    assert_eq!(desk.calls(), [ClientCall::RunesPick { page: 1 }]);
    assert_eq!(desk.current().0, 1);
    // It is already the one.
    assert_eq!(desk.run("2", Ask::RunesPick(1)).await, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_recommended_page_is_made_the_way_league_does_it() {
    let desk = Desk::new(Odd::default());
    let ask = Ask::RunesUse(runes(&RECOMMENDED));
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    let page = json!({
        "name": "Rune 8008 Twitch",
        "order": 2,
        "primaryStyleId": 8000,
        "subStyleId": 8200,
        "selectedPerkIds": RECOMMENDED,
        "isTemporary": true,
        "runeRecommendationId": "2026-03-16.001179",
        "isRecommendationOverride": false,
        "recommendationChampionId": 29,
        "recommendationIndex": 1,
    });
    assert_eq!(desk.calls(), [ClientCall::RunesAdd { page }]);
    assert_eq!(desk.current().2, RECOMMENDED);
    assert!(desk.state().runes.pages[2].recommended);
}

#[tokio::test(start_paused = true)]
async fn a_recommended_page_that_is_there_already_is_picked() {
    let desk = Desk::new(Odd::default());
    let ask = Ask::RunesUse(runes(&RECOMMENDED));
    assert_eq!(desk.run("1", ask.clone()).await, Outcome::Confirmed);
    assert_eq!(desk.run("2", Ask::RunesPick(1)).await, Outcome::Confirmed);
    assert_eq!(desk.run("3", ask).await, Outcome::Confirmed);
    assert_eq!(desk.calls()[2..], [ClientCall::RunesPick { page: 100 }]);
    assert_eq!(desk.state().runes.pages.len(), 3);
}

/// League recommends other runes for the Howling Abyss, and none of them for a lane.
#[tokio::test(start_paused = true)]
async fn a_recommended_page_in_aram_is_the_one_for_its_map() {
    let desk = Desk::with(Odd::default(), |table| {
        table.game.hear(SELECT, common::chosen(&[]));
        let list = json!([recommended("NONE", &RECOMMENDED)]);
        table.game.recommend((TWITCH, None), list);
        assert_eq!(table.game.tracker.map(), Map::Abyss);
    });
    let ask = Ask::RunesUse(runes(&RECOMMENDED));
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
}

/// League changes its page then, and the page keeps its number.
#[tokio::test(start_paused = true)]
async fn another_recommendation_takes_the_place_of_the_first() {
    for leaves_current in [false, true] {
        let desk = Desk::new(Odd {
            leaves_current,
            ..Odd::default()
        });
        for (id, picks) in [("1", RECOMMENDED), ("2", PICKS), ("3", RECOMMENDED)] {
            let ask = Ask::RunesUse(runes(&picks));
            assert_eq!(desk.run(id, ask).await, Outcome::Confirmed, "{id}");
            assert_eq!(desk.current().0, 100);
            assert_eq!(desk.current().2, picks);
        }
        assert_eq!(desk.state().runes.pages.len(), 3);
    }
}

#[tokio::test(start_paused = true)]
async fn a_page_keeps_everything_but_its_runes() {
    let own = |table: &mut Table| table.pages[0]["quickPlayChampionIds"] = json!([29]);
    let desk = Desk::with(Odd::default(), own);
    assert_eq!(
        desk.run("1", save(Some(1), &OTHER)).await,
        Outcome::Confirmed
    );
    let mut saved = page(1, "Crit", &OTHER);
    saved["quickPlayChampionIds"] = json!([29]);
    assert_eq!(desk.calls(), [ClientCall::RunesSave { id: 1, page: saved }]);
    assert_eq!(desk.current(), (1, "Crit".into(), OTHER.to_vec()));
    // The same again only has to be picked, and it is.
    assert_eq!(
        desk.run("2", save(Some(1), &OTHER)).await,
        Outcome::Confirmed
    );
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_new_page_is_named_after_the_champion() {
    let desk = Desk::new(Odd::default());
    assert_eq!(desk.run("1", save(None, &OTHER)).await, Outcome::Confirmed);
    assert_eq!(desk.current(), (100, "Twitch 2".into(), OTHER.to_vec()));
    assert_eq!(desk.run("2", save(None, &PICKS)).await, Outcome::Confirmed);
    assert_eq!(desk.current().1, "Twitch 3");
    // Now all four are taken.
    assert_eq!(desk.run("3", save(None, &OTHER)).await, REFUSED);
    assert_eq!(desk.calls().len(), 2);
    // A recommended page needs no room.
    let ask = Ask::RunesUse(runes(&RECOMMENDED));
    assert_eq!(desk.run("4", ask).await, Outcome::Confirmed);
}

#[tokio::test(start_paused = true)]
async fn a_changed_page_is_picked_if_league_does_not() {
    let odd = Odd {
        leaves_current: true,
        ..Odd::default()
    };
    for (ask, id) in [
        (save(Some(1), &OTHER), 1),
        (save(None, &OTHER), 100),
        (Ask::RunesUse(runes(&RECOMMENDED)), 100),
    ] {
        let desk = Desk::new(odd);
        assert_eq!(desk.run("1", ask.clone()).await, Outcome::Confirmed);
        assert_eq!(desk.calls().len(), 2, "{ask:?}");
        assert_eq!(desk.calls()[1], ClientCall::RunesPick { page: id });
        assert_eq!(desk.current().0, id);
    }
}

#[tokio::test(start_paused = true)]
async fn deleting_another_page_brings_the_players_page_back() {
    let more = |table: &mut Table| table.pages.push(page(3, "Old", &OTHER));
    let desk = Desk::with(Odd::default(), more);
    assert_eq!(desk.run("1", Ask::RunesDelete(3)).await, Outcome::Confirmed);
    let calls = [
        ClientCall::RunesDelete { page: 3 },
        ClientCall::RunesPick { page: 2 },
    ];
    assert_eq!(desk.calls(), calls);
    assert_eq!(desk.current().0, 2);
    assert_eq!(desk.run("2", Ask::RunesDelete(2)).await, Outcome::Confirmed);
    assert_eq!(desk.current().0, 1);
}

#[tokio::test(start_paused = true)]
async fn deleting_the_page_in_use_brings_the_one_before_back() {
    // League picks the first page after this, the player had the second one.
    let desk = Desk::new(Odd::default());
    assert_eq!(desk.run("1", save(None, &OTHER)).await, Outcome::Confirmed);
    assert_eq!(desk.current().0, 100);
    let outcome = desk.run("2", Ask::RunesDelete(100)).await;
    assert_eq!(outcome, Outcome::Confirmed);
    let calls = [
        ClientCall::RunesDelete { page: 100 },
        ClientCall::RunesPick { page: 2 },
    ];
    assert_eq!(desk.calls()[1..], calls);
    assert_eq!(desk.current().0, 2);
}

/// The page is gone, and that's what the player asked for.
#[tokio::test(start_paused = true)]
async fn the_page_in_use_is_deleted_even_if_the_one_before_stays_away() {
    let odd = Odd {
        refuses_picks: true,
        ..Odd::default()
    };
    let desk = Desk::new(odd);
    assert_eq!(desk.run("1", save(None, &OTHER)).await, Outcome::Confirmed);
    let outcome = desk.run("2", Ask::RunesDelete(100)).await;
    assert_eq!(outcome, Outcome::Confirmed);
}

#[tokio::test(start_paused = true)]
async fn a_page_gets_the_name_the_player_typed() {
    let desk = Desk::new(Odd::default());
    // Only the name is new.
    let ask = named(Some(1), " Late game ", &PICKS);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    let page = page(1, "Late game", &PICKS);
    assert_eq!(desk.calls(), [ClientCall::RunesSave { id: 1, page }]);
    assert_eq!(desk.current(), (1, "Late game".into(), PICKS.to_vec()));

    let ask = named(None, "Lane bully", &OTHER);
    assert_eq!(desk.run("2", ask).await, Outcome::Confirmed);
    assert_eq!(desk.current(), (100, "Lane bully".into(), OTHER.to_vec()));
}

/// League's own window does the same.
#[tokio::test(start_paused = true)]
async fn a_name_that_is_taken_gets_a_number() {
    let desk = Desk::new(Odd::default());
    let ask = named(None, "crit", &OTHER);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    assert_eq!(desk.current().1, "crit (1)");
    let ask = named(Some(2), "Crit", &OTHER);
    assert_eq!(desk.run("2", ask).await, Outcome::Confirmed);
    assert_eq!(desk.current().1, "Crit (2)");
    // A page can keep its own name, or change how it's written.
    let ask = named(Some(1), "CRIT", &OTHER);
    assert_eq!(desk.run("3", ask).await, Outcome::Confirmed);
    assert_eq!(desk.current().1, "CRIT");
}

#[tokio::test(start_paused = true)]
async fn a_name_is_never_longer_than_league_allows() {
    let desk = Desk::new(Odd::default());
    let longest = "x".repeat(25);
    let ask = named(Some(1), &longest, &PICKS);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    let ask = named(Some(2), &longest, &PICKS);
    assert_eq!(desk.run("2", ask).await, Outcome::Confirmed);
    assert_eq!(desk.current().1, format!("{} (1)", "x".repeat(21)));
    let calls = desk.calls().len();
    for (id, name) in [
        ("3", "x".repeat(26)),
        ("4", "  ".into()),
        ("5", "\u{1f3f9}".repeat(13)),
    ] {
        let outcome = desk.run(id, named(Some(1), &name, &OTHER)).await;
        assert_eq!(outcome, REFUSED, "{name}");
    }
    assert_eq!(desk.calls().len(), calls);
}

#[tokio::test(start_paused = true)]
async fn a_newer_tap_cannot_stop_a_change_halfway() {
    let more = |table: &mut Table| table.pages.push(page(3, "Old", &OTHER));
    let desk = Desk::with(Odd::default(), more);
    let newer = async {
        // The first call is on its way.
        sleep(Duration::from_millis(5)).await;
        desk.run("2", Ask::RunesPick(1)).await
    };
    let _ = tokio::join!(desk.run("1", Ask::RunesDelete(3)), newer);
    let calls = [
        ClientCall::RunesDelete { page: 3 },
        ClientCall::RunesPick { page: 2 },
        ClientCall::RunesPick { page: 1 },
    ];
    assert_eq!(desk.calls(), calls);
    assert_eq!(desk.current().0, 1);
}

#[tokio::test(start_paused = true)]
async fn a_newer_tap_ends_the_waiting() {
    let odd = Odd {
        ignores: true,
        ..Odd::default()
    };
    let desk = Desk::new(odd);
    let start = Instant::now();
    let newer = async {
        sleep(Duration::from_millis(100)).await;
        desk.run("2", Ask::RunesPick(1)).await;
    };
    let first = async {
        let outcome = desk.run("1", save(Some(1), &OTHER)).await;
        (outcome, start.elapsed())
    };
    let ((outcome, took), ()) = tokio::join!(first, newer);
    assert_eq!(outcome, Outcome::NotConfirmed);
    assert!(took < Duration::from_millis(200), "{took:?}");
}

/// A ban or a lock-in has seconds. League's runes can take as long as they like.
#[tokio::test(start_paused = true)]
async fn slow_runes_hold_up_nothing_else() {
    let slow = Odd {
        slow: 1_500,
        ..Odd::default()
    };
    for runes in [
        Ask::RunesPick(1),
        Ask::RunesUse(runes(&RECOMMENDED)),
        save(Some(1), &OTHER),
    ] {
        let desk = Desk::new(slow);
        let spells = async {
            sleep(Duration::from_millis(100)).await;
            let start = Instant::now();
            let ask = Ask::ChampSelectSpells(Spells {
                first: 4,
                second: 7,
            });
            // The stand-in shows no spells, but it got them.
            let run = desk.run("2", ask);
            let got = async {
                while desk.calls().is_empty() {
                    sleep(Duration::from_millis(1)).await;
                }
                start.elapsed()
            };
            tokio::join!(run, got).1
        };
        let (_, took) = tokio::join!(desk.run("1", runes.clone()), spells);
        assert!(took < Duration::from_millis(50), "{runes:?}: {took:?}");
    }
}

/// The phone has said by then that nothing is confirmed.
#[tokio::test(start_paused = true)]
async fn runes_that_were_read_too_late_change_nothing() {
    let slow = Odd {
        slow: 2_500,
        ..Odd::default()
    };
    for ask in [Ask::RunesUse(runes(&RECOMMENDED)), save(Some(1), &OTHER)] {
        let desk = Desk::new(slow);
        let start = Instant::now();
        let outcome = desk.run("1", ask.clone()).await;
        assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
        assert_eq!(start.elapsed().as_secs(), 2);
        sleep(Duration::from_secs(10)).await;
        assert_eq!(desk.calls(), []);
    }
}

#[tokio::test(start_paused = true)]
async fn the_same_tap_on_runes_runs_once_even_while_it_runs() {
    let slow = Odd {
        slow: 200,
        ..Odd::default()
    };
    let desk = Desk::new(slow);
    let ask = || save(None, &OTHER);
    let (first, again) = tokio::join!(desk.run("1", ask()), desk.run("1", ask()));
    assert_eq!((first, again), (Outcome::Confirmed, Outcome::Confirmed));
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_deleted_page_is_not_called_refused() {
    let odd = Odd {
        refuses_picks: true,
        ..Odd::default()
    };
    let more = |table: &mut Table| table.pages.push(page(3, "Old", &OTHER));
    let desk = Desk::with(odd, more);
    // It's gone, but the page the player had isn't picked anymore.
    let outcome = desk.run("1", Ask::RunesDelete(3)).await;
    assert_eq!(outcome, Outcome::NotConfirmed);
}

#[tokio::test(start_paused = true)]
async fn only_the_state_confirms_a_change() {
    let ignores = Odd {
        ignores: true,
        ..Odd::default()
    };
    let refuses = Odd {
        refuses: true,
        ..Odd::default()
    };
    let no_answer = Odd {
        no_answer: true,
        ..Odd::default()
    };
    let reason = RefuseReason::ClientError;
    for ask in [
        Ask::RunesPick(1),
        Ask::RunesUse(runes(&RECOMMENDED)),
        save(Some(1), &OTHER),
        save(None, &OTHER),
        Ask::RunesDelete(1),
    ] {
        let start = Instant::now();
        let outcome = Desk::new(ignores).run("1", ask.clone()).await;
        assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
        assert_eq!(start.elapsed().as_secs(), 2);
        let outcome = Desk::new(refuses).run("1", ask.clone()).await;
        assert_eq!(outcome, Outcome::Refused { reason }, "{ask:?}");
        let outcome = Desk::new(no_answer).run("1", ask.clone()).await;
        assert_eq!(outcome, Outcome::Confirmed, "{ask:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_page_that_league_would_save_broken_is_refused() {
    let mut wrong = vec![
        // A row twice, a rune from another row, and one from the wrong tree.
        vec![8005, 8009, 9104, 8017, 8236, 8232, 5005, 5008, 5011],
        vec![8005, 9104, 8009, 8017, 8236, 8233, 5005, 5008, 5011],
        vec![8005, 8009, 9104, 8017, 8236, 9101, 5005, 5008, 5011],
        // A keystone in the second tree, an unknown rune, and stat runes in the wrong rows.
        vec![8005, 8009, 9104, 8017, 8214, 8233, 5005, 5008, 5011],
        vec![8005, 8009, 9104, 7000, 8236, 8233, 5005, 5008, 5011],
        vec![8005, 8009, 9104, 8017, 8236, 8233, 5011, 5008, 5005],
        PICKS[..8].to_vec(),
        Vec::new(),
    ];
    wrong.push([&PICKS[..], &[5011]].concat());
    let desk = Desk::new(Odd::default());
    for picks in wrong {
        for page in [None, Some(1)] {
            let id = format!("{page:?}{picks:?}");
            let outcome = desk.run(&id, save(page, &picks)).await;
            assert_eq!(outcome, REFUSED, "{picks:?}");
        }
    }
    for (tree, second) in [(8000, 8000), (8000, 8100), (8200, 8000), (1, 2)] {
        let picks = PICKS.to_vec();
        let runes = Runes {
            tree,
            second,
            picks,
        };
        let (page, name) = (None, None);
        let ask = Ask::RunesSave(RuneSave { page, name, runes });
        assert_eq!(desk.run(&format!("{tree}{second}"), ask).await, REFUSED);
    }
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn the_second_pair_can_come_in_either_order() {
    let mut turned = OTHER;
    turned.swap(4, 5);
    let desk = Desk::new(Odd::default());
    let ask = save(Some(1), &turned);
    let sorted = |table: &mut Table| {
        table.pages[0]["selectedPerkIds"] = json!(OTHER);
        table.tell();
        table.game.state()
    };
    let league = async {
        // League saves them the other way around.
        sleep(Duration::from_millis(13)).await;
        let state = sorted(&mut desk.league.table.lock().unwrap());
        desk.league.state.send_replace(state);
    };
    let (outcome, ()) = tokio::join!(desk.run("1", ask), league);
    assert_eq!(outcome, Outcome::Confirmed);
}

#[tokio::test(start_paused = true)]
async fn pages_that_cannot_be_changed_are_left_alone() {
    let desk = Desk::with(Odd::default(), |table| {
        table.pages[0]["isEditable"] = json!(false);
        table.pages[0]["isDeletable"] = json!(false);
        table.pages[1]["isValid"] = json!(false);
        table.current = 1;
    });
    for (id, ask) in [
        // One that doesn't work, one that isn't there, and one that nobody recommends.
        ("1", Ask::RunesPick(2)),
        ("2", Ask::RunesPick(9)),
        ("3", Ask::RunesUse(runes(&OTHER))),
        ("4", save(Some(1), &OTHER)),
        ("5", save(Some(9), &OTHER)),
        ("6", Ask::RunesDelete(1)),
        ("7", Ask::RunesDelete(9)),
    ] {
        assert_eq!(desk.run(id, ask.clone()).await, REFUSED, "{ask:?}");
    }
    assert_eq!(desk.calls(), []);
    // Saving is how the player fixes one that doesn't work.
    let fixed = |table: &mut Table| table.pages[1]["isValid"] = json!(true);
    fixed(&mut desk.league.table.lock().unwrap());
    assert_eq!(
        desk.run("8", save(Some(2), &OTHER)).await,
        Outcome::Confirmed
    );
}
