//! Match alerts, read back the way a phone does.

#![allow(clippy::unwrap_used)]

use data_encoding::BASE64URL_NOPAD;
use serde_json::{Value, json};
use varsel_core::{Alert, AlertError, AlertResult, alert_result, build_alert};
use varsel_protocol::{AlertKind, Identity, MomentId, PushAddress};
use web_push_native::decrypt;
use web_push_native::p256::SecretKey;
use web_push_native::p256::elliptic_curve::{Generate, sec1::ToSec1Point};

/// What a phone's browser keeps, and what it tells the PC.
struct Phone {
    private: SecretKey,
    auth: [u8; 16],
}

impl Phone {
    fn new() -> Self {
        Self {
            private: SecretKey::generate(),
            auth: [7; 16],
        }
    }

    fn address(&self) -> PushAddress {
        let public = self.private.public_key().to_sec1_point(false);
        PushAddress {
            endpoint: "https://fcm.googleapis.com/fcm/send/abc".into(),
            p256dh: BASE64URL_NOPAD.encode(public.as_bytes()),
            auth: BASE64URL_NOPAD.encode(&self.auth),
        }
    }

    fn read(&self, body: Vec<u8>) -> Value {
        let text = decrypt(body, &self.private, &self.auth).unwrap();
        serde_json::from_slice(&text).unwrap()
    }
}

fn alert(kind: AlertKind) -> Alert {
    Alert {
        kind,
        pc: Identity::from_bytes(&[7; 64]).device_id(),
        moment: MomentId("ready-check-4".into()),
    }
}

/// The whole content is compared, so a Riot ID or a name can't be added without failing here.
#[test]
fn alert_body_decrypts_with_the_phone_keys_and_contains_no_riot_id_or_player_name() {
    let phone = Phone::new();
    let body = build_alert(&phone.address(), &alert(AlertKind::Match)).unwrap();
    assert_eq!(
        phone.read(body),
        json!({
            "kind": "match",
            "pc": "72asyextvngonlc5w2nmguxzay",
            "moment": "ready-check-4",
            "title": "Match found",
            "text": "Tap to accept. You have a few seconds.",
        })
    );

    let body = build_alert(&phone.address(), &alert(AlertKind::Test)).unwrap();
    let test = phone.read(body);
    assert_eq!(test["kind"], "test");
    assert_eq!(test["title"], "Test alert");
    assert_eq!(test["text"], "Alerts work on this phone.");
}

#[test]
fn only_that_phone_can_read_it() {
    let (phone, other) = (Phone::new(), Phone::new());
    let body = build_alert(&phone.address(), &alert(AlertKind::Match)).unwrap();
    assert!(decrypt(body.clone(), &other.private, &phone.auth).is_err());
    assert!(decrypt(body, &phone.private, &[8; 16]).is_err());
}

#[test]
fn every_alert_is_encrypted_afresh() {
    let phone = Phone::new();
    let make = || build_alert(&phone.address(), &alert(AlertKind::Match)).unwrap();
    assert_ne!(make()[..86], make()[..86]);
}

/// They see the length, and could tell a match from an invite by it.
#[test]
fn every_kind_of_alert_is_as_long_as_the_others() {
    let phone = Phone::new();
    let length = |kind| build_alert(&phone.address(), &alert(kind)).unwrap().len();
    let kinds = [AlertKind::Invite, AlertKind::Turn, AlertKind::Test];
    let first = length(AlertKind::Match);
    assert!(kinds.into_iter().all(|kind| length(kind) == first));
}

/// The alert services refuse more than 4096 bytes. The relay does too.
#[test]
fn the_largest_alert_fits() {
    let mut largest = alert(AlertKind::Match);
    largest.moment = MomentId("m".repeat(64));
    let body = build_alert(&Phone::new().address(), &largest).unwrap();
    assert!(body.len() <= 4096 / 2, "{}", body.len());
}

/// The example from RFC 8291, so this isn't only the library agreeing with itself.
#[test]
fn the_encryption_is_the_one_browsers_use() {
    let read = |text: &str| BASE64URL_NOPAD.decode(text.as_bytes()).unwrap();
    let private = read("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94");
    let body = read(concat!(
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLoc",
        "InmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLV",
        "WGNWQexSgSxsj_Qulcy4a-fN",
    ));
    let auth = read("BTBZMqHH6r4Tts7J_aSIgg").try_into().unwrap();
    let text = decrypt(body, &SecretKey::from_slice(&private).unwrap(), &auth).unwrap();
    assert_eq!(text, b"When I grow up, I want to be a watermelon");
}

#[test]
fn an_unusable_address_is_an_error() {
    let good = Phone::new().address();
    let with = |p256dh: &str, auth: &str| PushAddress {
        endpoint: good.endpoint.clone(),
        p256dh: p256dh.into(),
        auth: auth.into(),
    };
    let off_curve = BASE64URL_NOPAD.encode(&[[4].as_slice(), &[1; 64]].concat());
    let long = BASE64URL_NOPAD.encode(&[7; 17]);
    for address in [
        with("", &good.auth),
        with("not a key", &good.auth),
        with(&off_curve, &good.auth),
        with(&good.p256dh, ""),
        with(&good.p256dh, &long),
        with(&good.p256dh, "not a key"),
    ] {
        let built = build_alert(&address, &alert(AlertKind::Match));
        assert_eq!(built, Err(AlertError::Address), "{address:?}");
    }
}

#[test]
fn a_gone_address_is_told_apart_from_a_failed_alert() {
    for status in [200, 201, 202] {
        assert_eq!(alert_result(status), AlertResult::Sent, "{status}");
    }
    for status in [404, 410] {
        assert_eq!(alert_result(status), AlertResult::Gone, "{status}");
    }
    // 0 is the relay saying it couldn't send it.
    for status in [0, 429, 500, 503] {
        assert_eq!(alert_result(status), AlertResult::Failed, "{status}");
    }
    for status in [199, 302, 400, 401, 403, 413] {
        assert_eq!(alert_result(status), AlertResult::Refused, "{status}");
    }
}
