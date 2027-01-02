#![allow(clippy::unwrap_used)]

use std::fs;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use tempfile::TempDir;
use varsel_fake_client::FakeClient;
use varsel_lcu::{Link, LinkConfig, LinkEvent, LockfileSource};

const NAME: &str = "varsel-test-client.exe";

/// A program in its own folder that waits until it's stopped.
struct Install(TempDir, Child);

impl Install {
    fn open() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let program = folder.path().join(NAME);
        fs::copy(r"C:\Windows\System32\cmd.exe", &program).unwrap();
        let mut command = Command::new(program);
        command.stdin(Stdio::piped()).stdout(Stdio::null());
        Self(folder, command.spawn().unwrap())
    }
}

impl Drop for Install {
    fn drop(&mut self) {
        let _ = self.1.kill();
        let _ = self.1.wait();
    }
}

#[tokio::test]
async fn with_two_installs_open_the_one_with_a_working_lockfile_is_used() {
    let installs = [Install::open(), Install::open()];
    let fake = FakeClient::start().await;
    for used in &installs {
        fake.set_lockfile_pid(used.1.id());
        let lockfile = used.0.path().join("lockfile");
        fs::copy(fake.lockfile(), &lockfile).unwrap();

        let (_api, mut events) = Link::start(LinkConfig {
            lockfile: LockfileSource::Installed,
            process_name: NAME.into(),
            ..LinkConfig::new(vec![])
        });
        let first = tokio::time::timeout(Duration::from_secs(10), events.recv()).await;
        assert!(matches!(first, Ok(Some(LinkEvent::Connected { .. }))));
        fs::remove_file(lockfile).unwrap();
    }
}
