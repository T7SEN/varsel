//! Champion select, the way League describes it.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde_json::Value;
use varsel_protocol::{
    ChampSelectView, ChampionView, DealtView, Doing, Lane, Late, SeatView, Spells, SwapKind,
    SwapState, SwapView, Turn,
};

use crate::views::{list, owns, text};

/// The biggest team Varsel has a screen for.
const LARGEST_TEAM: usize = 5;

/// League's clock and this PC's drift apart a little. That isn't news for the phone.
const DRIFT: Duration = Duration::from_millis(250);

pub struct Session {
    phase: String,
    pub queue: Option<i64>,
    mine: Vec<Seat>,
    theirs: Vec<Seat>,
    steps: Vec<Step>,
    /// What the player can swap, with the seat of the teammate.
    swaps: Vec<(i64, SwapView)>,
    /// The trades nothing can be done with now, the same way.
    shut: Vec<(i64, i64)>,
    /// Whether League deals each player a few champions, the way it does in ARAM.
    dealt: bool,
    /// The champions nobody has.
    bench: Vec<i64>,
    skins_open: bool,
    custom: bool,
    picks_at_once: bool,
    ally_picks_safe: bool,
    /// Whether it's a kind of champion select that Varsel knows.
    known: bool,
    pub reading: Reading,
}

struct Seat {
    cell: i64,
    name: String,
    lane: Option<Lane>,
    /// What they said they want to play.
    wish: Option<i64>,
    /// What they'll play. The pick itself keeps its first champion after a swap.
    plays: Option<i64>,
    spells: Option<Spells>,
    skin: Option<i64>,
    me: bool,
}

/// One ban or pick.
struct Step {
    id: i64,
    cell: i64,
    kind: Doing,
    champion: Option<i64>,
    open: bool,
    done: bool,
}

/// One message about the clock.
#[derive(Clone, Copy)]
pub struct Reading {
    /// `None` when League doesn't count down.
    left: Option<Duration>,
    total: Duration,
    /// League's own time when it looked at the clock.
    at: u64,
}

impl Session {
    /// `None` without the player in it. League sends one like that when champion select is over.
    pub fn read(body: &Value) -> Option<Self> {
        let my_cell = body["localPlayerCellId"].as_i64()?;
        let seats = |team: &Value| -> Vec<Seat> {
            list(team)
                .filter_map(|player| Seat::read(player, my_cell))
                .collect()
        };
        let mine = seats(&body["myTeam"]);
        if !mine.iter().any(|seat| seat.me) {
            return None;
        }
        let theirs = seats(&body["theirTeam"]);
        let steps = list(&body["actions"]).flat_map(list);
        let steps: Vec<_> = steps.filter_map(Step::read).collect();
        let says = |what: &str| body[what] == true;
        let unknown = says("allowDuplicatePicks") || says("isSpectating");
        let bans = steps.iter().any(|step| step.kind == Doing::Banning);
        // In ARAM, a few cards and a bench take the place of the full list.
        let cards = [says("allowSubsetChampionPicks"), says("benchEnabled")];
        let dealt = cards == [true; 2] && !bans;
        let normal = cards == [false; 2] && !says("allowRerolling");
        let known = mine.len() <= LARGEST_TEAM
            && theirs.len() <= LARGEST_TEAM
            && !unknown
            && (dealt || normal)
            && steps
                .iter()
                .any(|step| step.cell == my_cell && step.kind == Doing::Picking);
        let swaps = [
            ("pickOrderSwaps", SwapKind::PickOrder),
            ("positionSwaps", SwapKind::Lane),
            ("trades", SwapKind::Champion),
        ];
        let swaps = swaps.into_iter().flat_map(|(name, kind)| {
            let swaps = list(&body[name]);
            swaps.filter_map(move |swap| read_swap(swap, kind))
        });
        // League still offers a place in the pick order after one of the two has picked, but then
        // it ignores the request.
        let picked = |cell| {
            let mut steps = steps.iter();
            steps.any(|step: &Step| step.cell == cell && step.kind == Doing::Picking && step.done)
        };
        let over = |cell: i64, swap: &SwapView| {
            let new = (swap.kind, swap.state) == (SwapKind::PickOrder, SwapState::Ready);
            new && (picked(cell) || picked(my_cell))
        };
        let swaps = swaps.filter(|(cell, swap)| !over(*cell, swap));
        let swaps = swaps.filter(|(_, swap)| !dealt || swap.kind == SwapKind::Champion);
        let swaps: Vec<_> = swaps.collect();
        let shut = list(&body["trades"]).filter(|_| dealt);
        let shut = shut.filter(|trade| trade["state"] == "INVALID");
        let shut =
            shut.filter_map(|trade| Some((trade["cellId"].as_i64()?, trade["id"].as_i64()?)));
        let bench = list(&body["benchChampions"]).filter(|_| dealt);
        let bench = bench.filter_map(|one| champion(&one["championId"]));
        Some(Self {
            phase: text(&body["timer"]["phase"]),
            queue: body["queueId"].as_i64(),
            mine,
            theirs,
            shut: shut.collect(),
            bench: bench.collect(),
            dealt,
            steps,
            swaps,
            skins_open: body["allowSkinSelection"] == true,
            custom: body["isCustomGame"] == true,
            picks_at_once: body["hasSimultaneousPicks"] == true,
            ally_picks_safe: body["disallowBanningTeammateHoveredChampions"] == true,
            known,
            reading: Reading::read(&body["timer"]),
        })
    }

    pub fn known(&self) -> bool {
        self.known
    }

    pub fn dealt(&self) -> bool {
        self.dealt
    }

    /// Whether the player can have one of the champions nobody has.
    pub fn can_take(&self) -> bool {
        self.phase == "FINALIZATION" && !self.bench.is_empty()
    }

    /// Finds the trades a teammate said no to. League only closes them, and keeps their number until
    /// one of the two has another champion.
    pub fn follow(&mut self, before: &Self) {
        let asked = |cell: i64, id: i64| {
            let mut swaps = before.swaps.iter();
            swaps.any(|(of, swap)| {
                let open = matches!(swap.state, SwapState::Asked | SwapState::Declined);
                (*of, swap.id) == (cell, id) && swap.kind == SwapKind::Champion && open
            })
        };
        let refused = self.shut.iter().filter(|(cell, id)| asked(*cell, *id));
        let refused = refused.map(|(cell, id)| {
            let swap = SwapView {
                kind: SwapKind::Champion,
                id: *id,
                state: SwapState::Declined,
            };
            (*cell, swap)
        });
        self.swaps.extend(refused);
    }

    /// The turn, and League's number for what the player has open in it.
    pub fn turn(&self) -> (Turn, Option<i64>) {
        let pick = self.my_steps(Doing::Picking).find(|step| !step.done);
        let pick = pick.map(|step| step.id);
        match self.phase.as_str() {
            // The bans already look open here, but League ignores them until the next phase.
            "PLANNING" => (Turn::Plan, pick),
            "BAN_PICK" => {
                let open = |kind| self.my_steps(kind).find(|step| step.open && !step.done);
                if let Some(ban) = open(Doing::Banning) {
                    (Turn::Ban, Some(ban.id))
                } else if let Some(pick) = open(Doing::Picking) {
                    (Turn::Pick, Some(pick.id))
                } else {
                    (Turn::Wait, pick)
                }
            }
            "FINALIZATION" | "GAME_STARTING" => (Turn::Finish, None),
            _ => (Turn::Wait, pick),
        }
    }

    fn me(&self) -> Option<&Seat> {
        self.mine.iter().find(|seat| seat.me)
    }

    /// Whether the spells can still change. When the match loads, it's too late.
    pub fn open(&self) -> bool {
        self.phase != "GAME_STARTING"
    }

    /// The champion the player is thinking of or has picked, and their lane.
    pub fn plays(&self) -> Option<(i64, Option<Lane>)> {
        let me = self.seat(self.me()?, true);
        Some((me.champion?, me.lane))
    }

    /// The champion the player can pick a skin for.
    pub fn dresses(&self) -> Option<i64> {
        let me = self.me().filter(|_| self.skins_open)?;
        let mut picks = self.my_steps(Doing::Picking);
        me.plays.filter(|_| picks.any(|step| step.done))
    }

    pub fn has_swap(&self, state: SwapState) -> bool {
        self.swaps.iter().any(|(_, swap)| swap.state == state)
    }

    fn my_steps(&self, kind: Doing) -> impl Iterator<Item = &Step> {
        let me = self.me().map(|seat| seat.cell);
        let mut steps = self.steps.iter();
        std::iter::from_fn(move || steps.find(|step| Some(step.cell) == me && step.kind == kind))
    }

    pub fn view(&self, left: Option<Duration>) -> ChampSelectView {
        let (turn, action) = self.turn();
        let mine: Vec<_> = self.mine.iter().map(|seat| self.seat(seat, true)).collect();
        let theirs = self.theirs.iter().map(|seat| self.seat(seat, false));
        let ban = self
            .my_steps(Doing::Banning)
            .find(|step| Some(step.id) == action);
        let me = mine.iter().find(|seat| seat.is_me);
        ChampSelectView {
            turn,
            remaining_ms: left.map(ms),
            total_ms: ms(self.reading.total),
            chosen: match turn {
                Turn::Ban => ban.and_then(|step| step.champion),
                _ => me.and_then(|seat| seat.champion),
            },
            theirs: theirs.collect(),
            has_bans: self.steps.iter().any(|step| step.kind == Doing::Banning),
            ally_picks_safe: self.ally_picks_safe,
            late: match (self.custom, self.picks_at_once) {
                // League picks one of the player's cards.
                _ if self.dealt => Late::Unknown,
                (false, _) => Late::LobbyEnds,
                (true, true) => Late::LocksIn,
                (true, false) => Late::Unknown,
            },
            skin: self.me().and_then(|me| me.skin),
            dealt: self.dealt.then(|| DealtView {
                cards: Vec::new(),
                bench: self.bench.clone(),
            }),
            has_runes: true,
            action,
            mine,
        }
    }

    fn seat(&self, seat: &Seat, ally: bool) -> SeatView {
        let steps = || self.steps.iter().filter(|step| step.cell == seat.cell);
        let of = |kind| steps().find(|step| step.kind == kind);
        let pick = of(Doing::Picking);
        let picked = pick.and_then(|step| step.champion);
        // When League picks for someone itself, only their own entry has the champion.
        let locked = pick.is_some_and(|step| step.done) && picked.or(seat.plays).is_some();
        let swaps = self.swaps.iter().filter(|(cell, _)| *cell == seat.cell);
        let swaps = swaps.map(|(_, swap)| *swap).filter(|_| ally);
        let doing = steps().find(|step| step.open && !step.done);
        SeatView {
            name: seat.name.clone(),
            lane: seat.lane,
            // What the other team only looks at stays between them and League.
            champion: match (locked, ally) {
                (true, _) => seat.plays.or(picked),
                (false, true) => picked.or(seat.wish),
                (false, false) => None,
            },
            locked,
            ban: of(Doing::Banning)
                .filter(|step| step.done)
                .and_then(|step| step.champion),
            doing: doing
                .filter(|_| self.phase == "BAN_PICK")
                .map(|step| step.kind),
            is_me: seat.me,
            spells: seat.spells.filter(|_| ally),
            swaps: swaps.collect(),
            cell: seat.cell,
        }
    }
}

impl Seat {
    fn read(player: &Value, my_cell: i64) -> Option<Self> {
        let cell = player["cellId"].as_i64()?;
        // League has a stand-in name for some hidden players. Their real one is never used.
        let name = match player["nameVisibilityType"].as_str() {
            Some("HIDDEN") => &player["playerAlias"],
            _ => &player["gameName"],
        };
        let spell = |name: &str| player[name].as_i64().filter(|id| *id > 0);
        let spells = spell("spell1Id").zip(spell("spell2Id"));
        Some(Self {
            cell,
            name: text(name),
            lane: lane(&player["assignedPosition"]),
            wish: champion(&player["championPickIntent"]),
            plays: champion(&player["championId"]),
            spells: spells.map(|(first, second)| Spells { first, second }),
            skin: champion(&player["selectedSkinId"]),
            me: cell == my_cell,
        })
    }
}

impl Step {
    fn read(action: &Value) -> Option<Self> {
        Some(Self {
            id: action["id"].as_i64()?,
            cell: action["actorCellId"].as_i64()?,
            kind: match action["type"].as_str()? {
                "ban" => Doing::Banning,
                "pick" => Doing::Picking,
                _ => return None,
            },
            champion: champion(&action["championId"]),
            open: action["isInProgress"] == true,
            done: action["completed"] == true,
        })
    }
}

/// `None` when nothing can be done with it now. The teammate is busy with someone else, or one of
/// the two doesn't have the other's champion.
fn read_swap(swap: &Value, kind: SwapKind) -> Option<(i64, SwapView)> {
    let state = match swap["state"].as_str()? {
        "AVAILABLE" => SwapState::Ready,
        "SENT" => SwapState::Asked,
        "RECEIVED" => SwapState::Offered,
        _ => return None,
    };
    let id = swap["id"].as_i64()?;
    Some((swap["cellId"].as_i64()?, SwapView { kind, id, state }))
}

/// Without a champion, League has 0, or -1 for a ban nobody used.
fn champion(value: &Value) -> Option<i64> {
    value.as_i64().filter(|id| *id > 0)
}

/// League isn't consistent about these words.
pub fn lane(value: &Value) -> Option<Lane> {
    Some(match value.as_str()?.to_ascii_uppercase().as_str() {
        "TOP" => Lane::Top,
        "JUNGLE" => Lane::Jungle,
        "MIDDLE" | "MID" => Lane::Middle,
        "BOTTOM" | "BOT" => Lane::Bottom,
        "UTILITY" | "SUPPORT" => Lane::Utility,
        _ => return None,
    })
}

impl Reading {
    fn read(timer: &Value) -> Self {
        let time = |name: &str| {
            // League can be a moment past the end.
            let ms = timer[name].as_f64().unwrap_or_default().max(0.0);
            Duration::from_millis(ms as u64)
        };
        let counts = timer["isInfinite"] != true && timer["adjustedTimeLeftInPhase"].is_number();
        Self {
            left: counts.then(|| time("adjustedTimeLeftInPhase")),
            total: time("totalTimeInPhase"),
            at: timer["internalNowInEpochMs"].as_u64().unwrap_or_default(),
        }
    }
}

/// The time left. It runs on its own, because League only says something when something changes.
pub struct PickClock {
    left: Option<Duration>,
    since: Instant,
    /// When League looked at its clock. With the same time again, it only repeats itself.
    at: u64,
}

impl PickClock {
    /// `wall` is the PC's clock, which League's readings come from too. League can send one that is
    /// seconds old, if nothing has happened since.
    pub fn new(reading: Reading, now: Instant, wall: u64) -> Self {
        let age = wall.checked_sub(reading.at).map(Duration::from_millis);
        let left = reading.left.map(|left| {
            // Anything else isn't an age. It means that the two clocks disagree.
            let age = age.filter(|age| *age <= left).unwrap_or_default();
            left.saturating_sub(age)
        });
        Self {
            left,
            since: now,
            at: reading.at,
        }
    }

    pub fn hear(&mut self, reading: Reading, now: Instant, wall: u64) {
        if reading.at == self.at && self.at != 0 {
            return;
        }
        let new = Self::new(reading, now, wall);
        let same = match (self.left(now), new.left) {
            (Some(old), Some(new)) => old.abs_diff(new) <= DRIFT,
            (old, new) => old == new,
        };
        if same {
            self.at = new.at;
        } else {
            *self = new;
        }
    }

    pub fn left(&self, now: Instant) -> Option<Duration> {
        let passed = now.saturating_duration_since(self.since);
        self.left.map(|left| left.saturating_sub(passed))
    }
}

/// Every champion, put together from the lists League has about them. Each one can be missing.
#[derive(Default)]
pub struct Pool {
    names: Vec<(i64, String, String)>,
    grid: HashMap<i64, Known>,
    lanes: HashMap<i64, Vec<Lane>>,
    pickable: Option<HashSet<i64>>,
    /// What the phone gets.
    pub champions: Vec<ChampionView>,
}

#[derive(Default)]
struct Known {
    mastery: u64,
    disabled: bool,
}

/// Which of the lists it is.
#[derive(Clone, Copy)]
pub enum Part {
    Names,
    Grid,
    Lanes,
    Pickable,
}

/// The champions the player can take in a queue, as a plain list of numbers like the one that
/// champion select has.
pub fn playable(body: &Value) -> Value {
    let playable = list(body).filter(|one| one["freeToPlay"] == true || owns(&one["ownership"]));
    playable.map(|one| one["id"].clone()).collect()
}

impl Pool {
    pub fn hear(&mut self, part: Part, body: Option<&Value>) {
        let Some(body) = body else { return };
        match part {
            Part::Names => {
                let names = list(body).filter_map(|one| {
                    let (name, alias) = (text(&one["name"]), text(&one["alias"]));
                    Some((champion(&one["id"])?, name, alias))
                });
                self.names = names.collect();
            }
            Part::Grid => {
                let grid = list(body).filter_map(|one| {
                    let known = Known {
                        mastery: one["masteryPoints"].as_u64().unwrap_or_default(),
                        disabled: one["disabled"] == true,
                    };
                    Some((champion(&one["id"])?, known))
                });
                self.grid = grid.collect();
            }
            Part::Lanes => {
                let lanes = body.as_object().into_iter().flatten();
                let lanes = lanes.filter_map(|(id, of)| {
                    let lanes = list(&of["recommendedPositions"]).filter_map(lane);
                    Some((id.parse().ok()?, lanes.collect()))
                });
                self.lanes = lanes.collect();
            }
            Part::Pickable => {
                let ids: HashSet<_> = list(body).filter_map(Value::as_i64).collect();
                // An empty list would leave the player with nothing, so it can't be right.
                self.pickable = Some(ids).filter(|ids| !ids.is_empty());
            }
        }
        self.champions = self.put_together();
    }

    fn put_together(&self) -> Vec<ChampionView> {
        // Both lists also have copies of champions for other modes, with very high numbers. They
        // only belong here if the player can pick them.
        let copy = |id: &i64| *id >= 10_000;
        let pickable = |id: &i64| self.pickable.as_ref().is_some_and(|ids| ids.contains(id));
        let known = |id: &i64| self.grid.is_empty() || self.grid.contains_key(id);
        let here = |id: &i64| known(id) && (!copy(id) || pickable(id));
        let champions = self.names.iter().filter(|(id, ..)| here(id));
        let champions = champions.map(|(id, name, alias)| {
            let known = self.grid.get(id);
            ChampionView {
                id: *id,
                name: name.clone(),
                alias: alias.clone(),
                lanes: self.lanes.get(id).cloned().unwrap_or_default(),
                mastery: known.map_or(0, |known| known.mastery),
                can_pick: (self.pickable.as_ref()).is_none_or(|ids| ids.contains(id)),
                disabled: known.is_some_and(|known| known.disabled),
            }
        });
        champions.collect()
    }
}

fn ms(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}
