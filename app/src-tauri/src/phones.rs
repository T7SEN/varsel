//! One connected phone: its handshake, then what the two sides say to each other.

use std::sync::Arc;
use std::time::{Duration, Instant};

use data_encoding::BASE64;
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};
use varsel_core::{CommandRunner, Live, in_parts};
use varsel_protocol::{
    Channel, Identity, PROTOCOL_VERSION, PcMsg, PhoneMsg, PushAddress, Side, session_answer,
};
use windows_registry::LOCAL_MACHINE;

use crate::activity::Activity;
use crate::log::{Event, Log};
use crate::relay_link::{Conn, RelaySender};
use crate::store::Wants;

const HANDSHAKE_TIME: Duration = Duration::from_secs(10);
/// Taps from one phone that may wait for League at the same time.
const MOST_TAPS: usize = 8;
/// A log goes to the phone in pieces that fit into one message, with room for the rest of it.
const PIECE: usize = 42 * 1024;
/// Between two of them. The relay hangs up on a side that sends more than 30 messages a second.
const BETWEEN_PIECES: Duration = Duration::from_millis(60);

/// What every session needs.
pub struct Shared {
    pub me: Arc<Identity>,
    pub pc_name: String,
    pub live: Live,
    pub runner: Arc<CommandRunner>,
    pub log: Arc<Log>,
    pub activity: Activity,
}

impl Shared {
    /// The log from this long ago until now, with what a report says about this PC.
    pub fn pack_log(&self, back: Duration) -> Vec<u8> {
        self.log.pack(back, self.about())
    }

    fn about(&self) -> Value {
        let state = self.live.state();
        let state = state.borrow();
        let build = windows_build();
        json!({
            "varsel": env!("CARGO_PKG_VERSION"),
            "system": if build >= 22_000 { "Windows 11" } else { "Windows 10" },
            "build": build,
            "processors": std::thread::available_parallelism().map_or(0, usize::from),
            "league": state.league.version,
            "phase": state.phase,
            "champSelectOnPhone": state.champ_select_on_phone,
            "early": state.early,
        })
    }
}

/// Windows 11 still calls itself 10 everywhere but here.
fn windows_build() -> u32 {
    let key = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let build = LOCAL_MACHINE
        .open(key)
        .and_then(|key| key.get_string("CurrentBuildNumber"));
    build.ok().and_then(|build| build.parse().ok()).unwrap_or(0)
}

/// What a phone wants from the rest of the app.
#[derive(Debug, PartialEq, Eq)]
pub enum FromPhone {
    /// It proved who it is.
    Here,
    Alerts {
        address: Option<PushAddress>,
        wants: Wants,
    },
    TestAlert,
    /// Its session is over.
    Left,
}

/// The way back to one phone.
#[derive(Clone)]
pub struct Line {
    pub relay: RelaySender,
    pub conn: Conn,
}

/// What a session gets from the rest of the app.
pub struct Inbox {
    /// From the phone, still sealed.
    pub frames: mpsc::Receiver<Vec<u8>>,
    /// For the phone.
    pub says: mpsc::UnboundedReceiver<PcMsg>,
}

impl Line {
    fn send(&self, channel: &mut Channel, message: &PcMsg) -> Option<()> {
        let plain = serde_json::to_vec(message).ok()?;
        self.relay.to_phone(self.conn, &channel.seal(&plain).ok()?);
        Some(())
    }
}

/// Runs until the phone does something it shouldn't. `noise_public` is the key it paired with.
pub async fn session(
    shared: Arc<Shared>,
    noise_public: [u8; 32],
    line: Line,
    mut inbox: Inbox,
    to_app: mpsc::UnboundedSender<(Conn, FromPhone)>,
) {
    let meet = meet(&shared, noise_public, &line, &mut inbox.frames);
    if let Ok(Some(channel)) = timeout(HANDSHAKE_TIME, meet).await {
        // An error means that Varsel is closing.
        let _ = to_app.send((line.conn, FromPhone::Here));
        talk(&shared, channel, &line, &mut inbox, &to_app).await;
    }
    let _ = to_app.send((line.conn, FromPhone::Left));
}

async fn meet(
    shared: &Shared,
    noise_public: [u8; 32],
    line: &Line,
    frames: &mut mpsc::Receiver<Vec<u8>>,
) -> Option<Channel> {
    let mut handshake = session_answer(&shared.me).ok()?;
    loop {
        handshake.read(&frames.recv().await?).ok()?;
        if handshake.done() {
            break;
        }
        line.relay.to_phone(line.conn, &handshake.write(b"").ok()?);
    }
    let channel = handshake.finish().ok()?;
    // The relay checked the phone's other key. Both have to belong to the same phone.
    (channel.peer() == noise_public).then_some(channel)
}

async fn talk(
    shared: &Arc<Shared>,
    mut channel: Channel,
    line: &Line,
    inbox: &mut Inbox,
    to_app: &mpsc::UnboundedSender<(Conn, FromPhone)>,
) -> Option<()> {
    let mut updates: Option<broadcast::Receiver<PcMsg>> = None;
    let mut taps = JoinSet::new();
    let mut logs: JoinSet<()> = JoinSet::new();
    let (piece, mut pieces) = mpsc::channel(1);
    loop {
        let greeted = updates.is_some();
        let update = async {
            match &mut updates {
                Some(updates) => updates.recv().await,
                None => std::future::pending().await,
            }
        };
        let message = tokio::select! {
            frame = inbox.frames.recv() => {
                let plain = channel.open(&frame?).ok()?;
                // A newer phone may say something this Varsel doesn't know.
                let Ok(message) = serde_json::from_slice(&plain) else { continue };
                message
            }
            update = update => {
                match update {
                    Ok(update) => line.send(&mut channel, &update)?,
                    Err(RecvError::Lagged(_)) => {
                        updates = Some(join(shared, &mut channel, line)?);
                    }
                    Err(RecvError::Closed) => return None,
                }
                continue;
            }
            Some(message) = inbox.says.recv(), if greeted => {
                line.send(&mut channel, &message)?;
                continue;
            }
            Some(Ok(result)) = taps.join_next() => {
                line.send(&mut channel, &result)?;
                continue;
            }
            Some(piece) = pieces.recv() => {
                line.send(&mut channel, &piece)?;
                continue;
            }
        };
        if let PhoneMsg::Hello { protocol } = message {
            if let Some(side) = outdated(protocol, PROTOCOL_VERSION) {
                updates = None;
                line.send(&mut channel, &PcMsg::UpdateNeeded { side })?;
                continue;
            }
            let hello = PcMsg::Hello {
                protocol: PROTOCOL_VERSION,
                pc_name: shared.pc_name.clone(),
            };
            line.send(&mut channel, &hello)?;
            updates = Some(join(shared, &mut channel, line)?);
            continue;
        }
        if updates.is_none() {
            // Until then, nobody knows which version the phone speaks.
            continue;
        }
        match message {
            PhoneMsg::Hello { .. } => {}
            PhoneMsg::SnapshotRequest => updates = Some(join(shared, &mut channel, line)?),
            PhoneMsg::Command(command) if taps.len() < MOST_TAPS => {
                let (runner, log) = (shared.runner.clone(), shared.log.clone());
                shared.activity.tapped(command.ask.action());
                taps.spawn(async move {
                    let (id, action) = (command.id.clone(), command.ask.action());
                    let (ask, moment) = (&command.ask, &command.moment);
                    log.add(&Event::Tap { ask, moment });
                    let start = Instant::now();
                    let outcome = runner.run(command).await;
                    let took = start.elapsed();
                    log.add(&Event::Answer {
                        action,
                        outcome,
                        took,
                    });
                    PcMsg::Result { id, outcome }
                });
            }
            // The phone shows that this one isn't confirmed.
            PhoneMsg::Command(_) => {}
            PhoneMsg::Check { n } => line.send(&mut channel, &PcMsg::CheckReply { n })?,
            PhoneMsg::Alerts {
                address,
                match_found,
                invites,
                turns,
            } => {
                let wants = Wants {
                    match_found,
                    invites,
                    turns,
                };
                let alerts = FromPhone::Alerts { address, wants };
                to_app.send((line.conn, alerts)).ok()?;
            }
            PhoneMsg::PickEarly { on } => shared.live.pick_early(on),
            PhoneMsg::LookAt { champion, lane } => {
                shared
                    .live
                    .look_at(champion.map(|champion| (champion, lane)));
            }
            PhoneMsg::Log { back_ms } => {
                // A new question takes the place of the one before.
                logs.abort_all();
                let back = Duration::from_millis(back_ms);
                logs.spawn(send_log(shared.clone(), back, piece.clone()));
            }
            PhoneMsg::Notes { notes } => shared.log.add_notes(&notes),
            PhoneMsg::TestAlert => to_app.send((line.conn, FromPhone::TestAlert)).ok()?,
        }
    }
}

async fn send_log(shared: Arc<Shared>, back: Duration, to: mpsc::Sender<PcMsg>) {
    let pack = move || shared.pack_log(back);
    let Ok(packed) = tokio::task::spawn_blocking(pack).await else {
        return;
    };
    let pieces = packed.chunks(PIECE).len() as u32;
    for (piece, bytes) in (0..).zip(packed.chunks(PIECE)) {
        let bytes = BASE64.encode(bytes);
        let message = PcMsg::Log {
            piece,
            pieces,
            bytes,
        };
        if to.send(message).await.is_err() {
            return;
        }
        sleep(BETWEEN_PIECES).await;
    }
}

/// Sends a snapshot. Every update after it comes from the receiver.
fn join(shared: &Shared, channel: &mut Channel, line: &Line) -> Option<broadcast::Receiver<PcMsg>> {
    let (snapshot, updates) = shared.live.join();
    for part in in_parts(snapshot) {
        line.send(channel, &part)?;
    }
    Some(updates)
}

/// Varsel on the PC works with its own phone version and the one before.
fn outdated(phone: u16, pc: u16) -> Option<Side> {
    if phone > pc {
        Some(Side::Pc)
    } else if phone < pc.saturating_sub(1) {
        Some(Side::Phone)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::outdated;
    use varsel_protocol::Side;

    #[test]
    fn this_version_and_the_one_before_are_served() {
        assert_eq!(outdated(5, 5), None);
        assert_eq!(outdated(4, 5), None);
        assert_eq!(outdated(0, 1), None);
    }

    #[test]
    fn a_phone_two_versions_old_has_to_update() {
        assert_eq!(outdated(3, 5), Some(Side::Phone));
        assert_eq!(outdated(0, 5), Some(Side::Phone));
    }

    #[test]
    fn a_newer_phone_needs_a_newer_pc() {
        assert_eq!(outdated(6, 5), Some(Side::Pc));
    }
}
