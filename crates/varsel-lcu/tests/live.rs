//! Checks against the real client. League has to be open, so this only runs when asked:
//! `cargo test -p varsel-lcu --test live -- --ignored`. It only reads.

use std::time::Duration;

use varsel_lcu::{Link, LinkConfig, LinkEvent};

const WATCH: [&str; 5] = [
    "/lol-gameflow/v1/gameflow-phase",
    "/lol-lobby/v2/lobby",
    "/lol-matchmaking/v1/search",
    "/lol-matchmaking/v1/ready-check",
    "/lol-game-queues/v1/queues",
];

#[tokio::test]
#[ignore = "needs League open on this PC"]
async fn follows_the_real_client() {
    let (_api, mut events) = Link::start(LinkConfig::new(WATCH.to_vec()));
    let mut next = async || {
        let event = tokio::time::timeout(Duration::from_secs(5), events.recv()).await;
        event.expect("League didn't answer in time").unwrap()
    };
    let LinkEvent::Connected { version } = next().await else {
        panic!("the first event wasn't Connected");
    };
    println!("League {version}");
    for expected in WATCH {
        let LinkEvent::Data { path, body } = next().await else {
            panic!("expected data for {expected}");
        };
        assert_eq!(path, expected);
        match body {
            // Other bodies hold player names, so only their size is printed.
            Some(body) if path == WATCH[0] => println!("{path}: {body}"),
            Some(body) => println!("{path}: {} characters", body.to_string().len()),
            None => println!("{path}: nothing"),
        }
    }

    // The regular checks must not report changes that didn't happen, or lose the client.
    println!("Watching for 15 seconds");
    while let Ok(event) = tokio::time::timeout(Duration::from_secs(15), events.recv()).await {
        match event.unwrap() {
            LinkEvent::Data { path, .. } => println!("changed: {path}"),
            other => panic!("the link was lost: {other:?}"),
        }
    }
}
