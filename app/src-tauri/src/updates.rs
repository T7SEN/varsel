//! New versions of Varsel. They are downloaded while nobody plays, and installed only while a restart
//! costs nobody a match, or when the player asks for it.

use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::watch::{Receiver, error::RecvError};
use tokio::sync::{mpsc, watch};
use tokio::time::{sleep, timeout};
use varsel_app::background::{GAME, PairingStage, Varsel, View};
use varsel_lcu::process::is_open;
use varsel_protocol::Phase;

use crate::window::{NextStart, in_front};

const EVERY: Duration = Duration::from_secs(60 * 60);
/// League can show the lobby for a moment on its way back to the queue, so nothing may have
/// changed for this long.
const QUIET: Duration = Duration::from_secs(60);
/// To ask whether there is a new version.
const CHECK_TIME: Duration = Duration::from_secs(30);
/// For the whole download.
const DOWNLOAD_TIME: Duration = Duration::from_secs(10 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// What the window says about new versions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateView {
    /// This build isn't an installed one, so nothing can take its place.
    Never,
    /// Nobody has looked yet.
    Idle,
    Checking,
    Current,
    /// It's downloaded once nobody plays.
    Waiting {
        version: String,
    },
    Loading {
        version: String,
    },
    Ready {
        version: String,
    },
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    Check,
    /// Restart into the version that's ready.
    Install,
}

/// The way from the window to the updates.
pub struct Updates {
    asks: mpsc::UnboundedSender<Ask>,
    shown: Receiver<UpdateView>,
}

impl Updates {
    pub fn view(&self) -> Receiver<UpdateView> {
        self.shown.clone()
    }

    pub fn ask(&self, ask: Ask) {
        // An error means that nothing can take this build's place.
        let _ = self.asks.send(ask);
    }

    /// For a build that isn't installed.
    pub fn never() -> Self {
        let (asks, _) = mpsc::unbounded_channel();
        let (_, shown) = watch::channel(UpdateView::Never);
        Self { asks, shown }
    }
}

/// Keeps Varsel up to date for as long as it runs.
pub fn start(app: &AppHandle, varsel: &Varsel, folder: &Path) -> Updates {
    let source = Releases {
        app: app.clone(),
        tried: Tried(folder.join("update-tried")),
        folder: folder.to_owned(),
    };
    let view = varsel.view();
    let (asks, asked) = mpsc::unbounded_channel();
    let (shows, shown) = watch::channel(UpdateView::Idle);
    tauri::async_runtime::spawn(async move {
        // An error means that Varsel is closing.
        let _ = keep_current(source, view, asked, shows).await;
    });
    Updates { asks, shown }
}

struct CheckFailed;

/// Where new versions come from.
trait Source {
    type Found: Send;
    type Ready: Send + Sync;
    /// A newer version, if there is one. One that couldn't be installed lately only counts if the
    /// player asked.
    fn find(
        &self,
        asked: bool,
    ) -> impl Future<Output = Result<Option<Self::Found>, CheckFailed>> + Send;
    fn version(found: &Self::Found) -> String;
    /// `None` if it failed, or its signature is wrong.
    fn download(&self, found: Self::Found) -> impl Future<Output = Option<Self::Ready>> + Send;
    /// Ends Varsel, unless somebody is using the window and didn't ask for this.
    fn install(&self, ready: &Self::Ready, asked: bool) -> impl Future<Output = ()> + Send;
    fn game_is_running(&self) -> bool;
}

async fn keep_current<S: Source>(
    source: S,
    mut view: Receiver<View>,
    mut asks: mpsc::UnboundedReceiver<Ask>,
    shows: watch::Sender<UpdateView>,
) -> Result<(), RecvError> {
    let mut held: Option<(String, S::Ready)> = None;
    let mut asked = false;
    loop {
        while !asked {
            tokio::select! {
                // Not during a game, where a download could make it lag.
                quiet = quiet(&source, &mut view, is_free) => {
                    quiet?;
                    break;
                }
                ask = asks.recv() => match (ask, &held) {
                    (Some(Ask::Check), _) => asked = true,
                    (Some(Ask::Install), Some((_, ready))) if is_free(&view.borrow()) => {
                        source.install(ready, true).await;
                    }
                    (Some(Ask::Install), _) => {}
                    (None, _) => return Ok(()),
                },
            }
        }
        if asked && held.is_none() {
            shows.send_replace(UpdateView::Checking);
        }
        match source.find(asked).await {
            Err(CheckFailed) if asked && held.is_none() => {
                shows.send_replace(UpdateView::Failed);
            }
            Err(CheckFailed) => {}
            // The one that's here may have been taken back.
            Ok(None) => {
                held = None;
                shows.send_replace(UpdateView::Current);
            }
            Ok(Some(found)) => {
                let version = S::version(&found);
                if held.as_ref().is_none_or(|(old, _)| *old != version) {
                    shows.send_replace(UpdateView::Waiting {
                        version: version.clone(),
                    });
                    free(&source, &mut view).await?;
                    shows.send_replace(UpdateView::Loading {
                        version: version.clone(),
                    });
                    held = source.download(found).await.map(|ready| (version, ready));
                }
                shows.send_replace(match &held {
                    Some((version, _)) => UpdateView::Ready {
                        version: version.clone(),
                    },
                    None => UpdateView::Failed,
                });
            }
        }
        asked = false;
        let mut refused = false;
        let again = sleep(EVERY);
        tokio::pin!(again);
        loop {
            let install = async {
                let Some((_, ready)) = &held else {
                    return std::future::pending().await;
                };
                if refused {
                    sleep(QUIET).await;
                }
                quiet(&source, &mut view, may_restart).await?;
                Ok(ready)
            };
            tokio::select! {
                () = &mut again => break,
                ask = asks.recv() => match (ask, &held) {
                    (Some(Ask::Check), _) => {
                        asked = true;
                        break;
                    }
                    (Some(Ask::Install), Some((_, ready))) if is_free(&view.borrow()) => {
                        source.install(ready, true).await;
                    }
                    (Some(Ask::Install), _) => {}
                    (None, _) => return Ok(()),
                },
                ready = install => {
                    source.install(ready?, false).await;
                    refused = true;
                }
            }
        }
    }
}

async fn quiet(
    source: &impl Source,
    view: &mut Receiver<View>,
    allowed: impl Fn(&View) -> bool,
) -> Result<(), RecvError> {
    loop {
        while !allowed(&view.borrow_and_update()) {
            view.changed().await?;
        }
        match timeout(QUIET, view.changed()).await {
            Ok(changed) => changed?,
            Err(_) if source.game_is_running() => {}
            Err(_) => return Ok(()),
        }
    }
}

/// Doesn't wait any longer than it has to, because the player asked.
async fn free(source: &impl Source, view: &mut Receiver<View>) -> Result<(), RecvError> {
    while !is_free(&view.borrow_and_update()) {
        view.changed().await?;
    }
    while source.game_is_running() {
        sleep(QUIET).await;
    }
    Ok(())
}

/// Whether nobody is waiting for a match or in one.
fn is_free(view: &View) -> bool {
    match view.status.phase {
        Phase::LeagueClosed | Phase::NoLobby | Phase::Lobby | Phase::Honor | Phase::AfterGame => {
            true
        }
        Phase::InQueue
        | Phase::MatchFound
        | Phase::ChampSelect
        | Phase::InGame
        | Phase::Unsupported => false,
    }
}

fn may_restart(view: &View) -> bool {
    let pairing = matches!(
        view.pairing,
        Some(PairingStage::Open | PairingStage::Compare { .. })
    );
    is_free(view) && !pairing && view.status.phones_connected == 0
}

/// The last version Varsel tried to install, even if that failed. Without this, one that Windows
/// refuses would be downloaded again every time Varsel starts, and each try restarts Varsel.
struct Tried(PathBuf);

impl Tried {
    fn write(&self, version: &str) {
        // If this fails, the only harm is another try.
        let _ = fs::write(&self.0, version);
    }

    fn lately(&self, version: &str, now: SystemTime) -> bool {
        let written = fs::metadata(&self.0).and_then(|file| file.modified());
        // A date in the future comes from a clock that was wrong, and would block this until then.
        let recent = written.is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age < DAY));
        recent && fs::read_to_string(&self.0).is_ok_and(|tried| tried == version)
    }
}

/// The project's releases on GitHub.
struct Releases {
    app: AppHandle,
    tried: Tried,
    folder: PathBuf,
}

impl Source for Releases {
    type Found = Update;
    type Ready = (Update, Vec<u8>);

    async fn find(&self, asked: bool) -> Result<Option<Update>, CheckFailed> {
        let updater = self.app.updater().map_err(|_| CheckFailed)?;
        match find(&updater, CHECK_TIME, DOWNLOAD_TIME).await? {
            Some(new) if !asked && self.tried.lately(&new.version, SystemTime::now()) => {
                Err(CheckFailed)
            }
            found => Ok(found),
        }
    }

    fn version(found: &Update) -> String {
        found.version.clone()
    }

    async fn download(&self, update: Update) -> Option<Self::Ready> {
        download(update).await
    }

    async fn install(&self, (update, file): &Self::Ready, asked: bool) {
        // Someone is using the window.
        if !asked && in_front(&self.app) {
            return;
        }
        self.tried.write(&update.version);
        // Whoever asked for it was looking at the window.
        NextStart::write(
            &self.folder,
            if asked {
                NextStart::Window
            } else {
                NextStart::Tray
            },
        );
        self.app.state::<Varsel>().stop().await;
        // This only returns if Windows didn't start the installer. Then this version goes on.
        let _ = update.install(file);
        self.app.request_restart();
    }

    fn game_is_running(&self) -> bool {
        is_open(GAME)
    }
}

async fn find(
    updater: &Updater,
    check: Duration,
    download: Duration,
) -> Result<Option<Update>, CheckFailed> {
    // The updater has no time limits of its own.
    let answer = timeout(check, updater.check()).await;
    let answer = answer.map_err(|_| CheckFailed)?;
    let mut update = answer.map_err(|_| CheckFailed)?;
    if let Some(update) = &mut update {
        update.timeout = Some(download);
    }
    Ok(update)
}

async fn download(update: Update) -> Option<(Update, Vec<u8>)> {
    let file = update.download(|_, _| {}, || {}).await.ok()?;
    Some((update, file))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use tokio::task::LocalSet;
    use tokio::time::advance;
    use varsel_app::background::Status;
    use varsel_app::relay_link::RelayState;

    use super::*;

    const QUIET_PHASES: [Phase; 5] = [
        Phase::LeagueClosed,
        Phase::NoLobby,
        Phase::Lobby,
        Phase::Honor,
        Phase::AfterGame,
    ];
    const BUSY_PHASES: [Phase; 5] = [
        Phase::InQueue,
        Phase::MatchFound,
        Phase::ChampSelect,
        Phase::InGame,
        Phase::Unsupported,
    ];

    fn view(phase: Phase) -> View {
        View {
            status: Status {
                phase,
                relay: RelayState::Connected,
                phones_connected: 0,
                awake: false,
                playing: false,
                summary: String::new(),
            },
            phones: Vec::new(),
            pairing: None,
        }
    }

    /// Has a new version from the start, and writes down what was done with it.
    #[derive(Clone)]
    struct Shelf {
        version: Arc<Mutex<Option<&'static str>>>,
        /// Whether the shelf can be reached.
        open: Arc<AtomicBool>,
        done: Arc<Mutex<Vec<String>>>,
        game: Arc<AtomicBool>,
        window: Arc<AtomicBool>,
    }

    impl Shelf {
        fn new() -> Self {
            Self {
                version: Arc::new(Mutex::new(Some("0.2.0"))),
                open: Arc::new(AtomicBool::new(true)),
                done: Arc::default(),
                game: Arc::default(),
                window: Arc::default(),
            }
        }

        fn note(&self, what: impl Into<String>) {
            self.done.lock().unwrap().push(what.into());
        }

        /// Everything but looking.
        fn done(&self) -> Vec<String> {
            let done = self.done.lock().unwrap().clone().into_iter();
            done.filter(|what| what != "looked").collect()
        }
    }

    impl Source for Shelf {
        type Found = &'static str;
        type Ready = &'static str;

        async fn find(&self, _asked: bool) -> Result<Option<&'static str>, CheckFailed> {
            self.note("looked");
            if self.open.load(Ordering::Relaxed) {
                Ok(*self.version.lock().unwrap())
            } else {
                Err(CheckFailed)
            }
        }

        fn version(found: &&'static str) -> String {
            (*found).to_owned()
        }

        async fn download(&self, found: &'static str) -> Option<&'static str> {
            self.note(format!("downloaded {found}"));
            // Long enough for a player to start a queue.
            sleep(Duration::from_secs(30)).await;
            Some(found)
        }

        async fn install(&self, ready: &&'static str, asked: bool) {
            if !asked && self.window.load(Ordering::Relaxed) {
                return;
            }
            self.note(format!("installed {ready}"));
            // Varsel is gone by now.
            std::future::pending().await
        }

        fn game_is_running(&self) -> bool {
            self.game.load(Ordering::Relaxed)
        }
    }

    /// Lets what's waiting run, one second at a time.
    async fn pass(time: Duration) {
        for _ in 0..time.as_secs() {
            advance(Duration::from_secs(1)).await;
            tokio::task::yield_now().await;
        }
    }

    struct Window {
        league: watch::Sender<View>,
        asks: mpsc::UnboundedSender<Ask>,
        shown: watch::Receiver<UpdateView>,
    }

    impl Window {
        fn shown(&self) -> UpdateView {
            self.shown.borrow().clone()
        }

        async fn ask(&self, ask: Ask) {
            self.asks.send(ask).unwrap();
            pass(Duration::from_secs(1)).await;
        }
    }

    async fn with_shelf<F: Future>(start: View, test: impl FnOnce(Shelf, Window) -> F) {
        let (shelf, (league, view)) = (Shelf::new(), watch::channel(start));
        let (asks, asked) = mpsc::unbounded_channel();
        let (shows, shown) = watch::channel(UpdateView::Idle);
        let local = LocalSet::new();
        local.spawn_local(keep_current(shelf.clone(), view, asked, shows));
        let window = Window {
            league,
            asks,
            shown,
        };
        local.run_until(test(shelf, window)).await;
    }

    const ALL: [&str; 2] = ["downloaded 0.2.0", "installed 0.2.0"];
    const HALF: [&str; 1] = ["downloaded 0.2.0"];
    const NOTHING: [&str; 0] = [];

    fn ready() -> UpdateView {
        let version = "0.2.0".into();
        UpdateView::Ready { version }
    }

    #[tokio::test(start_paused = true)]
    async fn never_updates_between_queue_start_and_end_of_game() {
        for phase in BUSY_PHASES {
            with_shelf(view(phase), async |shelf, _window| {
                pass(EVERY * 2).await;
                assert_eq!(shelf.done(), NOTHING, "{phase:?}");
            })
            .await;
        }
        for phase in QUIET_PHASES {
            with_shelf(view(phase), async |shelf, _window| {
                pass(QUIET * 3).await;
                assert_eq!(shelf.done(), ALL, "{phase:?}");
            })
            .await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn update_waits_and_installs_after_the_game() {
        with_shelf(view(Phase::Lobby), async |shelf, window| {
            pass(QUIET + Duration::from_secs(10)).await;
            assert_eq!(shelf.done(), HALF);
            for phase in BUSY_PHASES {
                window.league.send_replace(view(phase));
                pass(QUIET * 10).await;
                // As if a player declined, and the queue goes on after a moment in the lobby.
                window.league.send_replace(view(Phase::Lobby));
                pass(QUIET / 2).await;
            }
            assert_eq!(shelf.done(), HALF);
            window.league.send_replace(view(Phase::AfterGame));
            pass(QUIET * 2).await;
            assert_eq!(shelf.done(), ALL);
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn waits_for_a_game_whose_client_is_gone() {
        with_shelf(view(Phase::InGame), async |shelf, window| {
            shelf.game.store(true, Ordering::Relaxed);
            window.league.send_replace(view(Phase::LeagueClosed));
            pass(EVERY / 2).await;
            assert_eq!(shelf.done(), NOTHING);
            shelf.game.store(false, Ordering::Relaxed);
            pass(QUIET * 4).await;
            assert_eq!(shelf.done(), ALL);
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_click_on_restart_works_right_after_a_long_game() {
        with_shelf(view(Phase::Lobby), async |shelf, window| {
            pass(QUIET + Duration::from_secs(10)).await;
            window.league.send_replace(view(Phase::InGame));
            // Another look was due during the game.
            pass(EVERY * 2).await;
            window.ask(Ask::Install).await;
            assert_eq!(shelf.done(), HALF);
            window.league.send_replace(view(Phase::AfterGame));
            window.ask(Ask::Install).await;
            assert_eq!(shelf.done(), ALL);
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn an_old_download_gives_way_to_a_newer_one() {
        with_shelf(view(Phase::Lobby), async |shelf, window| {
            pass(QUIET + Duration::from_secs(10)).await;
            window.league.send_replace(view(Phase::InGame));
            pass(EVERY * 2).await;
            *shelf.version.lock().unwrap() = Some("0.3.0");
            window.league.send_replace(view(Phase::AfterGame));
            pass(QUIET * 4).await;
            assert_eq!(
                shelf.done(),
                ["downloaded 0.2.0", "downloaded 0.3.0", "installed 0.3.0"]
            );
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_version_that_was_taken_back_is_not_installed() {
        with_shelf(view(Phase::Lobby), async |shelf, window| {
            pass(QUIET + Duration::from_secs(10)).await;
            window.league.send_replace(view(Phase::InGame));
            pass(EVERY * 2).await;
            *shelf.version.lock().unwrap() = None;
            window.league.send_replace(view(Phase::AfterGame));
            pass(QUIET * 4).await;
            assert_eq!(shelf.done(), HALF);
            assert_eq!(window.shown(), UpdateView::Current);
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_connected_phone_or_pairing_only_puts_the_restart_off() {
        let mut phone = view(Phase::Lobby);
        phone.status.phones_connected = 1;
        let [mut open, mut comparing] = [(); 2].map(|()| view(Phase::LeagueClosed));
        open.pairing = Some(PairingStage::Open);
        comparing.pairing = Some(PairingStage::Compare {
            id: 1,
            digits: "4827".into(),
            name: "Pixel".into(),
        });
        for busy in [phone, open, comparing] {
            with_shelf(busy, async |shelf, window| {
                // The same version isn't downloaded every hour.
                pass(EVERY * 3).await;
                assert_eq!(shelf.done(), HALF);
                assert_eq!(window.shown(), ready());
                window.league.send_replace(view(Phase::Lobby));
                pass(QUIET * 3).await;
                assert_eq!(shelf.done(), ALL);
            })
            .await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn looks_again_every_hour() {
        with_shelf(view(Phase::NoLobby), async |shelf, window| {
            *shelf.version.lock().unwrap() = None;
            pass(EVERY * 3 + QUIET).await;
            let looked = shelf.done.lock().unwrap().len();
            assert_eq!(looked, 3);
            assert_eq!(window.shown(), UpdateView::Current);
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn never_restarts_under_the_players_hands() {
        with_shelf(view(Phase::NoLobby), async |shelf, _window| {
            shelf.window.store(true, Ordering::Relaxed);
            pass(EVERY / 2).await;
            assert_eq!(shelf.done(), HALF);
            shelf.window.store(false, Ordering::Relaxed);
            pass(QUIET * 3).await;
            assert_eq!(shelf.done(), ALL);
        })
        .await;
    }

    // What the player asks for in the window

    #[tokio::test(start_paused = true)]
    async fn the_player_can_look_at_any_time() {
        with_shelf(view(Phase::InGame), async |shelf, window| {
            assert_eq!(window.shown(), UpdateView::Idle);
            shelf.open.store(false, Ordering::Relaxed);
            window.ask(Ask::Check).await;
            assert_eq!(window.shown(), UpdateView::Failed);
            shelf.open.store(true, Ordering::Relaxed);
            window.ask(Ask::Check).await;
            let version = "0.2.0".to_owned();
            assert_eq!(window.shown(), UpdateView::Waiting { version });
            assert_eq!(shelf.done(), NOTHING);
            window.league.send_replace(view(Phase::Lobby));
            pass(Duration::from_secs(2)).await;
            let version = "0.2.0".to_owned();
            assert_eq!(window.shown(), UpdateView::Loading { version });
            pass(Duration::from_secs(30)).await;
            assert_eq!(window.shown(), ready());
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_player_can_restart_even_with_a_phone_connected() {
        let mut with_phone = view(Phase::Lobby);
        with_phone.status.phones_connected = 1;
        with_shelf(with_phone, async |shelf, window| {
            shelf.window.store(true, Ordering::Relaxed);
            // Nothing is ready yet.
            window.ask(Ask::Install).await;
            pass(QUIET * 2).await;
            window.league.send_replace(view(Phase::InQueue));
            window.ask(Ask::Install).await;
            assert_eq!(shelf.done(), HALF);
            window.league.send_replace(view(Phase::Lobby));
            window.ask(Ask::Install).await;
            assert_eq!(shelf.done(), ALL);
        })
        .await;
    }

    #[test]
    fn a_version_that_did_not_get_installed_waits_a_day() {
        let folder = tempfile::tempdir().unwrap();
        let tried = Tried(folder.path().join("update-tried"));
        assert!(!tried.lately("0.2.0", SystemTime::now()));
        tried.write("0.2.0");
        let now = SystemTime::now() + Duration::from_secs(1);
        assert!(tried.lately("0.2.0", now));
        assert!(!tried.lately("0.2.1", now));
        assert!(!tried.lately("0.2.0", now + DAY));
        assert!(!tried.lately("0.2.0", now - DAY));
    }

    // Made with `tauri signer generate` and `tauri signer sign --app-version 0.2.0`. The private
    // key was thrown away.
    const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDY0M0FBMTkyOTQ3MEQ2OUQKUldTZDFuQ1VrcUU2WlBDelgwMXhha1p3Z2FIcHhwZUZFL25rUm4yZEJxcy9RTWQrbG9Ha3N1N0wK";
    const FILE: &str = "A new version of Varsel";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZDFuQ1VrcUU2WkpBQW84YUFzdm9Nd1dqNC91ZFpRbDdQYUN6UDk1T0cvZk8xdmNZQnlzODlFZS9QYnEyaW9veWFsOHVBakxIUFUzYnlYUEY5MHhhdU9qS0MwVEhkN3d3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NTUyMTY4CWZpbGU6bmV3LmV4ZQl2ZXJzaW9uOjAuMi4wCkQyRVVtVEVHT2duQldoRmluY1VGYS9aSGs5YTE3N1BZWWU0YjhKLzRRRGd4bDgxV0t0VTVpRmQvUkdwbHc4MnYzRVhXTVVxNkMvNWdaNGhNNlJxOUFRPT0K";

    /// The same file, signed without a version.
    const NO_VERSION: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZDFuQ1VrcUU2Wk9pVmI1VWlheHNHNDJJUGxscXBmOUN4NFpQUDlLZ1NqZzY2TVZFQU9VWE5LbjJZTDBqY3dyTzlZSUNqb3RmTXhyVTF1S29MMzl3OS9DY2k3Uktad3dJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NTUyODk0CWZpbGU6cGxhaW4uZXhlCngzdXMzVlU5VzA2aHU5cnNkcUY2bk5QUEF6a3djait6V2E4UDZIVFh0ekJGNGs2Zm5mZjNjVmdJakVnckhsV1JKRFV1dGc5SEJnSisyUDl4RW1Tc0FRPT0K";

    /// The real updater, but with the test key and a server on this PC.
    fn updater(site: &str) -> Updater {
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = "0.1.0".parse().unwrap();
        // Everything else is what Varsel really uses.
        let config = include_str!("../tauri.conf.json");
        let mut config: serde_json::Value = serde_json::from_str(config).unwrap();
        let mut config = config["plugins"]["updater"].take();
        config["pubkey"] = TEST_KEY.into();
        config["endpoints"] = serde_json::json!([format!("{site}/latest.json")]);
        config["dangerousInsecureTransportProtocol"] = true.into();
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), config);
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        app.updater_builder().no_proxy().build().unwrap()
    }

    /// What `download` makes of a release with this version, signature and file.
    async fn offered(version: &str, signature: &str, file: &'static str) -> Option<Vec<u8>> {
        offered_by(version, signature, file, Duration::ZERO).await
    }

    /// The same from a server that takes this long before it sends the file.
    async fn offered_by(
        version: &str,
        signature: &str,
        file: &'static str,
        pause: Duration,
    ) -> Option<Vec<u8>> {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let site = format!("http://{}", server.local_addr().unwrap());
        let release = serde_json::json!({
            "version": version,
            "platforms": {
                "windows-x86_64": { "url": format!("{site}/new.exe"), "signature": signature },
            },
        });
        let serve = tokio::spawn(async move {
            loop {
                let (mut stream, _) = server.accept().await.unwrap();
                let mut asked = [0; 4096];
                let length = stream.read(&mut asked).await.unwrap();
                let wants_file = asked[..length].starts_with(b"GET /new.exe");
                if wants_file {
                    sleep(pause).await;
                }
                let body = if wants_file {
                    file.to_owned()
                } else {
                    release.to_string()
                };
                let head = format!("Content-Length: {}\r\nConnection: close", body.len());
                let answer = format!("HTTP/1.1 200 OK\r\n{head}\r\n\r\n{body}");
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let updater = updater(&site);
        let (check, time) = (Duration::from_secs(4), Duration::from_secs(2));
        let update = find(&updater, check, time).await;
        let found = match update {
            Ok(Some(update)) => download(update).await,
            _ => None,
        };
        serve.abort();
        found.map(|(_, file)| file)
    }

    #[tokio::test]
    async fn unsigned_update_is_refused() {
        // The same one, properly signed, is taken.
        let file = offered("0.2.0", SIGNATURE, FILE).await;
        assert_eq!(file.as_deref(), Some(FILE.as_bytes()));
        assert_eq!(offered("0.2.0", "", FILE).await, None);
        assert_eq!(
            offered("0.2.0", SIGNATURE, "Something else entirely").await,
            None
        );
    }

    #[tokio::test]
    async fn a_download_that_never_ends_is_given_up() {
        let start = tokio::time::Instant::now();
        let pause = Duration::from_secs(20);
        assert_eq!(offered_by("0.2.0", SIGNATURE, FILE, pause).await, None);
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    async fn a_server_that_never_answers_is_given_up() {
        let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let updater = updater(&format!("http://{}", silent.local_addr().unwrap()));
        let ask = find(&updater, Duration::from_secs(1), DOWNLOAD_TIME);
        assert!(timeout(Duration::from_secs(5), ask).await.unwrap().is_err());
    }

    #[tokio::test]
    async fn an_old_version_cannot_pass_as_a_new_one() {
        assert_eq!(offered("0.3.0", SIGNATURE, FILE).await, None);
        assert_eq!(offered("0.3.0", NO_VERSION, FILE).await, None);
    }
}
