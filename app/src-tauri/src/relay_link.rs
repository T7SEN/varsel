//! The PC's connection to the relay. It comes back by itself after every loss.

use std::sync::Arc;
use std::time::Duration;

use data_encoding::BASE64URL_NOPAD;
use futures_util::{SinkExt, StreamExt};
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use rustls_platform_verifier::ConfigVerifierExt;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpStream, lookup_host};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, MissedTickBehavior, interval, sleep, sleep_until, timeout};
use tokio_rustls::TlsConnector;
use tokio_tungstenite::client_async_with_config;
use tokio_tungstenite::tungstenite::http::{StatusCode, Uri};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use varsel_protocol::Identity;

use crate::pairing::Way;

const PURPOSE: &str = "varsel-relay-v1";
/// For one address of the server, and then for everything up to `ready`.
const CONNECT_TIME: Duration = Duration::from_secs(4);
const SIGN_IN_TIME: Duration = Duration::from_secs(10);
/// The relay answers these without waking up, so they cost nothing.
const PING_EVERY: Duration = Duration::from_secs(5);
/// How long the relay may be silent. Two pings fit in, and a PC that slept is far over it.
const SILENCE: Duration = Duration::from_secs(12);
/// While a match is waiting, how often to ask the relay, and how long it may take to answer.
const HURRY: Duration = Duration::from_secs(2);
/// The longest wait for the next try while a match is waiting.
const HURRIED_RETRY: Duration = Duration::from_secs(1);
const SEND_TIME: Duration = Duration::from_secs(10);

const RETRIES: [Duration; 4] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(5),
];
/// After this long, a lost connection counts as a new problem.
const STEADY: Duration = Duration::from_secs(30);
const WAIT_FULL: Duration = Duration::from_secs(15 * 60);
const WAIT_RATE: Duration = Duration::from_secs(60);
/// The same while a match is waiting.
const HURRIED_WAIT_RATE: Duration = Duration::from_secs(10);
/// Close code: the same keys connected from somewhere else.
const REPLACED: u16 = 4001;

/// The largest message plus the connection ID, with room to spare.
const LARGEST: usize = 128 * 1024;
const CONN: usize = 16;

/// The relay's name for one phone's connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Conn([u8; CONN]);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum RelayState {
    Connecting,
    Connected,
    /// The relay takes no new connections for now.
    Full,
}

#[derive(Debug)]
pub enum RelayEvent {
    /// Signed in. What was sent before is gone, and so are all phones.
    Ready(RelaySender),
    /// A phone connected. The relay checked its key if it's paired, and gives its slot if not.
    Opened {
        conn: Conn,
        phone: Option<[u8; 32]>,
        slot: Option<String>,
    },
    Closed(Conn),
    Message(Conn, Vec<u8>),
    AlertResult {
        endpoint: String,
        status: u16,
        /// The number the alert was sent with.
        id: Option<u32>,
    },
    Lost(RelayState),
}

/// Sends through one connection. Once that is lost, everything given to it is thrown away.
#[derive(Clone, Debug)]
pub struct RelaySender(mpsc::UnboundedSender<Message>);

#[derive(Serialize)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum ToRelay<'a> {
    Pc {
        sign_key: String,
        sig: String,
    },
    OpenSlot {
        slot: &'a str,
        kind: &'static str,
    },
    CloseSlot {
        slot: &'a str,
    },
    AllowPhone {
        sign_key: String,
    },
    RemovePhone {
        sign_key: String,
    },
    Phones {
        sign_keys: Vec<String>,
    },
    Push {
        endpoint: &'a str,
        body: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        seconds: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
enum FromRelay {
    Challenge {
        nonce: String,
    },
    Ready,
    PeerOpen {
        conn: String,
        phone: Option<String>,
        slot: Option<String>,
    },
    PeerClosed {
        conn: String,
    },
    PushResult {
        endpoint: String,
        status: u16,
        id: Option<u32>,
    },
    Refused {
        why: String,
    },
}

impl RelaySender {
    pub fn to_phone(&self, conn: Conn, message: &[u8]) {
        self.give(Message::binary([&conn.0, message].concat()));
    }

    pub fn open_slot(&self, slot: &str, way: Way) {
        let kind = match way {
            Way::Qr => "qr",
            Way::Code => "code",
        };
        self.say(&ToRelay::OpenSlot { slot, kind });
    }

    pub fn close_slot(&self, slot: &str) {
        self.say(&ToRelay::CloseSlot { slot });
    }

    /// This also closes every slot, so the last message to a phone that paired goes first.
    pub fn allow(&self, key: &[u8; 32]) {
        let sign_key = BASE64URL_NOPAD.encode(key);
        self.say(&ToRelay::AllowPhone { sign_key });
    }

    pub fn remove(&self, key: &[u8; 32]) {
        let sign_key = BASE64URL_NOPAD.encode(key);
        self.say(&ToRelay::RemovePhone { sign_key });
    }

    /// The relay lets in these phones and no others.
    pub fn phones<'a>(&self, keys: impl Iterator<Item = &'a [u8; 32]>) {
        let sign_keys = keys.map(|key| BASE64URL_NOPAD.encode(key)).collect();
        self.say(&ToRelay::Phones { sign_keys });
    }

    /// With `lasts`, it won't arrive any later than that. The relay has a limit of its own. Its
    /// result comes back with the `id`.
    pub fn alert(&self, endpoint: &str, body: &[u8], lasts: Option<Duration>, id: Option<u32>) {
        let body = BASE64URL_NOPAD.encode(body);
        self.say(&ToRelay::Push {
            endpoint,
            body,
            seconds: lasts.map(|time| time.as_secs().max(1)),
            id,
        });
    }

    fn say(&self, message: &ToRelay<'_>) {
        if let Some(message) = text(message) {
            self.give(message);
        }
    }

    fn give(&self, message: Message) {
        // An error means that the connection is gone. Phones start over on the next one.
        let _ = self.0.send(message);
    }
}

fn text(message: &ToRelay<'_>) -> Option<Message> {
    serde_json::to_string(message).ok().map(Message::text)
}

/// Tells the link that there's no time to lose.
pub struct Hurry(watch::Sender<Instant>);

impl Hurry {
    /// Checks right now whether the connection still works, and again and again until then. If
    /// it's already lost, this ends the wait for the next try and keeps the others short.
    pub fn until(&self, then: Instant) {
        self.0.send_replace(then);
    }
}

/// Stays connected until the receiver is dropped. Needs a Tokio runtime.
pub fn start(site: &str, me: Arc<Identity>) -> (mpsc::Receiver<RelayEvent>, Hurry) {
    let (hurry, mut hurried) = watch::channel(Instant::now());
    let (events, receiver) = mpsc::channel(256);
    let url = format!("{}/ws", site.trim_end_matches('/'));
    tokio::spawn(async move {
        tokio::select! {
            () = keep_connected(&url, &me, &events, &mut hurried) => {}
            () = events.closed() => {}
        }
    });
    (receiver, Hurry(hurry))
}

/// Why there's no connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ended {
    Lost,
    Full,
    Rate,
    /// These keys are in use elsewhere, or the relay didn't take them.
    Unwanted,
}

async fn keep_connected(
    url: &str,
    me: &Identity,
    events: &mpsc::Sender<RelayEvent>,
    hurry: &mut watch::Receiver<Instant>,
) {
    let mut tries = 0;
    loop {
        let start = Instant::now();
        let ended = connect(url, me, events, hurry).await;
        if start.elapsed() >= STEADY {
            tries = 0;
        }
        let state = match ended {
            Ended::Full => RelayState::Full,
            _ => RelayState::Connecting,
        };
        if events.send(RelayEvent::Lost(state)).await.is_err() {
            return;
        }
        let hurried = Instant::now() < *hurry.borrow_and_update();
        tokio::select! {
            () = sleep(retry_after(ended, tries, hurried, random())) => {}
            // A relay that said no is still left alone.
            Ok(()) = hurry.changed(), if ended == Ended::Lost => {}
        }
        tries += 1;
    }
}

/// `random` goes from 0 to 1. It keeps all PCs from coming back at the same moment after the
/// relay was down.
fn retry_after(ended: Ended, tries: usize, hurried: bool, random: f64) -> Duration {
    let wait = match ended {
        Ended::Lost if hurried => RETRIES[tries.min(RETRIES.len() - 1)].min(HURRIED_RETRY),
        Ended::Lost => RETRIES[tries.min(RETRIES.len() - 1)],
        Ended::Full | Ended::Unwanted => WAIT_FULL,
        Ended::Rate if hurried => HURRIED_WAIT_RATE,
        Ended::Rate => WAIT_RATE,
    };
    wait.mul_f64(1.0 + 0.2 * random)
}

fn random() -> f64 {
    getrandom::u32().map_or(0.5, |number| f64::from(number) / f64::from(u32::MAX))
}

async fn connect(
    url: &str,
    me: &Identity,
    events: &mpsc::Sender<RelayEvent>,
    hurry: &mut watch::Receiver<Instant>,
) -> Ended {
    let Ok(uri) = url.parse::<Uri>() else {
        return Ended::Unwanted;
    };
    let secure = uri.scheme_str() == Some("https");
    let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
    let Some((host, stream)) = open(&uri, port).await else {
        return Ended::Lost;
    };
    let url = url.replacen("http", "ws", 1);
    if !secure {
        return talk(&url, stream, me, events, hurry).await;
    }
    // An error means that the app already chose one.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let (Ok(config), Ok(name)) = (
        ClientConfig::with_platform_verifier(),
        ServerName::try_from(host),
    ) else {
        return Ended::Lost;
    };
    let secured = TlsConnector::from(Arc::new(config)).connect(name, stream);
    match timeout(SIGN_IN_TIME, secured).await {
        Ok(Ok(stream)) => talk(&url, stream, me, events, hurry).await,
        _ => Ended::Lost,
    }
}

/// Tries each address of the server for a moment, because one kind may not work here.
async fn open(uri: &Uri, port: u16) -> Option<(String, TcpStream)> {
    let host = uri.host()?;
    let addresses = timeout(SIGN_IN_TIME, lookup_host((host, port))).await;
    for address in addresses.ok()?.ok()? {
        if let Ok(Ok(stream)) = timeout(CONNECT_TIME, TcpStream::connect(address)).await {
            // Without this, Windows holds small messages back for a moment.
            stream.set_nodelay(true).ok()?;
            return Some((host.to_owned(), stream));
        }
    }
    None
}

async fn talk<S: AsyncRead + AsyncWrite + Unpin>(
    url: &str,
    stream: S,
    me: &Identity,
    events: &mpsc::Sender<RelayEvent>,
    hurry: &mut watch::Receiver<Instant>,
) -> Ended {
    let config = WebSocketConfig::default()
        .max_message_size(Some(LARGEST))
        .max_frame_size(Some(LARGEST));
    let opened = client_async_with_config(url, stream, Some(config));
    let mut ws = match timeout(SIGN_IN_TIME, opened).await {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(WsError::Http(reply))) => {
            // The relay says no in a message. This is from something in front of it, such as
            // Cloudflare having a problem for a moment.
            return match reply.status() {
                StatusCode::TOO_MANY_REQUESTS => Ended::Rate,
                _ => Ended::Lost,
            };
        }
        _ => return Ended::Lost,
    };
    let (sender, mut waiting) = mpsc::unbounded_channel();
    let sender = RelaySender(sender);
    let start = Instant::now();
    let mut heard = start;
    let mut ready = false;
    let mut answer_by = None;
    let mut pings = interval(PING_EVERY);
    pings.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut asks = interval(HURRY);
    asks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        let message = tokio::select! {
            message = ws.next() => {
                heard = Instant::now();
                answer_by = None;
                match message {
                    Some(Ok(message)) => message,
                    _ => return Ended::Lost,
                }
            }
            Some(message) = waiting.recv() => {
                match timeout(SEND_TIME, ws.send(message)).await {
                    Ok(Ok(())) => continue,
                    _ => return Ended::Lost,
                }
            }
            Ok(()) = hurry.changed(), if ready => {
                asks.reset_immediately();
                continue;
            }
            _ = asks.tick(), if ready && answer_by.is_none() && Instant::now() < *hurry.borrow() => {
                sender.give(Message::text("ping"));
                answer_by = Some(Instant::now() + HURRY);
                continue;
            }
            () = sleep_until(answer_by.unwrap_or(start)), if answer_by.is_some() => {
                return Ended::Lost;
            }
            _ = pings.tick() => {
                if heard.elapsed() > SILENCE || (!ready && start.elapsed() > SIGN_IN_TIME) {
                    return Ended::Lost;
                }
                sender.give(Message::text("ping"));
                continue;
            }
        };
        let event = match message {
            Message::Text(text) => match serde_json::from_str(&text) {
                Ok(FromRelay::Challenge { nonce }) => {
                    sender.say(&proof(me, &nonce));
                    continue;
                }
                Ok(FromRelay::Refused { why }) => {
                    return match why.as_str() {
                        "full" => Ended::Full,
                        "rate" => Ended::Rate,
                        _ => Ended::Unwanted,
                    };
                }
                Ok(FromRelay::Ready) => {
                    ready = true;
                    RelayEvent::Ready(sender.clone())
                }
                Ok(message) => match translate(message) {
                    Some(event) => event,
                    None => continue,
                },
                // The answer to a ping, or something from a newer relay.
                Err(_) => continue,
            },
            Message::Binary(bytes) => match bytes.split_first_chunk::<CONN>() {
                Some((conn, message)) => RelayEvent::Message(Conn(*conn), message.to_vec()),
                None => continue,
            },
            Message::Close(Some(close)) if u16::from(close.code) == REPLACED => {
                return Ended::Unwanted;
            }
            _ => continue,
        };
        if events.send(event).await.is_err() {
            return Ended::Lost;
        }
    }
}

fn proof<'a>(me: &Identity, nonce: &str) -> ToRelay<'a> {
    let signed = format!("{PURPOSE}{nonce}{}", me.device_id().as_str());
    ToRelay::Pc {
        sign_key: BASE64URL_NOPAD.encode(&me.sign_public()),
        sig: BASE64URL_NOPAD.encode(&me.sign(signed.as_bytes())),
    }
}

/// `None` if it can't be read. That would be the relay's mistake.
fn translate(message: FromRelay) -> Option<RelayEvent> {
    match message {
        FromRelay::PeerOpen { conn, phone, slot } => Some(RelayEvent::Opened {
            conn: Conn(bytes(&conn)?),
            phone: match phone {
                Some(key) => Some(bytes(&key)?),
                None => None,
            },
            slot,
        }),
        FromRelay::PeerClosed { conn } => Some(RelayEvent::Closed(Conn(bytes(&conn)?))),
        FromRelay::PushResult {
            endpoint,
            status,
            id,
        } => Some(RelayEvent::AlertResult {
            endpoint,
            status,
            id,
        }),
        FromRelay::Challenge { .. } | FromRelay::Ready | FromRelay::Refused { .. } => None,
    }
}

fn bytes<const N: usize>(text: &str) -> Option<[u8; N]> {
    let bytes = BASE64URL_NOPAD.decode(text.as_bytes()).ok()?;
    bytes.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::{Ended, connect, retry_after};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::{mpsc, watch};
    use tokio::time::Instant;
    use varsel_protocol::Identity;

    /// Only the relay itself can say that it's full, and that comes in a message.
    #[tokio::test]
    async fn a_server_problem_is_not_a_no_from_the_relay() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/ws", server.local_addr().unwrap());
        let answer = async {
            let (mut stream, _) = server.accept().await.unwrap();
            let _ = stream.read(&mut [0; 4096]).await.unwrap();
            let no = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";
            stream.write_all(no.as_bytes()).await.unwrap();
        };
        let (events, _heard) = mpsc::channel(8);
        let (_hurry, mut hurried) = watch::channel(Instant::now());
        let me = Identity::generate().unwrap();
        let (ended, ()) = tokio::join!(connect(&url, &me, &events, &mut hurried), answer);
        assert_eq!(ended, Ended::Lost);
    }

    #[test]
    fn retries_slow_down_to_every_five_seconds() {
        let waits = [0, 1, 2, 3, 4, 100].map(|tries| retry_after(Ended::Lost, tries, false, 0.0));
        assert_eq!(
            waits.map(|wait| wait.as_millis()),
            [500, 1000, 2000, 5000, 5000, 5000]
        );
    }

    #[test]
    fn too_many_connections_mean_a_shorter_wait_while_a_match_is_waiting() {
        let wait = |hurried| retry_after(Ended::Rate, 0, hurried, 0.0).as_secs();
        assert_eq!((wait(false), wait(true)), (60, 10));
    }

    #[test]
    fn a_waiting_match_keeps_the_tries_a_second_apart() {
        let waits = [0, 1, 2, 3, 100].map(|tries| retry_after(Ended::Lost, tries, true, 0.0));
        assert_eq!(
            waits.map(|wait| wait.as_millis()),
            [500, 1000, 1000, 1000, 1000]
        );
    }

    #[test]
    fn a_random_part_adds_up_to_a_fifth() {
        assert_eq!(
            retry_after(Ended::Lost, 3, false, 1.0),
            Duration::from_millis(6000)
        );
        assert_eq!(
            retry_after(Ended::Lost, 3, false, 0.5),
            Duration::from_millis(5500)
        );
    }

    #[test]
    fn a_relay_that_is_full_is_left_alone() {
        let minutes = |ended| retry_after(ended, 0, true, 0.0).as_secs() / 60;
        assert_eq!(minutes(Ended::Full), 15);
        assert_eq!(minutes(Ended::Unwanted), 15);
    }
}
