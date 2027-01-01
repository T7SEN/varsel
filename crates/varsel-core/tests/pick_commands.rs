//! Changing the two Swiftplay picks and inviting by Riot ID, against a client that does what
//! League did when this was tried on 2026-12-30.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{
    Game, PICKS_OF_TWITCH, champions, check, empty_slot, lobby_with_invites, owned_skin, perks,
    perks_text, slot, spells, styles, swiftplay, twitch,
};
use futures_util::future::{BoxFuture, FutureExt};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{Instant, sleep};
use varsel_core::{
    CHAMPIONS, CommandRunner, LOBBY, PHASE, PICKABLE, PICKS, READY_CHECK, RUNES, SPELLS, TREES,
};
use varsel_lcu::{ClientApi, ClientCall, LcuError, Lookup, Map};
use varsel_protocol::{
    Ask, Command, CommandId, Lane, LobbyPick, Outcome, RefuseReason, RemoteState, RiotId, Runes,
    Spells,
};

const TWITCH: i64 = 29;
const AHRI: i64 = 103;
const USUAL: [i64; 9] = [8005, 8009, 9104, 8017, 8236, 8233, 5005, 5008, 5011];

#[derive(Default)]
struct Table {
    /// What League has now. The phone may know less.
    slots: Vec<Value>,
    calls: Vec<ClientCall>,
    asked: Vec<Lookup>,
    game: Option<Game>,
    /// How long League takes to look something up, and what the player does in the meantime.
    slow: Option<(Duration, Meanwhile)>,
}

type Meanwhile = fn(&mut Table) -> RemoteState;

struct League {
    table: Mutex<Table>,
    state: watch::Sender<RemoteState>,
    /// It answers and does nothing.
    ignores: bool,
}

impl ClientApi for League {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        assert_eq!(path, PICKS);
        async { Ok(Some(json!(self.table.lock().unwrap().slots))) }.boxed()
    }

    fn player_name<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        panic!("a command reads no names");
    }

    fn recommended_runes(
        &self,
        _: Map,
        _: i64,
        _: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("a pick takes the usual runes");
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        self.table.lock().unwrap().asked.push(what.clone());
        let found = match what {
            Lookup::UsualRunes { champion: 1, .. } => None,
            // These need a rune that this version doesn't have.
            Lookup::UsualRunes { champion: 2, .. } => {
                let mut picks = USUAL;
                picks[0] = 9999;
                Some(perks_text(&picks))
            }
            Lookup::UsualRunes { .. } => Some(perks_text(&USUAL)),
            Lookup::Player { name, .. } if name == "Fern" => Some(json!({ "summonerId": 9 })),
            Lookup::Player { .. } => None,
            other => panic!("{other:?}"),
        };
        async move {
            let slow = self.table.lock().unwrap().slow.take();
            if let Some((time, change)) = slow {
                sleep(time / 2).await;
                let state = change(&mut self.table.lock().unwrap());
                self.state.send_replace(state);
                sleep(time / 2).await;
            }
            Ok(found)
        }
        .boxed()
    }

    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        async move {
            sleep(Duration::from_millis(12)).await;
            let mut table = self.table.lock().unwrap();
            table.calls.push(call.clone());
            if self.ignores {
                return Ok(201);
            }
            let lobby = match call {
                ClientCall::LobbyPicks { picks } => {
                    table.slots = picks.as_array().unwrap().clone();
                    swiftplay(&table.slots)
                }
                ClientCall::LobbyInvite { player } => {
                    let invites = lobby_with_invites(480, &[(player, "Pending")]);
                    let mut lobby = swiftplay(&table.slots);
                    lobby["invitations"] = invites["invitations"].clone();
                    lobby
                }
                other => panic!("{other:?}"),
            };
            let game = table.game.as_mut().unwrap();
            game.hear(LOBBY, lobby);
            self.state.send_replace(game.state());
            Ok(201)
        }
        .boxed()
    }
}

struct Desk {
    league: Arc<League>,
    runner: CommandRunner,
}

impl Desk {
    fn new(slots: &[Value]) -> Self {
        Self::with(slots, false)
    }

    fn with(slots: &[Value], ignores: bool) -> Self {
        let mut game = Game::in_phase("Lobby");
        game.hear(LOBBY, swiftplay(slots));
        game.hear(
            CHAMPIONS,
            champions(&[
                (1, "Annie"),
                (2, "Olaf"),
                (TWITCH, "Twitch"),
                (AHRI, "Ahri"),
                (39, "Irelia"),
            ]),
        );
        game.hear(PICKABLE, json!([1, 2, TWITCH, AHRI]));
        game.hear(SPELLS, spells());
        game.hear(RUNES, perks());
        game.hear(TREES, styles());
        let looks = (TWITCH, Some(Lane::Bottom));
        game.tracker.look_at(Some(looks));
        let skins = json!([
            owned_skin(29_000, "Twitch", true, &[]),
            owned_skin(29_001, "Kingpin Twitch", false, &[]),
            owned_skin(29_002, "Whistler Village Twitch", true, &[(29_010, true)]),
        ]);
        game.tracker.dress(looks, &perks_text(&USUAL), &skins);
        let (state, receiver) = watch::channel(game.state());
        let table = Table {
            slots: slots.to_vec(),
            game: Some(game),
            ..Table::default()
        };
        let league = Arc::new(League {
            table: Mutex::new(table),
            state,
            ignores,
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

    /// What League has at the end.
    fn slots(&self) -> Vec<Value> {
        self.league.table.lock().unwrap().slots.clone()
    }
}

fn pick(champion: i64, lane: Lane, spells: (i64, i64)) -> LobbyPick {
    LobbyPick {
        champion: Some(champion),
        lane: Some(lane),
        spells: Some(Spells {
            first: spells.0,
            second: spells.1,
        }),
        runes: None,
        skin: None,
    }
}

fn runes(picks: &[i64]) -> Runes {
    Runes {
        tree: 8000,
        second: 8200,
        picks: picks.to_vec(),
    }
}

fn refused(reason: RefuseReason) -> Outcome {
    Outcome::Refused { reason }
}

fn ahri() -> Value {
    slot(AHRI, "MIDDLE", 103_001, [14, 4], perks_text(&USUAL))
}

#[tokio::test(start_paused = true)]
async fn a_new_champion_gets_its_usual_runes_and_skin() {
    let desk = Desk::new(&[twitch(), empty_slot("MIDDLE")]);
    let new = pick(AHRI, Lane::Middle, (14, 4));
    let ask = Ask::LobbyPicks(vec![None, Some(new)]);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    let ahri = slot(AHRI, "MIDDLE", 103_000, [14, 4], perks_text(&USUAL));
    // The other one stays exactly the way League has it.
    assert_eq!(desk.slots(), [twitch(), ahri]);
    assert_eq!(desk.calls().len(), 1);
    let asked = desk.league.table.lock().unwrap().asked.clone();
    let lane = "MIDDLE";
    let champion = AHRI;
    assert_eq!(asked, [Lookup::UsualRunes { champion, lane }]);
}

#[tokio::test(start_paused = true)]
async fn chosen_runes_and_an_owned_skin_are_used() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let other = [8008, 9101, 9105, 8014, 8224, 8210, 5008, 5010, 5013];
    let chosen = LobbyPick {
        runes: Some(runes(&other)),
        skin: Some(29_010),
        ..pick(TWITCH, Lane::Bottom, (4, 7))
    };
    let ask = Ask::LobbyPicks(vec![Some(chosen), None]);
    assert_eq!(desk.run("1", ask.clone()).await, Outcome::Confirmed);
    let twitch = slot(TWITCH, "BOTTOM", 29_010, [4, 7], perks_text(&other));
    assert_eq!(desk.slots(), [twitch, ahri()]);
    // The same again has nothing to change.
    assert_eq!(desk.run("2", ask).await, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn both_picks_change_together() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let kept = LobbyPick {
        runes: Some(runes(&USUAL)),
        skin: Some(103_001),
        ..pick(AHRI, Lane::Bottom, (14, 4))
    };
    let ask = Ask::LobbyPicks(vec![Some(pick(TWITCH, Lane::Middle, (7, 4))), Some(kept)]);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    let twitch = slot(TWITCH, "MIDDLE", 29_000, [7, 4], perks_text(&USUAL));
    let ahri = slot(AHRI, "BOTTOM", 103_001, [14, 4], perks_text(&USUAL));
    assert_eq!(desk.slots(), [twitch, ahri]);
}

#[tokio::test(start_paused = true)]
async fn a_list_with_one_pick_gets_a_second_one() {
    let desk = Desk::new(&[twitch()]);
    let ask = Ask::LobbyPicks(vec![None, Some(pick(AHRI, Lane::Middle, (14, 4)))]);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    assert_eq!(desk.slots().len(), 2);
    assert_eq!(desk.slots()[0], twitch());
}

/// The player may have picked on the PC a moment ago.
#[tokio::test(start_paused = true)]
async fn the_other_pick_is_read_again_before_it_is_sent() {
    let desk = Desk::new(&[twitch(), empty_slot("MIDDLE")]);
    desk.league.table.lock().unwrap().slots[1] = ahri();
    let ask = Ask::LobbyPicks(vec![Some(pick(TWITCH, Lane::Top, (14, 4))), None]);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    assert_eq!(desk.slots()[1], ahri());
}

/// A pick without runes would go into the match without them.
#[tokio::test(start_paused = true)]
async fn nothing_is_sent_without_runes() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let ask = Ask::LobbyPicks(vec![Some(pick(1, Lane::Middle, (14, 4))), None]);
    let outcome = desk.run("1", ask).await;
    assert_eq!(outcome, refused(RefuseReason::ClientError));
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn usual_runes_that_league_cannot_use_are_not_sent() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let ask = Ask::LobbyPicks(vec![Some(pick(2, Lane::Middle, (14, 4))), None]);
    let outcome = desk.run("1", ask).await;
    assert_eq!(outcome, refused(RefuseReason::ClientError));
    assert_eq!(desk.calls(), []);
}

impl Desk {
    fn meanwhile(&self, ms: u64, change: Meanwhile) {
        let slow = (Duration::from_millis(ms), change);
        self.league.table.lock().unwrap().slow = Some(slow);
    }
}

/// Someone changes the other pick on the PC while Varsel looks up runes.
#[tokio::test(start_paused = true)]
async fn a_change_during_the_lookup_is_kept() {
    let desk = Desk::new(&[twitch(), empty_slot("MIDDLE")]);
    desk.meanwhile(400, |table| {
        table.slots[1] = ahri();
        let slots = table.slots.clone();
        let game = table.game.as_mut().unwrap();
        game.hear(LOBBY, swiftplay(&slots));
        game.state()
    });
    let ask = Ask::LobbyPicks(vec![Some(pick(TWITCH, Lane::Top, (14, 4))), None]);
    assert_eq!(desk.run("1", ask).await, Outcome::Confirmed);
    assert_eq!(desk.slots()[1], ahri());
}

/// Right after a lobby opens, League lists empty picks for a moment.
#[tokio::test(start_paused = true)]
async fn a_pick_that_is_missing_in_the_list_is_not_overwritten() {
    for list in [vec![twitch()], vec![twitch(), empty_slot("")], vec![]] {
        let desk = Desk::new(&[twitch(), ahri()]);
        desk.league.table.lock().unwrap().slots = list;
        let ask = Ask::LobbyPicks(vec![Some(pick(TWITCH, Lane::Top, (14, 4))), None]);
        let outcome = desk.run("1", ask).await;
        assert_eq!(outcome, refused(RefuseReason::ClientError));
        assert_eq!(desk.calls(), []);
    }
}

fn a_match(table: &mut Table) -> RemoteState {
    let game = table.game.as_mut().unwrap();
    game.hear(PHASE, json!("ReadyCheck"));
    game.hear(READY_CHECK, check("InProgress", "None", 0));
    game.state()
}

/// Neither may go to another lobby, or keep the player from accepting.
#[tokio::test(start_paused = true)]
async fn a_match_ends_every_lookup() {
    let new = pick(AHRI, Lane::Middle, (14, 4));
    for ask in [
        riot_id("Fern", "EUW"),
        Ask::LobbyPicks(vec![None, Some(new)]),
    ] {
        let desk = Desk::new(&[twitch(), empty_slot("MIDDLE")]);
        desk.meanwhile(1_800, a_match);
        let start = Instant::now();
        let outcome = desk.run("1", ask.clone()).await;
        assert_eq!(outcome, refused(RefuseReason::MomentPassed));
        assert_eq!(start.elapsed().as_millis(), 900, "{ask:?}");
        sleep(Duration::from_secs(5)).await;
        assert_eq!(desk.calls(), []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_pick_league_ignores_is_not_confirmed() {
    let desk = Desk::with(&[twitch(), ahri()], true);
    let ask = Ask::LobbyPicks(vec![Some(pick(TWITCH, Lane::Top, (14, 4))), None]);
    assert_eq!(desk.run("1", ask).await, Outcome::NotConfirmed);
}

#[tokio::test(start_paused = true)]
async fn only_what_the_phone_offers_is_sent() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let good = || pick(TWITCH, Lane::Bottom, (7, 4));
    let broken = {
        let mut picks = PICKS_OF_TWITCH;
        picks[0] = 9101;
        runes(&picks)
    };
    let bad = [
        // One nobody has, one the player doesn't have, and none at all.
        pick(7, Lane::Bottom, (7, 4)),
        pick(39, Lane::Bottom, (7, 4)),
        LobbyPick {
            champion: None,
            ..good()
        },
        pick(TWITCH, Lane::Fill, (7, 4)),
        LobbyPick {
            lane: None,
            ..good()
        },
        // Twice the same spell, one from another mode, and none.
        pick(TWITCH, Lane::Bottom, (4, 4)),
        pick(TWITCH, Lane::Bottom, (32, 4)),
        LobbyPick {
            spells: None,
            ..good()
        },
        LobbyPick {
            runes: Some(broken),
            ..good()
        },
        // One the player doesn't own, and one of another champion.
        LobbyPick {
            skin: Some(29_001),
            ..good()
        },
        LobbyPick {
            skin: Some(103_001),
            ..good()
        },
    ];
    let mut asks: Vec<_> = bad.into_iter().map(|bad| vec![Some(bad), None]).collect();
    asks.extend([vec![], vec![None, None], vec![Some(good())]]);
    asks.push(vec![Some(good()), None, None]);
    for (number, picks) in asks.into_iter().enumerate() {
        let ask = Ask::LobbyPicks(picks);
        let outcome = desk.run(&number.to_string(), ask.clone()).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow), "{ask:?}");
    }
    assert_eq!(desk.calls(), []);
}

fn riot_id(name: &str, tag: &str) -> Ask {
    Ask::LobbyInviteName(RiotId {
        name: name.into(),
        tag: tag.into(),
    })
}

#[tokio::test(start_paused = true)]
async fn someone_is_invited_by_their_riot_id() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let outcome = desk.run("1", riot_id(" Fern ", "EUW")).await;
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls(), [ClientCall::LobbyInvite { player: 9 }]);
    let asked = desk.league.table.lock().unwrap().asked.clone();
    let (name, tag) = ("Fern".to_owned(), "EUW".to_owned());
    assert_eq!(asked, [Lookup::Player { name, tag }]);
    // The invite is still open, so there's no second one.
    let outcome = desk.run("2", riot_id("Fern", "EUW")).await;
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_riot_id_nobody_has_says_so() {
    let desk = Desk::new(&[twitch(), ahri()]);
    let outcome = desk.run("1", riot_id("Wren", "0000")).await;
    assert_eq!(outcome, refused(RefuseReason::NoSuchPlayer));
    for (id, ask) in [("2", riot_id(" ", "EUW")), ("3", riot_id("Fern", ""))] {
        let outcome = desk.run(id, ask).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    }
    assert_eq!(desk.calls(), []);
}
