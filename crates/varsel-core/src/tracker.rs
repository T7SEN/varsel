use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::mem::take;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use varsel_lcu::{LinkEvent, Map};
use varsel_protocol::{
    Action, ActionStatus, Answer, BlockView, ChampSelectView, Change, Dodged, FriendView, GameView,
    InviteView, LeagueView, LobbyView, MemberView, MomentId, Phase, PlayedView, PlayerId,
    QueueView, ReadyCheckView, ReceivedView, RemoteState, RuneBook, Runes, RunesView, SkinView,
    SpellView, SwapState, Turn,
};

use crate::loadout::Loadout;
use crate::reasons::{CUSTOM, explain};
use crate::runes::{Book, Pages, Recommended, Wanted, fits, picked_runes};
use crate::select::{Part, PickClock, Pool, Session};
use crate::timer::{Counts, Timer};
use crate::views::{
    Dodger, Invite, Lobby, Queues, ReadyCheck, Received, Search, Who, differ, friends, list,
    received, text,
};
use crate::{
    CARDS, CHAMPIONS, CURRENT_PAGE, FRIENDS, GAMEFLOW, GRID, LANES, LOBBY, NOTICES, PAGES, PHASE,
    PICKABLE, PLAYER, QUEUES, READY_CHECK, RECEIVED, RUNES, SEARCH, SELECT, SKINS, SLOTS, SPELLS,
    TREES,
};

/// How long a match waits for an answer. League gave 13 seconds when it was measured.
const WINDOW: Duration = Duration::from_secs(12);

/// League sends each lobby change twice, about 0.23 s apart. If two changes are closer together
/// than that, the second message for the first one brings back the old lobby for a moment.
const ECHO: Duration = Duration::from_millis(500);

/// While a lobby opens, League can say for a while that the player has no lanes, and then bring them
/// back. It took 0.64 s when it was measured.
const NO_LANES: Duration = Duration::from_millis(1500);

/// After a game or a champion select, League can say for a while that there's no lobby, although the
/// group's lobby is coming back. It took 10 seconds when it was measured.
const COMING_BACK: Duration = Duration::from_secs(30);

/// A friends list older than this isn't shown again. Another one comes as soon as it's needed.
const FRIENDS_KEPT: Duration = Duration::from_secs(60);
/// How long to wait before asking again for a name League didn't give.
const NAME_AGAIN: Duration = Duration::from_secs(10);

/// How long the phone says that somebody took the player out of their lobby.
const REMOVED: Duration = Duration::from_secs(5 * 60);

/// How long the phone says who left champion select.
const DODGED: Duration = Duration::from_secs(60);
/// League says who it was right after champion select ends. Later, it's about an earlier match.
const DODGE_COMES: Duration = Duration::from_secs(3);

const UNKNOWN_MODE: &str = "Unknown mode";

/// League's words for the modes with a champion select that Varsel knows: a normal game on
/// Summoner's Rift, ARAM, and ARAM: Mayhem.
const NORMAL_GAME: &str = "CLASSIC";
const ARAM: &str = "ARAM";
const MAYHEM: &str = "KIWI";

pub trait Clock: Send + Sync {
    fn now(&self) -> Instant;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Instant {
        // The same clock that `Live` waits with.
        tokio::time::Instant::now().into_std()
    }
}

/// Keeps what League last said and works out what the phone shows.
pub struct Tracker {
    clock: Arc<dyn Clock>,
    phase: Phase,
    moment: MomentId,
    league: League,
    /// The last lobby's mode and group in this phase. League can delete a lobby just before it
    /// sends the next one.
    known_lobby: (Option<i64>, Option<String>),
    /// Actions that don't work with this client.
    off: BTreeSet<Action>,
    /// The same as in `RemoteState`.
    early: Option<bool>,
    /// Whether phones may tap nothing.
    watch_only: bool,
    /// The player's turn in champion select. Each one gets a moment of its own, so a tap that was
    /// made for a ban can't do anything in the pick after it.
    turn: Option<(Turn, Option<i64>)>,
    /// What the player is going into the next game with.
    pick: GameView,
    /// The game that's running or just over, and when it started if Varsel saw that. League can
    /// close its client during a game, so it isn't kept with the rest.
    game: Option<(GameView, Option<Instant>)>,
}

impl Tracker {
    pub fn new(clock: Arc<dyn Clock>) -> Self {
        Self {
            clock,
            phase: Phase::LeagueClosed,
            moment: moment(Phase::LeagueClosed),
            league: League::default(),
            known_lobby: (None, None),
            off: BTreeSet::new(),
            early: None,
            watch_only: false,
            turn: None,
            pick: GameView::default(),
            game: None,
        }
    }

    /// Switches off exactly these actions, whatever League says. `early` is for the phone.
    pub fn switch_off(&mut self, off: BTreeSet<Action>, early: Option<bool>) -> Vec<Change> {
        if off == self.off && early == self.early {
            return Vec::new();
        }
        let now = self.clock.now();
        let before = self.state_at(now);
        self.off = off;
        self.early = early;
        changes(before, self.state_at(now))
    }

    /// Whether phones can only see what's going on.
    pub fn watch_only(&mut self, on: bool) -> Vec<Change> {
        let now = self.clock.now();
        let before = self.state_at(now);
        self.watch_only = on;
        changes(before, self.state_at(now))
    }

    fn actions(&self) -> BTreeMap<Action, ActionStatus> {
        let mut actions = self.league.actions(self.phase);
        if self.watch_only {
            for status in actions.values_mut() {
                *status = ActionStatus::NotNow;
            }
        }
        actions.extend(
            self.off
                .iter()
                .map(|off| (*off, ActionStatus::OffThisPatch)),
        );
        actions
    }

    /// Takes in one event and returns what changed, the phase first.
    pub fn apply(&mut self, event: &LinkEvent) -> Vec<Change> {
        self.update(|league, now| match event {
            LinkEvent::Connected { version } => {
                *league = League {
                    version: version.clone(),
                    ..League::default()
                };
                false
            }
            LinkEvent::Version(version) => {
                league.version.clone_from(version);
                false
            }
            LinkEvent::Closed => {
                *league = League::default();
                false
            }
            LinkEvent::Data { path, body } => league.hear(path, body.as_ref(), now),
        })
    }

    /// When to call `tick`, if nothing else happens before.
    pub fn due(&self) -> Option<Instant> {
        let league = &self.league;
        let doubted = league.lobby.doubted.as_ref().map(|(due, _)| *due);
        let penalty = league.penalty.as_ref().map(Timer::end);
        let names = league.names.values().filter_map(Name::again);
        let others = [doubted, penalty, league.coming_back, league.removed];
        let dodged = league.dodged.map(|(_, until)| until);
        others
            .into_iter()
            .flatten()
            .chain(dodged)
            .chain(names)
            .min()
    }

    pub fn tick(&mut self) -> Vec<Change> {
        self.update(|league, now| {
            league.lobby.settle(now);
            league.penalty.take_if(|penalty| penalty.end() <= now);
            league.removed.take_if(|until| *until <= now);
            league.dodged.take_if(|(_, until)| *until <= now);
            let names = &mut league.names;
            names.retain(|_, name| name.again().is_none_or(|again| again > now));
            false
        })
    }

    /// The players whose names are needed now. Each one is returned once, and again after a
    /// while or with the next lobby message if the lookup failed.
    pub fn lookups(&mut self) -> Vec<String> {
        let League {
            lobby,
            names,
            received,
            ..
        } = &mut self.league;
        let mut wanted = Vec::new();
        let members = lobby.shown.iter().flat_map(|lobby| &lobby.members);
        let invites = lobby.shown.iter().flat_map(|lobby| &lobby.invites);
        let everyone = members.map(|member| &member.who);
        let everyone = everyone.chain(invites.map(|invite| &invite.who));
        for who in everyone.chain(received.iter().map(|invite| &invite.who)) {
            if let Some(puuid) = who.unnamed()
                && !names.contains_key(puuid)
            {
                names.insert(puuid.to_owned(), Name::Asked);
                wanted.push(puuid.to_owned());
            }
        }
        wanted
    }

    /// Whether the friends list should be read now. It's there to invite someone from, and it has the
    /// pictures of those who sent an invite.
    pub fn wants_friends(&self) -> bool {
        self.can_invite() || !self.league.received(self.phase).is_empty()
    }

    /// Whether the lists of champions are needed now.
    pub fn wants_champions(&self) -> bool {
        self.selecting() || self.pick_queue().is_some()
    }

    fn selecting(&self) -> bool {
        self.phase == Phase::ChampSelect && self.league.select.is_some() && self.can_pick()
    }

    /// The queue of a lobby where the player picks champions before the queue.
    pub fn pick_queue(&self) -> Option<i64> {
        let lobby = self.league.lobby.shown.as_ref();
        let lobby = lobby.filter(|lobby| self.phase == Phase::Lobby && lobby.picks.is_some());
        lobby
            .filter(|_| !self.off.contains(&Action::LobbyPicks))?
            .queue
    }

    /// What League should recommend runes for now. Before the queue, that's also what the skins
    /// are needed for.
    pub fn wants_recommended(&self) -> Option<Wanted> {
        if self.pick_queue().is_some() {
            return self.league.looks;
        }
        let select = self.league.select.as_ref().filter(|_| self.selecting());
        let select = select.filter(|_| self.league.has_runes());
        select.and_then(Session::plays)
    }

    /// Where the game will be played.
    pub fn map(&self) -> Map {
        let select = self.league.select.as_ref().filter(|_| self.selecting());
        match select.is_some_and(Session::dealt) {
            true => Map::Abyss,
            false => Map::Rift,
        }
    }

    /// What the player is choosing for Swiftplay.
    pub fn look_at(&mut self, looks: Option<Wanted>) -> Vec<Change> {
        let looks = looks.filter(|_| self.pick_queue().is_some());
        self.update(|league, _| {
            league.looks = looks;
            false
        })
    }

    /// The runes League would put on that by itself, and the skins of the champion.
    pub fn dress(&mut self, wanted: Wanted, usual: &Value, skins: &Value) -> Vec<Change> {
        self.update(|league, _| {
            if league.looks == Some(wanted) {
                league.usual = picked_runes(usual).map(|runes| (wanted, runes));
                league.loadout.hear_wardrobe(skins);
            }
            false
        })
    }

    /// League's answer to that.
    pub fn recommend(&mut self, wanted: Wanted, body: &Value) -> Vec<Change> {
        self.update(|league, _| {
            league.recommended = Recommended::read(wanted, body);
            false
        })
    }

    /// Whether champion select works on the phone. Before it starts, only the lobby's mode can
    /// tell.
    fn can_pick(&self) -> bool {
        let off = self.off.iter().any(|action| action.chooses());
        !off && self.league.knows_select(self.phase)
    }

    fn can_invite(&self) -> bool {
        self.actions().get(&Action::LobbyInvite) == Some(&ActionStatus::Ready)
    }

    fn friends(&self) -> Vec<FriendView> {
        match self.can_invite() {
            true => self.league.friends.clone(),
            false => Vec::new(),
        }
    }

    /// The answer to a lookup. `None` if there was none.
    pub fn named(&mut self, puuid: &str, name: Option<String>) -> Vec<Change> {
        self.update(|league, now| {
            let name = name.map_or(Name::Failed(now + NAME_AGAIN), Name::Known);
            league.names.insert(puuid.to_owned(), name);
            false
        })
    }

    /// Everything the phone shows, with the times as they are right now.
    pub fn state(&self) -> RemoteState {
        self.state_at(self.clock.now())
    }

    /// `change` returns whether another match was found without a new phase.
    fn update(&mut self, change: impl FnOnce(&mut League, Instant) -> bool) -> Vec<Change> {
        // Both states are worked out for the same instant, so time passing isn't a change.
        let now = self.clock.now();
        let before = self.state_at(now);
        let wanted_friends = self.wants_friends();
        let picked_for = self.pick_queue();
        let another_match = change(&mut self.league, now);
        let phase = self.league.phase();
        let (queue, party) = self.league.which_lobby();
        let (known_queue, known_party) = &self.known_lobby;
        let another_lobby = differ(known_queue, &queue) || differ(known_party, &party);
        if phase != self.phase {
            self.known_lobby = (queue, party);
        } else {
            let known = &mut self.known_lobby;
            *known = (queue.or(known.0), party.or(known.1.take()));
        }
        if self.phase == Phase::MatchFound && phase != Phase::MatchFound {
            self.league.check = None;
        }
        self.league.expect_lobby(self.phase, phase, now);
        if phase != self.phase {
            self.league.expect_dodger(self.phase, phase, now);
        }
        if self.phase == Phase::NoLobby && phase != Phase::NoLobby {
            self.league.removed = None;
        }
        let turn = self.league.select.as_ref().map(Session::turn);
        // The first message about it comes a moment after the phase and starts nothing new.
        let another_turn = self.turn.is_some() && turn.is_some() && turn != self.turn;
        self.turn = turn.filter(|_| phase == Phase::ChampSelect);
        self.follow_game(phase, now);
        if self.phase == Phase::ChampSelect && phase != Phase::ChampSelect {
            self.league.forget_select();
        }
        if phase != self.phase
            || (another_match && phase == Phase::MatchFound)
            || (another_lobby && phase == Phase::Lobby)
            || (another_turn && phase == Phase::ChampSelect)
        {
            self.phase = phase;
            self.moment = moment(phase);
        }
        self.league.follow_phase(phase, now);
        if picked_for.is_some() && self.pick_queue() != picked_for {
            self.league.forget_lists();
        }
        if !wanted_friends && self.wants_friends() {
            self.league.forget_old_friends(now);
        }
        changes(before, self.state_at(now))
    }

    /// `phase` is the one that League is in now. The one before is still in `self`.
    fn follow_game(&mut self, phase: Phase, now: Instant) {
        if phase == Phase::ChampSelect && self.phase != Phase::ChampSelect {
            self.pick = GameView::default();
        }
        if matches!(phase, Phase::ChampSelect | Phase::InGame) {
            self.league.note_pick(&mut self.pick);
        }
        match phase {
            Phase::InGame if self.game.as_ref().is_none_or(|(game, _)| game.over) => {
                self.game = Some(match self.phase {
                    Phase::ChampSelect => (take(&mut self.pick), Some(now)),
                    _ => (GameView::default(), None),
                });
            }
            Phase::Honor | Phase::AfterGame => {
                if let Some((game, since)) = &mut self.game
                    && !game.over
                {
                    game.elapsed_ms = since.map(|since| ms(now.saturating_duration_since(since)));
                    game.over = true;
                }
            }
            // Nobody knows yet whether it goes on.
            Phase::InGame | Phase::LeagueClosed | Phase::Unsupported => {}
            _ => self.game = None,
        }
    }

    fn game(&self, now: Instant) -> Option<GameView> {
        let (game, since) = self.game.as_ref()?;
        let passed = |since| ms(now.saturating_duration_since(since));
        match self.phase {
            Phase::InGame => Some(GameView {
                elapsed_ms: since.map(passed),
                ..game.clone()
            }),
            Phase::Honor | Phase::AfterGame => Some(game.clone()),
            _ => None,
        }
    }

    fn state_at(&self, now: Instant) -> RemoteState {
        let League { check, .. } = &self.league;
        let check = check.as_ref().filter(|_| self.phase == Phase::MatchFound);
        let selecting = self.selecting();
        let picking = self.wants_champions();
        let (runes, rune_book) = match picking && (!selecting || self.league.has_runes()) {
            true => self.league.runes(self.wants_recommended()),
            false => (RunesView::default(), RuneBook::default()),
        };
        RemoteState {
            phase: self.phase,
            moment: self.moment.clone(),
            league: LeagueView {
                version: self.league.version.clone(),
                modes: self.league.queues.modes.clone(),
            },
            lobby: self.league.lobby_view(now),
            queue: self.league.queue_view(now),
            ready_check: check.map(|check| ReadyCheckView {
                remaining_ms: ms(WINDOW.saturating_sub(check.timer.value(now))),
                answer: check.answer,
            }),
            actions: self.actions(),
            champ_select_on_phone: self.can_pick(),
            early: self.early,
            champ_select: selecting.then(|| self.league.select_view(now)).flatten(),
            champions: match picking {
                true => self.league.pool.champions.clone(),
                false => Vec::new(),
            },
            spells: match picking {
                true => self.league.spells(selecting),
                false => Vec::new(),
            },
            skins: match (selecting, picking) {
                (true, _) => self.league.skins(),
                (false, true) => self.league.wardrobe(),
                (false, false) => Vec::new(),
            },
            runes,
            rune_book,
            friends: self.friends(),
            received: self.league.received_view(self.phase),
            removed: self.phase == Phase::NoLobby && self.league.removed.is_some(),
            dodged: self.league.dodged(),
            game: self.game(now),
            watch_only: self.watch_only,
        }
    }
}

/// What a phone needs to get from one state to the other, the phase first.
fn changes(before: RemoteState, after: RemoteState) -> Vec<Change> {
    let mut changes = Vec::new();
    if (after.phase, &after.moment) != (before.phase, &before.moment) {
        changes.push(Change::Phase {
            phase: after.phase,
            moment: after.moment,
        });
    }
    if after.league != before.league {
        changes.push(Change::League(after.league));
    }
    if after.lobby != before.lobby {
        changes.push(Change::Lobby(after.lobby));
    }
    if after.queue != before.queue {
        changes.push(Change::Queue(after.queue));
    }
    if after.ready_check != before.ready_check {
        changes.push(Change::ReadyCheck(after.ready_check));
    }
    if after.actions != before.actions {
        changes.push(Change::Actions(after.actions));
    }
    if after.friends != before.friends {
        changes.push(Change::Friends(after.friends));
    }
    if after.received != before.received {
        changes.push(Change::Received(after.received));
    }
    if after.removed != before.removed {
        changes.push(Change::Removed(after.removed));
    }
    if after.dodged != before.dodged {
        changes.push(Change::Dodged(after.dodged));
    }
    if after.game != before.game {
        changes.push(Change::Game(after.game));
    }
    if after.watch_only != before.watch_only {
        changes.push(Change::WatchOnly(after.watch_only));
    }
    if (after.champ_select_on_phone, after.early) != (before.champ_select_on_phone, before.early) {
        changes.push(Change::Picking {
            champ_select_on_phone: after.champ_select_on_phone,
            early: after.early,
        });
    }
    if after.champ_select != before.champ_select {
        changes.push(Change::ChampSelect(after.champ_select));
    }
    if after.champions != before.champions {
        changes.push(Change::Champions(after.champions));
    }
    if after.spells != before.spells {
        changes.push(Change::Spells(after.spells));
    }
    if after.skins != before.skins {
        changes.push(Change::Skins(after.skins));
    }
    if after.runes != before.runes {
        changes.push(Change::Runes(after.runes));
    }
    if after.rune_book != before.rune_book {
        changes.push(Change::RuneBook(after.rune_book));
    }
    changes
}

/// What League said since it opened. Everything starts out unknown.
#[derive(Default)]
struct League {
    /// Whether anything has been heard at all.
    heard: bool,
    version: String,
    phase: Option<String>,
    queues: Queues,
    lobby: LobbyMemory,
    /// Until when the last lobby may still come back.
    coming_back: Option<Instant>,
    names: HashMap<String, Name>,
    friends: Vec<FriendView>,
    friends_read: Option<Instant>,
    received: Vec<Received>,
    /// The notices League has listed by now. `None` before the first list, which can have old ones.
    notices: Option<HashSet<(String, String)>>,
    /// Until when the phone says that somebody took the player out of their lobby.
    removed: Option<Instant>,
    /// When champion select ended without a match, until League says who left.
    select_ended: Option<Instant>,
    /// Who left it, and until when the phone says so.
    dodged: Option<(Dodger, Instant)>,
    search: Option<Search>,
    /// Runs while the player is in the queue. League stops it during champion select.
    in_queue: Option<Timer>,
    penalty: Option<Timer>,
    check: Option<Check>,
    /// League can send this just before it says that champion select has started.
    select: Option<Session>,
    pick_clock: Option<PickClock>,
    /// The champions League dealt the player. They come around the same time.
    cards: Vec<i64>,
    /// Whether the game is played without runes, if League said so.
    no_runes: Option<bool>,
    pool: Pool,
    loadout: Loadout,
    pages: Pages,
    book: Book,
    recommended: Recommended,
    /// What the player is choosing for a pick before the queue.
    looks: Option<Wanted>,
    /// What League would put on it by itself.
    usual: Option<(Wanted, Runes)>,
}

enum Name {
    Asked,
    /// With when to ask again.
    Failed(Instant),
    Known(String),
}

impl Name {
    fn again(&self) -> Option<Instant> {
        match self {
            Self::Failed(again) => Some(*again),
            _ => None,
        }
    }
}

/// The match on screen.
struct Check {
    open: bool,
    answer: Answer,
    timer: Timer,
}

impl League {
    /// Returns whether another match was found while one was already on screen.
    fn hear(&mut self, path: &str, body: Option<&Value>, now: Instant) -> bool {
        self.heard = true;
        match path {
            PHASE => {
                let phase = body.map_or(Some("None"), Value::as_str);
                self.phase = Some(phase.unwrap_or_default().to_owned());
            }
            QUEUES => self.queues = body.map(Queues::read).unwrap_or_default(),
            LOBBY => {
                self.names
                    .retain(|_, name| !matches!(name, Name::Failed(_)));
                self.lobby.hear(body.map(Lobby::read), now);
            }
            FRIENDS => {
                self.friends = body.map(friends).unwrap_or_default();
                self.friends_read = Some(now);
            }
            RECEIVED => {
                self.names
                    .retain(|_, name| !matches!(name, Name::Failed(_)));
                self.received = body.map(received).unwrap_or_default();
            }
            NOTICES => self.hear_notices(body, now),
            SEARCH => self.hear_search(body.map(Search::read), now),
            READY_CHECK => return self.hear_check(body.map(ReadyCheck::read), now),
            SELECT => self.hear_select(body.and_then(Session::read), now),
            CARDS => {
                let cards = body.into_iter().flat_map(list);
                self.cards = cards.filter_map(Value::as_i64).collect();
            }
            GAMEFLOW => {
                let suppressed = "/map/properties/suppressRunesMasteriesPerks";
                let suppressed = body.and_then(|body| body.pointer(suppressed));
                self.no_runes = suppressed.and_then(Value::as_bool);
            }
            CHAMPIONS => self.pool.hear(Part::Names, body),
            GRID => self.pool.hear(Part::Grid, body),
            LANES => self.pool.hear(Part::Lanes, body),
            PICKABLE => self.pool.hear(Part::Pickable, body),
            SPELLS => self.loadout.hear_spells(body),
            PLAYER => self.loadout.hear_player(body),
            SKINS => self.loadout.hear_skins(body),
            RUNES => self.book.hear_runes(body),
            TREES => self.book.hear_trees(body),
            PAGES => self.pages.hear_pages(body),
            CURRENT_PAGE => self.pages.hear_current(body),
            SLOTS => self.pages.hear_slots(body),
            _ => {}
        }
        false
    }

    fn hear_notices(&mut self, body: Option<&Value>, now: Instant) {
        let listed = body.into_iter().flat_map(list);
        let listed: Vec<_> = listed
            .map(|notice| {
                let reason = notice["notificationReason"].as_str().unwrap_or_default();
                // League can use the same number again.
                let key = (
                    text(&notice["notificationId"]),
                    notice["timestamp"].to_string(),
                );
                (key, reason.eq_ignore_ascii_case("KICKED"))
            })
            .collect();
        if let Some(known) = &self.notices {
            let kicked = |(key, kicked): &(_, bool)| *kicked && !known.contains(key);
            if listed.iter().any(kicked) {
                self.removed = Some(now + REMOVED);
            }
        }
        self.notices = Some(listed.into_iter().map(|(key, _)| key).collect());
    }

    fn forget_old_friends(&mut self, now: Instant) {
        let old = |read: Instant| now.saturating_duration_since(read) > FRIENDS_KEPT;
        if self.friends_read.is_some_and(old) {
            self.friends.clear();
        }
    }

    fn hear_select(&mut self, mut select: Option<Session>, now: Instant) {
        let wall = SystemTime::now().duration_since(UNIX_EPOCH);
        let wall = wall.map_or(0, |wall| wall.as_millis() as u64);
        match (&mut self.pick_clock, &select) {
            (Some(clock), Some(select)) => clock.hear(select.reading, now, wall),
            (clock, select) => {
                *clock = (select.as_ref()).map(|select| PickClock::new(select.reading, now, wall));
            }
        }
        if let (Some(select), Some(before)) = (&mut select, &self.select) {
            select.follow(before);
        }
        self.select = select;
    }

    /// Adds what's known by now. League takes the lobby and the champion select away around the
    /// time the game starts, so what's missing stays as it was.
    fn note_pick(&self, pick: &mut GameView) {
        let select = self.select.as_ref();
        if let Some((champion, lane)) = select.and_then(Session::plays) {
            pick.lane = lane;
            let mut champions = self.pool.champions.iter();
            let known = champions.find(|one| one.id == champion);
            pick.champion = known.map(|one| PlayedView {
                id: one.id,
                name: one.name.clone(),
                alias: one.alias.clone(),
            });
        }
        let lobby = self.lobby.shown.as_ref();
        let queue = lobby.and_then(|lobby| lobby.queue);
        let queue = queue.or(select.and_then(|select| select.queue));
        let mode = queue.and_then(|queue| self.queues.names.get(&queue));
        if let Some(mode) = mode {
            pick.mode = Some(mode.clone());
        }
    }

    fn forget_select(&mut self) {
        self.select = None;
        self.pick_clock = None;
        self.cards = Vec::new();
        self.no_runes = None;
        self.forget_lists();
    }

    /// Everything there is to pick, and what the player was looking at.
    fn forget_lists(&mut self) {
        self.pool = Pool::default();
        self.loadout = Loadout::default();
        self.book = Book::default();
        self.recommended = Recommended::default();
        self.looks = None;
        self.usual = None;
    }

    fn runes(&self, wanted: Option<Wanted>) -> (RunesView, RuneBook) {
        let book = self.book.view();
        let (runes, lane) = self.recommended.view(wanted, &book);
        let usual = self.usual.as_ref();
        let usual = usual.filter(|(of, runes)| Some(*of) == wanted && fits(&book, runes));
        let usual = usual.map(|(_, runes)| runes.clone());
        (self.pages.view(runes, lane, usual), book)
    }

    /// The spells for champion select, or for the lobby that's open.
    fn spells(&self, selecting: bool) -> Vec<SpellView> {
        let select = self.select.as_ref().filter(|_| selecting);
        let usual = match select.is_some_and(Session::dealt) {
            true => ARAM,
            false => NORMAL_GAME,
        };
        self.loadout.spells(self.game_mode(select).unwrap_or(usual))
    }

    /// League's word for the mode of this champion select, or of the lobby.
    fn game_mode(&self, select: Option<&Session>) -> Option<&str> {
        let lobby = self.lobby.shown.as_ref();
        let queue = select.and_then(|select| select.queue);
        let queue = queue.or(lobby.and_then(|lobby| lobby.queue));
        let mode = lobby.and_then(|lobby| lobby.game_mode.as_ref());
        let mode = mode.or_else(|| self.queues.game_modes.get(&queue?));
        mode.map(String::as_str)
    }

    /// Whether this champion select is for a game with runes.
    fn has_runes(&self) -> bool {
        let select = self.select.as_ref().filter(|select| select.dealt());
        select.is_none_or(|_| {
            let mayhem = self.game_mode(select) == Some(MAYHEM);
            !self.no_runes.unwrap_or(mayhem)
        })
    }

    fn wardrobe(&self) -> Vec<SkinView> {
        let champion = self.looks.map(|(champion, _)| champion);
        champion.map_or_else(Vec::new, |champion| self.loadout.wardrobe(champion))
    }

    fn skins(&self) -> Vec<SkinView> {
        let champion = self.select.as_ref().and_then(Session::dresses);
        champion.map_or_else(Vec::new, |champion| self.loadout.skins(champion))
    }

    /// Whether it's a kind of champion select that Varsel has screens for.
    fn knows_select(&self, phase: Phase) -> bool {
        let select = self.select.as_ref();
        let select = select.filter(|_| phase == Phase::ChampSelect);
        let custom = (self.lobby.shown.as_ref()).is_some_and(|lobby| lobby.custom);
        let fits = |mode| match (select, mode) {
            (_, NORMAL_GAME) => select.is_none_or(|select| !select.dealt()),
            // A custom game there can have other rules, which only shows once it has begun.
            (None, ARAM | MAYHEM) => !custom,
            (Some(select), ARAM | MAYHEM) => select.dealt(),
            _ => false,
        };
        select.is_none_or(Session::known) && self.game_mode(select).is_none_or(fits)
    }

    fn select_view(&self, now: Instant) -> Option<ChampSelectView> {
        let left = (self.pick_clock.as_ref()).and_then(|clock| clock.left(now));
        let mut view = self.select.as_ref()?.view(left);
        if let Some(dealt) = &mut view.dealt {
            dealt.cards.clone_from(&self.cards);
        }
        view.has_runes = self.has_runes();
        Some(view)
    }

    fn hear_search(&mut self, search: Option<Search>, now: Instant) {
        if let (Some(timer), Some(search)) = (&mut self.in_queue, &search) {
            timer.hear(search.elapsed, now);
        }
        match (&mut self.penalty, search.as_ref().and_then(|s| s.penalty)) {
            (Some(timer), Some(left)) => timer.hear(left, now),
            (timer, left) => *timer = left.map(|left| Timer::new(Counts::Down, left, now)),
        }
        self.search = search;
        self.hear_dodger(now);
    }

    fn expect_dodger(&mut self, before: Phase, phase: Phase, now: Instant) {
        let ended = before == Phase::ChampSelect && matches!(phase, Phase::InQueue | Phase::Lobby);
        self.select_ended = ended.then_some(now);
        self.dodged = None;
        // A new queue starts without one from the party, so this can only be about this match.
        let known = self.search.as_ref().and_then(|search| search.dodger);
        if matches!(known, Some(Dodger::Party(_))) {
            self.hear_dodger(now);
        }
    }

    fn hear_dodger(&mut self, now: Instant) {
        let dodger = self.search.as_ref().and_then(|search| search.dodger);
        let recent = |ended: Instant| now.saturating_duration_since(ended) <= DODGE_COMES;
        if let Some(dodger) = dodger
            && self.select_ended.is_some_and(recent)
        {
            self.select_ended = None;
            self.dodged = Some((dodger, now + DODGED));
        }
    }

    /// Players who left themselves don't have to be told.
    fn dodged(&self) -> Option<Dodged> {
        let (dodger, _) = self.dodged?;
        let Dodger::Party(player) = dodger else {
            return Some(Dodged::Stranger);
        };
        let lobby = self.lobby.shown.as_ref();
        let mut members = lobby.into_iter().flat_map(|lobby| &lobby.members);
        let member = members.find(|member| player.is_some() && member.player == player);
        match member {
            Some(member) if member.me => None,
            Some(member) => Some(Dodged::Friend {
                name: self.name(&member.who, member.player),
            }),
            None => Some(Dodged::Friend {
                name: String::new(),
            }),
        }
    }

    fn hear_check(&mut self, check: Option<ReadyCheck>, now: Instant) -> bool {
        let Some(new) = check.filter(|check| check.open) else {
            // League drops the check just before the phase changes. The answer stays on screen
            // until then.
            if let Some(check) = &mut self.check {
                check.open = false;
            }
            return false;
        };
        if let Some(check) = &mut self.check
            && check.open
            && new.timer >= check.timer.said()
        {
            check.answer = new.answer;
            check.timer.hear(new.timer, now);
            return false;
        }
        let next = Check {
            open: true,
            answer: new.answer,
            timer: Timer::new(Counts::Up, new.timer, now),
        };
        self.check.replace(next).is_some()
    }

    /// The mode and the group of the lobby on screen.
    fn which_lobby(&self) -> (Option<i64>, Option<String>) {
        let lobby = self.lobby.shown.as_ref();
        (
            lobby.and_then(|lobby| lobby.queue),
            lobby.and_then(|lobby| lobby.party.clone()),
        )
    }

    /// The invites that can be answered now. In a queue or a game they would only be in the way.
    fn received(&self, phase: Phase) -> &[Received] {
        match phase {
            Phase::NoLobby | Phase::Lobby => &self.received,
            _ => &[],
        }
    }

    fn received_view(&self, phase: Phase) -> Vec<ReceivedView> {
        let received = self.received(phase).iter().map(|invite| ReceivedView {
            id: invite.id.clone(),
            player: invite.player,
            name: self.name(&invite.who, Some(invite.player)),
            icon: self.friend(invite.player).and_then(|friend| friend.icon),
            queue: invite.queue,
            mode: self.mode_name(invite.queue),
            can_accept: invite.can_accept,
        });
        received.collect()
    }

    fn mode_name(&self, queue: Option<i64>) -> String {
        let name = queue.and_then(|queue| self.queues.names.get(&queue));
        name.map_or(UNKNOWN_MODE, String::as_str).to_owned()
    }

    fn expect_lobby(&mut self, before: Phase, phase: Phase, now: Instant) {
        let playing = matches!(
            before,
            Phase::ChampSelect | Phase::InGame | Phase::Honor | Phase::AfterGame
        );
        if phase != Phase::NoLobby {
            self.coming_back = None;
        } else if playing {
            self.coming_back = Some(now + COMING_BACK);
        }
        self.coming_back.take_if(|until| *until <= now);
    }

    /// The two running views belong to a phase. League's messages for them can arrive just before
    /// or after the phase does.
    fn follow_phase(&mut self, phase: Phase, now: Instant) {
        if !matches!(phase, Phase::InQueue | Phase::MatchFound) {
            self.in_queue = None;
        } else if let (None, Some(search)) = (&self.in_queue, &self.search) {
            self.in_queue = Some(Timer::new(Counts::Up, search.elapsed, now));
        }
        if phase != Phase::MatchFound && self.check.as_ref().is_some_and(|check| !check.open) {
            self.check = None;
        }
    }

    fn phase(&self) -> Phase {
        let Some(phase) = &self.phase else {
            // League is open, but the first thing it should say is missing.
            return if self.heard {
                Phase::Unsupported
            } else {
                Phase::LeagueClosed
            };
        };
        let lobby = self.lobby.shown.as_ref();
        let custom = lobby.is_some_and(|lobby| lobby.custom);
        let other_game = lobby.is_some_and(|lobby| lobby.other_game);
        match phase.as_str() {
            "Lobby" | "Matchmaking" | "ReadyCheck" if other_game => Phase::Unsupported,
            "None" => Phase::NoLobby,
            "Lobby" => Phase::Lobby,
            // A custom game goes through both within half a second and accepts by itself.
            "Matchmaking" | "ReadyCheck" if custom => Phase::Lobby,
            "Matchmaking" => Phase::InQueue,
            "ReadyCheck" => Phase::MatchFound,
            "ChampSelect" => Phase::ChampSelect,
            "GameStart" | "InProgress" | "Reconnect" => Phase::InGame,
            "PreEndOfGame" => Phase::Honor,
            "WaitingForStats" | "EndOfGame" => Phase::AfterGame,
            _ => Phase::Unsupported,
        }
    }

    fn lobby_view(&self, now: Instant) -> Option<LobbyView> {
        let lobby = self.lobby.shown.as_ref()?;
        let members = lobby.members.iter().map(|member| MemberView {
            player: member.player,
            name: self.name(&member.who, member.player),
            icon: member.icon,
            lanes: member.lanes.clone(),
            is_leader: member.leader,
            is_me: member.me,
            can_invite: member.may_invite,
        });
        // Someone who joined and left again can be invited like any other friend.
        let left = |invite: &&Invite| invite.declined && self.lobby.joined.contains(&invite.player);
        let invites = lobby.invites.iter().filter(|invite| !left(invite));
        let invites = invites.map(|invite| InviteView {
            player: invite.player,
            name: self.name(&invite.who, Some(invite.player)),
            // The invitation itself has none.
            icon: self.friend(invite.player).and_then(|friend| friend.icon),
            declined: invite.declined,
        });
        Some(LobbyView {
            queue: lobby.queue,
            mode: self.mode_name(lobby.queue),
            lanes: lobby.lanes,
            picks: lobby.picks.clone(),
            members: members.collect(),
            invites: invites.collect(),
            open: lobby.open,
            is_leader: lobby.leader == Some(true),
            blocks: self.blocks(lobby, now),
        })
    }

    fn friend(&self, player: PlayerId) -> Option<&FriendView> {
        self.friends.iter().find(|friend| friend.player == player)
    }

    fn name(&self, who: &Who, player: Option<PlayerId>) -> String {
        let looked_up = who.unnamed().and_then(|puuid| self.names.get(puuid));
        if let Some(Name::Known(name)) = looked_up {
            return name.clone();
        }
        let friend = player.and_then(|player| self.friend(player));
        match friend {
            Some(friend) if who.given.is_empty() => friend.name.clone(),
            _ => who.given.clone(),
        }
    }

    fn blocks(&self, lobby: &Lobby, now: Instant) -> Vec<BlockView> {
        if lobby.custom {
            let text = CUSTOM.to_owned();
            return vec![BlockView::Other { text }];
        }
        let penalty = self.penalty.as_ref().map(|left| BlockView::Penalty {
            remaining_ms: ms(left.value(now)),
        });
        let not_leader = (lobby.leader == Some(false)).then_some(BlockView::NotLeader);
        let mut reasons = lobby.restrictions.clone();
        reasons.extend(self.search.iter().flat_map(|search| search.reasons.clone()));
        let mut blocks: Vec<_> = penalty.into_iter().chain(not_leader).collect();
        for reason in reasons {
            let text = explain(&reason).to_owned();
            let block = BlockView::Other { text };
            if !blocks.contains(&block) {
                blocks.push(block);
            }
        }
        blocks
    }

    fn queue_view(&self, now: Instant) -> Option<QueueView> {
        let elapsed = self.in_queue.as_ref()?.value(now);
        let estimate = self.search.as_ref().and_then(|search| search.estimate);
        Some(QueueView {
            elapsed_ms: ms(elapsed),
            estimate_ms: estimate.map(ms),
        })
    }

    fn actions(&self, phase: Phase) -> BTreeMap<Action, ActionStatus> {
        let lobby = self.lobby.shown.as_ref();
        let may_start = lobby
            .is_some_and(|lobby| lobby.may_start && !lobby.custom && lobby.leader != Some(false));
        // With others in the lobby it might break up the group. Nobody has tried it yet.
        let alone = |lobby: &Lobby| lobby.members.len() <= 1;
        let may_change = match phase {
            Phase::NoLobby => self.coming_back.is_none() && lobby.is_none_or(alone),
            Phase::Lobby => lobby.is_some_and(|lobby| {
                lobby.may_change && !lobby.custom && lobby.leader != Some(false) && alone(lobby)
            }),
            _ => false,
        };
        let has_lanes = lobby.is_some_and(|lobby| lobby.lanes.is_some() && !lobby.custom);
        // A custom game's lobby can only be left. Once its game starts, League says another phase
        // while the phone still shows the lobby.
        let may_leave =
            lobby.is_some() && phase == Phase::Lobby && self.phase.as_deref() == Some("Lobby");
        let group = lobby.filter(|lobby| phase == Phase::Lobby && !lobby.custom);
        let has_room = |lobby: &Lobby| {
            let size = lobby.queue.and_then(|queue| self.queues.sizes.get(&queue));
            size.is_none_or(|size| lobby.members.len() < *size)
        };
        let may_invite = group.is_some_and(|lobby| lobby.may_invite && has_room(lobby));
        let led = group.filter(|lobby| lobby.leader == Some(true));
        let others = led.filter(|lobby| !alone(lobby));
        let check = self.check.as_ref();
        let unanswered = check.is_some_and(|check| check.open && check.answer == Answer::None);
        let answer = phase == Phase::MatchFound && unanswered;
        let ready = [
            (
                Action::QueueStart,
                phase == Phase::Lobby && may_start && self.penalty.is_none(),
            ),
            (Action::QueueCancel, phase == Phase::InQueue),
            (Action::ReadyAccept, answer),
            (Action::ReadyDecline, answer),
            // Not tried yet while League waits for the results.
            (
                Action::LobbyReturn,
                matches!(self.phase.as_deref(), Some("PreEndOfGame" | "EndOfGame")),
            ),
            (
                Action::LobbyMode,
                may_change && !self.queues.modes.is_empty(),
            ),
            (Action::LobbyLanes, phase == Phase::Lobby && has_lanes),
            (Action::LobbyLeave, may_leave),
            (Action::LobbyOpen, led.is_some_and(|lobby| lobby.may_permit)),
            (Action::LobbyInvite, may_invite),
            (Action::LobbyInviteName, may_invite),
            (
                Action::LobbyPicks,
                phase == Phase::Lobby && lobby.is_some_and(|lobby| lobby.picks.is_some()) && {
                    let lists = !self.pool.champions.is_empty() && !self.spells(false).is_empty();
                    lists && !self.book.view().trees.is_empty()
                },
            ),
            (
                Action::LobbyKick,
                others.is_some_and(|lobby| lobby.may_kick),
            ),
            (Action::LobbyPromote, others.is_some()),
            (
                Action::LobbyPermit,
                others.is_some_and(|lobby| lobby.may_permit),
            ),
        ];
        let received = self.received(phase);
        let answers = [
            (
                Action::InviteAccept,
                received.iter().any(|invite| invite.can_accept),
            ),
            (Action::InviteDecline, !received.is_empty()),
        ];
        let known = phase == Phase::ChampSelect && self.knows_select(phase);
        let select = self.select.as_ref().filter(|_| known);
        let (turn, open) = select.map_or((Turn::Finish, None), Session::turn);
        let picks = [
            // A card is only chosen, so nobody sees which one the player is thinking of.
            (
                Action::ChampSelectSelect,
                open.is_some() && !select.is_some_and(Session::dealt),
            ),
            (Action::ChampSelectBan, turn == Turn::Ban),
            (Action::ChampSelectLock, turn == Turn::Pick),
            (
                Action::ChampSelectTake,
                select.is_some_and(Session::can_take),
            ),
        ];
        let changing = select.filter(|select| select.open());
        let (runes, book) = match changing.filter(|_| self.has_runes()) {
            Some(select) => self.runes(select.plays()),
            None => (RunesView::default(), RuneBook::default()),
        };
        let swap = |state| changing.is_some_and(|select| select.has_swap(state));
        let changes = [
            (
                Action::ChampSelectSpells,
                changing.is_some() && !self.spells(true).is_empty(),
            ),
            (
                Action::ChampSelectSkin,
                changing.is_some() && !self.skins().is_empty(),
            ),
            (Action::SwapAsk, swap(SwapState::Ready)),
            (Action::SwapAccept, swap(SwapState::Offered)),
            (Action::SwapDecline, swap(SwapState::Offered)),
            (Action::SwapCancel, swap(SwapState::Asked)),
            (Action::RunesPick, !runes.pages.is_empty()),
            (Action::RunesUse, !runes.recommended.is_empty()),
            (Action::RunesSave, !book.trees.is_empty()),
            (
                Action::RunesDelete,
                runes.pages.iter().any(|page| page.can_delete),
            ),
        ];
        let status = |ready| match ready {
            true => ActionStatus::Ready,
            false => ActionStatus::NotNow,
        };
        let all = ready.into_iter().chain(answers).chain(picks).chain(changes);
        all.map(|(action, ready)| (action, status(ready))).collect()
    }
}

/// The lobby, without the flicker of late messages.
#[derive(Default)]
struct LobbyMemory {
    shown: Option<Lobby>,
    /// Everyone who was in it at some point. When they leave, League says that they declined.
    joined: HashSet<PlayerId>,
    /// Lobbies that were on screen until a moment ago.
    replaced: Vec<(Instant, Lobby)>,
    /// A message that brings one of those back or takes the lanes away, and when to believe it.
    doubted: Option<(Instant, Lobby)>,
}

impl LobbyMemory {
    fn hear(&mut self, new: Option<Lobby>, now: Instant) {
        self.settle(now);
        let Some(new) = new else {
            *self = Self::default();
            return;
        };
        let doubted = self.doubted.take();
        self.replaced.retain(|(until, _)| now < *until + ECHO);
        if self.shown.as_ref() == Some(&new) {
            return;
        }
        if self.shown.as_ref().is_some_and(|old| old.loses_lanes(&new)) {
            let same = doubted.filter(|(_, old)| old.lanes == new.lanes);
            let due = same.map_or(now + NO_LANES, |(due, _)| due);
            self.doubted = Some((due, new));
            return;
        }
        if self.replaced.iter().any(|(_, old)| *old == new) {
            self.doubted = Some((now + ECHO, new));
            return;
        }
        if let Some(old) = self.show(new) {
            self.replaced.push((now, old));
        }
    }

    /// Shows a doubted lobby once nothing has contradicted it for long enough.
    fn settle(&mut self, now: Instant) {
        if let Some((_, lobby)) = self.doubted.take_if(|(due, _)| *due <= now) {
            self.show(lobby);
            self.replaced.clear();
        }
    }

    fn show(&mut self, lobby: Lobby) -> Option<Lobby> {
        if (self.shown.as_ref()).is_some_and(|old| differ(&old.party, &lobby.party)) {
            self.joined.clear();
        }
        let members = lobby.members.iter().filter_map(|member| member.player);
        self.joined.extend(members);
        self.shown.replace(lobby)
    }
}

/// A new name for a stretch of time. It isn't a secret, it only has to differ from the others.
fn moment(phase: Phase) -> MomentId {
    let name = json!(phase);
    let random = RandomState::new().hash_one(Instant::now()) as u32;
    MomentId(format!(
        "{}-{random:08x}",
        name.as_str().unwrap_or_default()
    ))
}

fn ms(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}
