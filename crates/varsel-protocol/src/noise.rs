use std::fmt;

use sha2::{Digest, Sha256};
use snow::{Builder, HandshakeState, TransportState};

use crate::{CodeKeys, Error, Identity, Invite, Result, random};

const SESSION: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
const QR_PAIR: &str = "Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s";
const CODE_PAIR: &str = "Noise_XXpsk0_25519_ChaChaPoly_BLAKE2s";

/// Noise allows no longer message than this, seal included.
const MAX_SEALED: usize = 65_535;
const SEAL: usize = 16;
/// The most that fits in one message. It leaves room for the relay's own part of its 64 KiB.
pub const MAX_MESSAGE: usize = 60 * 1024;

/// How many messages each kind of handshake takes. The phone always sends the last one, which
/// proves to the PC that it has the right keys.
const TURNS: u8 = 3;
const CODE_TURNS: u8 = 5;

/// The phone opens a session with a PC it already knows.
pub fn session_start(me: &Identity, pc: &[u8; 32]) -> Result<Handshake> {
    let state = build(SESSION, |b| {
        b.local_private_key(me.noise_private())?
            .remote_public_key(pc)?
            .build_initiator()
    });
    Ok(Handshake::new(state?, Side::Phone, None))
}

/// The PC answers a session. Anyone can open one, so check `Channel::peer` against the paired
/// phones before using it.
pub fn session_answer(me: &Identity) -> Result<Handshake> {
    let state = build(SESSION, |b| {
        b.local_private_key(me.noise_private())?.build_responder()
    });
    Ok(Handshake::new(state?, Side::Pc, None))
}

pub fn qr_pair_start(me: &Identity, invite: &Invite) -> Result<Handshake> {
    let state = build(QR_PAIR, |b| {
        b.local_private_key(me.noise_private())?
            .remote_public_key(&invite.pc_public)?
            .psk(2, &invite.key)?
            .build_initiator()
    });
    Ok(Handshake::new(state?, Side::Phone, None))
}

/// The caller makes sure that an invite is used once, and for no longer than two minutes.
pub fn qr_pair_answer(me: &Identity, invite: &Invite) -> Result<Handshake> {
    let state = build(QR_PAIR, |b| {
        b.local_private_key(me.noise_private())?
            .psk(2, &invite.key)?
            .build_responder()
    });
    Ok(Handshake::new(state?, Side::Pc, None))
}

pub fn code_pair_start(me: &Identity, keys: &CodeKeys) -> Result<Handshake> {
    let state = build(CODE_PAIR, |b| {
        b.local_private_key(me.noise_private())?
            .psk(0, &keys.key)?
            .build_initiator()
    });
    let digits = Digits::new()?;
    Ok(Handshake::new(state?, Side::Phone, Some(digits)))
}

/// Each handshake allows one guess. The caller counts them, and drops the code after five wrong
/// ones, after two minutes or once it was used. It also waits for the player to compare
/// `Channel::four_digits` and click Approve before it saves the phone.
pub fn code_pair_answer(me: &Identity, keys: &CodeKeys) -> Result<Handshake> {
    let state = build(CODE_PAIR, |b| {
        b.local_private_key(me.noise_private())?
            .psk(0, &keys.key)?
            .build_responder()
    });
    let digits = Digits::new()?;
    Ok(Handshake::new(state?, Side::Pc, Some(digits)))
}

fn build<'a>(
    pattern: &str,
    finish: impl FnOnce(Builder<'a>) -> Result<HandshakeState, snow::Error>,
) -> Result<HandshakeState> {
    let params = pattern.parse().map_err(|_| Error::Handshake)?;
    finish(Builder::new(params)).map_err(|_| Error::Handshake)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Phone,
    Pc,
}

/// The first messages of a connection, which set up its keys. The two sides take turns, and the
/// phone writes first and last.
///
/// Don't act on a payload before `done`. Until then, it may be a copy of an old message, or come
/// from someone who doesn't have the right keys. A message that can't be read ends the handshake.
pub struct Handshake {
    stage: Stage,
    side: Side,
    /// How many messages were written and read so far.
    turn: u8,
    digits: Option<Digits>,
}

enum Stage {
    Noise(Box<HandshakeState>),
    Sealed(Channel),
    Failed,
}

impl Handshake {
    fn new(state: HandshakeState, side: Side, digits: Option<Digits>) -> Self {
        Self {
            stage: Stage::Noise(Box::new(state)),
            side,
            turn: 0,
            digits,
        }
    }

    pub fn write(&mut self, payload: &[u8]) -> Result<Vec<u8>> {
        if self.done() || !self.my_turn() {
            return Err(Error::NotReady);
        }
        let mut full = match &mut self.digits {
            Some(digits) => digits.part(self.turn),
            None => Vec::new(),
        };
        full.extend_from_slice(payload);
        let message = match &mut self.stage {
            Stage::Noise(state) => {
                let mut message = vec![0; MAX_SEALED];
                let length = state.write_message(&full, &mut message);
                message.truncate(length.map_err(|_| Error::Handshake)?);
                message
            }
            Stage::Sealed(channel) => channel.seal(&full)?,
            Stage::Failed => return Err(Error::Handshake),
        };
        self.advance()?;
        Ok(message)
    }

    /// Returns the other side's payload.
    pub fn read(&mut self, message: &[u8]) -> Result<Vec<u8>> {
        if self.done() || self.my_turn() {
            return Err(Error::NotReady);
        }
        let read = self.try_read(message);
        if read.is_err() {
            self.stage = Stage::Failed;
        }
        read
    }

    fn try_read(&mut self, message: &[u8]) -> Result<Vec<u8>> {
        let mut payload = match &mut self.stage {
            Stage::Noise(state) => {
                if message.len() > MAX_SEALED {
                    return Err(Error::Handshake);
                }
                let mut payload = vec![0; message.len()];
                let length = state.read_message(message, &mut payload);
                payload.truncate(length.map_err(|_| Error::Handshake)?);
                payload
            }
            Stage::Sealed(channel) => channel.open(message).map_err(|_| Error::Handshake)?,
            Stage::Failed => return Err(Error::Handshake),
        };
        if let Some(digits) = &mut self.digits {
            digits.take_part(self.turn, &mut payload)?;
        }
        self.advance()?;
        Ok(payload)
    }

    pub fn done(&self) -> bool {
        let turns = if self.digits.is_some() {
            CODE_TURNS
        } else {
            TURNS
        };
        self.turn == turns
    }

    pub fn finish(self) -> Result<Channel> {
        if !self.done() {
            return Err(Error::NotReady);
        }
        let Stage::Sealed(mut channel) = self.stage else {
            return Err(Error::Handshake);
        };
        channel.digits = self.digits.map(|digits| digits.show(self.side));
        Ok(channel)
    }

    fn my_turn(&self) -> bool {
        self.turn.is_multiple_of(2) == (self.side == Side::Phone)
    }

    /// Moves on to the next message, which is sealed once the Noise part is over.
    fn advance(&mut self) -> Result<()> {
        self.turn += 1;
        if !matches!(&self.stage, Stage::Noise(state) if state.is_handshake_finished()) {
            return Ok(());
        }
        let Stage::Noise(state) = std::mem::replace(&mut self.stage, Stage::Failed) else {
            return Err(Error::Handshake);
        };
        let peer = state.get_remote_static();
        let peer = peer.and_then(|key| key.try_into().ok());
        if let Some(digits) = &mut self.digits {
            digits.connection = state.get_handshake_hash().to_vec();
        }
        self.stage = Stage::Sealed(Channel {
            peer: peer.ok_or(Error::Handshake)?,
            digits: None,
            state: state.into_transport_mode().map_err(|_| Error::Handshake)?,
        });
        Ok(())
    }
}

impl fmt::Debug for Handshake {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Handshake(done: {})", self.done())
    }
}

/// Works out the digits both screens show, in the last three messages of a code pairing.
///
/// Digits made from the connection alone aren't safe: someone in the middle who knows the code
/// has two connections, and could try messages until both show the same digits. So each side also
/// adds a random number. The phone promises its number first (as a hash), then the PC tells its
/// number, and only then does the phone reveal the first one. Nobody can pick a number after
/// seeing what it has to match.
struct Digits {
    mine: [u8; 32],
    theirs: [u8; 32],
    promise: [u8; 32],
    connection: Vec<u8>,
}

const PROMISE: u8 = 2;
const PC_NUMBER: u8 = 3;
const PHONE_NUMBER: u8 = 4;

impl Digits {
    fn new() -> Result<Self> {
        Ok(Self {
            mine: random()?,
            theirs: [0; 32],
            promise: [0; 32],
            connection: Vec::new(),
        })
    }

    /// What this side adds in front of its message.
    fn part(&self, turn: u8) -> Vec<u8> {
        match turn {
            PROMISE => promise(&self.mine).into(),
            PC_NUMBER | PHONE_NUMBER => self.mine.into(),
            _ => Vec::new(),
        }
    }

    /// Takes the other side's part off the front of its message.
    fn take_part(&mut self, turn: u8, payload: &mut Vec<u8>) -> Result<()> {
        if turn < PROMISE {
            return Ok(());
        }
        let part = *payload.first_chunk().ok_or(Error::Handshake)?;
        payload.drain(..part.len());
        match turn {
            PROMISE => self.promise = part,
            PHONE_NUMBER if promise(&part) != self.promise => return Err(Error::Handshake),
            _ => self.theirs = part,
        }
        Ok(())
    }

    fn show(&self, side: Side) -> String {
        let (phone, pc) = match side {
            Side::Phone => (self.mine, self.theirs),
            Side::Pc => (self.theirs, self.mine),
        };
        let hash = Sha256::new()
            .chain_update(b"varsel-digits-v1")
            .chain_update(&self.connection)
            .chain_update(phone)
            .chain_update(pc)
            .finalize();
        let number = u32::from_be_bytes([hash[0], hash[1], hash[2], hash[3]]);
        format!("{:04}", number % 10_000)
    }
}

fn promise(number: &[u8; 32]) -> [u8; 32] {
    let hash = Sha256::new().chain_update(b"varsel-promise-v1");
    hash.chain_update(number).finalize().into()
}

/// A finished secure connection. Messages have to be opened in the order they were sealed, each
/// one once.
pub struct Channel {
    state: TransportState,
    peer: [u8; 32],
    digits: Option<String>,
}

impl Channel {
    pub fn seal(&mut self, message: &[u8]) -> Result<Vec<u8>> {
        if message.len() > MAX_MESSAGE {
            return Err(Error::Seal);
        }
        let mut sealed = vec![0; message.len() + SEAL];
        let length = self.state.write_message(message, &mut sealed);
        sealed.truncate(length.map_err(|_| Error::Seal)?);
        Ok(sealed)
    }

    pub fn open(&mut self, sealed: &[u8]) -> Result<Vec<u8>> {
        if sealed.len() > MAX_SEALED {
            return Err(Error::Open);
        }
        let mut message = vec![0; sealed.len()];
        let length = self.state.read_message(sealed, &mut message);
        message.truncate(length.map_err(|_| Error::Open)?);
        Ok(message)
    }

    /// The other side's public encryption key.
    pub fn peer(&self) -> [u8; 32] {
        self.peer
    }

    /// The digits both screens show after pairing with a typed code. Other connections have none.
    pub fn four_digits(&self) -> Option<String> {
        self.digits.clone()
    }
}

impl fmt::Debug for Channel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Channel(..)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A code pairing up to the point where the phone has to reveal its number.
    fn before_the_reveal() -> (Handshake, Handshake) {
        let keys = CodeKeys {
            slot: "slot".into(),
            key: [7; 32],
        };
        let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
        let mut start = code_pair_start(&phone, &keys).unwrap();
        let mut answer = code_pair_answer(&pc, &keys).unwrap();
        answer.read(&start.write(b"").unwrap()).unwrap();
        start.read(&answer.write(b"").unwrap()).unwrap();
        answer.read(&start.write(b"").unwrap()).unwrap();
        start.read(&answer.write(b"").unwrap()).unwrap();
        (start, answer)
    }

    #[test]
    fn a_number_that_breaks_the_promise_is_refused() {
        let (mut start, mut answer) = before_the_reveal();
        start.digits.as_mut().unwrap().mine[0] ^= 1;
        assert!(answer.read(&start.write(b"").unwrap()).is_err());
        assert!(answer.finish().is_err());
    }

    #[test]
    fn the_digits_depend_on_the_connection_and_both_numbers() {
        let (start, _) = before_the_reveal();
        let digits = start.digits.unwrap();
        let shown = digits.show(Side::Phone);
        // Any single change keeps the same digits once in 10,000 times, so look at ten.
        let differs = |change: fn(&mut Digits, u8)| {
            (1..=10).any(|by| {
                let mut other = Digits {
                    connection: digits.connection.clone(),
                    ..digits
                };
                change(&mut other, by);
                other.show(Side::Phone) != shown
            })
        };
        assert!(differs(|d, by| d.connection[0] ^= by));
        assert!(differs(|d, by| d.mine[0] ^= by));
        assert!(differs(|d, by| d.theirs[0] ^= by));
    }
}
