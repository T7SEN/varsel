//! One offer to pair a phone: a QR code and a code to type, good for one phone and two minutes.
//!
//! Both sides introduce themselves inside the handshake. The phone's introduction only counts in
//! its last message, because that's the one that proves who sent it.

use std::time::{Duration, Instant};

use varsel_protocol::{
    Channel, CodeKeys, Handshake, Identity, Invite, PcIntro, PhoneIntro, code_keys,
    code_pair_answer, new_code, qr_pair_answer,
};

use crate::picture;

pub const PAIRING_TIME: Duration = Duration::from_secs(120);
/// How long a player has at least to compare the digits and click Approve.
const COMPARE_TIME: Duration = Duration::from_secs(60);
const MOST_FAILURES: u32 = 5;

#[derive(Debug, thiserror::Error)]
pub enum PairingError {
    #[error("the phone doesn't have the right keys")]
    Handshake(#[from] varsel_protocol::Error),
    #[error("the phone didn't introduce itself")]
    Introduction(#[from] serde_json::Error),
}

/// How the phone got the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Qr,
    Code,
}

pub struct Pairing {
    invite: Invite,
    code: String,
    keys: CodeKeys,
    until: Instant,
    failures: u32,
}

impl Pairing {
    /// Slow on purpose, because of the typed code. Don't call it where something is waiting.
    pub fn new(me: &Identity, lasts: Duration) -> Result<Self, varsel_protocol::Error> {
        let code = new_code()?;
        let keys = code_keys(&code)?;
        Ok(Self {
            invite: Invite::new(me)?,
            keys,
            code,
            // From when it's ready, not from when it was asked for.
            until: Instant::now() + lasts,
            failures: 0,
        })
    }

    /// What the phone's camera opens. A slash at the end of `site` makes no difference.
    pub fn link(&self, site: &str) -> String {
        format!(
            "{}/app#{}",
            site.trim_end_matches('/'),
            self.invite.to_fragment()
        )
    }

    /// `None` if the address is too long for a QR code.
    pub fn qr_svg(&self, site: &str) -> Option<String> {
        picture::of(&self.link(site))
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    /// Where phones can meet this PC on the relay.
    pub fn slots(&self) -> [(&str, Way); 2] {
        [(&self.invite.slot, Way::Qr), (&self.keys.slot, Way::Code)]
    }

    /// A phone came to one of the slots.
    pub fn guest(&self, me: &Identity, slot: &str) -> Option<Guest> {
        let (_, way) = self.slots().into_iter().find(|(name, _)| *name == slot)?;
        let handshake = match way {
            Way::Qr => qr_pair_answer(me, &self.invite),
            Way::Code => code_pair_answer(me, &self.keys),
        };
        let handshake = Some(handshake.ok()?);
        Some(Guest { way, handshake })
    }

    /// Each try allows one guess at the key.
    pub fn failed(&mut self) {
        self.failures += 1;
    }

    pub fn too_many_tries(&self) -> bool {
        self.failures >= MOST_FAILURES
    }

    /// The digits are on both screens.
    pub fn compare(&mut self, now: Instant) {
        self.until = self.until.max(now + COMPARE_TIME);
    }

    pub fn over(&self, now: Instant) -> bool {
        self.too_many_tries() || now >= self.until
    }

    pub fn until(&self) -> Instant {
        self.until
    }

    pub fn time_left(&self, now: Instant) -> Duration {
        self.until.saturating_duration_since(now)
    }
}

/// A phone that is pairing.
pub struct Guest {
    way: Way,
    /// Gone once it's done or has failed.
    handshake: Option<Handshake>,
}

pub enum Step {
    Reply(Vec<u8>),
    Done {
        channel: Box<Channel>,
        intro: PhoneIntro,
    },
}

impl Guest {
    pub fn way(&self) -> Way {
        self.way
    }

    pub fn read(&mut self, message: &[u8], intro: &PcIntro) -> Result<Step, PairingError> {
        let handshake = self.handshake.take();
        let mut handshake = handshake.ok_or(varsel_protocol::Error::NotReady)?;
        let payload = handshake.read(message)?;
        if handshake.done() {
            return Ok(Step::Done {
                channel: Box::new(handshake.finish()?),
                intro: serde_json::from_slice(&payload)?,
            });
        }
        let reply = handshake.write(&serde_json::to_vec(intro)?)?;
        self.handshake = Some(handshake);
        Ok(Step::Reply(reply))
    }
}
