//! What the PC and the phone say to each other, and how it's kept private.
//!
//! The relay between them only ever sees sealed messages. The encryption is the Noise protocol,
//! through the `snow` library.

mod identity;
mod messages;
mod noise;
mod pairing;
mod state;

pub use identity::{DeviceId, Identity};
pub use messages::*;
pub use noise::{
    Channel, Handshake, MAX_MESSAGE, code_pair_answer, code_pair_start, qr_pair_answer,
    qr_pair_start, session_answer, session_start,
};
pub use pairing::{CodeKeys, Invite, PcIntro, PhoneIntro, code_keys, given_name, new_code};
pub use state::*;

pub const PROTOCOL_VERSION: u16 = 1;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("this device couldn't make a random key")]
    Random,
    #[error("the secure connection failed")]
    Handshake,
    #[error("the secure connection isn't ready yet")]
    NotReady,
    #[error("the message couldn't be sent")]
    Seal,
    #[error("the message couldn't be read")]
    Open,
    #[error("this isn't a Varsel pairing code")]
    Invite,
    #[error("this pairing code is from a newer Varsel, update this side first")]
    NewerInvite,
    #[error("the code should be 8 letters and numbers")]
    Code,
    #[error("the code couldn't be checked on this device")]
    CodeKeys,
    #[error("this isn't a device ID")]
    DeviceId,
}

/// Fresh random bytes from the operating system or the browser.
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| Error::Random)?;
    Ok(bytes)
}
