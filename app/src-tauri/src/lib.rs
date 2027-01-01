//! What Varsel does in the background. The tray and the window are in `main.rs`, so everything
//! here can be tested without them.

pub mod activity;
pub mod autostart;
pub mod background;
pub mod glance;
pub mod league_app;
pub mod log;
pub mod pairing;
pub mod phones;
pub mod picture;
pub mod power;
pub mod prefs;
pub mod relay_link;
pub mod report;
pub mod resting;
mod scrub;
pub mod store;
mod watched;
