//! Varsel without a tray, as the end-to-end tests run it.

#![allow(
    clippy::expect_used,
    clippy::panic,
    clippy::unwrap_used,
    unsafe_code,
    dead_code
)]

mod common;

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{Door, Phone};
use serde_json::Value;
use tempfile::TempDir;
use tokio::sync::mpsc;
use tokio::time::timeout;
use varsel_fake_client::FakeClient;
use varsel_protocol::{Invite, PcMsg};

/// Ends Varsel with the test, however that goes.
struct Ends(Child);

impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn phones_can_pair_one_after_another_without_anyone_at_the_pc() {
    let (fake, door) = (FakeClient::start().await, Door::new().await);
    let folder = TempDir::new().unwrap();
    let varsel = Command::new(env!("CARGO_BIN_EXE_varsel"))
        .arg("--headless")
        .env("VARSEL_SITE", door.site())
        .env("VARSEL_FOLDER", folder.path())
        .env("VARSEL_LOCKFILE", fake.lockfile())
        .env("VARSEL_PROCESS", FakeClient::process_name())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut varsel = Ends(varsel);
    let printed = BufReader::new(varsel.0.stdout.take().unwrap());
    let (line, mut lines) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for printed in printed.lines().map_while(Result::ok) {
            let _ = line.send(printed);
        }
    });
    let mut invites = Vec::new();
    for typed in [true, false] {
        let line = timeout(Duration::from_secs(20), lines.recv()).await;
        let line = line.expect("no invite").expect("Varsel ended");
        let said: Value = serde_json::from_str(&line).unwrap();
        let link = said["link"].as_str().unwrap();
        let invite = Invite::from_fragment(link.split_once('#').unwrap().1).unwrap();
        let phone = Phone::new(&invite, "Phone");
        let mut paired = if typed {
            let code = said["code"].as_str().unwrap();
            phone.type_code(code).await.unwrap()
        } else {
            phone.scan(&invite).await
        };
        assert!(matches!(paired.next().await, PcMsg::Hello { .. }));
        phone.connect().await;
        invites.push(link.to_owned());
    }
    assert_ne!(invites[0], invites[1]);
}
