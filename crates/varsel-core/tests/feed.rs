#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use common::{Game, recording};
use varsel_core::{Feed, in_parts};
use varsel_protocol::{Change, PcMsg};

#[test]
fn feed_numbers_have_no_gaps() {
    let mut game = Game::closed();
    let mut feed = Feed::default();
    let mut numbers = Vec::new();
    game.replay(&recording("queue-accept"), |game, _| {
        for message in feed.publish(std::mem::take(&mut game.changes)) {
            let PcMsg::Update { seq, .. } = message else {
                panic!("{message:?}");
            };
            numbers.push(seq);
        }
    });
    let expected: Vec<_> = (1..=numbers.len() as u64).collect();
    assert_eq!(numbers, expected);
    assert!(numbers.len() > 10);
}

#[test]
fn a_snapshot_has_the_number_of_the_last_update() {
    let mut feed = Feed::default();
    let state = Game::in_phase("Lobby").state();
    let snapshot = |feed: &Feed| match feed.snapshot(state.clone()) {
        PcMsg::Snapshot { seq, state: sent } => {
            assert_eq!(*sent, state);
            seq
        }
        other => panic!("{other:?}"),
    };
    assert_eq!(snapshot(&feed), 0);
    assert_eq!(feed.publish(Vec::new()), []);
    assert_eq!(snapshot(&feed), 0);
    let sent = feed.publish(vec![Change::Lobby(None), Change::Queue(None)]);
    let expected = [
        PcMsg::Update {
            seq: 1,
            change: Change::Lobby(None),
        },
        PcMsg::Update {
            seq: 2,
            change: Change::Queue(None),
        },
    ];
    assert_eq!(sent, expected);
    assert_eq!(snapshot(&feed), 2);
}

#[test]
fn a_short_snapshot_stays_one_message() {
    let state = Box::new(Game::in_phase("Lobby").state());
    let snapshot = PcMsg::Snapshot { seq: 1, state };
    assert_eq!(in_parts(snapshot.clone()), [snapshot]);
    let other = PcMsg::CheckReply { n: 1 };
    assert_eq!(in_parts(other.clone()), [other]);
}
