//! Alone in its own file because a program can only have one logger.

#![allow(clippy::unwrap_used)]

use std::sync::Mutex;
use std::time::Duration;

use base64::prelude::{BASE64_STANDARD, Engine};
use log::{LevelFilter, Log, Metadata, Record};
use varsel_fake_client::FakeClient;
use varsel_lcu::{Link, LinkConfig, LinkEvent, LockfileSource};

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct Keep;

impl Log for Keep {
    fn enabled(&self, _: &Metadata) -> bool {
        true
    }

    fn log(&self, record: &Record) {
        LINES.lock().unwrap().push(record.args().to_string());
    }

    fn flush(&self) {}
}

#[tokio::test]
async fn the_password_never_reaches_a_log() {
    log::set_logger(&Keep).unwrap();
    log::set_max_level(LevelFilter::Trace);
    let fake = FakeClient::start().await;
    let (_api, mut events) = Link::start(LinkConfig {
        lockfile: LockfileSource::At(fake.lockfile()),
        process_name: FakeClient::process_name(),
        ..LinkConfig::new(vec![])
    });
    let first = tokio::time::timeout(Duration::from_secs(10), events.recv()).await;
    assert!(matches!(first, Ok(Some(LinkEvent::Connected { .. }))));

    let lockfile = std::fs::read_to_string(fake.lockfile()).unwrap();
    let password = lockfile.split(':').nth(3).unwrap();
    let login = BASE64_STANDARD.encode(format!("riot:{password}"));
    let lines = LINES.lock().unwrap();
    let leaks = lines
        .iter()
        .filter(|l| l.contains(password) || l.contains(&login));
    assert_eq!(leaks.count(), 0, "the password was logged");
}
