//! Finds the League client on this PC and follows it.

mod api;
mod link;
mod lockfile;
pub mod process;
mod tls;

pub use api::{ClientApi, ClientCall, Lookup, Map, SwapList, SwapStep};
pub use link::{Link, LinkConfig, LinkEvent, LockfileSource};
pub use lockfile::{Lockfile, Secret, parse_lockfile};

/// What can go wrong when talking to the client. None of these carry the password.
#[derive(Debug, thiserror::Error)]
pub enum LcuError {
    #[error("the lockfile isn't usable: {0}")]
    Lockfile(&'static str),
    #[error("League is closed")]
    Closed,
    #[error("the client didn't answer")]
    NoAnswer,
    #[error("the client answered with status {0}")]
    Status(u16),
    #[error("the client's answer couldn't be read")]
    BadAnswer,
    #[error("the ID isn't usable")]
    Id,
    #[error("a secure connection couldn't be set up")]
    Tls,
}
