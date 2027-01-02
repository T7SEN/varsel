//! A stand-in League client for tests. It listens on 127.0.0.1 with a self-signed certificate,
//! checks the password, sends events the way the real client does, and can replay a recording.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

mod replay;
mod server;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::Method;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use varsel_lcu::ClientCall;

/// Where the client says which version it is.
const VERSION_PATH: &str = "/system/v1/builds";
/// No real League version, so the patch file never says anything about it.
pub const VERSION: &str = "99.24.848.5056";

/// What the fake answers to a command.
#[derive(Clone, Debug)]
pub struct FakeResponse {
    pub status: u16,
    /// Sent as a `Location` header.
    pub location: Option<String>,
}

impl FakeResponse {
    pub fn status(status: u16) -> Self {
        Self {
            status,
            location: None,
        }
    }
}

#[derive(Default)]
struct State {
    password: String,
    data: Mutex<HashMap<String, Value>>,
    calls: Mutex<Vec<(Method, String)>>,
    bodies: Mutex<Vec<Option<Value>>>,
    responses: Mutex<HashMap<(Method, String), FakeResponse>>,
    failures: Mutex<HashMap<String, u16>>,
    reading_delay: Mutex<Duration>,
    subscription_delay: Mutex<Duration>,
    frozen: watch::Sender<bool>,
    /// The paths being read right now, or already answered.
    asked: watch::Sender<Vec<String>>,
    /// One sender for each connection that asked for events.
    listeners: Mutex<Vec<UnboundedSender<String>>>,
}

pub struct FakeClient {
    folder: TempDir,
    state: Arc<State>,
    port: u16,
    server: JoinHandle<()>,
}

impl FakeClient {
    pub async fn start() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let (state, port, server) = launch().await;
        let fake = Self {
            folder,
            state,
            port,
            server,
        };
        fake.write_lockfile(std::process::id(), &fake.state.password);
        fake
    }

    /// The lockfile's own path. It names this test's process.
    pub fn lockfile(&self) -> PathBuf {
        self.folder.path().join("lockfile")
    }

    /// The file name of the program the lockfile's process ID belongs to.
    pub fn process_name() -> String {
        let path = std::env::current_exe().unwrap();
        path.file_name().unwrap().to_str().unwrap().to_owned()
    }

    pub fn set_lockfile_pid(&self, pid: u32) {
        self.write_lockfile(pid, &self.state.password);
    }

    pub fn set_lockfile_password(&self, password: &str) {
        self.write_lockfile(std::process::id(), password);
    }

    /// The address, for tests that need to point somewhere real.
    pub fn url(&self, path: &str) -> String {
        format!("https://127.0.0.1:{}{path}", self.port)
    }

    /// Changes what a path returns and sends the event for it. `None` deletes it.
    pub fn push(&self, path: &str, body: Option<Value>) {
        let mut data = self.state.data.lock().unwrap();
        let kind = match (&body, data.contains_key(path)) {
            (None, _) => "Delete",
            (Some(_), true) => "Update",
            (Some(_), false) => "Create",
        };
        match &body {
            Some(value) => data.insert(path.to_owned(), value.clone()),
            None => data.remove(path),
        };
        let event = json!([8, "OnJsonApiEvent", {
            "data": body, "eventType": kind, "uri": path,
        }]);
        let mut listeners = self.state.listeners.lock().unwrap();
        listeners.retain(|listener| listener.send(event.to_string()).is_ok());
    }

    /// Sends a recording from the `recordings` folder, `speed` times faster than it happened.
    pub async fn replay(&self, name: &str, speed: f32) {
        replay::run(self, name, speed).await;
    }

    /// Every request that wasn't a reading, in order.
    pub fn calls(&self) -> Vec<(Method, String)> {
        self.state.calls.lock().unwrap().clone()
    }

    /// What came with each of those requests. `None` if it was nothing.
    pub fn bodies(&self) -> Vec<Option<Value>> {
        self.state.bodies.lock().unwrap().clone()
    }

    /// Sets the answer to a command. Without this, the answer is 204, like the real client's.
    pub fn respond(&self, call: ClientCall, response: FakeResponse) {
        let key = (call.method(), call.path().into_owned());
        self.state.responses.lock().unwrap().insert(key, response);
    }

    /// Makes reading a path fail with this status, or work again with `None`.
    pub fn fail_reading(&self, path: &str, status: Option<u16>) {
        let mut failures = self.state.failures.lock().unwrap();
        match status {
            Some(status) => failures.insert(path.to_owned(), status),
            None => failures.remove(path),
        };
    }

    /// Holds each answer back this long. The answer is still what was true when it was asked.
    pub fn delay_readings(&self, delay: Duration) {
        *self.state.reading_delay.lock().unwrap() = delay;
    }

    /// Waits until someone has asked for this path.
    pub async fn wait_for_reading(&self, path: &str) {
        let mut asked = self.state.asked.subscribe();
        let seen = asked.wait_for(|paths| paths.iter().any(|asked| asked == path));
        seen.await.unwrap();
    }

    /// Waits until a connection gets events.
    pub async fn wait_for_listener(&self) {
        while self.state.listeners.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// Events only start this long after they were asked for. Earlier changes are lost.
    pub fn delay_subscription(&self, delay: Duration) {
        *self.state.subscription_delay.lock().unwrap() = delay;
    }

    /// Stops answering, with every connection still open, or carries on again.
    pub fn freeze(&self, frozen: bool) {
        self.state.frozen.send_replace(frozen);
    }

    /// Closes the client and removes its lockfile.
    pub fn stop(&mut self) {
        self.server.abort();
        self.state.listeners.lock().unwrap().clear();
        let _ = std::fs::remove_file(self.lockfile());
    }

    /// Closes the client and opens it again with a new port, a new password and nothing going on.
    pub async fn restart(&mut self) {
        self.stop();
        (self.state, self.port, self.server) = launch().await;
        self.write_lockfile(std::process::id(), &self.state.password);
    }

    fn write_lockfile(&self, pid: u32, password: &str) {
        let text = format!("LeagueClient:{pid}:{}:{password}:https", self.port);
        std::fs::write(self.lockfile(), text).unwrap();
    }
}

impl Drop for FakeClient {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn launch() -> (Arc<State>, u16, JoinHandle<()>) {
    // A fresh certificate key is random enough for a test password.
    let password = server::random_text();
    let state = Arc::new(State {
        password,
        ..State::default()
    });
    let version = json!({ "branch": "Releases/99.24", "version": VERSION });
    state
        .data
        .lock()
        .unwrap()
        .insert(VERSION_PATH.to_owned(), version);
    let (port, server) = server::listen(state.clone()).await;
    (state, port, server)
}
