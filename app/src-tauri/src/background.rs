//! Ties League, the relay, the phones and the saved data together.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use data_encoding::BASE64URL_NOPAD;
use serde::Serialize;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio::time::timeout;
use varsel_core::{
    Alert, AlertResult, CommandRunner, Early, Live, PATCH_KEY, Patches, Signed, WATCH, Web,
    alert_result, build_alert,
};
use varsel_lcu::process::is_open;
use varsel_lcu::{Link, LinkConfig};
use varsel_protocol::{
    AlertKind, Answer, ChampSelectView, Change, Channel, GameView, InviteId, LobbyView, MomentId,
    PROTOCOL_VERSION, PcIntro, PcMsg, Phase, PhoneIntro, PlayedView, PushAddress, QueueView,
    ReadyCheckView, RemoteState, Turn, given_name,
};

use crate::activity::{Activity, Entry};
use crate::glance::summary;
use crate::log::{Event, Log};
use crate::pairing::{Guest, PAIRING_TIME, Pairing, Step, Way};
use crate::phones::{FromPhone, Inbox, Line, Shared, session};
use crate::power::{Power, needs_awake};
use crate::relay_link::{self, Conn, Hurry, RelayEvent, RelaySender, RelayState};
use crate::store::{Found, Phone, Store, StoreError, Wants};
use crate::watched::Watched;

/// As many as the relay takes for one PC.
const MOST_PHONES: usize = 20;
/// The longest address the relay passes on.
const LONGEST_ADDRESS: usize = 2048;
/// Messages from one phone that may wait to be read.
const BACKLOG: usize = 64;
/// One test alert per phone in this time, and only so many from all phones in a minute. The
/// relay sends 20 a minute, and a match needs those.
const TEST_PAUSE: Duration = Duration::from_secs(5);
const MOST_TESTS: usize = 6;
/// The player locks the phone first, to hear the test the way a real alert sounds.
const TEST_WAIT: Duration = Duration::from_secs(5);
const MINUTE: Duration = Duration::from_secs(60);
/// The game itself. The client has another name, and can close or crash while this one runs.
pub const GAME: &str = "League of Legends.exe";
/// How long a new pairing code waits for the connection.
const CONNECT_WAIT: Duration = Duration::from_secs(8);
/// The relay tries twice and says how it went.
const ALERT_ANSWER: Duration = Duration::from_secs(20);
/// How long a match waits if League hasn't said it yet.
const MATCH_TIME: Duration = Duration::from_secs(10);
/// An alert with less time left than this only annoys.
const TOO_LATE: Duration = Duration::from_secs(2);
/// An alert that failed is sent again after this. The relay has tried twice by then. Only a match
/// is tried again this soon every time. The others wait twice as long after each try.
const ALERT_RETRY: Duration = Duration::from_secs(2);
const LONGEST_RETRY: Duration = Duration::from_secs(60);
/// How long the connection is checked again and again after an invite or a turn.
const HURRY_TIME: Duration = Duration::from_secs(15);
/// How long an invite is worth an alert.
const INVITE_TIME: Duration = Duration::from_secs(300);
/// Someone could send one invite after another. Each phone hears about the first, and sees the rest
/// when it's opened.
const INVITE_PAUSE: Duration = Duration::from_secs(10);
/// How many invites Varsel remembers, so an old one that shows up again doesn't count as new.
const MOST_INVITES: usize = 50;
/// How many alerts it remembers, for a result that comes late.
const MOST_SENT: usize = 50;
const PATCHES: &str = "patches.dat";
const EARLY: &str = "pick-early";

pub struct Config {
    /// Where the relay and the phone app are.
    pub site: String,
    pub folder: PathBuf,
    pub pc_name: String,
    pub league: LinkConfig,
    pub pairing_time: Duration,
    /// Between asking for a test alert and sending it.
    pub test_wait: Duration,
    /// The program that runs during a game.
    pub game: String,
    /// How often to look for it once League's client is gone.
    pub look_for_game: Duration,
}

impl Config {
    pub fn new(site: String, folder: PathBuf, pc_name: String) -> Self {
        Self {
            site,
            folder,
            pc_name,
            league: LinkConfig::new(WATCH.to_vec()),
            pairing_time: PAIRING_TIME,
            test_wait: TEST_WAIT,
            game: GAME.to_owned(),
            look_for_game: MINUTE,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("Varsel can't ask Windows to stay awake: {0}")]
    Power(#[from] io::Error),
    #[error("Varsel can't set up its downloads: {0}")]
    Web(String),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[cfg_attr(test, ts(type = "string"))]
    pub phase: Phase,
    pub relay: RelayState,
    pub phones_connected: usize,
    /// Whether the PC is kept from falling asleep.
    pub awake: bool,
    /// Whether a game is running. League can close its client during it.
    pub playing: bool,
    /// The above in one line.
    pub summary: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct PhoneView {
    pub id: String,
    pub name: String,
    pub connected: bool,
    /// `None` if it gets no alerts.
    pub alerts: Option<Wants>,
    /// Seconds since 1970.
    pub last_seen: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum PairingStage {
    Open,
    /// The same digits are on the phone, if nobody is in between.
    Compare {
        /// Which phone this is about. An answer has to name it.
        id: u32,
        name: String,
        digits: String,
    },
    Paired {
        /// Which phone it is.
        phone: String,
        name: String,
    },
    Refused,
    Expired,
    TooManyTries,
    TooManyPhones,
    NotSaved,
}

/// Everything the tray and the window show.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub status: Status,
    pub phones: Vec<PhoneView>,
    pub pairing: Option<PairingStage>,
}

/// What Home shows of League, with the times as they are now. The window has the same types for it
/// as the phone.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Home {
    /// Pictures have to match it.
    pub version: String,
    pub lobby: Option<LobbyView>,
    pub queue: Option<QueueView>,
    pub ready_check: Option<ReadyCheckView>,
    pub champ_select: Option<ChampSelectView>,
    /// The champions the player's team shows.
    pub champions: Vec<PlayedView>,
    pub game: Option<GameView>,
    pub activity: Vec<Entry>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub qr_svg: String,
    pub code: String,
    pub expires_in_ms: u64,
    /// What the QR code says.
    #[serde(skip)]
    pub link: String,
}

#[derive(Debug, thiserror::Error)]
pub enum RequestError {
    #[error("Varsel isn't connected. Check your internet, then try again.")]
    Offline,
    #[error("Varsel couldn't make a code. Try again.")]
    NoCode,
    #[error("Varsel couldn't save this. Check that your disk isn't full, then try again.")]
    NotSaved,
    #[error("No phone has its alerts on. Turn them on first.")]
    NoAlerts,
    #[error("The alert didn't go out. Try again in a moment.")]
    NotSent,
    #[error("A phone needs a name.")]
    NoName,
    #[error("Varsel is closing.")]
    Closing,
}

enum Request {
    Pair(Box<Pairing>, oneshot::Sender<Result<Offer, RequestError>>),
    Approve(u32, bool, oneshot::Sender<()>),
    Remove(String, oneshot::Sender<Result<(), RequestError>>),
    Rename(String, String, oneshot::Sender<Result<(), RequestError>>),
    TestAlert(oneshot::Sender<Result<(), RequestError>>),
    Stop(oneshot::Sender<()>),
}

/// Runs in the background until it's dropped.
pub struct Varsel {
    requests: mpsc::UnboundedSender<Request>,
    view: watch::Receiver<View>,
    shared: Arc<Shared>,
    pairing_time: Duration,
    found: Found,
}

impl Varsel {
    /// Needs a Tokio runtime.
    pub fn start(config: Config) -> Result<Self, StartError> {
        let (store, found) = Store::open(&config.folder)?;
        let power = Power::new()?;
        let web = Web::new(&config.site).map_err(|error| StartError::Web(error.to_string()))?;
        let patches = Patches::start(
            web,
            PATCH_KEY,
            config.folder.join(PATCHES),
            Signed::built_in(),
        );
        let log = Arc::new(Log::open(&config.folder));
        log.add(&Event::Started);
        let (api, events) = Link::start(config.league);
        let api = Arc::new(Watched::new(api, log.clone()));
        let early = Early::open(config.folder.join(EARLY));
        let live = Live::start(api.clone(), events, patches, early);
        let state = live.state();
        let runner = Arc::new(CommandRunner::new(api, live.state()));
        let shared = Arc::new(Shared {
            me: store.identity().clone(),
            pc_name: config.pc_name,
            live,
            runner,
            log,
            activity: Activity::starting(),
        });
        let (snapshot, updates) = shared.live.join();
        tokio::spawn(follow(Arc::downgrade(&shared), snapshot, updates));
        let (relay, hurry) = relay_link::start(&config.site, shared.me.clone());
        let (to_app, from_phones) = mpsc::unbounded_channel();
        let (requests, asked) = mpsc::unbounded_channel();
        let mut app = App {
            site: config.site,
            shared: shared.clone(),
            store,
            power,
            hurry,
            relay: None,
            relay_state: RelayState::Connecting,
            state: state.borrow().clone(),
            playing: false,
            game: config.game,
            look_for_game: config.look_for_game,
            next_look: None,
            peers: HashMap::new(),
            to_app,
            pairing: None,
            comparing: None,
            compared: 0,
            stage: None,
            alerted: None,
            invited: VecDeque::new(),
            last_invite: None,
            turn: None,
            waiting: Vec::new(),
            sent: 0,
            sent_for: VecDeque::new(),
            waits_until: Instant::now(),
            gone: HashSet::new(),
            tested: VecDeque::new(),
            tests: VecDeque::new(),
            test_wait: config.test_wait,
            tried: None,
        };
        let (shown, view) = watch::channel(app.view());
        let inputs = Inputs {
            relay,
            from_phones,
            state,
            asked,
        };
        tokio::spawn(async move { app.run(inputs, shown).await });
        Ok(Self {
            requests,
            view,
            shared,
            pairing_time: config.pairing_time,
            found,
        })
    }

    /// Whether the saved phones were there at the start.
    pub fn found(&self) -> Found {
        self.found
    }

    pub fn view(&self) -> watch::Receiver<View> {
        self.view.clone()
    }

    /// League's state after each change, for whoever wants to know that there was one.
    pub fn league(&self) -> watch::Receiver<RemoteState> {
        self.shared.live.state()
    }

    pub fn activity(&self) -> watch::Receiver<Vec<Entry>> {
        self.shared.activity.entries()
    }

    pub fn home(&self) -> Option<Home> {
        // Unlike the last state, a snapshot has the times of this moment.
        let (PcMsg::Snapshot { state, .. }, _) = self.shared.live.join() else {
            return None;
        };
        let team = state.champ_select.iter().flat_map(|select| &select.mine);
        let shown: HashSet<_> = team.filter_map(|seat| seat.champion).collect();
        let champions = state.champions.into_iter();
        let champions = champions.filter(|one| shown.contains(&one.id));
        Some(Home {
            version: state.league.version,
            lobby: state.lobby,
            queue: state.queue,
            ready_check: state.ready_check,
            champ_select: state.champ_select,
            champions: champions
                .map(|one| PlayedView {
                    id: one.id,
                    name: one.name,
                    alias: one.alias,
                })
                .collect(),
            game: state.game,
            activity: self.activity().borrow().clone(),
        })
    }

    /// Whether phones can tap things, or only watch.
    pub fn allow_phone_control(&self, on: bool) {
        self.shared.live.watch_only(!on);
    }

    /// The log from this long ago until now, compressed. It can take a moment.
    pub async fn pack_log(&self, back: Duration) -> Vec<u8> {
        let shared = self.shared.clone();
        let pack = move || shared.pack_log(back);
        tokio::task::spawn_blocking(pack).await.unwrap_or_default()
    }

    /// When Varsel crashed, in milliseconds since 1970, until the player has answered it.
    pub fn crashed(&self) -> Option<u64> {
        self.shared.log.crashed()
    }

    pub fn forget_crash(&self) {
        self.shared.log.forget_crash();
    }

    /// Writes down a click on Open League, and why it didn't work.
    pub fn log_open_league(&self, result: Result<(), io::ErrorKind>) {
        self.shared.log.add(&Event::OpenLeague(result));
    }

    /// Makes a new QR code and a new code to type. Older ones stop working.
    /// The window may ask for this before Varsel is connected for the first time.
    pub async fn start_pairing(&self) -> Result<Offer, RequestError> {
        let mut view = self.view.clone();
        let connecting = |view: &View| view.status.relay == RelayState::Connecting;
        // If it takes longer, the answer says that it's offline.
        let _ = timeout(CONNECT_WAIT, view.wait_for(|view| !connecting(view))).await;
        let (shared, lasts) = (self.shared.clone(), self.pairing_time);
        let make = move || Pairing::new(&shared.me, lasts);
        let pairing = tokio::task::spawn_blocking(make).await;
        let pairing = pairing.ok().and_then(Result::ok);
        let pairing = Box::new(pairing.ok_or(RequestError::NoCode)?);
        self.ask(|reply| Request::Pair(pairing, reply)).await?
    }

    /// Answers whether the digits on both screens are the same. `id` comes from
    /// `PairingStage::Compare`. If another phone has taken that one's place, nothing happens.
    pub async fn approve_pairing(&self, id: u32, same: bool) {
        // If Varsel is closing, there's nothing left to approve.
        let _ = self.ask(|reply| Request::Approve(id, same, reply)).await;
    }

    pub async fn remove_phone(&self, id: &str) -> Result<(), RequestError> {
        self.ask(|reply| Request::Remove(id.to_owned(), reply))
            .await?
    }

    /// Gives a phone the name that this PC shows for it.
    pub async fn rename_phone(&self, id: &str, name: &str) -> Result<(), RequestError> {
        let name = given_name(name).ok_or(RequestError::NoName)?;
        self.ask(|reply| Request::Rename(id.to_owned(), name, reply))
            .await?
    }

    /// Sends an alert to every phone that gets any, and waits until one of them is on its way.
    pub async fn try_alerts(&self) -> Result<(), RequestError> {
        let sent = timeout(ALERT_ANSWER, self.ask(Request::TestAlert)).await;
        sent.map_err(|_| RequestError::NotSent)??
    }

    /// Ends every phone's session and saves when they were here.
    pub async fn stop(&self) {
        let _ = self.ask(Request::Stop).await;
    }

    async fn ask<T>(
        &self,
        request: impl FnOnce(oneshot::Sender<T>) -> Request,
    ) -> Result<T, RequestError> {
        let (reply, answer) = oneshot::channel();
        let sent = self.requests.send(request(reply));
        sent.map_err(|_| RequestError::Closing)?;
        answer.await.map_err(|_| RequestError::Closing)
    }
}

/// Writes down every change in League until Varsel closes.
async fn follow(shared: Weak<Shared>, snapshot: PcMsg, mut updates: broadcast::Receiver<PcMsg>) {
    let note = |change: &Change| {
        if let Some(shared) = shared.upgrade() {
            shared.log.add(&Event::Change(change));
            shared.activity.league(change);
        }
    };
    if let PcMsg::Snapshot { state, .. } = snapshot {
        let (phase, moment) = (state.phase, state.moment);
        note(&Change::Phase { phase, moment });
    }
    loop {
        match updates.recv().await {
            Ok(PcMsg::Update { change, .. }) => note(&change),
            // What was missed is gone, and the next change is still worth having.
            Ok(_) | Err(RecvError::Lagged(_)) => {}
            Err(RecvError::Closed) => return,
        }
    }
}

struct Inputs {
    relay: mpsc::Receiver<RelayEvent>,
    from_phones: mpsc::UnboundedReceiver<(Conn, FromPhone)>,
    state: watch::Receiver<RemoteState>,
    asked: mpsc::UnboundedReceiver<Request>,
}

enum Peer {
    Guest(Box<Guest>),
    Session {
        /// The key it signs in with.
        phone: [u8; 32],
        frames: mpsc::Sender<Vec<u8>>,
        says: mpsc::UnboundedSender<PcMsg>,
        here: bool,
        /// Ends the session when it's dropped.
        _task: JoinSet<()>,
    },
}

/// A phone with the right code, waiting for the player.
struct Comparing {
    id: u32,
    conn: Conn,
    channel: Box<Channel>,
    intro: PhoneIntro,
}

/// Whether this phone gets alerts of this kind.
fn wants(phone: &Phone, kind: AlertKind) -> bool {
    let wanted = match kind {
        AlertKind::Match => phone.wants.match_found,
        AlertKind::Invite => phone.wants.invites,
        AlertKind::Turn => phone.wants.turns,
        AlertKind::Test => true,
    };
    wanted && phone.address.is_some()
}

/// An alert that one phone doesn't have yet, as far as Varsel knows.
struct Waiting {
    kind: AlertKind,
    /// The moment or the invite it's about.
    about: MomentId,
    until: Instant,
    /// The key of the phone it's for.
    phone: [u8; 32],
    /// The number it was sent with last.
    id: Option<u32>,
    /// When to send it. `None` while there's no result.
    due: Option<Instant>,
    tries: u32,
}

struct App {
    site: String,
    shared: Arc<Shared>,
    store: Store,
    power: Power,
    hurry: Hurry,
    /// `None` while there's no connection.
    relay: Option<RelaySender>,
    relay_state: RelayState,
    state: RemoteState,
    playing: bool,
    game: String,
    look_for_game: Duration,
    /// When to check whether the game is still there. While League is open, it says so itself.
    next_look: Option<Instant>,
    peers: HashMap<Conn, Peer>,
    to_app: mpsc::UnboundedSender<(Conn, FromPhone)>,
    pairing: Option<Pairing>,
    comparing: Option<Comparing>,
    /// How many phones have been compared.
    compared: u32,
    stage: Option<PairingStage>,
    /// The match the last alerts were for.
    alerted: Option<MomentId>,
    /// The invites the phones have been told about.
    invited: VecDeque<InviteId>,
    last_invite: Option<Instant>,
    /// The last turn in champion select that the phones were told about. It's `Wait` once it's
    /// over.
    turn: Option<(MomentId, Turn)>,
    waiting: Vec<Waiting>,
    /// How many alerts were sent.
    sent: u32,
    /// What the last of them were for. A result can come after its alert was given up.
    sent_for: VecDeque<(u32, AlertKind)>,
    /// When that match is over.
    waits_until: Instant,
    /// Addresses that don't work anymore. A phone's browser may still offer one of them.
    gone: HashSet<String>,
    /// The last minute's test alerts, and which phones asked.
    tested: VecDeque<([u8; 32], Instant)>,
    /// Test alerts still to send, and when.
    tests: VecDeque<([u8; 32], Instant)>,
    test_wait: Duration,
    /// The alerts the player asked for in the window, until one of them is on its way.
    tried: Option<Tried>,
}

struct Tried {
    /// The numbers they were sent with.
    ids: HashSet<u32>,
    reply: oneshot::Sender<Result<(), RequestError>>,
}

impl App {
    async fn run(&mut self, mut inputs: Inputs, shown: watch::Sender<View>) {
        loop {
            let until = self.pairing.as_ref().map(Pairing::until);
            let next_test = self.tests.front().map(|(_, at)| *at);
            // Without a connection, nothing is sent before there is one.
            let due = self.waiting.iter().filter_map(|alert| alert.due);
            let next_alert = due.min().filter(|_| self.relay.is_some());
            let time_up = async {
                match [until, next_test, next_alert, self.next_look]
                    .into_iter()
                    .flatten()
                    .min()
                {
                    Some(until) => tokio::time::sleep_until(until.into()).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                // A match can't wait for anything else.
                biased;
                changed = inputs.state.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let state = inputs.state.borrow_and_update().clone();
                    self.league_changed(state);
                }
                event = inputs.relay.recv() => match event {
                    Some(event) => self.relay_said(event),
                    None => return,
                },
                request = inputs.asked.recv() => match request {
                    Some(Request::Pair(pairing, reply)) => {
                        let offer = self.offer(*pairing);
                        self.show(&shown);
                        let _ = reply.send(offer);
                    }
                    Some(Request::Approve(id, same, reply)) => {
                        self.answered(id, same);
                        self.show(&shown);
                        let _ = reply.send(());
                    }
                    Some(Request::Remove(id, reply)) => {
                        let removed = self.remove(&id);
                        self.show(&shown);
                        let _ = reply.send(removed);
                    }
                    Some(Request::Rename(id, name, reply)) => {
                        let renamed = self.rename(&id, name);
                        self.show(&shown);
                        let _ = reply.send(renamed);
                    }
                    Some(Request::TestAlert(reply)) => self.try_alerts(reply),
                    Some(Request::Stop(reply)) => {
                        self.hang_up();
                        self.shared.log.add(&Event::Stopped);
                        drop(inputs);
                        let _ = reply.send(());
                        return;
                    }
                    None => return,
                },
                Some((conn, message)) = inputs.from_phones.recv() => {
                    self.phone_said(conn, message);
                }
                () = time_up => {}
            }
            self.end_game_if_over();
            self.end_pairing_if_over();
            self.send_test_if_due();
            self.send_waiting();
            self.show(&shown);
        }
    }

    fn show(&self, shown: &watch::Sender<View>) {
        let view = self.view();
        shown.send_if_modified(|old| {
            let changed = *old != view;
            *old = view;
            changed
        });
    }

    fn view(&self) -> View {
        let connected: HashSet<[u8; 32]> = self
            .peers
            .values()
            .filter_map(|peer| match peer {
                Peer::Session { phone, here, .. } if *here => Some(*phone),
                _ => None,
            })
            .collect();
        let phones = self.store.phones().iter().map(|phone| PhoneView {
            id: phone_id(phone),
            name: phone.name.clone(),
            connected: connected.contains(&phone.sign_public),
            alerts: phone.alerts(),
            last_seen: phone.last_seen,
        });
        View {
            status: Status {
                phase: self.state.phase,
                relay: self.relay_state,
                phones_connected: connected.len(),
                awake: self.power.awake(),
                playing: self.playing,
                summary: summary(self.state.phase, self.relay_state, connected.len()),
            },
            phones: phones.collect(),
            pairing: self.stage.clone(),
        }
    }

    // League

    /// League's client can crash during a game and not come back.
    fn end_game_if_over(&mut self) {
        if self.next_look.is_none_or(|at| Instant::now() < at) {
            return;
        }
        self.playing = is_open(&self.game);
        self.next_look = self.playing.then(|| Instant::now() + self.look_for_game);
    }

    fn league_changed(&mut self, state: RemoteState) {
        self.state = state;
        self.playing = match self.state.phase {
            Phase::InGame => true,
            Phase::LeagueClosed => self.playing,
            _ => false,
        };
        let alone = self.playing && self.state.phase == Phase::LeagueClosed;
        self.next_look = alone.then(|| Instant::now() + self.look_for_game);
        let is_new = self.alerted.as_ref() != Some(&self.state.moment);
        if let Some(check) = &self.state.ready_check {
            self.waits_until = Instant::now() + Duration::from_millis(check.remaining_ms);
        } else if is_new {
            self.waits_until = Instant::now() + MATCH_TIME;
        }
        if self.can_be_accepted() && is_new {
            self.alerted = Some(self.state.moment.clone());
            let about = self.state.moment.clone();
            self.tell_phones(AlertKind::Match, about, self.waits_until);
            // The player may accept on a phone that gets no alerts.
            self.hurry.until(self.waits_until.into());
        }
        self.look_for_invites();
        self.look_for_turn();
        // If Windows says no, the PC behaves as it would without Varsel.
        let _ = self.power.keep_awake(needs_awake(self.state.phase));
    }

    fn look_for_invites(&mut self) {
        let waiting = self.state.received.iter().map(|invite| &invite.id);
        let new = waiting.filter(|id| !self.invited.contains(id));
        let new: Vec<_> = new.cloned().collect();
        let Some(first) = new.first().cloned() else {
            return;
        };
        self.invited.extend(new);
        while self.invited.len() > MOST_INVITES {
            self.invited.pop_front();
        }
        let now = Instant::now();
        if self.last_invite.is_some_and(|at| now - at < INVITE_PAUSE) {
            return;
        }
        self.last_invite = Some(now);
        self.tell_phones(AlertKind::Invite, MomentId(first.0), now + INVITE_TIME);
    }

    fn look_for_turn(&mut self) {
        let is_mine = |select: &&ChampSelectView| {
            matches!(select.turn, Turn::Ban | Turn::Pick) && select.action.is_some()
        };
        let Some(select) = self.state.champ_select.as_ref().filter(is_mine) else {
            if let Some((_, turn)) = &mut self.turn {
                *turn = Turn::Wait;
            }
            return;
        };
        let now = &self.state.moment;
        let told = self.turn.replace((now.clone(), select.turn));
        if told.as_ref().is_some_and(|(moment, _)| moment == now) {
            return;
        }
        // Trading places gives the same turn another number.
        if told.is_some_and(|(_, turn)| turn == select.turn) {
            let turns = |alert: &&mut Waiting| alert.kind == AlertKind::Turn;
            for alert in self.waiting.iter_mut().filter(turns) {
                alert.about = now.clone();
            }
            return;
        }
        let left = select.remaining_ms.map(Duration::from_millis);
        let until = Instant::now() + left.unwrap_or(MATCH_TIME);
        self.tell_phones(AlertKind::Turn, self.state.moment.clone(), until);
    }

    /// Tells every phone that wants it. An older alert of the same kind is out of date and dropped.
    fn tell_phones(&mut self, kind: AlertKind, about: MomentId, until: Instant) {
        self.waiting.retain(|alert| alert.kind != kind);
        let now = Instant::now();
        let phones = self.store.phones().iter();
        let new = phones
            .filter(|phone| wants(phone, kind))
            .map(|phone| Waiting {
                kind,
                about: about.clone(),
                until,
                phone: phone.sign_public,
                id: None,
                due: Some(now),
                tries: 0,
            });
        let new: Vec<_> = new.collect();
        if new.is_empty() {
            return;
        }
        for alert in new {
            self.send_or_keep(alert);
        }
        // The connection may be dead without anyone having noticed.
        self.hurry.until(until.min(now + HURRY_TIME).into());
    }

    /// Sends what's due and drops what's no longer worth it.
    fn send_waiting(&mut self) {
        let now = Instant::now();
        for alert in std::mem::take(&mut self.waiting) {
            if !self.worth_it(&alert) {
                continue;
            }
            if alert.due.is_some_and(|due| due <= now) {
                self.send_or_keep(alert);
            } else {
                self.waiting.push(alert);
            }
        }
    }

    /// It stays on the list until there's a result. Then the next connection sends it again.
    fn send_or_keep(&mut self, mut alert: Waiting) {
        if let Some(relay) = &self.relay {
            let mut phones = self.store.phones().iter();
            let phone = phones.find(|phone| phone.sign_public == alert.phone);
            let Some(phone) = phone.filter(|phone| wants(phone, alert.kind)) else {
                return;
            };
            self.sent = self.sent.wrapping_add(1);
            let left = self.ends(&alert).saturating_duration_since(Instant::now());
            self.send_alert(
                relay,
                phone,
                alert.kind,
                &alert.about,
                Some((self.sent, left)),
            );
            alert.id = Some(self.sent);
            self.sent_for.push_back((self.sent, alert.kind));
            if self.sent_for.len() > MOST_SENT {
                self.sent_for.pop_front();
            }
            alert.due = None;
            alert.tries += 1;
        }
        self.waiting.push(alert);
    }

    /// League can correct how long a match waits.
    fn ends(&self, alert: &Waiting) -> Instant {
        match alert.kind {
            AlertKind::Match => self.waits_until,
            _ => alert.until,
        }
    }

    fn worth_it(&self, alert: &Waiting) -> bool {
        let still = match alert.kind {
            AlertKind::Invite => {
                let mut invites = self.state.received.iter();
                invites.any(|invite| invite.id.0 == alert.about.0)
            }
            AlertKind::Match => self.can_be_accepted() && self.state.moment == alert.about,
            _ => self.state.moment == alert.about,
        };
        still && Instant::now() + TOO_LATE < self.ends(alert)
    }

    fn can_be_accepted(&self) -> bool {
        let check = self.state.ready_check.as_ref();
        self.state.phase == Phase::MatchFound
            && check.is_none_or(|check| check.answer == Answer::None)
    }

    fn send_test_if_due(&mut self) {
        let now = Instant::now();
        while let Some((key, _)) = self.tests.pop_front_if(|(_, at)| *at <= now) {
            let mut phones = self.store.phones().iter();
            let phone = phones.find(|phone| phone.sign_public == key);
            if let (Some(relay), Some(phone)) = (&self.relay, phone) {
                self.send_alert(relay, phone, AlertKind::Test, &self.state.moment, None);
            }
        }
    }

    fn try_alerts(&mut self, reply: oneshot::Sender<Result<(), RequestError>>) {
        let refused = |reply: oneshot::Sender<_>, why| {
            let _ = reply.send(Err(why));
        };
        let Some(relay) = &self.relay else {
            return refused(reply, RequestError::Offline);
        };
        let mut phones = self.store.phones().iter();
        if !phones.any(|phone| phone.alerts().is_some()) {
            return refused(reply, RequestError::NoAlerts);
        }
        let now = Instant::now();
        self.tested.retain(|(_, at)| now - *at < MINUTE);
        let room = MOST_TESTS.saturating_sub(self.tested.len());
        if room == 0 {
            return refused(reply, RequestError::NotSent);
        }
        let phones = self.store.phones().iter();
        let phones = phones.filter(|phone| phone.alerts().is_some()).take(room);
        let mut ids = HashSet::new();
        for phone in phones {
            self.sent = self.sent.wrapping_add(1);
            ids.insert(self.sent);
            self.tested.push_back((phone.sign_public, now));
            let sent = Some((self.sent, MINUTE));
            self.send_alert(relay, phone, AlertKind::Test, &self.state.moment, sent);
        }
        self.tried = Some(Tried { ids, reply });
    }

    fn tried(&mut self, id: Option<u32>, result: AlertResult) {
        let Some(tried) = &mut self.tried else { return };
        if !id.is_some_and(|id| tried.ids.remove(&id)) {
            return;
        }
        let sent = result == AlertResult::Sent;
        if sent || tried.ids.is_empty() {
            let Some(Tried { reply, .. }) = self.tried.take() else {
                return;
            };
            // The player may have closed the window.
            let _ = reply.send(if sent {
                Ok(())
            } else {
                Err(RequestError::NotSent)
            });
        }
    }

    /// `sent` is the alert's number and how long it's of any use.
    fn send_alert(
        &self,
        relay: &RelaySender,
        phone: &Phone,
        kind: AlertKind,
        about: &MomentId,
        sent: Option<(u32, Duration)>,
    ) {
        let alert = Alert {
            kind,
            pc: self.shared.me.device_id(),
            moment: about.clone(),
        };
        if let Some(address) = &phone.address
            && let Ok(body) = build_alert(address, &alert)
        {
            let (id, lasts) = sent.unzip();
            relay.alert(&address.endpoint, &body, lasts, id);
        }
    }

    // The relay

    fn relay_said(&mut self, event: RelayEvent) {
        match event {
            RelayEvent::Ready(relay) => {
                self.relay = Some(relay);
                self.relay_is(RelayState::Connected);
                self.arrived();
            }
            RelayEvent::Lost(state) => {
                self.relay = None;
                self.relay_is(state);
                self.hang_up();
                self.phone_left_pairing();
            }
            RelayEvent::Opened { conn, phone, slot } => self.opened(conn, phone, slot),
            RelayEvent::Closed(conn) => self.closed(conn),
            RelayEvent::Message(conn, message) => self.message(conn, message),
            RelayEvent::AlertResult {
                endpoint,
                status,
                id,
            } => self.alert_result(&endpoint, status, id),
        }
    }

    fn relay_is(&mut self, state: RelayState) {
        if self.relay_state != state {
            self.shared.log.add(&Event::Relay(state));
        }
        self.relay_state = state;
    }

    /// The relay forgets a PC's slots when it goes, and may have missed changes to its phones.
    fn arrived(&mut self) {
        // First, because there may be only a few seconds left.
        for alert in &mut self.waiting {
            alert.due = Some(Instant::now());
        }
        self.send_waiting();
        let Some(relay) = &self.relay else { return };
        relay.phones(self.store.phones().iter().map(|phone| &phone.sign_public));
        if let Some(pairing) = &self.pairing {
            open_slots(relay, pairing);
        }
    }

    fn opened(&mut self, conn: Conn, phone: Option<[u8; 32]>, slot: Option<String>) {
        let Some(relay) = &self.relay else { return };
        let Some(key) = phone else {
            // One phone at a time once the digits are on the screen.
            if let (Some(pairing), Some(slot), None) = (&self.pairing, slot, &self.comparing)
                && let Some(guest) = pairing.guest(&self.shared.me, &slot)
            {
                self.peers.insert(conn, Peer::Guest(Box::new(guest)));
            }
            return;
        };
        let known = self.store.phones().iter();
        let Some(phone) = known.into_iter().find(|phone| phone.sign_public == key) else {
            // Removed while the relay couldn't be told.
            relay.remove(&key);
            return;
        };
        let (frames, from_phone) = mpsc::channel(BACKLOG);
        let (says, for_phone) = mpsc::unbounded_channel();
        let inbox = Inbox {
            frames: from_phone,
            says: for_phone,
        };
        let line = Line {
            relay: relay.clone(),
            conn,
        };
        let mut task = JoinSet::new();
        task.spawn(session(
            self.shared.clone(),
            phone.noise_public,
            line,
            inbox,
            self.to_app.clone(),
        ));
        let session = Peer::Session {
            phone: key,
            frames,
            says,
            here: false,
            _task: task,
        };
        self.peers.insert(conn, session);
    }

    fn closed(&mut self, conn: Conn) {
        self.seen(&[conn]);
        if let Some(Peer::Guest(_)) = self.drop_peer(conn) {
            self.pairing_failed();
        }
        if self.comparing.as_ref().is_some_and(|it| it.conn == conn) {
            self.phone_left_pairing();
            self.pairing_failed();
        }
    }

    fn message(&mut self, conn: Conn, message: Vec<u8>) {
        match self.peers.get_mut(&conn) {
            Some(Peer::Session { frames, .. }) => {
                if frames.try_send(message).is_err() {
                    // Its session is over, or it sends more than it should.
                    self.seen(&[conn]);
                    self.drop_peer(conn);
                }
            }
            Some(Peer::Guest(guest)) => {
                let intro = PcIntro::new(&self.shared.me, &self.shared.pc_name);
                let way = guest.way();
                match guest.read(&message, &intro) {
                    Ok(Step::Reply(reply)) => {
                        if let Some(relay) = &self.relay {
                            relay.to_phone(conn, &reply);
                        }
                    }
                    Ok(Step::Done { channel, intro }) => {
                        self.peers.remove(&conn);
                        self.met(conn, way, channel, intro);
                    }
                    Err(_) => {
                        self.peers.remove(&conn);
                        self.pairing_failed();
                    }
                }
            }
            None => {}
        }
    }

    fn alert_result(&mut self, endpoint: &str, status: u16, id: Option<u32>) {
        let result = alert_result(status);
        let about = self.waiting.iter().find(|it| id.is_some() && it.id == id);
        let mut sent_for = self.sent_for.iter();
        let sent_for = sent_for.find(|(sent, _)| Some(*sent) == id);
        self.shared.log.add(&Event::Alert {
            kind: sent_for.map(|(_, kind)| *kind),
            result,
            status,
        });
        if result == AlertResult::Sent && about.is_some_and(|it| it.kind == AlertKind::Match) {
            self.shared.activity.match_alert_sent();
        }
        self.tried(id, result);
        // Without one, it's an older try or a test.
        let place = self
            .waiting
            .iter()
            .position(|alert| id.is_some() && alert.id == id);
        if let Some(place) = place {
            if result == AlertResult::Failed {
                let alert = &mut self.waiting[place];
                let wait = match alert.kind {
                    AlertKind::Match => ALERT_RETRY,
                    _ => ALERT_RETRY * 2_u32.saturating_pow(alert.tries.saturating_sub(1).min(5)),
                };
                alert.due = Some(Instant::now() + wait.min(LONGEST_RETRY));
            } else {
                self.waiting.remove(place);
            }
        }
        if result != AlertResult::Gone {
            return;
        }
        self.gone.insert(endpoint.to_owned());
        let has_it = |phone: &&Phone| {
            let address = phone.address.as_ref();
            address.is_some_and(|to| to.endpoint == endpoint)
        };
        let phones = self.store.phones().iter().filter(has_it);
        for key in phones.map(|phone| phone.sign_public).collect::<Vec<_>>() {
            self.say_gone(&key, endpoint);
        }
        // If this can't be saved, the next alert finds out again.
        let _ = self.store.change(|phones| {
            for phone in phones {
                if (phone.address.as_ref()).is_some_and(|to| to.endpoint == endpoint) {
                    phone.address = None;
                    phone.wants = Wants::default();
                }
            }
        });
    }

    /// A phone that isn't connected hears it when it offers this address again.
    fn say_gone(&self, key: &[u8; 32], endpoint: &str) {
        for peer in self.peers.values() {
            if let Peer::Session { phone, says, .. } = peer
                && phone == key
            {
                // An error means that its session is over.
                let _ = says.send(PcMsg::AlertsGone {
                    endpoint: endpoint.to_owned(),
                });
            }
        }
    }

    // Phones

    fn phone_said(&mut self, conn: Conn, message: FromPhone) {
        let Some(Peer::Session { phone, here, .. }) = self.peers.get_mut(&conn) else {
            return;
        };
        let key = *phone;
        match message {
            FromPhone::Here => {
                *here = true;
                self.shared.log.add(&Event::PhoneHere);
                self.shared.activity.phone_came();
                self.seen(&[conn]);
            }
            FromPhone::Left => {
                self.seen(&[conn]);
                self.drop_peer(conn);
            }
            FromPhone::Alerts { address, wants } => {
                if let Some(to) = &address
                    && self.gone.contains(&to.endpoint)
                {
                    self.say_gone(&key, &to.endpoint);
                }
                let address = address.filter(|to| self.usable(to));
                self.shared.log.add(&Event::Wants(wants, address.is_some()));
                // If this can't be saved, the phone still shows its old setting on the PC.
                let _ = self.store.change(|phones| {
                    if let Some(phone) = phones.iter_mut().find(|phone| phone.sign_public == key) {
                        phone.wants = if address.is_some() {
                            wants
                        } else {
                            Wants::default()
                        };
                        phone.address = address;
                    }
                });
            }
            FromPhone::TestAlert => {
                let now = Instant::now();
                self.tested.retain(|(_, at)| now - *at < MINUTE);
                let mut tests = self.tested.iter();
                if self.tested.len() >= MOST_TESTS
                    || tests.any(|(phone, at)| *phone == key && now - *at < TEST_PAUSE)
                {
                    return;
                }
                let mut phones = self.store.phones().iter();
                if phones.any(|phone| phone.sign_public == key && phone.address.is_some()) {
                    self.tests.push_back((key, now + self.test_wait));
                    self.tested.push_back((key, now));
                }
            }
        }
    }

    /// Whether an alert can be made for it.
    fn usable(&self, address: &PushAddress) -> bool {
        let alert = Alert {
            kind: AlertKind::Test,
            pc: self.shared.me.device_id(),
            moment: self.state.moment.clone(),
        };
        !self.gone.contains(&address.endpoint)
            && address.endpoint.len() <= LONGEST_ADDRESS
            && build_alert(address, &alert).is_ok()
    }

    /// Saves when these phones were last here.
    fn seen(&mut self, conns: &[Conn]) {
        let keys = conns.iter().filter_map(|conn| match self.peers.get(conn) {
            Some(Peer::Session { phone, here, .. }) if *here => Some(*phone),
            _ => None,
        });
        let keys: HashSet<[u8; 32]> = keys.collect();
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = now.ok().map(|since| since.as_secs());
        // It's only shown to the player, so losing it does no harm.
        let _ = self.store.change(|phones| {
            for phone in phones {
                if keys.contains(&phone.sign_public) {
                    phone.last_seen = now;
                }
            }
        });
    }

    fn drop_peer(&mut self, conn: Conn) -> Option<Peer> {
        let peer = self.peers.remove(&conn);
        if let Some(Peer::Session { here: true, .. }) = peer {
            self.shared.log.add(&Event::PhoneLeft);
            self.shared.activity.phone_left();
        }
        peer
    }

    fn hang_up(&mut self) {
        let all: Vec<Conn> = self.peers.keys().copied().collect();
        self.seen(&all);
        for conn in all {
            self.drop_peer(conn);
        }
    }

    fn remove(&mut self, id: &str) -> Result<(), RequestError> {
        let mut phones = self.store.phones().iter();
        let Some(phone) = phones.find(|phone| phone_id(phone) == id) else {
            return Ok(());
        };
        let key = phone.sign_public;
        let saved = self
            .store
            .change(|phones| phones.retain(|phone| phone.sign_public != key));
        saved.map_err(|_| RequestError::NotSaved)?;
        self.shared.log.add(&Event::PhoneRemoved);
        self.shut_out(&key);
        Ok(())
    }

    fn rename(&mut self, id: &str, name: String) -> Result<(), RequestError> {
        let saved = self.store.change(|phones| {
            if let Some(phone) = phones.iter_mut().find(|phone| phone_id(phone) == id) {
                phone.name.clone_from(&name);
                phone.named = true;
            }
        });
        saved.map_err(|_| RequestError::NotSaved)?;
        if let Some(PairingStage::Paired { phone, name: shown }) = &mut self.stage
            && phone == id
        {
            *shown = name;
        }
        Ok(())
    }

    /// Ends a phone's sessions and tells the relay that it's not paired anymore.
    fn shut_out(&mut self, key: &[u8; 32]) {
        self.peers
            .retain(|_, peer| !matches!(peer, Peer::Session { phone, .. } if phone == key));
        if let Some(relay) = &self.relay {
            relay.remove(key);
        }
    }

    // Pairing

    fn offer(&mut self, pairing: Pairing) -> Result<Offer, RequestError> {
        if self.relay.is_none() {
            return Err(RequestError::Offline);
        }
        self.close_pairing(PairingStage::Open);
        let offer = Offer {
            qr_svg: pairing.qr_svg(&self.site).ok_or(RequestError::NoCode)?,
            code: pairing.code().to_owned(),
            expires_in_ms: pairing.time_left(Instant::now()).as_millis() as u64,
            link: pairing.link(&self.site),
        };
        if let Some(relay) = &self.relay {
            open_slots(relay, &pairing);
        }
        self.pairing = Some(pairing);
        Ok(offer)
    }

    /// A phone has shown that it has the right key.
    fn met(&mut self, conn: Conn, way: Way, channel: Box<Channel>, intro: PhoneIntro) {
        if self.pairing.is_none() || self.comparing.is_some() {
            return;
        }
        let digits = match way {
            // The relay never sees the QR code's key, so it can't be in between.
            Way::Qr => return self.pair(conn, *channel, &intro),
            Way::Code => channel.four_digits(),
        };
        let Some(digits) = digits else {
            return self.pairing_failed();
        };
        if let Some(pairing) = &mut self.pairing {
            pairing.compare(Instant::now());
        }
        // The others had their chance. One that waits must not take this phone's place.
        self.drop_guests();
        self.compared += 1;
        let id = self.compared;
        let stage = PairingStage::Compare {
            id,
            name: intro.device_name().to_owned(),
            digits,
        };
        self.shared.log.add(&Event::Pairing(&stage));
        self.stage = Some(stage);
        self.comparing = Some(Comparing {
            id,
            conn,
            channel,
            intro,
        });
    }

    fn answered(&mut self, id: u32, same: bool) {
        let Some(it) = self.comparing.take_if(|it| it.id == id) else {
            return;
        };
        if same {
            self.pair(it.conn, *it.channel, &it.intro);
        } else {
            self.close_pairing(PairingStage::Refused);
        }
    }

    fn pair(&mut self, conn: Conn, mut channel: Channel, intro: &PhoneIntro) {
        let (sign_public, noise_public) = (intro.sign_public(), channel.peer());
        let is_same =
            |phone: &Phone| phone.sign_public == sign_public || phone.noise_public == noise_public;
        let known = self.store.phones().iter();
        let (before, others): (Vec<_>, Vec<_>) = known.cloned().partition(is_same);
        // A phone's two keys belong together, so no phone can share just one of them with another.
        let same =
            |old: &&Phone| old.sign_public == sign_public && old.noise_public == noise_public;
        if before.iter().filter(same).count() != before.len() {
            return self.close_pairing(PairingStage::Refused);
        }
        if others.len() >= MOST_PHONES {
            return self.close_pairing(PairingStage::TooManyPhones);
        }
        let mut phone = Phone {
            name: intro.device_name().to_owned(),
            named: false,
            sign_public,
            noise_public,
            address: None,
            wants: Wants::default(),
            last_seen: None,
        };
        // A phone that pairs again keeps its alerts.
        if let Some(old) = before.first() {
            phone.address = old.address.clone();
            phone.wants = old.wants;
            phone.last_seen = old.last_seen;
            if old.named {
                phone.name.clone_from(&old.name);
                phone.named = true;
            }
        }
        let (id, name) = (phone_id(&phone), phone.name.clone());
        let saved = self.store.change(|phones| {
            *phones = others;
            phones.push(phone);
        });
        if saved.is_err() {
            return self.close_pairing(PairingStage::NotSaved);
        }
        for old in before {
            self.shut_out(&old.sign_public);
        }
        if let Some(relay) = &self.relay {
            // The phone knows that it's in once it can read this.
            let hello = PcMsg::Hello {
                protocol: PROTOCOL_VERSION,
                pc_name: self.shared.pc_name.clone(),
            };
            let hello = serde_json::to_vec(&hello).unwrap_or_default();
            if let Ok(sealed) = channel.seal(&hello) {
                relay.to_phone(conn, &sealed);
            }
            relay.allow(&sign_public);
        }
        self.close_pairing(PairingStage::Paired { phone: id, name });
    }

    /// One more guess is used up.
    fn pairing_failed(&mut self) {
        if let Some(pairing) = &mut self.pairing {
            pairing.failed();
        }
    }

    /// The phone went away while the player compared the digits. The code still works.
    fn phone_left_pairing(&mut self) {
        if self.comparing.take().is_none() {
            return;
        }
        self.stage = Some(PairingStage::Open);
        if let (Some(pairing), Some(relay)) = (&self.pairing, &self.relay) {
            // Closing them first turns away the phones that got no answer in the meantime.
            for (slot, _) in pairing.slots() {
                relay.close_slot(slot);
            }
            open_slots(relay, pairing);
        }
    }

    fn end_pairing_if_over(&mut self) {
        let over = |pairing: &&Pairing| pairing.over(Instant::now());
        if let Some(pairing) = self.pairing.as_ref().filter(over) {
            let stage = if pairing.too_many_tries() {
                PairingStage::TooManyTries
            } else {
                PairingStage::Expired
            };
            self.close_pairing(stage);
        }
    }

    fn close_pairing(&mut self, stage: PairingStage) {
        if let (Some(pairing), Some(relay)) = (self.pairing.take(), &self.relay) {
            for (slot, _) in pairing.slots() {
                relay.close_slot(slot);
            }
        }
        self.comparing = None;
        self.drop_guests();
        self.shared.log.add(&Event::Pairing(&stage));
        self.stage = Some(stage);
    }

    fn drop_guests(&mut self) {
        self.peers.retain(|_, peer| !matches!(peer, Peer::Guest(_)));
    }
}

fn open_slots(relay: &RelaySender, pairing: &Pairing) {
    for (slot, way) in pairing.slots() {
        relay.open_slot(slot, way);
    }
}

/// How the window names a phone.
fn phone_id(phone: &Phone) -> String {
    BASE64URL_NOPAD.encode(&phone.sign_public)
}
