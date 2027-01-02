//! Phones talking to Varsel through the real relay, which runs on this PC.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

mod common;

use std::time::{Duration, Instant};

use common::{Desk, Phone, QUIET, Sent, WAIT, address, check};
use data_encoding::BASE64URL_NOPAD as B64;
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};
use varsel_app::activity::Entry;
use varsel_app::background::{PairingStage, Varsel, View};
use varsel_app::relay_link::RelayState;
use varsel_app::store::{Phone as SavedPhone, Store, Wants};
use varsel_core::{LOBBY, PHASE, READY_CHECK, SELECT};
use varsel_protocol::*;

fn in_phase(wanted: Phase) -> impl Fn(&Change) -> bool {
    move |change| matches!(change, Change::Phase { phase, .. } if *phase == wanted)
}

// The view of a phone

#[tokio::test(flavor = "multi_thread")]
async fn phone_gets_a_snapshot_first() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, seq, state) = phone.open().await;
    assert_eq!(state.phase, Phase::Lobby);

    desk.fake.push(PHASE, Some(json!("Matchmaking")));
    let PcMsg::Update { seq: next, change } = line.next().await else {
        panic!("not an update");
    };
    assert_eq!(next, seq + 1);
    assert!(in_phase(Phase::InQueue)(&change), "{change:?}");

    line.say(&PhoneMsg::SnapshotRequest).await;
    loop {
        if let PcMsg::Snapshot { state, .. } = line.next().await {
            assert_eq!(state.phase, Phase::InQueue);
            break;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_said_before_the_phone_says_hello() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let mut line = phone.connect().await;
    line.say(&PhoneMsg::SnapshotRequest).await;
    line.say(&PhoneMsg::Check { n: 1 }).await;
    line.stays_quiet().await;
    line.hello().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tap_is_run_and_answered_while_checks_go_on() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    desk.find_match();
    desk.wait_for(|view| view.status.phase == Phase::MatchFound)
        .await;
    let (mut line, _, state) = phone.open().await;
    let command = Command {
        id: CommandId("tap-1".into()),
        moment: state.moment.clone(),
        ask: Ask::ReadyAccept,
    };
    line.say(&PhoneMsg::Command(command)).await;
    line.say(&PhoneMsg::Check { n: 7 }).await;
    // League hasn't changed yet, so the tap is still waiting.
    loop {
        match line.next().await {
            PcMsg::CheckReply { n } => break assert_eq!(n, 7),
            PcMsg::Result { .. } => panic!("too early"),
            _ => {}
        }
    }
    desk.answer_on_the_pc();
    loop {
        if let PcMsg::Result { id, outcome } = line.next().await {
            assert_eq!((id.0.as_str(), outcome), ("tap-1", Outcome::Confirmed));
            break;
        }
    }
    let calls = desk.fake.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_varsel_does_not_know_changes_nothing() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.say_text(r#"{"type":"fromTheFuture"}"#).await;
    line.say_text(r#"{"type":"command","id":"1","moment":"1","action":"clientQuit"}"#)
        .await;
    line.say_text("not even JSON").await;
    line.say(&PhoneMsg::Check { n: 3 }).await;
    assert_eq!(line.next().await, PcMsg::CheckReply { n: 3 });
    assert!(desk.fake.calls().is_empty());
}

// Versions

#[tokio::test(flavor = "multi_thread")]
async fn older_phone_protocol_is_served() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let mut line = phone.connect().await;
    let protocol = PROTOCOL_VERSION - 1;
    line.say(&PhoneMsg::Hello { protocol }).await;
    line.snapshot().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_newer_phone_is_told_to_update_the_pc() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let mut line = phone.connect().await;
    let protocol = PROTOCOL_VERSION + 1;
    line.say(&PhoneMsg::Hello { protocol }).await;
    assert_eq!(line.next().await, PcMsg::UpdateNeeded { side: Side::Pc });
    line.stays_quiet().await;
}

// Who gets in

#[tokio::test(flavor = "multi_thread")]
async fn unpaired_key_is_refused_even_if_the_relay_lets_it_in() {
    let desk = Desk::new().await;
    let invite = desk.invite().await;
    let stranger = Phone::new(&invite, "Stranger");
    stranger.pc.set(desk.id()).unwrap();
    let key = B64.encode(&stranger.id.sign_public());
    // The relay's list is wrong.
    desk.door
        .say_as_pc(json!({ "t": "allowPhone", "signKey": key }));
    sleep(QUIET).await;

    // Either answer is right. What counts is that the relay's list is put right.
    let _ = stranger.sign_in().await;
    let removed = desk.door.wait_for_controls("removePhone", 1).await;
    assert_eq!(removed[0].1["signKey"], key.as_str());
    let (_, said) = stranger.sign_in().await;
    assert_eq!(said, json!({ "t": "refused", "why": "auth" }));
    let sealed = desk.door.sent();
    let sealed = sealed
        .iter()
        .any(|(_, sent)| matches!(sent, Sent::Sealed(_)));
    assert!(!sealed, "the PC talked to a stranger");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_known_signature_with_other_keys_gets_nothing() {
    let desk = Desk::new().await;
    let mut phone = desk.pair("One").await;
    // Someone has the signing half of the phone's keys, but not the other one.
    let mut keys = phone.id.to_bytes();
    keys[..32].copy_from_slice(&Identity::generate().unwrap().to_bytes()[..32]);
    phone.id = Identity::from_bytes(&keys);
    let mut line = phone.connect().await;
    line.say(&PhoneMsg::Hello {
        protocol: PROTOCOL_VERSION,
    })
    .await;
    line.stays_quiet().await;
    assert_eq!(desk.now().status.phones_connected, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn removed_phone_loses_access_while_connected() {
    let desk = Desk::new().await;
    let (one, two) = (desk.pair("One").await, desk.pair("Two").await);
    let (mut line, ..) = one.open().await;
    let (mut other, ..) = two.open().await;
    desk.wait_for(|view| view.status.phones_connected == 2)
        .await;

    let id = desk.now().phones[0].id.clone();
    desk.varsel.remove_phone(&id).await.unwrap();
    assert_eq!(
        line.relay_says().await,
        json!({ "t": "refused", "why": "auth" })
    );
    let view = desk.now();
    assert_eq!(view.phones.len(), 1);
    assert_eq!(view.phones[0].name, "Two");
    assert_eq!(view.status.phones_connected, 1);
    let (_, said) = one.sign_in().await;
    assert_eq!(said["t"], "refused");

    desk.fake.push(PHASE, Some(json!("Matchmaking")));
    other.until(in_phase(Phase::InQueue)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn paired_phones_are_still_there_after_a_restart() {
    let mut desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let config = common::config(&desk.fake, &desk.door, desk.folder.path());
    desk.varsel.stop().await;
    desk.varsel = Varsel::start(config).unwrap();
    desk.wait_for(|view| view.status.relay == RelayState::Connected)
        .await;
    phone.open().await;
    let view = desk
        .wait_for(|view| view.status.phones_connected == 1)
        .await;
    assert!(view.phones[0].connected);
    assert!(view.phones[0].last_seen.is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_saves_when_a_phone_was_last_here() {
    let mut desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let _open = phone.open().await;
    let view = desk
        .wait_for(|view| view.status.phones_connected == 1)
        .await;
    let came = view.phones[0].last_seen.unwrap();
    sleep(Duration::from_millis(1100)).await;
    let config = common::config(&desk.fake, &desk.door, desk.folder.path());
    desk.varsel.stop().await;
    desk.varsel = Varsel::start(config).unwrap();
    assert!(desk.now().phones[0].last_seen.unwrap() > came);
}

// Pairing

#[tokio::test(flavor = "multi_thread")]
async fn qr_pairing_needs_no_approval() {
    let desk = Desk::new().await;
    let invite = desk.invite().await;
    let phone = Phone::new(&invite, "My phone");
    let mut line = phone.scan(&invite).await;
    // The phone is told that it's paired before the relay closes the slot.
    assert!(matches!(line.next().await, PcMsg::Hello { .. }));
    assert_eq!(
        line.relay_says().await,
        json!({ "t": "refused", "why": "slot" })
    );
    let view = desk
        .wait_for(|view| matches!(view.pairing, Some(PairingStage::Paired { .. })))
        .await;
    assert_eq!(view.phones[0].name, "My phone");
    phone.open().await;

    // One code, one phone.
    let late = Phone::new(&invite, "Late");
    let start = qr_pair_start(&late.id, &invite).unwrap();
    assert!(late.meet(&invite.slot, start).await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn code_pairing_waits_for_approval() {
    let desk = Desk::new().await;
    let offer = desk.varsel.start_pairing().await.unwrap();
    let invite = Invite::from_fragment(offer.link.split_once('#').unwrap().1).unwrap();
    let phone = Phone::new(&invite, "Typed");
    let mut line = phone.type_code(&offer.code).await.unwrap();
    let view = desk
        .wait_for(|view| matches!(view.pairing, Some(PairingStage::Compare { .. })))
        .await;
    let Some(PairingStage::Compare { id, name, digits }) = view.pairing else {
        panic!("nothing to compare");
    };
    assert_eq!(
        (name.as_str(), Some(digits)),
        ("Typed", line.digits.clone())
    );
    line.stays_quiet().await;
    assert!(desk.now().phones.is_empty());
    assert!(desk.door.controls("allowPhone").is_empty());

    desk.varsel.approve_pairing(id, true).await;
    assert!(matches!(line.next().await, PcMsg::Hello { .. }));
    desk.wait_for(|view| view.phones.len() == 1).await;
    phone.open().await;
}

/// The window of a new Varsel opens on the code, before it's connected.
#[tokio::test(flavor = "multi_thread")]
async fn a_code_waits_a_moment_for_the_connection() {
    let desk = Desk::new().await;
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    let open = async {
        sleep(Duration::from_millis(300)).await;
        desk.door.set_open(true);
    };
    let (offer, ()) = tokio::join!(desk.varsel.start_pairing(), open);
    offer.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_phone_is_not_paired() {
    let desk = Desk::new().await;
    let offer = desk.varsel.start_pairing().await.unwrap();
    let invite = Invite::from_fragment(offer.link.split_once('#').unwrap().1).unwrap();
    let phone = Phone::new(&invite, "Typed");
    let mut line = phone.type_code(&offer.code).await.unwrap();
    let (id, _) = desk.compares().await;
    desk.varsel.approve_pairing(id, false).await;
    assert_eq!(line.relay_says().await["why"], "slot");
    let view = desk
        .wait_for(|view| view.pairing == Some(PairingStage::Refused))
        .await;
    assert!(view.phones.is_empty());
    // The QR code went with it.
    let start = qr_pair_start(&phone.id, &invite).unwrap();
    assert!(phone.meet(&invite.slot, start).await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_counts_only_for_the_phone_it_was_about() {
    let desk = Desk::new().await;
    let offer = desk.varsel.start_pairing().await.unwrap();
    let invite = Invite::from_fragment(offer.link.split_once('#').unwrap().1).unwrap();
    let first = Phone::new(&invite, "First").type_code(&offer.code).await;
    let (first_id, first_digits) = desk.compares().await;
    drop(first);
    desk.wait_for(|view| view.pairing == Some(PairingStage::Open))
        .await;
    // The code still works, for a new comparison.
    let second = Phone::new(&invite, "Second");
    let mut line = second.type_code(&offer.code).await.unwrap();
    let (second_id, second_digits) = desk.compares().await;
    assert_ne!((first_id, first_digits), (second_id, second_digits));
    desk.varsel.approve_pairing(first_id, true).await;
    line.stays_quiet().await;
    assert!(desk.now().phones.is_empty());
    desk.varsel.approve_pairing(second_id, true).await;
    desk.wait_for(|view| view.phones.len() == 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_waited_does_not_take_the_place_of_the_compared_one() {
    let desk = Desk::new().await;
    let offer = desk.varsel.start_pairing().await.unwrap();
    let invite = Invite::from_fragment(offer.link.split_once('#').unwrap().1).unwrap();
    let mut other = Phone::new(&invite, "Other").hold_back(&offer.code).await;
    let first = Phone::new(&invite, "First").type_code(&offer.code).await;
    let (id, _) = desk.compares().await;
    other.send().await;
    sleep(QUIET).await;
    assert_eq!(desk.compares().await.0, id);
    drop(first);
    desk.wait_for(|view| view.pairing == Some(PairingStage::Open))
        .await;
    sleep(QUIET).await;
    assert_eq!(desk.now().pairing, Some(PairingStage::Open));
    assert!(other.is_turned_away().await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_pairs_again_stays_one_phone() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    let invite = desk.invite().await;
    let mut guest = phone.scan(&invite).await;
    assert!(matches!(guest.next().await, PcMsg::Hello { .. }));
    // What it was connected with before is over.
    let old = tokio::time::timeout(Duration::from_secs(3), line.relay_says()).await;
    assert_eq!(old.unwrap()["why"], "auth");
    let paired = |view: &View| matches!(view.pairing, Some(PairingStage::Paired { .. }));
    let view = desk.wait_for(paired).await;
    assert_eq!(view.phones.len(), 1);
    assert!(view.phones[0].alerts.is_some());
    phone.open().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_with_only_one_known_key_is_someone_else() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (known, own) = (
        phone.id.to_bytes(),
        Identity::generate().unwrap().to_bytes(),
    );
    for (noise, sign) in [(&known, &own), (&own, &known)] {
        let mixed = [&noise[..32], &sign[32..]].concat();
        let invite = desk.invite().await;
        let mut other = Phone::new(&invite, "Other");
        other.id = Identity::from_bytes(&mixed.try_into().unwrap());
        let mut line = other.scan(&invite).await;
        assert_eq!(line.relay_says().await["why"], "slot");
        let view = desk
            .wait_for(|view| view.pairing == Some(PairingStage::Refused))
            .await;
        assert_eq!(view.phones.len(), 1);
        assert_eq!(view.phones[0].name, "One");
    }
    phone.open().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_twenty_first_phone_is_not_paired() {
    let desk = Desk::with(|config| {
        let (mut store, _) = Store::open(&config.folder).unwrap();
        let old = |number| SavedPhone {
            name: format!("Phone {number}"),
            named: false,
            sign_public: [number; 32],
            noise_public: [number; 32],
            address: None,
            wants: Wants::default(),
            last_seen: None,
        };
        store
            .change(|phones| phones.extend((0..20).map(old)))
            .unwrap();
    })
    .await;
    let invite = desk.invite().await;
    let mut line = Phone::new(&invite, "One too many").scan(&invite).await;
    assert_eq!(line.relay_says().await["why"], "slot");
    let view = desk
        .wait_for(|view| view.pairing == Some(PairingStage::TooManyPhones))
        .await;
    assert_eq!(view.phones.len(), 20);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_ends_when_its_time_is_up() {
    let short = Duration::from_millis(1500);
    let desk = Desk::with(|config| config.pairing_time = short).await;
    let invite = desk.invite().await;
    assert_eq!(desk.now().pairing, Some(PairingStage::Open));
    desk.wait_for(|view| view.pairing == Some(PairingStage::Expired))
        .await;
    let phone = Phone::new(&invite, "Late");
    let start = qr_pair_start(&phone.id, &invite).unwrap();
    assert!(phone.meet(&invite.slot, start).await.is_none());
    assert!(desk.now().phones.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn five_wrong_keys_end_a_pairing() {
    let desk = Desk::new().await;
    let invite = desk.invite().await;
    let phone = Phone::new(&invite, "Guesser");
    // Meant for another PC, so this one can't read it.
    let wrong = Invite {
        key: invite.key,
        slot: invite.slot.clone(),
        pc_public: Identity::generate().unwrap().noise_public(),
    };
    for tries in 1..=5 {
        assert_eq!(desk.now().pairing, Some(PairingStage::Open), "try {tries}");
        let start = qr_pair_start(&phone.id, &wrong).unwrap();
        phone.knock(&invite.slot, start).await;
        sleep(Duration::from_millis(100)).await;
    }
    desk.wait_for(|view| view.pairing == Some(PairingStage::TooManyTries))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_survives_a_short_drop() {
    let desk = Desk::new().await;
    let invite = desk.invite().await;
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.door.set_open(true);
    desk.wait_for(|view| view.status.relay == RelayState::Connected)
        .await;
    let phone = Phone::new(&invite, "One");
    let mut line = phone.scan(&invite).await;
    assert!(matches!(line.next().await, PcMsg::Hello { .. }));
}

// Alerts

#[tokio::test(flavor = "multi_thread")]
async fn match_found_sends_update_and_alert_together() {
    let desk = Desk::new().await;
    let (one, two) = (desk.pair("One").await, desk.pair("Two").await);
    let (mut first, ..) = one.open().await;
    let (mut second, ..) = two.open().await;
    first.alerts(Some(address("one")), true).await;
    second.alerts(Some(address("two")), true).await;
    desk.wait_for(|view| view.phones.iter().all(|phone| phone.alerts.is_some()))
        .await;

    let before = desk.door.sent().len();
    desk.find_match();
    // Both phones look connected, and still get an alert: one that was just locked does too.
    let mut found = desk.door.wait_for_controls("push", 2).await;
    first.until(in_phase(Phase::MatchFound)).await;
    second.until(in_phase(Phase::MatchFound)).await;

    let sent = desk.door.sent().into_iter().skip(before);
    let updates = sent.filter(|(_, sent)| matches!(sent, Sent::Sealed(_)));
    let mut times: Vec<Instant> = updates.map(|(at, _)| at).take(2).collect();
    assert_eq!(times.len(), 2);
    times.extend(found.iter().map(|(at, _)| *at));
    times.sort();
    let apart = times[3] - times[0];
    assert!(apart < Duration::from_millis(250), "{apart:?} apart");

    found.sort_by_key(|(_, push)| push["endpoint"].to_string());
    assert_eq!(found[0].1["endpoint"], "https://alerts.invalid/one");
    assert_eq!(found[1].1["endpoint"], "https://alerts.invalid/two");
    // The answer to the match doesn't lead to another one.
    desk.answer_on_the_pc();
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_is_away_gets_an_alert_if_it_wants_one() {
    let desk = Desk::new().await;
    for (name, wanted) in [("on", true), ("off", false)] {
        let phone = desk.pair(name).await;
        let (mut line, ..) = phone.open().await;
        line.alerts(Some(address(name)), wanted).await;
        line.say(&PhoneMsg::Check { n: 1 }).await;
        line.next().await;
    }
    desk.wait_for(|view| view.status.phones_connected == 0)
        .await;
    desk.find_match();
    desk.door.wait_for_controls("push", 1).await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts(), ["https://alerts.invalid/on"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_can_ask_for_a_test_alert() {
    let desk = Desk::with(|config| config.test_wait = Duration::from_secs(1)).await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.say(&PhoneMsg::TestAlert).await;
    line.alerts(Some(address("one")), false).await;
    line.say(&PhoneMsg::TestAlert).await;
    // Tapping again and again would use up the relay's limit, and a match needs that.
    line.say(&PhoneMsg::TestAlert).await;
    // The player needs a moment to lock the phone.
    sleep(Duration::from_millis(100)).await;
    assert!(desk.alerts().is_empty());
    desk.door.wait_for_controls("push", 1).await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts(), ["https://alerts.invalid/one"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_test_alert_is_not_sent_if_alerts_were_turned_off_meanwhile() {
    let desk = Desk::with(|config| config.test_wait = Duration::from_millis(300)).await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    line.say(&PhoneMsg::TestAlert).await;
    line.alerts(None, false).await;
    sleep(QUIET).await;
    assert!(desk.alerts().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_address_that_cannot_work_is_not_kept() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    let bad = PushAddress {
        p256dh: "bad".into(),
        ..address("one")
    };
    line.alerts(Some(bad), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_none()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dead_address_is_forgotten_and_a_failed_one_is_kept() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    let result = |endpoint: &str, status: u16| {
        let endpoint = format!("https://alerts.invalid/{endpoint}");
        json!({ "t": "pushResult", "endpoint": endpoint, "status": status })
    };
    for (endpoint, status) in [("one", 0), ("one", 429), ("one", 500), ("old", 410)] {
        desk.door.say_as_relay(result(endpoint, status));
    }
    sleep(QUIET).await;
    assert!(desk.now().phones[0].alerts.is_some());
    desk.door.say_as_relay(result("one", 410));
    desk.wait_for(|view| view.phones[0].alerts.is_none()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_hears_that_its_address_is_dead() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    let endpoint = address("one").endpoint;
    let dead = PcMsg::AlertsGone {
        endpoint: endpoint.clone(),
    };
    desk.door
        .say_as_relay(json!({ "t": "pushResult", "endpoint": endpoint, "status": 410 }));
    assert_eq!(line.next().await, dead);

    // Its browser may not know, so it offers the same one when it's back.
    drop(line);
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    assert_eq!(line.next().await, dead);
    assert!(desk.now().phones[0].alerts.is_none());
    line.alerts(Some(address("new")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_alert_that_failed_is_sent_again_in_time() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.alert_answers.lock().unwrap().extend([503, 0]);
    let found = Instant::now();
    desk.find_match();
    let sent = desk.door.wait_for_controls("push", 3).await;
    assert!(sent[1].0 - sent[0].0 > Duration::from_secs(1));
    // None of them can arrive after the match is over, give or take a second. The first may say
    // less, because it doesn't wait for League to say how long the match has.
    for (at, alert) in &sent {
        let lives = Duration::from_secs(alert["seconds"].as_u64().unwrap());
        let ends = *at - found + lives;
        assert!(ends <= Duration::from_secs(13), "{ends:?}: {sent:?}");
    }
    // This one arrived.
    sleep(Duration::from_millis(2500)).await;
    assert_eq!(desk.alerts().len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_alert_is_not_sent_again_if_that_cannot_help() {
    for (status, answered) in [(403, false), (503, true)] {
        let desk = Desk::new().await;
        let phone = desk.pair("One").await;
        let (mut line, ..) = phone.open().await;
        line.alerts(Some(address("one")), true).await;
        desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
        desk.door.alert_answers.lock().unwrap().push_back(status);
        desk.find_match();
        desk.door.wait_for_controls("push", 1).await;
        if answered {
            desk.answer_on_the_pc();
        }
        sleep(Duration::from_millis(2500)).await;
        assert_eq!(desk.alerts().len(), 1, "{status}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_alert_without_a_result_is_sent_again_after_a_drop() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    let reconnect = async || {
        desk.door.set_open(false);
        desk.wait_for(|view| view.status.relay != RelayState::Connected)
            .await;
        desk.door.set_open(true);
        desk.wait_for(|view| view.status.relay == RelayState::Connected)
            .await;
        sleep(QUIET).await;
    };

    desk.door.lose_alerts.send_replace(true);
    desk.find_match();
    desk.door.wait_for_controls("push", 1).await;
    desk.door.lose_alerts.send_replace(false);
    reconnect().await;
    assert_eq!(desk.alerts().len(), 2);
    // This time there was a result.
    reconnect().await;
    assert_eq!(desk.alerts().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_alert_for_a_match_that_was_answered_is_not_sent_again() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.lose_alerts.send_replace(true);
    desk.find_match();
    desk.door.wait_for_controls("push", 1).await;
    desk.door.set_open(false);
    desk.answer_on_the_pc();
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.door.set_open(true);
    desk.wait_for(|view| view.status.relay == RelayState::Connected)
        .await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_match_found_while_the_relay_is_away_still_gets_its_alert() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.find_match();
    desk.wait_for(|view| view.status.phase == Phase::MatchFound)
        .await;
    desk.door.set_open(true);
    desk.door.wait_for_controls("push", 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_match_found_on_a_dead_connection_still_gets_its_alert() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.die_silently();
    sleep(QUIET).await;
    desk.find_match();
    let start = Instant::now();
    desk.door.wait_for_controls("push", 1).await;
    // A player has about 10 seconds. It takes two to notice, and the rest is for a busy PC.
    let took = start.elapsed();
    assert!(took < Duration::from_secs(6), "{took:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn one_match_is_one_alert() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.find_match();
    desk.door.wait_for_controls("push", 1).await;
    // League counts down.
    let mut later = check("InProgress", "None");
    later["timer"] = json!(4.0);
    desk.fake.push(READY_CHECK, Some(later));
    line.until(
        |change| matches!(change, Change::ReadyCheck(Some(check)) if check.remaining_ms < 9000),
    )
    .await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_match_that_is_almost_over_gets_no_second_alert() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.lose_alerts.send_replace(true);
    let mut late = check("InProgress", "None");
    late["timer"] = json!(11.0);
    desk.fake.push(READY_CHECK, Some(late));
    desk.fake.push(PHASE, Some(json!("ReadyCheck")));
    desk.door.wait_for_controls("push", 1).await;
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.door.set_open(true);
    desk.wait_for(|view| view.status.relay == RelayState::Connected)
        .await;
    sleep(QUIET).await;
    assert_eq!(desk.now().status.phase, Phase::MatchFound);
    assert_eq!(desk.alerts().len(), 1);
}

// Losing the connection

#[tokio::test(flavor = "multi_thread")]
async fn the_relay_hears_again_which_phones_are_paired() {
    let desk = Desk::new().await;
    let (one, two) = (desk.pair("One").await, desk.pair("Two").await);
    let key = |phone: &Phone| B64.encode(&phone.id.sign_public());
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    // The relay misses this.
    desk.varsel.remove_phone(&key(&two)).await.unwrap();
    desk.door.set_open(true);
    let told = desk.door.wait_for_controls("phones", 2).await;
    assert_eq!(told[0].1["signKeys"], json!([]));
    assert_eq!(told[1].1["signKeys"], json!([key(&one)]));
    let (_, said) = two.sign_in().await;
    assert_eq!(said, json!({ "t": "refused", "why": "auth" }));
    assert!(desk.door.controls("removePhone").is_empty());
    one.open().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn relay_drop_recovers() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    desk.wait_for(|view| view.status.phones_connected == 1)
        .await;
    desk.door.set_open(false);
    assert_eq!(line.relay_says().await, json!({ "t": "pcOffline" }));
    let view = desk
        .wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    assert_eq!(view.status.phones_connected, 0);
    desk.fake.push(PHASE, Some(json!("Matchmaking")));
    sleep(Duration::from_secs(10)).await;

    desk.door.set_open(true);
    let back = Instant::now();
    let mut view = desk.varsel.view();
    let limit = Duration::from_secs(10);
    let found = view.wait_for(|view| view.status.relay == RelayState::Connected);
    tokio::time::timeout(limit, found).await.unwrap().unwrap();
    assert!(back.elapsed() < Duration::from_millis(9000));

    // The phone never hung up. It signs in again and sees what it missed.
    let mut line = phone.wait_for_the_pc(line).await;
    let (_, state) = line.hello().await;
    assert_eq!(state.phase, Phase::InQueue);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connection_that_dies_during_a_match_is_back_in_time() {
    let desk = Desk::new().await;
    desk.find_match();
    desk.wait_for(|view| view.status.phase == Phase::MatchFound)
        .await;
    // The check that comes with a new match is over by then.
    sleep(QUIET).await;
    desk.door.die_silently();
    let start = Instant::now();
    desk.door.wait_for_controls("pc", 2).await;
    // It can take four seconds to notice, and the next try comes after that. The rest is for a
    // busy PC.
    let took = start.elapsed();
    assert!(took < Duration::from_secs(8), "{took:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_match_does_not_wait_five_seconds_for_the_next_try() {
    let desk = Desk::new().await;
    desk.door.set_open(false);
    // After this many tries, the next one would take its time.
    sleep(Duration::from_secs(10)).await;
    desk.find_match();
    desk.wait_for(|view| view.status.phase == Phase::MatchFound)
        .await;
    // The match brings one try right away. This is about the ones after it.
    sleep(Duration::from_secs(3)).await;
    desk.door.set_open(true);
    let start = Instant::now();
    desk.wait_for(|view| view.status.relay == RelayState::Connected)
        .await;
    // Never more than 1.2 seconds, and the rest is for a busy PC. It would be 5 otherwise.
    assert!(start.elapsed() < Duration::from_secs(3));
}

// Staying awake

#[tokio::test(flavor = "multi_thread")]
async fn the_pc_stays_awake_from_the_queue_to_the_game() {
    let desk = Desk::new().await;
    assert!(!desk.now().status.awake);
    for (name, phase, awake) in [
        ("Matchmaking", Phase::InQueue, true),
        ("ReadyCheck", Phase::MatchFound, true),
        ("ChampSelect", Phase::ChampSelect, true),
        ("InProgress", Phase::InGame, false),
        ("Matchmaking", Phase::InQueue, true),
        ("Lobby", Phase::Lobby, false),
    ] {
        if phase == Phase::MatchFound {
            desk.fake
                .push(READY_CHECK, Some(check("InProgress", "None")));
        }
        desk.fake.push(PHASE, Some(json!(name)));
        // Both at once, or the state from before would do.
        let there = |view: &View| view.status.phase == phase && view.status.awake == awake;
        desk.wait_for(there).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_goes_on_after_league_closes_its_client() {
    let mut desk = Desk::new().await;
    assert!(!desk.now().status.playing);
    desk.fake.push(PHASE, Some(json!("InProgress")));
    desk.wait_for(|view| view.status.playing).await;
    desk.fake.stop();
    let closed = |view: &View| view.status.phase == Phase::LeagueClosed;
    desk.wait_for(closed).await;
    assert!(desk.now().status.playing);
    desk.fake.push(PHASE, Some(json!("EndOfGame")));
    desk.fake.restart().await;
    desk.wait_for(|view| !view.status.playing).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_is_over_when_its_program_is_gone_and_league_stays_closed() {
    let mut desk = Desk::with(|config| {
        config.game = "varsel-no-such-game.exe".into();
        config.look_for_game = Duration::from_millis(200);
    })
    .await;
    desk.fake.push(PHASE, Some(json!("InProgress")));
    desk.wait_for(|view| view.status.playing).await;
    // League knows better than the list of programs, as long as it's open.
    sleep(Duration::from_millis(600)).await;
    assert!(desk.now().status.playing);
    desk.fake.stop();
    let over = |view: &View| view.status.phase == Phase::LeagueClosed && !view.status.playing;
    desk.wait_for(over).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_is_one_alert_for_the_phones_that_want_it() {
    let desk = Desk::new().await;
    for (name, invites) in [("on", true), ("off", false)] {
        let phone = desk.pair(name).await;
        let (mut line, ..) = phone.open().await;
        let to = Some(address(name));
        line.alerts_for(to, true, invites, true).await;
        line.say(&PhoneMsg::Check { n: 1 }).await;
        line.next().await;
    }
    desk.fake.push(PHASE, Some(json!("None")));
    desk.invites(&["one"]);
    let sent = desk.door.wait_for_controls("push", 1).await;
    assert_eq!(sent[0].1["endpoint"], "https://alerts.invalid/on");
    // It's worth more time than a match.
    assert!(sent[0].1["seconds"].as_u64().unwrap() > 200);
    // Another one right behind it, and the first one again, add nothing.
    desk.invites(&["one", "two"]);
    desk.fake.push(PHASE, Some(json!("ChampSelect")));
    desk.fake.push(PHASE, Some(json!("None")));
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_that_came_while_the_relay_was_away_still_gets_its_alert() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts_for(Some(address("one")), false, true, false)
        .await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.fake.push(PHASE, Some(json!("None")));
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.invites(&["one"]);
    sleep(QUIET).await;
    desk.door.set_open(true);
    desk.door.wait_for_controls("push", 1).await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
}

/// Champion select with one ban and one pick, and for each if it's running and if it's done.
fn session(ban: (bool, bool), pick: (bool, bool), at: u64) -> Value {
    let step = |id: u32, kind: &str, (now, done): (bool, bool)| {
        json!({
            "actorCellId": 0, "championId": 0, "completed": done, "id": id,
            "isAllyAction": true, "isInProgress": now, "type": kind,
        })
    };
    json!({
        "actions": [[step(1, "ban", ban)], [step(2, "pick", pick)]],
        "localPlayerCellId": 0,
        "myTeam": [{ "cellId": 0, "championId": 0, "championPickIntent": 0 }],
        "queueId": 400,
        "theirTeam": [],
        "timer": {
            "adjustedTimeLeftInPhase": 25_000, "internalNowInEpochMs": at,
            "isInfinite": false, "phase": "BAN_PICK", "totalTimeInPhase": 30_000,
        },
    })
}

/// A phone that wants alerts for invites and turns, and what brings one of each.
async fn invites_and_turns() -> (Desk, [fn(&Desk); 2]) {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts_for(Some(address("one")), false, true, true)
        .await;
    line.say(&PhoneMsg::PickEarly { on: true }).await;
    line.say(&PhoneMsg::Check { n: 1 }).await;
    line.next().await;
    desk.fake.push(PHASE, Some(json!("None")));
    let invite = |desk: &Desk| desk.invites(&["one"]);
    let turn = |desk: &Desk| {
        desk.fake.push(PHASE, Some(json!("ChampSelect")));
        let ban = session((true, false), (false, false), 1);
        desk.fake.push(SELECT, Some(ban));
    };
    (desk, [invite, turn])
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_or_a_turn_on_a_dead_connection_still_gets_its_alert() {
    for which in 0..2 {
        let (desk, news) = invites_and_turns().await;
        desk.door.die_silently();
        sleep(QUIET).await;
        news[which](&desk);
        let start = Instant::now();
        desk.door.wait_for_controls("push", 1).await;
        let took = start.elapsed();
        assert!(took < Duration::from_secs(6), "{which}: {took:?}");
        sleep(QUIET).await;
        assert_eq!(desk.alerts().len(), 1, "{which}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_or_a_turn_whose_alert_failed_is_sent_again() {
    for which in 0..2 {
        let (desk, news) = invites_and_turns().await;
        desk.door.alert_answers.lock().unwrap().extend([503]);
        news[which](&desk);
        let sent = desk.door.wait_for_controls("push", 2).await;
        assert!(sent[1].0 - sent[0].0 > Duration::from_secs(1), "{which}");
        // This one arrived.
        sleep(Duration::from_millis(2500)).await;
        assert_eq!(desk.alerts().len(), 2, "{which}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_alert_that_failed_is_not_sent_again_if_its_invite_is_gone() {
    let (desk, [invite, _]) = invites_and_turns().await;
    desk.door.alert_answers.lock().unwrap().extend([503]);
    invite(&desk);
    desk.door.wait_for_controls("push", 1).await;
    desk.invites(&[]);
    sleep(Duration::from_millis(2500)).await;
    assert_eq!(desk.alerts().len(), 1);
}

/// They all go to the same address.
#[tokio::test(flavor = "multi_thread")]
async fn the_result_of_an_older_alert_says_nothing_about_a_match() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    line.alerts_for(Some(address("one")), true, true, true)
        .await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.door.lose_alerts.send_replace(true);
    desk.fake.push(PHASE, Some(json!("None")));
    desk.invites(&["one"]);
    let sent = desk.door.wait_for_controls("push", 1).await;
    desk.find_match();
    desk.door.wait_for_controls("push", 2).await;
    let mut late = sent[0].1.clone();
    late["t"] = json!("pushResult");
    late["status"] = json!(201);
    desk.door.say_as_relay(late);
    sleep(QUIET).await;
    let log = log_from(&mut line, 60_000).await;
    let texts: Vec<_> = log
        .iter()
        .filter_map(|line| line["text"].as_str())
        .collect();
    assert!(texts.contains(&"Alert for an invite sent"), "{texts:?}");
    assert!(!texts.contains(&"Alert to try it sent"));
    desk.door.lose_alerts.send_replace(false);
    desk.door.set_open(false);
    desk.wait_for(|view| view.status.relay != RelayState::Connected)
        .await;
    desk.door.set_open(true);
    desk.door.wait_for_controls("push", 3).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_of_the_players_turns_is_one_alert() {
    let desk = Desk::new().await;
    for (name, turns) in [("on", true), ("off", false)] {
        let phone = desk.pair(name).await;
        let (mut line, ..) = phone.open().await;
        line.alerts_for(Some(address(name)), false, true, turns)
            .await;
        line.say(&PhoneMsg::PickEarly { on: true }).await;
        line.say(&PhoneMsg::Check { n: 1 }).await;
        line.next().await;
        // The settings of a phone that leaves too soon can get lost.
        let saved = |view: &View| view.phones.iter().all(|phone| phone.alerts.is_some());
        desk.wait_for(saved).await;
    }
    desk.fake.push(PHASE, Some(json!("ChampSelect")));
    let ban = session((true, false), (false, false), 1);
    desk.fake.push(SELECT, Some(ban));
    let sent = desk.door.wait_for_controls("push", 1).await;
    assert_eq!(sent[0].1["endpoint"], "https://alerts.invalid/on");
    // As long as the turn lasts.
    let seconds = sent[0].1["seconds"].as_u64().unwrap();
    assert!((20..=25).contains(&seconds), "{seconds}");
    // The same turn again, then someone else's, says nothing new.
    desk.fake
        .push(SELECT, Some(session((true, false), (false, false), 2)));
    desk.fake
        .push(SELECT, Some(session((false, true), (false, false), 3)));
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
    desk.fake
        .push(SELECT, Some(session((false, true), (true, false), 4)));
    desk.door.wait_for_controls("push", 2).await;
    sleep(QUIET).await;
    assert_eq!(desk.alerts(), ["https://alerts.invalid/on"; 2]);
}

/// Two players can trade places right as the bans start. The turn is the same, with another number.
#[tokio::test(flavor = "multi_thread")]
async fn a_turn_that_gets_another_number_is_still_one_alert() {
    let (desk, [_, turn]) = invites_and_turns().await;
    turn(&desk);
    desk.door.wait_for_controls("push", 1).await;
    let mut moved = session((true, false), (false, false), 2);
    moved["actions"][0][0]["id"] = json!(7);
    desk.fake.push(SELECT, Some(moved.clone()));
    sleep(QUIET).await;
    assert_eq!(desk.alerts().len(), 1);
    // The pick is a turn of its own, even right after the ban.
    moved["actions"][0][0]["completed"] = json!(true);
    moved["actions"][0][0]["isInProgress"] = json!(false);
    moved["actions"][1][0]["isInProgress"] = json!(true);
    desk.fake.push(SELECT, Some(moved));
    desk.door.wait_for_controls("push", 2).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_with_another_number_still_gets_its_second_try() {
    let (desk, [_, turn]) = invites_and_turns().await;
    desk.door.alert_answers.lock().unwrap().extend([503]);
    turn(&desk);
    desk.door.wait_for_controls("push", 1).await;
    let mut moved = session((true, false), (false, false), 2);
    moved["actions"][0][0]["id"] = json!(7);
    desk.fake.push(SELECT, Some(moved));
    let sent = desk.door.wait_for_controls("push", 2).await;
    assert!(sent[1].0 - sent[0].0 > Duration::from_secs(1));
}

// The log for a report

/// Puts the pieces together again. The first line is about the PC, the others are the log.
async fn log_from(line: &mut common::Line, back_ms: u64) -> Vec<Value> {
    line.say(&PhoneMsg::Log { back_ms }).await;
    let mut packed = Vec::new();
    loop {
        if let PcMsg::Log {
            piece,
            pieces,
            bytes,
        } = line.next().await
        {
            packed.extend(data_encoding::BASE64.decode(bytes.as_bytes()).unwrap());
            if piece + 1 == pieces {
                break;
            }
        }
    }
    let mut text = String::new();
    std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&packed[..]), &mut text)
        .unwrap();
    let lines = text.lines().map(|line| serde_json::from_str(line).unwrap());
    lines.collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_gets_the_log_of_what_it_did() {
    let desk = Desk::new().await;
    let phone = desk.pair("Kestrel's phone").await;
    desk.find_match();
    desk.wait_for(|view| view.status.phase == Phase::MatchFound)
        .await;
    let (mut line, _, state) = phone.open().await;
    let command = Command {
        id: CommandId("tap-1".into()),
        moment: state.moment.clone(),
        ask: Ask::ReadyAccept,
    };
    line.say(&PhoneMsg::Command(command)).await;
    while !matches!(line.next().await, PcMsg::Result { .. }) {}

    let log = log_from(&mut line, 60_000).await;
    assert_eq!(log[0]["league"], state.league.version);
    assert!(log[0]["build"].as_u64().unwrap() > 10_000);
    let texts: Vec<_> = log
        .iter()
        .filter_map(|line| line["text"].as_str())
        .collect();
    for wanted in [
        "Varsel started",
        "Connected to Varsel's server",
        "In a lobby",
        "A phone was paired",
        "Match found",
        "A phone connected",
        "Accept reached the PC",
    ] {
        assert!(texts.contains(&wanted), "{wanted}: {texts:?}");
    }
    let accept = "/lol-matchmaking/v1/ready-check/accept";
    let asked = log.iter().find(|line| line["data"]["path"] == accept);
    assert_eq!(asked.expect("the request")["data"]["method"], "POST");
    // The PC and the phone can be called after their owner.
    let all = format!("{log:?}");
    assert!(!all.contains("Kestrel") && !all.contains("Desk"), "{all}");
}

// What the window asks for

fn lobby() -> Value {
    json!({
        "canStartActivity": true,
        "gameConfig": { "isCustom": false, "queueId": 440, "showPositionSelector": true },
        "localMember": { "allowedStartActivity": true, "isLeader": true, "puuid": "p-1" },
        "members": [{ "isLeader": true, "puuid": "p-1", "summonerId": 1 }],
        "restrictions": [],
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_keeps_the_name_it_was_given() {
    let desk = Desk::new().await;
    let phone = desk.pair("SM-G998B").await;
    let id = desk.now().phones[0].id.clone();
    let paired = Some(PairingStage::Paired {
        phone: id.clone(),
        name: "SM-G998B".into(),
    });
    assert_eq!(desk.now().pairing, paired);
    assert!(desk.varsel.rename_phone(&id, " \u{200b} ").await.is_err());
    let renamed = desk.varsel.rename_phone(&id, "  Kestrel's phone ").await;
    renamed.unwrap();
    assert_eq!(desk.now().phones[0].name, "Kestrel's phone");
    let shown = Some(PairingStage::Paired {
        phone: id.clone(),
        name: "Kestrel's phone".into(),
    });
    assert_eq!(desk.now().pairing, shown);
    // The phone still goes by its own name.
    let invite = desk.invite().await;
    let mut guest = phone.scan(&invite).await;
    assert!(matches!(guest.next().await, PcMsg::Hello { .. }));
    desk.wait_for(|view| view.pairing == shown).await;
    let phones = desk.now().phones;
    assert_eq!((phones.len(), &*phones[0].name), (1, "Kestrel's phone"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_player_can_try_the_alerts_from_the_pc() {
    let desk = Desk::new().await;
    let phone = desk.pair("One").await;
    let failed = desk.varsel.try_alerts().await.unwrap_err();
    assert!(failed.to_string().starts_with("No phone has its alerts on"));
    let (mut line, ..) = phone.open().await;
    line.alerts(Some(address("one")), true).await;
    desk.wait_for(|view| view.phones[0].alerts.is_some()).await;
    desk.varsel.try_alerts().await.unwrap();
    assert_eq!(desk.alerts(), ["https://alerts.invalid/one"]);
    desk.door.alert_answers.lock().unwrap().push_back(500);
    let failed = desk.varsel.try_alerts().await.unwrap_err();
    assert!(failed.to_string().starts_with("The alert didn't go out"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_may_only_watch_is_refused() {
    let desk = Desk::new().await;
    desk.fake.push(LOBBY, Some(lobby()));
    let phone = desk.pair("One").await;
    let (mut line, ..) = phone.open().await;
    let can_start =
        |state: &RemoteState| state.actions.get(&Action::QueueStart) == Some(&ActionStatus::Ready);
    let mut league = desk.varsel.league();
    timeout(WAIT, league.wait_for(can_start))
        .await
        .unwrap()
        .unwrap();
    desk.varsel.allow_phone_control(false);
    let watching = |state: &RemoteState| state.watch_only;
    let moment = {
        let state = timeout(WAIT, league.wait_for(watching))
            .await
            .unwrap()
            .unwrap();
        state.moment.clone()
    };
    let command = Command {
        id: CommandId("c1".into()),
        moment,
        ask: Ask::QueueStart,
    };
    line.say(&PhoneMsg::Command(command)).await;
    let outcome = loop {
        if let PcMsg::Result { outcome, .. } = line.next().await {
            break outcome;
        }
    };
    let reason = RefuseReason::NotAllowedNow;
    assert_eq!(outcome, Outcome::Refused { reason });
}

#[tokio::test(flavor = "multi_thread")]
async fn home_shows_the_lobby_and_what_happened() {
    let desk = Desk::new().await;
    desk.fake.push(LOBBY, Some(lobby()));
    let _open = desk.pair("One").await.open().await;
    let mut activity = desk.varsel.activity();
    let texts = |entries: &Vec<Entry>| {
        let texts = entries.iter().map(|entry| entry.text.clone());
        texts.collect::<Vec<_>>()
    };
    let connected = |entries: &Vec<Entry>| texts(entries).contains(&"Phone connected".into());
    timeout(WAIT, activity.wait_for(connected))
        .await
        .unwrap()
        .unwrap();
    let home = desk.varsel.home().unwrap();
    assert_eq!(home.lobby.unwrap().members.len(), 1);
    // League and the lobby were there before Varsel.
    assert_eq!(texts(&home.activity), ["Phone connected"]);
}
