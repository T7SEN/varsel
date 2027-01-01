use std::borrow::Cow;
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::join_all;
use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::ServerName;
use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep, timeout};
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::http::header::{AUTHORIZATION, SEC_WEBSOCKET_PROTOCOL};

use crate::api::{Api, Session, login};
use crate::{ClientApi, LcuError, Lockfile, parse_lockfile, process, tls};

const PROCESS: &str = "LeagueClient.exe";
const USUAL_FOLDER: &str = r"C:\Riot Games\League of Legends";
/// How often to go through every running program while League is closed.
const SEARCH_EVERY: Duration = Duration::from_secs(5);
const VERSION: &str = "/system/v1/builds";
const SUBSCRIBE: &str = r#"[5,"OnJsonApiEvent"]"#;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
/// How long to wait before a failed first reading is tried again.
const RETRY: Duration = Duration::from_millis(250);
/// How long a connected client gets to answer, and how often it may miss before it counts as gone.
const CHECK_TIMEOUT: Duration = Duration::from_secs(2);
const MISSES: u32 = 2;

#[derive(Clone, Debug, PartialEq)]
pub enum LinkEvent {
    /// League is open. One `Data` for each watched path follows, then changes as they happen. A
    /// path that can't be read sends nothing until it can. `version` is empty if the client didn't
    /// give one.
    Connected {
        version: String,
    },
    /// `None` means the client has nothing at this path.
    Data {
        path: String,
        body: Option<Value>,
    },
    /// The client's version, if it couldn't say it at the start.
    Version(String),
    Closed,
}

#[derive(Clone, Debug)]
pub enum LockfileSource {
    /// Next to the running client, or in the usual folder.
    Installed,
    At(PathBuf),
}

#[derive(Clone, Debug)]
pub struct LinkConfig {
    pub lockfile: LockfileSource,
    /// The program the lockfile's process ID has to belong to.
    pub process_name: String,
    pub watch: Vec<&'static str>,
    /// How often to look for the client while it's closed, and to check it while it's open.
    pub poll: Duration,
    /// How long a client that just opened gets to answer every path before the link goes on
    /// without the ones that fail.
    pub patience: Duration,
}

impl LinkConfig {
    pub fn new(watch: Vec<&'static str>) -> Self {
        Self {
            lockfile: LockfileSource::Installed,
            process_name: PROCESS.to_owned(),
            watch,
            poll: Duration::from_secs(1),
            patience: Duration::from_secs(5),
        }
    }
}

/// Looks for a running client. Going through every program on the PC takes far longer than reading
/// a file, so in between only the folders it knows are checked.
struct Finder {
    folders: Vec<PathBuf>,
    searched: Option<Instant>,
}

impl Finder {
    fn new() -> Self {
        Self {
            folders: vec![USUAL_FOLDER.into()],
            searched: None,
        }
    }

    /// The lockfile, if the client it describes is still running. League leaves the file behind
    /// when it crashes.
    fn find(&mut self, config: &LinkConfig) -> Option<Lockfile> {
        let read = |path: PathBuf| {
            let lockfile = parse_lockfile(&std::fs::read_to_string(path).ok()?).ok()?;
            process::is_running(lockfile.pid, &config.process_name).then_some(lockfile)
        };
        match &config.lockfile {
            LockfileSource::At(path) => read(path.clone()),
            LockfileSource::Installed => {
                let search = || process::find_folders(&config.process_name);
                self.look(Instant::now(), search, |folder| {
                    read(folder.join("lockfile"))
                })
            }
        }
    }

    fn look<T>(
        &mut self,
        now: Instant,
        search: impl FnOnce() -> Vec<PathBuf>,
        read: impl Fn(&Path) -> Option<T>,
    ) -> Option<T> {
        let known = self.folders.iter().find_map(|folder| read(folder));
        let lately = |before| now.duration_since(before) < SEARCH_EVERY;
        if known.is_some() || self.searched.is_some_and(lately) {
            return known;
        }
        self.searched = Some(now);
        for folder in search() {
            if !self.folders.contains(&folder) {
                self.folders.push(folder);
            }
        }
        self.folders.iter().find_map(|folder| read(folder))
    }
}

pub struct Link;

impl Link {
    /// Follows the client until the receiver is dropped. Needs a Tokio runtime.
    ///
    /// Keep taking events from the receiver, and don't wait for a command in the same loop. While
    /// the channel is full, the link can't notice that League closed.
    pub fn start(config: LinkConfig) -> (Arc<dyn ClientApi>, mpsc::Receiver<LinkEvent>) {
        let (events, receiver) = mpsc::channel(64);
        let api = Api::default();
        tokio::spawn(run(config, api.clone(), events));
        (Arc::new(api), receiver)
    }
}

async fn run(config: LinkConfig, api: Api, events: mpsc::Sender<LinkEvent>) {
    let mut finder = Finder::new();
    while !events.is_closed() {
        if let Some(lockfile) = finder.find(&config)
            && let Ok(mut opened) = Opened::new(&lockfile, &config).await
        {
            api.set(Some(opened.session.clone()));
            let stopped = tokio::select! {
                stopped = opened.follow(&config, &events) => stopped,
                () = events.closed() => Stopped::NobodyListens,
            };
            api.set(None);
            if stopped == Stopped::NobodyListens || events.send(LinkEvent::Closed).await.is_err() {
                return;
            }
        }
        sleep(config.poll).await;
    }
}

/// Why following a client ended.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stopped {
    ClientGone,
    NobodyListens,
}

type Socket = WebSocketStream<TlsStream<TcpStream>>;
type Readings = HashMap<&'static str, Option<Value>>;

/// A client that answered, with its state so far.
struct Opened {
    session: Session,
    socket: Socket,
    /// What the other side knows, or is about to be told. Paths that couldn't be read are missing.
    known: Readings,
    /// Whether the client sent anything since the last regular check, even for other paths.
    heard: bool,
}

impl Opened {
    async fn new(lockfile: &Lockfile, config: &LinkConfig) -> Result<Self, LcuError> {
        let tls = tls::config()?;
        let session = Session::new(lockfile, tls.clone())?;
        let connected = timeout(CONNECT_TIMEOUT, subscribe(lockfile, tls)).await;
        let mut socket = connected.map_err(|_| LcuError::NoAnswer)??;

        let mut readings = std::pin::pin!(first_readings(&session, config));
        let mut changed = Vec::new();
        let mut heard = false;
        let mut known = loop {
            tokio::select! {
                // Events first, so one that already arrived is never sent after a newer reading.
                biased;
                change = next_change(&mut socket, &config.watch, &mut heard) => changed.push(change?),
                read = &mut readings => break read,
            }
        };
        if known.is_empty() {
            return Err(LcuError::NoAnswer);
        }
        // An event and a reading that cross can't be put in order. The event is the safer one:
        // if the reading was newer, the event for it is still on its way.
        known.extend(changed);
        Ok(Self {
            session: session.clone(),
            socket,
            known,
            heard,
        })
    }

    async fn follow(&mut self, config: &LinkConfig, events: &mpsc::Sender<LinkEvent>) -> Stopped {
        let Err(stopped) = self.try_follow(config, events).await;
        stopped
    }

    /// Passes on every change. In between, it reads one watched path at a time. That shows that
    /// the client still answers, and finds a change whose event was missed.
    async fn try_follow(
        &mut self,
        config: &LinkConfig,
        events: &mpsc::Sender<LinkEvent>,
    ) -> Result<Infallible, Stopped> {
        let version = self.known.get(VERSION).and_then(Option::as_ref);
        let version = version.and_then(|build| build["version"].as_str());
        let version = version.unwrap_or_default().to_owned();
        let mut wants_version = version.is_empty();
        send(events, LinkEvent::Connected { version }).await?;
        for path in &config.watch {
            if let Some(body) = self.known.get(path) {
                send(events, data(path, body.clone())).await?;
            }
        }

        let mut turns = config.watch.iter().copied().chain([VERSION]).cycle();
        let mut misses = 0;
        // A path whose last reading didn't match. Its event may still be on the way, so it only
        // counts if the next reading doesn't match either.
        let mut doubted = None;
        loop {
            let mut changed = Vec::new();
            self.heard = false;
            let wait = sleep(config.poll);
            self.pass_on_until(wait, config, events, &mut changed)
                .await?;

            let path = doubted.take().filter(|path| !changed.contains(path));
            let again = path.is_some();
            let path = path.or_else(|| turns.next()).unwrap_or(VERSION);
            let session = self.session.clone();
            let reading = timeout(CHECK_TIMEOUT, session.get(path));
            let read = self.pass_on_until(reading, config, events, &mut changed);
            let body = match read.await? {
                Err(_) | Ok(Err(LcuError::NoAnswer)) => {
                    // Loading champion select can keep a client busy for seconds. As long as it
                    // still sends events, it isn't gone.
                    misses += u32::from(!self.heard);
                    if misses == MISSES {
                        return Err(Stopped::ClientGone);
                    }
                    continue;
                }
                Ok(read) => read,
            };
            misses = 0;
            // An error still shows that the client answers. The path gets another turn later.
            let Ok(body) = body else { continue };
            if path == VERSION && wants_version {
                let version = body.as_ref().and_then(|build| build["version"].as_str());
                if let Some(version) = version.filter(|version| !version.is_empty()) {
                    wants_version = false;
                    send(events, LinkEvent::Version(version.to_owned())).await?;
                }
                continue;
            }
            let same = self.known.get(path) == Some(&body);
            if same || changed.contains(&path) || !config.watch.contains(&path) {
                continue;
            }
            if again {
                self.known.insert(path, body.clone());
                send(events, data(path, body)).await?;
            } else {
                doubted = Some(path);
            }
        }
    }

    /// Passes on changes until `until` is done, and notes which paths changed.
    async fn pass_on_until<T>(
        &mut self,
        until: impl Future<Output = T>,
        config: &LinkConfig,
        events: &mpsc::Sender<LinkEvent>,
        changed: &mut Vec<&'static str>,
    ) -> Result<T, Stopped> {
        let mut until = std::pin::pin!(until);
        loop {
            tokio::select! {
                biased;
                change = next_change(&mut self.socket, &config.watch, &mut self.heard) => {
                    let (path, body) = change.map_err(|_| Stopped::ClientGone)?;
                    changed.push(path);
                    self.known.insert(path, body.clone());
                    send(events, data(path, body)).await?;
                }
                value = &mut until => return Ok(value),
            }
        }
    }
}

/// Reads the version and every watched path. Failed ones are tried again until `patience` runs
/// out, and are then left out.
async fn first_readings(session: &Session, config: &LinkConfig) -> Readings {
    let end = Instant::now() + config.patience;
    let mut known = Readings::new();
    let mut left = config.watch.clone();
    left.push(VERSION);
    loop {
        let reads = left
            .iter()
            .map(async |path| (*path, session.get(path).await));
        for (path, read) in join_all(reads).await {
            if let Ok(body) = read {
                known.insert(path, body);
            }
        }
        left.retain(|path| !known.contains_key(path));
        if left.is_empty() || Instant::now() >= end {
            return known;
        }
        sleep(RETRY).await;
    }
}

async fn send(events: &mpsc::Sender<LinkEvent>, event: LinkEvent) -> Result<(), Stopped> {
    let sent = events.send(event).await;
    sent.map_err(|_| Stopped::NobodyListens)
}

fn data(path: &str, body: Option<Value>) -> LinkEvent {
    LinkEvent::Data {
        path: path.to_owned(),
        body,
    }
}

async fn subscribe(lockfile: &Lockfile, tls: rustls::ClientConfig) -> Result<Socket, LcuError> {
    let address = (tls::HOST, lockfile.port);
    let stream = TcpStream::connect(address).await;
    let stream = stream.map_err(|_| LcuError::NoAnswer)?;
    let name = ServerName::from(IpAddr::V4(tls::HOST));
    let stream = TlsConnector::from(Arc::new(tls))
        .connect(name, stream)
        .await;
    let stream = stream.map_err(|_| LcuError::Tls)?;

    let url = format!("wss://{}:{}/", tls::HOST, lockfile.port);
    let mut request = url.into_client_request().map_err(|_| LcuError::Tls)?;
    let headers = request.headers_mut();
    headers.insert(AUTHORIZATION, login(lockfile)?);
    headers.insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static("wamp"));
    let opened = tokio_tungstenite::client_async(request, stream).await;
    let (mut socket, _) = opened.map_err(|_| LcuError::NoAnswer)?;
    let asked = socket.send(Message::text(SUBSCRIBE)).await;
    asked.map_err(|_| LcuError::NoAnswer)?;
    Ok(socket)
}

/// Waits for the next change to a watched path. An error means the client is gone.
async fn next_change(
    socket: &mut Socket,
    watch: &[&'static str],
    heard: &mut bool,
) -> Result<(&'static str, Option<Value>), LcuError> {
    loop {
        let message = socket.next().await.ok_or(LcuError::Closed)?;
        *heard = true;
        let Message::Text(text) = message.map_err(|_| LcuError::Closed)? else {
            continue;
        };
        if let Some(change) = read_event(&text, watch) {
            return Ok(change);
        }
    }
}

/// The path of an event. Most events are for paths nobody watches, and some of those are large,
/// so the rest of them isn't taken apart.
#[derive(Deserialize)]
struct About<'a> {
    #[serde(borrow)]
    uri: Cow<'a, str>,
}

/// Reads `[8, "OnJsonApiEvent", { data, eventType, uri }]`. Anything else is left out: the
/// client also sends a greeting and empty messages.
fn read_event(text: &str, watch: &[&'static str]) -> Option<(&'static str, Option<Value>)> {
    let (kind, _, About { uri }): (u8, IgnoredAny, About<'_>) = serde_json::from_str(text).ok()?;
    let path = watch.iter().find(|path| uri == **path)?;
    if kind != 8 {
        return None;
    }
    let mut message: Value = serde_json::from_str(text).ok()?;
    let event = message.get_mut(2)?;
    let deleted = event["eventType"] == "Delete";
    Some((path, (!deleted).then(|| event["data"].take())))
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[test]
    fn a_closed_client_is_looked_for_everywhere_only_now_and_then() {
        let mut finder = Finder::new();
        let start = Instant::now();
        let searches = Cell::new(0);
        let search = || {
            searches.set(searches.get() + 1);
            vec![]
        };
        for second in 0..60 {
            let now = start + Duration::from_secs(second);
            assert_eq!(finder.look(now, search, |_| None::<()>), None);
        }
        assert_eq!(searches.get(), 12);
    }

    #[test]
    fn a_client_that_opens_again_is_found_without_another_search() {
        let mut finder = Finder::new();
        let start = Instant::now();
        let folder = PathBuf::from(r"D:\Games\League");
        let read = |at: &Path| (at == folder).then_some("lockfile");
        let found = finder.look(start, || vec![folder.clone()], read);
        assert_eq!(found, Some("lockfile"));

        let second = Duration::from_secs(1);
        let never = || -> Vec<PathBuf> { unreachable!("it's in a folder that's known") };
        assert_eq!(finder.look(start + second, never, |_| None::<()>), None);
        assert_eq!(finder.look(start + 9 * second, never, read), found);
    }
}
