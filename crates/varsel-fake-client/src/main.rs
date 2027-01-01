//! The stand-in League client as a program, for the end-to-end tests. It takes one JSON object per
//! line, such as `{"path": "/lol-gameflow/v1/gameflow-phase", "body": "Lobby"}`, and prints every
//! command it gets.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::mpsc;
use varsel_fake_client::FakeClient;

#[tokio::main]
async fn main() {
    let fake = FakeClient::start().await;
    let started = json!({ "lockfile": fake.lockfile(), "process": FakeClient::process_name() });
    println!("{started}");
    let (line, mut lines) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for said in std::io::stdin().lines().map_while(Result::ok) {
            let _ = line.send(said);
        }
    });
    let mut told = 0;
    loop {
        tokio::select! {
            said = lines.recv() => match said {
                Some(said) => obey(&fake, &said),
                // The test is over.
                None => return,
            },
            () = tokio::time::sleep(Duration::from_millis(3)) => {}
        }
        let (calls, bodies) = (fake.calls(), fake.bodies());
        for (n, (method, path)) in calls.iter().enumerate().skip(told) {
            println!(
                "{}",
                json!({ "call": format!("{method} {path}"), "body": bodies[n] })
            );
        }
        told = calls.len();
    }
}

fn obey(fake: &FakeClient, said: &str) {
    let mut said: Value = serde_json::from_str(said).expect("not JSON");
    let body = Some(said["body"].take()).filter(|body| !body.is_null());
    fake.push(said["path"].as_str().expect("no path"), body);
}
