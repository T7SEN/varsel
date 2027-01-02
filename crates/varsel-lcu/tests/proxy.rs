//! Alone in its own file because it changes the environment of the whole test program.

use std::net::TcpListener;
use std::time::Duration;

use varsel_fake_client::FakeClient;
use varsel_lcu::{Link, LinkConfig, LinkEvent, LockfileSource};

#[test]
fn a_system_proxy_never_sees_the_password() {
    let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
    proxy.set_nonblocking(true).unwrap();
    let address = format!("http://{}", proxy.local_addr().unwrap());
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        // SAFETY: this is the only test in the program, and no other thread has started yet.
        unsafe { std::env::set_var(name, &address) };
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        let fake = FakeClient::start().await;
        let (_api, mut events) = Link::start(LinkConfig {
            lockfile: LockfileSource::At(fake.lockfile()),
            process_name: FakeClient::process_name(),
            ..LinkConfig::new(vec![])
        });
        let first = tokio::time::timeout(Duration::from_secs(10), events.recv()).await;
        assert!(matches!(first, Ok(Some(LinkEvent::Connected { .. }))));
    });
    assert!(proxy.accept().is_err(), "the proxy got a connection");
}
