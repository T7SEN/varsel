//! The real relay on this PC, a stand-in League client and a stand-in phone.

#![allow(
    clippy::expect_used,
    clippy::panic,
    clippy::unwrap_used,
    // The relay ends with the test, see `end_with_this_program`.
    clippy::zombie_processes,
    dead_code,
    unsafe_code
)]

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::TcpListener as StdListener;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::process::{Child, Command as Program, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use data_encoding::BASE64URL_NOPAD as B64;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{WebSocketStream, accept_async, client_async};
use varsel_app::background::{Config, PairingStage, Varsel, View};
use varsel_app::relay_link::RelayState;
use varsel_core::{PHASE, READY_CHECK, RECEIVED, WATCH};
use varsel_fake_client::FakeClient;
use varsel_lcu::{LinkConfig, LockfileSource};
use varsel_protocol::*;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};

pub const WAIT: Duration = Duration::from_secs(5);
/// Long enough for something that shouldn't happen to happen.
pub const QUIET: Duration = Duration::from_millis(700);

fn free_port() -> u16 {
    let listener = StdListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

/// Windows ends the relay and everything it started when this test program ends, even after a
/// panic.
fn end_with_this_program(child: &Child) {
    // SAFETY: the job is never closed by hand, `limits` lives through the call and has the size
    // given, and the child's handle is open.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = size_of_val(&limits) as u32;
        let kind = JobObjectExtendedLimitInformation;
        assert_ne!(
            SetInformationJobObject(job, kind, (&raw const limits).cast(), size),
            0
        );
        assert_ne!(AssignProcessToJobObject(job, child.as_raw_handle()), 0);
    }
}

struct Relay {
    port: u16,
    _folder: TempDir,
}

/// The relay itself, run by `wrangler dev`. All tests of a file share one.
async fn relay() -> u16 {
    static RELAY: OnceLock<Relay> = OnceLock::new();
    let start = || {
        let relay = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../relay");
        let (port, folder) = (free_port(), TempDir::new().unwrap());
        let child = Program::new("node")
            .current_dir(relay)
            .arg("node_modules/wrangler/bin/wrangler.js")
            .args(["dev", "--ip", "127.0.0.1", "--inspector-port", "0"])
            .args(["--port", &port.to_string(), "--persist-to"])
            .arg(folder.path())
            .env("WRANGLER_SEND_METRICS", "false")
            .env("CI", "true")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("node has to be installed");
        end_with_this_program(&child);
        Relay {
            port,
            _folder: folder,
        }
    };
    let port = RELAY.get_or_init(start).port;
    let answers = async || -> Option<bool> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
        let ask = "GET /config.json HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
        stream.write_all(ask.as_bytes()).await.ok()?;
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.ok()?;
        Some(reply.contains("200 OK"))
    };
    let start = Instant::now();
    while answers().await != Some(true) {
        assert!(start.elapsed() < Duration::from_secs(60), "no relay");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    port
}

/// Something the PC sent.
#[derive(Clone, Debug)]
pub enum Sent {
    Control(Value),
    Sealed(Vec<u8>),
}

/// Stands between the PC and the relay. It writes down what the PC sends, and can cut the
/// connection or say something in either one's place.
pub struct Door {
    port: u16,
    sent: Arc<Mutex<Vec<(Instant, Sent)>>>,
    open: watch::Sender<bool>,
    as_pc: mpsc::UnboundedSender<Value>,
    as_relay: mpsc::UnboundedSender<Value>,
    /// Alerts the relay never hears about.
    pub lose_alerts: watch::Sender<bool>,
    /// What the alert service says to the next ones. After that, it takes them all.
    pub alert_answers: Arc<Mutex<VecDeque<u16>>>,
    dead: Arc<Notify>,
}

impl Door {
    pub async fn new() -> Self {
        let relay = relay().await;
        // Kept from the start. Another test could take a port that is only free now.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let sent = Arc::new(Mutex::new(Vec::new()));
        let (open, mut opened) = watch::channel(true);
        let (as_pc, mut for_relay) = mpsc::unbounded_channel::<Value>();
        let (as_relay, mut for_pc) = mpsc::unbounded_channel::<Value>();
        let (lose_alerts, losing) = watch::channel(false);
        let alert_answers = Arc::new(Mutex::new(VecDeque::new()));
        let answers = alert_answers.clone();
        let log = sent.clone();
        let dead = Arc::new(Notify::new());
        let dies = dead.clone();
        tokio::spawn(async move {
            let mut first = Some(listener);
            loop {
                if opened.wait_for(|open| *open).await.is_err() {
                    return;
                }
                let listener = match first.take() {
                    Some(listener) => listener,
                    None => TcpListener::bind(("127.0.0.1", port)).await.unwrap(),
                };
                let pass = async {
                    loop {
                        let (stream, _) = listener.accept().await.unwrap();
                        // The patch file is asked for here too. That isn't a WebSocket.
                        let Ok(mut pc) = accept_async(stream).await else {
                            continue;
                        };
                        let mut to = connect(relay).await;
                        let left = tokio::select! {
                            () = dies.notified() => true,
                            () = pass(&mut pc, &mut to, &log, &mut for_relay, &mut for_pc, &losing, &answers) => false,
                        };
                        if left {
                            // Nobody closes it, and nobody listens anymore.
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_secs(60)).await;
                                drop((pc, to));
                            });
                        }
                    }
                };
                tokio::select! {
                    () = pass => {}
                    shut = opened.wait_for(|open| !open) => if shut.is_err() { return },
                }
            }
        });
        Self {
            port,
            sent,
            open,
            as_pc,
            as_relay,
            lose_alerts,
            alert_answers,
            dead,
        }
    }

    /// The connection stays open, but nothing gets through anymore. New ones work.
    pub fn die_silently(&self) {
        self.dead.notify_one();
    }

    pub fn site(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn set_open(&self, open: bool) {
        self.open.send_replace(open);
    }

    pub fn say_as_pc(&self, message: Value) {
        self.as_pc.send(message).unwrap();
    }

    pub fn say_as_relay(&self, message: Value) {
        self.as_relay.send(message).unwrap();
    }

    pub fn sent(&self) -> Vec<(Instant, Sent)> {
        self.sent.lock().unwrap().clone()
    }

    /// The control messages of one kind, with when they were sent.
    pub fn controls(&self, kind: &str) -> Vec<(Instant, Value)> {
        let sent = self.sent().into_iter();
        sent.filter_map(|(at, sent)| match sent {
            Sent::Control(value) if value["t"] == kind => Some((at, value)),
            _ => None,
        })
        .collect()
    }

    /// What the PC told the relay, and how long ago. Another "pc" means that it connected again.
    fn story(&self) -> String {
        let sent = self.sent().into_iter();
        let lines = sent.filter_map(|(at, sent)| match sent {
            Sent::Control(value) => Some(format!("{:.1?} {}", at.elapsed(), value["t"])),
            Sent::Sealed(_) => None,
        });
        lines.collect::<Vec<_>>().join(", ")
    }

    /// Waits longer than for other things, because an alert that failed is sent again only later.
    pub async fn wait_for_controls(&self, kind: &str, count: usize) -> Vec<(Instant, Value)> {
        let start = Instant::now();
        loop {
            let found = self.controls(kind);
            if found.len() >= count {
                return found;
            }
            assert!(
                start.elapsed() < 2 * WAIT,
                "no {kind} {count}: {}",
                self.story()
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

type Socket = WebSocketStream<TcpStream>;

/// Each connection comes from another address, because the relay limits what one address may do.
async fn connect(relay: u16) -> Socket {
    static NEXT: AtomicU16 = AtomicU16::new(1);
    let [high, low] = NEXT.fetch_add(1, Ordering::Relaxed).to_be_bytes();
    let stream = loop {
        match TcpStream::connect(("127.0.0.1", relay)).await {
            // Once in a while, Windows finds no port for this side. Nothing has reached the relay
            // by then.
            Err(error) if error.kind() == ErrorKind::AddrInUse => {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            stream => break stream.unwrap(),
        }
    };
    stream.set_nodelay(true).unwrap();
    let url = format!("ws://127.0.0.1:{relay}/ws");
    let mut request = url.into_client_request().unwrap();
    let address = format!("10.0.{high}.{low}").parse().unwrap();
    request.headers_mut().insert("CF-Connecting-IP", address);
    client_async(request, stream).await.unwrap().0
}

async fn pass(
    pc: &mut Socket,
    relay: &mut Socket,
    log: &Mutex<Vec<(Instant, Sent)>>,
    for_relay: &mut mpsc::UnboundedReceiver<Value>,
    for_pc: &mut mpsc::UnboundedReceiver<Value>,
    losing: &watch::Receiver<bool>,
    answers: &Mutex<VecDeque<u16>>,
) {
    loop {
        tokio::select! {
            Some(value) = for_relay.recv() => {
                relay.send(Message::text(value.to_string())).await.unwrap();
            }
            Some(value) = for_pc.recv() => {
                pc.send(Message::text(value.to_string())).await.unwrap();
            }
            message = pc.next() => {
                let Some(Ok(message)) = message else { return };
                match &message {
                    Message::Text(text) if text.starts_with('{') => {
                        let value: Value = serde_json::from_str(text).unwrap();
                        let lost = value["t"] == "push" && *losing.borrow();
                        log.lock().unwrap().push((Instant::now(), Sent::Control(value)));
                        if lost {
                            continue;
                        }
                    }
                    Message::Binary(bytes) => {
                        let sealed = Sent::Sealed(bytes.to_vec());
                        log.lock().unwrap().push((Instant::now(), sealed));
                    }
                    _ => {}
                }
                if relay.send(message).await.is_err() {
                    return;
                }
            }
            message = relay.next() => {
                let Some(Ok(mut message)) = message else { return };
                if let Message::Text(text) = &message
                    && let Ok(mut value) = serde_json::from_str::<Value>(text)
                    && value["t"] == "pushResult"
                {
                    value["status"] = json!(answers.lock().unwrap().pop_front().unwrap_or(201));
                    message = Message::text(value.to_string());
                }
                if pc.send(message).await.is_err() {
                    return;
                }
            }
        }
    }
}

pub fn check(state: &str, answer: &str) -> Value {
    json!({
        "declinerIds": [], "dodgeWarning": "None", "playerResponse": answer, "state": state,
        "suppressUx": false, "timer": 0.0,
    })
}

/// A PC with Varsel on it.
pub struct Desk {
    pub fake: FakeClient,
    pub door: Door,
    pub varsel: Varsel,
    pub folder: TempDir,
}

pub fn config(fake: &FakeClient, door: &Door, folder: &Path) -> Config {
    Config {
        league: LinkConfig {
            lockfile: LockfileSource::At(fake.lockfile()),
            process_name: FakeClient::process_name(),
            ..LinkConfig::new(WATCH.to_vec())
        },
        ..Config::new(door.site(), folder.to_owned(), "Desk".into())
    }
}

impl Desk {
    /// The PC's ID, from what it told the relay.
    pub fn id(&self) -> DeviceId {
        let key = self.door.controls("pc")[0].1["signKey"].clone();
        let key = B64.decode(key.as_str().unwrap().as_bytes()).unwrap();
        let hash = Sha256::digest(key);
        let id = data_encoding::BASE32_NOPAD.encode(&hash[..16]);
        serde_json::from_value(json!(id.to_ascii_lowercase())).unwrap()
    }

    pub async fn new() -> Self {
        Self::with(|_| {}).await
    }

    pub async fn with(change: impl FnOnce(&mut Config)) -> Self {
        let (fake, door) = (FakeClient::start().await, Door::new().await);
        fake.push(PHASE, Some(json!("Lobby")));
        let folder = TempDir::new().unwrap();
        let mut config = config(&fake, &door, folder.path());
        change(&mut config);
        let desk = Self {
            varsel: Varsel::start(config).unwrap(),
            fake,
            door,
            folder,
        };
        desk.wait_for(|view| {
            view.status.relay == RelayState::Connected && view.status.phase == Phase::Lobby
        })
        .await;
        desk
    }

    pub async fn wait_for(&self, wanted: impl Fn(&View) -> bool) -> View {
        let mut view = self.varsel.view();
        match timeout(WAIT, view.wait_for(|view| wanted(view))).await {
            Ok(found) => found.unwrap().clone(),
            Err(_) => panic!("it stayed at {:?}", self.varsel.view().borrow()),
        }
    }

    pub fn now(&self) -> View {
        self.varsel.view().borrow().clone()
    }

    /// Waits for a phone whose digits have to be compared. Returns its ID and the digits.
    pub async fn compares(&self) -> (u32, String) {
        let compare = |view: &View| matches!(view.pairing, Some(PairingStage::Compare { .. }));
        match self.wait_for(compare).await.pairing {
            Some(PairingStage::Compare { id, digits, .. }) => (id, digits),
            _ => unreachable!(),
        }
    }

    pub async fn invite(&self) -> Invite {
        let offer = self.varsel.start_pairing().await.unwrap();
        let fragment = offer.link.split_once('#').unwrap().1;
        Invite::from_fragment(fragment).unwrap()
    }

    /// Pairs a new phone with the QR code.
    pub async fn pair(&self, name: &str) -> Phone {
        let invite = self.invite().await;
        let phone = Phone::new(&invite, name);
        let mut guest = phone.scan(&invite).await;
        assert!(matches!(guest.next().await, PcMsg::Hello { .. }));
        self.wait_for(|view| view.phones.iter().any(|one| one.name == name))
            .await;
        phone
    }

    pub fn find_match(&self) {
        self.fake.push(PHASE, Some(json!("ReadyCheck")));
        self.fake
            .push(READY_CHECK, Some(check("InProgress", "None")));
    }

    /// The invites waiting for the player, by their ID.
    pub fn invites(&self, ids: &[&str]) {
        let invite = |id: &&str| {
            json!({
                "canAcceptInvitation": true,
                "fromSummonerId": 2,
                "fromSummonerName": "Fern",
                "gameConfig": { "queueId": 400 },
                "invitationId": id,
                "state": "Pending",
            })
        };
        let invites = ids.iter().map(invite).collect();
        self.fake.push(RECEIVED, Some(invites));
    }

    pub fn answer_on_the_pc(&self) {
        self.fake
            .push(READY_CHECK, Some(check("InProgress", "Accepted")));
    }

    /// The addresses alerts were sent to, in order.
    pub fn alerts(&self) -> Vec<String> {
        let pushes = self.door.controls("push").into_iter();
        pushes
            .map(|(_, push)| push["endpoint"].as_str().unwrap().to_owned())
            .collect()
    }
}

/// An address no alert service has, so the relay never sends anything there.
pub fn address(name: &str) -> PushAddress {
    // Any point on the curve works as a key. This one is its base point.
    let key = "04\
        6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296\
        4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
    let key = data_encoding::HEXLOWER.decode(key.as_bytes()).unwrap();
    PushAddress {
        endpoint: format!("https://alerts.invalid/{name}"),
        p256dh: B64.encode(&key),
        auth: B64.encode(&[7; 16]),
    }
}

/// A phone, with what it saves.
pub struct Phone {
    pub id: Identity,
    pub name: String,
    /// The PC says this while they pair.
    pub pc: OnceLock<DeviceId>,
    pc_public: [u8; 32],
}

/// A connection with its keys set up.
pub struct Line {
    ws: Socket,
    channel: Channel,
    /// What the PC said about itself.
    intro: Vec<u8>,
    pub digits: Option<String>,
}

/// A phone that is one message short of being compared.
pub struct Held {
    ws: Socket,
    message: Message,
}

impl Held {
    pub async fn send(&mut self) {
        self.ws.send(self.message.clone()).await.unwrap();
    }

    pub async fn is_turned_away(&mut self) -> bool {
        control(&mut self.ws)
            .await
            .is_none_or(|said| said["t"] == "refused")
    }
}

impl Phone {
    /// It learns the PC's ID while they pair.
    pub fn new(invite: &Invite, name: &str) -> Self {
        Self {
            id: Identity::generate().unwrap(),
            name: name.into(),
            pc: OnceLock::new(),
            pc_public: invite.pc_public,
        }
    }

    /// The code is only just there. No person scans it that fast, so the relay may not have heard
    /// of it yet.
    pub async fn scan(&self, invite: &Invite) -> Line {
        let start = Instant::now();
        loop {
            let handshake = qr_pair_start(&self.id, invite).unwrap();
            if let Some(line) = self.meet(&invite.slot, handshake).await {
                return line;
            }
            assert!(start.elapsed() < WAIT, "the relay never opened the slot");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub async fn type_code(&self, code: &str) -> Option<Line> {
        let keys = code_keys(code).unwrap();
        let start = code_pair_start(&self.id, &keys).unwrap();
        self.meet(&keys.slot, start).await
    }

    /// `None` if the PC or the relay didn't want this phone.
    pub async fn meet(&self, slot: &str, start: Handshake) -> Option<Line> {
        let ws = enter(slot).await?;
        let intro = PhoneIntro::new(&self.id, &self.name);
        let line = shake(ws, start, &serde_json::to_vec(&intro).unwrap()).await?;
        let from_pc: PcIntro = serde_json::from_slice(&line.intro).unwrap();
        self.pc.get_or_init(|| from_pc.pc_id().clone());
        Some(line)
    }

    /// Sends only the first message and hangs up.
    pub async fn knock(&self, slot: &str, mut start: Handshake) {
        let mut ws = enter(slot).await.unwrap();
        let message = start.write(b"").unwrap();
        ws.send(Message::binary(message)).await.unwrap();
        ws.close(None).await.unwrap();
    }

    /// Types the code, but keeps the last message back.
    pub async fn hold_back(&self, code: &str) -> Held {
        let keys = code_keys(code).unwrap();
        let mut start = code_pair_start(&self.id, &keys).unwrap();
        let mut ws = enter(&keys.slot).await.unwrap();
        let intro = serde_json::to_vec(&PhoneIntro::new(&self.id, &self.name)).unwrap();
        loop {
            let message = Message::binary(start.write(&intro).unwrap());
            if start.done() {
                return Held { ws, message };
            }
            ws.send(message).await.unwrap();
            let reply = timeout(WAIT, ws.next()).await.unwrap().unwrap().unwrap();
            start.read(&reply.into_data()).unwrap();
        }
    }

    /// Signs in at the relay. Returns what it said.
    pub async fn sign_in(&self) -> (Socket, Value) {
        let mut ws = connect(relay().await).await;
        let said = self.answer(&mut ws).await;
        (ws, said)
    }

    /// Answers the relay's next challenge.
    async fn answer(&self, ws: &mut Socket) -> Value {
        let pc = self.pc.get().expect("a paired phone").as_str();
        let challenge = control(ws).await.unwrap();
        let nonce = challenge["nonce"].as_str().expect("a challenge");
        let signed = format!("varsel-relay-v1{nonce}{}", pc);
        let sig = B64.encode(&self.id.sign(signed.as_bytes()));
        let key = B64.encode(&self.id.sign_public());
        let hello = json!({ "t": "phone", "pc": pc, "signKey": key, "sig": sig });
        say(ws, hello).await;
        control(ws).await.unwrap()
    }

    /// Connects to the PC without saying hello.
    pub async fn connect(&self) -> Line {
        let (ws, said) = self.sign_in().await;
        assert_eq!(said["t"], "ready");
        let start = session_start(&self.id, &self.pc_public).unwrap();
        shake(ws, start, b"").await.unwrap()
    }

    /// Connects and reads the first two messages. Returns the state.
    pub async fn open(&self) -> (Line, u64, RemoteState) {
        let mut line = self.connect().await;
        let (seq, state) = line.hello().await;
        (line, seq, state)
    }

    /// What the phone does once the relay has told it that the PC is gone.
    pub async fn wait_for_the_pc(&self, line: Line) -> Line {
        let mut ws = line.ws;
        let said = self.answer(&mut ws).await;
        assert_eq!(said["t"], "ready");
        let start = session_start(&self.id, &self.pc_public).unwrap();
        shake(ws, start, b"").await.unwrap()
    }
}

/// Comes to a pairing slot. `None` if it isn't open.
async fn enter(slot: &str) -> Option<Socket> {
    let mut ws = connect(relay().await).await;
    assert_eq!(control(&mut ws).await?["t"], "challenge");
    say(&mut ws, json!({ "t": "pair", "slot": slot })).await;
    (control(&mut ws).await?["t"] == "ready").then_some(ws)
}

/// `None` once the connection is closed.
async fn control(ws: &mut Socket) -> Option<Value> {
    loop {
        let message = timeout(WAIT, ws.next()).await.expect("no message");
        match message {
            Some(Ok(Message::Text(text))) => return Some(serde_json::from_str(&text).unwrap()),
            Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
            Some(Ok(_)) => {}
        }
    }
}

async fn say(ws: &mut Socket, message: Value) {
    ws.send(Message::text(message.to_string())).await.unwrap();
}

/// The phone writes first and last. `None` if the other side goes away.
async fn shake(mut ws: Socket, mut mine: Handshake, intro: &[u8]) -> Option<Line> {
    let mut from_pc = Vec::new();
    loop {
        let message = mine.write(intro).unwrap();
        ws.send(Message::binary(message)).await.unwrap();
        if mine.done() {
            let channel = mine.finish().unwrap();
            let digits = channel.four_digits();
            return Some(Line {
                ws,
                channel,
                intro: from_pc,
                digits,
            });
        }
        match timeout(WAIT, ws.next()).await.expect("no answer")? {
            Ok(Message::Binary(reply)) => from_pc = mine.read(&reply).unwrap(),
            _ => return None,
        }
    }
}

impl Line {
    pub async fn say(&mut self, message: &PhoneMsg) {
        self.say_text(&serde_json::to_string(message).unwrap())
            .await;
    }

    pub async fn say_text(&mut self, text: &str) {
        let sealed = self.channel.seal(text.as_bytes()).unwrap();
        self.ws.send(Message::binary(sealed)).await.unwrap();
    }

    pub async fn next(&mut self) -> PcMsg {
        match timeout(WAIT, self.ws.next()).await.expect("no message") {
            Some(Ok(Message::Binary(sealed))) => {
                serde_json::from_slice(&self.channel.open(&sealed).unwrap()).unwrap()
            }
            other => panic!("{other:?}"),
        }
    }

    /// What the relay says next, instead of the PC.
    pub async fn relay_says(&mut self) -> Value {
        control(&mut self.ws).await.expect("still connected")
    }

    /// Nothing comes for a while.
    pub async fn stays_quiet(&mut self) {
        if let Ok(message) = timeout(QUIET, self.ws.next()).await {
            panic!("{message:?}");
        }
    }

    pub async fn hello(&mut self) -> (u64, RemoteState) {
        let protocol = PROTOCOL_VERSION;
        self.say(&PhoneMsg::Hello { protocol }).await;
        self.snapshot().await
    }

    pub async fn snapshot(&mut self) -> (u64, RemoteState) {
        assert_eq!(
            self.next().await,
            PcMsg::Hello {
                protocol: PROTOCOL_VERSION,
                pc_name: "Desk".into()
            }
        );
        match self.next().await {
            PcMsg::Snapshot { seq, state } => (seq, *state),
            other => panic!("{other:?}"),
        }
    }

    pub async fn alerts(&mut self, address: Option<PushAddress>, match_found: bool) {
        self.alerts_for(address, match_found, false, false).await;
    }

    pub async fn alerts_for(
        &mut self,
        address: Option<PushAddress>,
        match_found: bool,
        invites: bool,
        turns: bool,
    ) {
        self.say(&PhoneMsg::Alerts {
            address,
            match_found,
            invites,
            turns,
        })
        .await;
    }

    /// Reads updates until one is wanted.
    pub async fn until(&mut self, wanted: impl Fn(&Change) -> bool) -> Change {
        loop {
            if let PcMsg::Update { change, .. } = self.next().await
                && wanted(&change)
            {
                return change;
            }
        }
    }
}
