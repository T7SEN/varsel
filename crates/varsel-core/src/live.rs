use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::join_all;
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::JoinSet;
use tokio::time::{sleep, sleep_until};
use varsel_lcu::{ClientApi, LcuError, LinkEvent, Lookup, Map};
use varsel_protocol::{Action, ActionStatus, Change, PcMsg, Phase, RemoteState};

use crate::commands::word;
use crate::runes::Wanted;
use crate::select::playable;
use crate::startup::check_until_fine;
use crate::{
    CHAMPIONS, Early, FRIENDS, Feed, GAMEFLOW, GRID, LANES, PICKABLE, PLAYER, PatchFile, Patches,
    RUNES, SPELLS, SystemClock, TREES, Tracker, action_status,
};

/// Updates a slow phone may fall behind before it needs a new snapshot.
const BACKLOG: usize = 256;
/// How often the friends list is read while the player can invite someone. Each list that
/// changed goes to the phones as one message.
const FRIENDS_EVERY: Duration = Duration::from_secs(15);
/// How soon a list of champions that's missing is read again.
const CHAMPIONS_AGAIN: Duration = Duration::from_secs(2);

/// League's state as it happens, for every phone at once.
pub struct Live {
    shared: Arc<Mutex<Shared>>,
    state: watch::Receiver<RemoteState>,
    early: Arc<Early>,
    looks: watch::Sender<Option<Wanted>>,
    watch_only: watch::Sender<bool>,
}

struct Shared {
    tracker: Tracker,
    feed: Feed,
    updates: broadcast::Sender<PcMsg>,
    state: watch::Sender<RemoteState>,
}

impl Live {
    /// Follows the link until it ends. Needs a Tokio runtime.
    pub fn start(
        api: Arc<dyn ClientApi>,
        events: mpsc::Receiver<LinkEvent>,
        patches: Patches,
        early: Early,
    ) -> Self {
        let tracker = Tracker::new(Arc::new(SystemClock));
        let (sender, state) = watch::channel(tracker.state());
        let shared = Arc::new(Mutex::new(Shared {
            tracker,
            feed: Feed::default(),
            updates: broadcast::Sender::new(BACKLOG),
            state: sender,
        }));
        let early = Arc::new(early);
        let (looks, looked) = watch::channel(None);
        let (watch_only, switched) = watch::channel(false);
        let asked = Asked { looked, switched };
        let running = run(shared.clone(), api, events, patches, early.clone(), asked);
        tokio::spawn(running);
        Self {
            shared,
            state,
            early,
            looks,
            watch_only,
        }
    }

    /// What the player is choosing on a phone for a Swiftplay pick. Its runes and skins follow.
    pub fn look_at(&self, looks: Option<Wanted>) {
        self.looks.send_replace(looks);
    }

    /// Whether phones can only see what's going on. A tap that comes after this is refused.
    pub fn watch_only(&self, on: bool) {
        self.watch_only.send_replace(on);
    }

    /// Turns champion select on or off for the League version that's open, if nobody has checked
    /// it. In the middle of one, it's too late.
    pub fn pick_early(&self, on: bool) {
        let state = self.state.borrow();
        if state.phase != Phase::ChampSelect && state.early.is_some() {
            self.early.set(&state.league.version, on);
        }
    }

    /// A snapshot and every update after it. A receiver that reports `Lagged` missed some, so the
    /// phone has to join again.
    pub fn join(&self) -> (PcMsg, broadcast::Receiver<PcMsg>) {
        let shared = self.shared.lock().unwrap_or_else(PoisonError::into_inner);
        let snapshot = shared.feed.snapshot(shared.tracker.state());
        (snapshot, shared.updates.subscribe())
    }

    /// The state after the last change. Its times stand still, so don't show them.
    pub fn state(&self) -> watch::Receiver<RemoteState> {
        self.state.clone()
    }
}

/// What the rest of Varsel wants from `run`.
struct Asked {
    looked: watch::Receiver<Option<Wanted>>,
    switched: watch::Receiver<bool>,
}

async fn run(
    shared: Arc<Mutex<Shared>>,
    api: Arc<dyn ClientApi>,
    mut events: mpsc::Receiver<LinkEvent>,
    patches: Patches,
    early: Arc<Early>,
    asked: Asked,
) {
    let Asked {
        looked: mut looks,
        mut switched,
    } = asked;
    let mut file = patches.file();
    let mut turned_on = early.changes();
    let mut client = Client::default();
    let mut last_version = None;
    // Lookups run on the side, because the next event may be a match.
    let mut lookups = JoinSet::new();
    let mut friends = None;
    let mut champions = None;
    let mut recommended: Option<Recommended> = None;
    loop {
        turned_on.mark_unchanged();
        let (off, early) = {
            let file = file.borrow_and_update();
            which_off(file.as_ref(), &client, &early)
        };
        let (due, wants_friends, wants_champions, wants_runes) = with_tracker(&shared, |tracker| {
            let changes = tracker.switch_off(off, early);
            let friends = tracker.wants_friends();
            let queue = tracker.pick_queue();
            let champions = tracker.wants_champions().then_some(queue);
            // Before the queue, the skins and the usual runes are read as well.
            let runes = tracker.wants_recommended();
            let runes = runes.map(|of| (of, tracker.map(), queue.is_some()));
            (changes, (tracker.due(), friends, champions, runes))
        });
        if recommended.as_ref().map(|reader| reader.wanted) != wants_runes {
            recommended = wants_runes.map(|wanted| Recommended::read(&api, wanted));
        }
        if champions.as_ref().map(|reader: &Champions| reader.queue) != wants_champions {
            champions = wants_champions.map(|queue| Champions::read(api.clone(), queue));
        }
        if wants_friends {
            friends.get_or_insert_with(|| Friends::follow(api.clone()));
        } else {
            friends = None;
        }
        let wake = async {
            match due {
                Some(due) => sleep_until(due.into()).await,
                None => std::future::pending().await,
            }
        };
        let wanted = tokio::select! {
            event = events.recv() => {
                let Some(event) = event else { return };
                match &event {
                    LinkEvent::Connected { version } => {
                        client = Client::open(version.clone(), api.clone());
                        if last_version.replace(version.clone()).as_ref() != Some(version) {
                            patches.refresh();
                        }
                    }
                    LinkEvent::Closed => client = Client::default(),
                    LinkEvent::Version(version) => {
                        client.version.clone_from(version);
                        if last_version.replace(version.clone()).as_ref() != Some(version) {
                            patches.refresh();
                        }
                    }
                    LinkEvent::Data { .. } => {}
                }
                with_tracker(&shared, |tracker| {
                    let changes = tracker.apply(&event);
                    (changes, tracker.lookups())
                })
            }
            Some(failed) = client.next_check() => {
                client.failed = failed;
                continue;
            }
            Ok(()) = file.changed() => continue,
            Ok(()) = turned_on.changed() => continue,
            Ok(()) = switched.changed() => {
                let on = *switched.borrow_and_update();
                with_tracker(&shared, |tracker| (tracker.watch_only(on), Vec::new()))
            }
            Ok(()) = looks.changed() => {
                let looks = *looks.borrow_and_update();
                with_tracker(&shared, |tracker| (tracker.look_at(looks), Vec::new()))
            }
            Some(lists) = next_champions(&mut champions) => with_tracker(&shared, |tracker| {
                let events = lists.into_iter().map(|(path, body)| {
                    let path = path.to_owned();
                    tracker.apply(&LinkEvent::Data { path, body })
                });
                (events.flatten().collect(), Vec::new())
            }),
            Some((wanted, found)) = next_recommended(&mut recommended) => {
                with_tracker(&shared, |tracker| {
                    let changes = match found {
                        Found::Runes(body) => tracker.recommend(wanted, &body),
                        Found::Dress { usual, skins } => tracker.dress(wanted, &usual, &skins),
                    };
                    (changes, Vec::new())
                })
            }
            Some(body) = next_friends(&mut friends) => {
                let path = FRIENDS.to_owned();
                let event = LinkEvent::Data { path, body };
                with_tracker(&shared, |tracker| (tracker.apply(&event), Vec::new()))
            }
            () = wake => with_tracker(&shared, |tracker| {
                let changes = tracker.tick();
                (changes, tracker.lookups())
            }),
            Some(Ok((puuid, name))) = lookups.join_next() => with_tracker(&shared, |tracker| {
                let puuid: String = puuid;
                (tracker.named(&puuid, name), Vec::new())
            }),
        };
        for puuid in wanted {
            let api = api.clone();
            lookups.spawn(async move {
                let name = api.player_name(&puuid).await.ok().flatten();
                (puuid, name)
            });
        }
    }
}

/// The client that's open, as far as it matters for which actions work.
#[derive(Default)]
struct Client {
    version: String,
    failed: BTreeSet<Action>,
    /// The running check and its results. It ends when this is dropped.
    check: Option<(JoinSet<()>, mpsc::Receiver<BTreeSet<Action>>)>,
}

impl Client {
    fn open(version: String, api: Arc<dyn ClientApi>) -> Self {
        let (found, results) = mpsc::channel(1);
        let mut task = JoinSet::new();
        task.spawn(check_until_fine(api, found));
        Self {
            version,
            failed: BTreeSet::new(),
            check: Some((task, results)),
        }
    }

    async fn next_check(&mut self) -> Option<BTreeSet<Action>> {
        self.check.as_mut()?.1.recv().await
    }
}

/// The actions that are off, and what the phone's switch for champion select says.
fn which_off(
    file: Option<&PatchFile>,
    Client {
        version, failed, ..
    }: &Client,
    early: &Early,
) -> (BTreeSet<Action>, Option<bool>) {
    let on = early.is_on(version);
    let is_off = |action: &Action, early| {
        action_status(file, version, failed, early, *action) == ActionStatus::OffThisPatch
    };
    let off = Action::ALL.into_iter().filter(|action| is_off(action, on));
    let mut select = Action::ALL.into_iter().filter(|action| action.chooses());
    // Without a version there's nothing to turn on, and what is broken stays off anyway.
    let asks = !version.is_empty()
        && !file.is_some_and(|file| file.champ_select_checked(version))
        && !select.any(|action| is_off(&action, true));
    (off.collect(), asks.then_some(on))
}

/// Reads the lists of champions, spells and runes until all of them are there.
struct Champions {
    /// The queue they are for. `None` in champion select, where League has its own list of who can
    /// be picked.
    queue: Option<i64>,
    lists: mpsc::Receiver<Vec<(&'static str, Option<Value>)>>,
    _reader: JoinSet<()>,
}

impl Champions {
    fn read(api: Arc<dyn ClientApi>, queue: Option<i64>) -> Self {
        let (found, lists) = mpsc::channel(1);
        let mut reader = JoinSet::new();
        reader.spawn(async move {
            let mut missing = vec![
                PICKABLE, GRID, LANES, CHAMPIONS, SPELLS, PLAYER, RUNES, TREES,
            ];
            if queue.is_none() {
                missing.push(GAMEFLOW);
            }
            loop {
                let read = async |path: &'static str| match queue.filter(|_| path == PICKABLE) {
                    None => api.get(path).await,
                    Some(queue) => {
                        let list = api.look_up(Lookup::Playable { queue }).await?;
                        Ok(list.as_ref().map(playable))
                    }
                };
                let readings = missing.iter().map(|path| read(path));
                let readings = join_all(readings).await;
                let mut read = Vec::new();
                for (path, reading) in missing.iter().zip(readings) {
                    if let Ok(Some(list)) = reading {
                        read.push((*path, Some(list)));
                    }
                }
                missing.retain(|path| !read.iter().any(|(there, _)| there == path));
                let nothing = read.is_empty();
                if (!nothing && found.send(read).await.is_err()) || missing.is_empty() {
                    return;
                }
                sleep(CHAMPIONS_AGAIN).await;
            }
        });
        Self {
            queue,
            lists,
            _reader: reader,
        }
    }
}

async fn next_champions(
    champions: &mut Option<Champions>,
) -> Option<Vec<(&'static str, Option<Value>)>> {
    champions.as_mut()?.lists.recv().await
}

/// Reads the runes that League recommends for one champion until they are there. For a pick before
/// the queue, it also reads the usual runes and the skins.
struct Recommended {
    wanted: (Wanted, Map, bool),
    answers: mpsc::Receiver<Found>,
    _reader: JoinSet<()>,
}

enum Found {
    Runes(Value),
    /// Either can be missing at first.
    Dress {
        usual: Value,
        skins: Value,
    },
}

impl Recommended {
    fn read(api: &Arc<dyn ClientApi>, wanted: (Wanted, Map, bool)) -> Self {
        let (sender, answers) = mpsc::channel(1);
        let mut reader = JoinSet::new();
        let ((champion, lane), map, dress) = wanted;
        let lane = lane.map(word);
        let (runes, found) = (api.clone(), sender.clone());
        reader.spawn(async move {
            loop {
                let reading = runes.recommended_runes(map, champion, lane).await;
                if let Some(body) = filled(reading) {
                    // An error means that nobody waits for it anymore.
                    let _ = found.send(Found::Runes(body)).await;
                    return;
                }
                sleep(CHAMPIONS_AGAIN).await;
            }
        });
        if dress {
            let api = api.clone();
            reader.spawn(async move {
                let (mut usual, mut skins) = (None, None);
                loop {
                    let known = (usual.is_some(), skins.is_some());
                    let read_usual = async {
                        match lane.filter(|_| usual.is_none()) {
                            Some(lane) => {
                                let what = Lookup::UsualRunes { champion, lane };
                                api.look_up(what).await.ok().flatten()
                            }
                            None => usual.clone(),
                        }
                    };
                    let read_skins = async {
                        match skins {
                            None => filled(api.look_up(Lookup::Skins { champion }).await),
                            Some(_) => skins.clone(),
                        }
                    };
                    let read = tokio::join!(read_usual, read_skins);
                    (usual, skins) = read;
                    if known != (usual.is_some(), skins.is_some()) {
                        let found = Found::Dress {
                            usual: usual.clone().unwrap_or_default(),
                            skins: skins.clone().unwrap_or_default(),
                        };
                        if sender.send(found).await.is_err() {
                            return;
                        }
                    }
                    if skins.is_some() && (usual.is_some() || lane.is_none()) {
                        return;
                    }
                    sleep(CHAMPIONS_AGAIN).await;
                }
            });
        }
        Self {
            wanted,
            answers,
            _reader: reader,
        }
    }
}

/// A list with something in it.
fn filled(reading: Result<Option<Value>, LcuError>) -> Option<Value> {
    let list = reading.ok().flatten()?;
    list.as_array()
        .is_some_and(|list| !list.is_empty())
        .then_some(list)
}

async fn next_recommended(recommended: &mut Option<Recommended>) -> Option<(Wanted, Found)> {
    let reader = recommended.as_mut()?;
    Some((reader.wanted.0, reader.answers.recv().await?))
}

/// Reads the friends list again and again until it's dropped.
struct Friends {
    lists: mpsc::Receiver<Option<Value>>,
    _reader: JoinSet<()>,
}

impl Friends {
    fn follow(api: Arc<dyn ClientApi>) -> Self {
        let (found, lists) = mpsc::channel(1);
        let mut reader = JoinSet::new();
        reader.spawn(async move {
            loop {
                // A reading that fails says nothing about anyone.
                if let Ok(list) = api.get(FRIENDS).await
                    && found.send(list).await.is_err()
                {
                    return;
                }
                sleep(FRIENDS_EVERY).await;
            }
        });
        Self {
            lists,
            _reader: reader,
        }
    }
}

async fn next_friends(friends: &mut Option<Friends>) -> Option<Option<Value>> {
    friends.as_mut()?.lists.recv().await
}

/// Changes the tracker and sends what changed, so a phone that joins never sees half of it.
fn with_tracker<T>(
    shared: &Mutex<Shared>,
    change: impl FnOnce(&mut Tracker) -> (Vec<Change>, T),
) -> T {
    let mut shared = shared.lock().unwrap_or_else(PoisonError::into_inner);
    let (changes, value) = change(&mut shared.tracker);
    if !changes.is_empty() {
        for update in shared.feed.publish(changes) {
            // An error only means that no phone is connected.
            let _ = shared.updates.send(update);
        }
        shared.state.send_replace(shared.tracker.state());
    }
    value
}
