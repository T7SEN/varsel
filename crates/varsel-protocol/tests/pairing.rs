#![allow(clippy::unwrap_used)]

use proptest::prelude::*;
use varsel_protocol::*;

fn new() -> Identity {
    Identity::generate().unwrap()
}

/// Runs a pairing with the real introductions. Returns what each side read.
fn pair(mut phone: Handshake, mut pc: Handshake) -> Result<(Channel, Channel, Vec<Vec<u8>>)> {
    let mut read = Vec::new();
    while !(phone.done() && pc.done()) {
        read.push(pc.read(&phone.write(b"from the phone")?)?);
        if !phone.done() {
            read.push(phone.read(&pc.write(b"from the PC")?)?);
        }
    }
    Ok((phone.finish()?, pc.finish()?, read))
}

#[test]
fn a_qr_invite_round_trips_through_the_address() {
    let pc = new();
    let invite = Invite::new(&pc).unwrap();
    let fragment = invite.to_fragment();
    // A QR code holds digits in the least space.
    let (version, digits) = fragment.split_once('.').unwrap();
    assert_eq!((version, digits.len()), ("2", 160));
    assert!(digits.bytes().all(|it| it.is_ascii_digit()), "{fragment}");

    for text in [fragment.clone(), format!("#{fragment}")] {
        let read = Invite::from_fragment(&text).unwrap();
        assert_eq!(read.pc_public, pc.noise_public());
        assert_eq!(read.slot, invite.slot);
        assert_eq!(read.key, invite.key);
    }
}

#[test]
fn an_invite_is_always_written_the_same_way() {
    // Phones and PCs with different versions of Varsel have to agree on this.
    let text = format!("2.{:020}{}{}", 1, "0".repeat(120), u64::MAX);
    let read = Invite::from_fragment(&text).unwrap();
    assert_eq!(read.pc_public[..9], [0, 0, 0, 0, 0, 0, 0, 1, 0]);
    assert_eq!(read.key[23..], [0, 255, 255, 255, 255, 255, 255, 255, 255]);
    assert_eq!(read.to_fragment(), text);
    assert_eq!(read.slot, "yq3tb5xxn2ipty6m2lqciehtsu");
}

#[test]
fn every_invite_has_a_new_key_and_slot() {
    let pc = new();
    let (first, second) = (Invite::new(&pc).unwrap(), Invite::new(&pc).unwrap());
    assert_ne!(first.key, second.key);
    assert_ne!(first.slot, second.slot);
}

#[test]
fn a_damaged_invite_is_an_error() {
    let good = Invite::new(&new()).unwrap().to_fragment();
    let digits = good.split_once('.').unwrap().1;
    for text in [
        String::new(),
        "#".into(),
        good[..good.len() - 1].into(),
        format!("{good}."),
        format!("{good}0"),
        format!("1.{digits}"),
        format!("2.{}", &digits[20..]),
        format!("2.+{}", &digits[1..]),
        format!("2.é{}", &digits[2..]),
        // More than fits in 8 bytes.
        format!("2.{}{}", "9".repeat(20), &digits[20..]),
    ] {
        assert!(Invite::from_fragment(&text).is_err(), "{text}");
    }
}

#[test]
fn an_invite_from_a_newer_varsel_says_so() {
    let good = Invite::new(&new()).unwrap().to_fragment();
    let newer = good.replacen("2.", "3.", 1);
    assert_eq!(
        Invite::from_fragment(&newer).unwrap_err(),
        Error::NewerInvite
    );
    assert_eq!(Invite::from_fragment("3").unwrap_err(), Error::NewerInvite);
    assert_eq!(Invite::from_fragment("x.y").unwrap_err(), Error::Invite);
}

#[test]
fn qr_pairing_introduces_both_sides() {
    let (phone, pc) = (new(), new());
    let invite = Invite::new(&pc).unwrap();
    let scanned = Invite::from_fragment(&invite.to_fragment()).unwrap();
    let start = qr_pair_start(&phone, &scanned).unwrap();
    let (mut on_phone, mut on_pc, read) =
        pair(start, qr_pair_answer(&pc, &invite).unwrap()).unwrap();
    assert_eq!(read[..2], [&b"from the phone"[..], b"from the PC"]);
    assert_eq!(on_pc.peer(), phone.noise_public());
    let sealed = on_phone.seal(b"hello").unwrap();
    assert_eq!(on_pc.open(&sealed).unwrap(), b"hello");
}

#[test]
fn qr_pairing_with_a_wrong_key_fails() {
    let (phone, pc) = (new(), new());
    let invite = Invite::new(&pc).unwrap();
    let mut guessed = Invite::from_fragment(&invite.to_fragment()).unwrap();
    guessed.key[0] ^= 1;
    let start = qr_pair_start(&phone, &guessed).unwrap();
    assert!(pair(start, qr_pair_answer(&pc, &invite).unwrap()).is_err());
}

#[test]
fn a_phone_with_a_wrong_qr_key_never_counts_as_done() {
    let (phone, pc) = (new(), new());
    let invite = Invite::new(&pc).unwrap();
    let mut guessed = Invite::from_fragment(&invite.to_fragment()).unwrap();
    guessed.key[0] ^= 1;
    let mut start = qr_pair_start(&phone, &guessed).unwrap();
    let mut answer = qr_pair_answer(&pc, &invite).unwrap();
    answer.read(&start.write(b"let me in").unwrap()).unwrap();
    let reply = answer.write(b"").unwrap();
    assert!(start.read(&reply).is_err());

    // The PC has sent everything it has to, but the phone hasn't proved anything yet.
    assert!(!answer.done());
    assert!(answer.read(&[0; 16]).is_err());
    assert!(!answer.done());
    assert!(answer.finish().is_err());
}

#[test]
fn a_new_code_is_easy_to_type() {
    for _ in 0..200 {
        let code = new_code().unwrap();
        assert_eq!(code.len(), 9, "{code}");
        assert_eq!(code.as_bytes()[4], b'-', "{code}");
        let easy = |c: char| "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(c);
        assert!(code.replace('-', "").chars().all(easy), "{code}");
    }
    assert_ne!(new_code().unwrap(), new_code().unwrap());
}

#[test]
fn code_input_ignores_case_spaces_and_the_dash() {
    let keys = code_keys("ABCD-2345").unwrap();
    for typed in ["abcd-2345", "ABCD 2345", " aBcD2345 "] {
        let same = code_keys(typed).unwrap();
        assert_eq!((same.slot, same.key), (keys.slot.clone(), keys.key));
    }
}

#[test]
fn code_keys_match_another_implementation() {
    // Made with: openssl kdf -keylen 48 -kdfopt pass:ABCD2345 -kdfopt salt:varsel-code-v1
    // -kdfopt iter:3 -kdfopt memcost:65536 -kdfopt lanes:1 ARGON2ID
    let keys = code_keys("ABCD-2345").unwrap();
    let key = data_encoding::HEXLOWER.encode(&keys.key);
    assert_eq!(keys.slot, "7vhfdufi77kj735lymvq6xodwi");
    assert_eq!(
        key,
        "095f8bb84f7e85c79ebcd05eddb101a43dfdb670cf79892bf413e2c007382ad7"
    );
}

#[test]
fn a_mistyped_code_is_an_error() {
    // 0, 1, I and O are never used, so they are always a mistake.
    for typed in [
        "",
        "ABCD-234",
        "ABCD-23456",
        "ABCD-2340",
        "ABCI-2345",
        "ABCD-234é",
    ] {
        assert!(code_keys(typed).is_err(), "{typed}");
    }
}

fn pair_by_code() -> (Identity, Identity, Channel, Channel) {
    let (phone, pc) = (new(), new());
    let keys = CodeKeys {
        slot: "slot".into(),
        key: [7; 32],
    };
    let start = code_pair_start(&phone, &keys).unwrap();
    let answer = code_pair_answer(&pc, &keys).unwrap();
    let (on_phone, on_pc, _) = pair(start, answer).unwrap();
    (phone, pc, on_phone, on_pc)
}

#[test]
fn code_pairing_shows_the_same_four_digits_on_both_sides() {
    let (phone, pc, mut on_phone, mut on_pc) = pair_by_code();
    let digits = on_phone.four_digits().unwrap();
    assert_eq!(on_pc.four_digits().unwrap(), digits);
    assert_eq!(digits.len(), 4);
    assert!(digits.bytes().all(|b| b.is_ascii_digit()), "{digits}");
    assert_eq!(on_phone.peer(), pc.noise_public());
    assert_eq!(on_pc.peer(), phone.noise_public());
    let sealed = on_phone.seal(b"hello").unwrap();
    assert_eq!(on_pc.open(&sealed).unwrap(), b"hello");
}

#[test]
fn every_code_pairing_has_new_digits() {
    let digits = || pair_by_code().2.four_digits().unwrap();
    let shown: std::collections::HashSet<_> = (0..20).map(|_| digits()).collect();
    assert!(shown.len() > 15, "{shown:?}");
}

#[test]
fn only_code_pairing_has_digits() {
    let (phone, pc) = (new(), new());
    let invite = Invite::new(&pc).unwrap();
    let start = qr_pair_start(&phone, &invite).unwrap();
    let (on_phone, on_pc, _) = pair(start, qr_pair_answer(&pc, &invite).unwrap()).unwrap();
    assert_eq!((on_phone.four_digits(), on_pc.four_digits()), (None, None));
}

#[test]
fn a_wrong_guess_ends_the_handshake() {
    let (phone, pc) = (new(), new());
    let keys = |key| CodeKeys {
        slot: "slot".into(),
        key: [key; 32],
    };
    let mut answer = code_pair_answer(&pc, &keys(7)).unwrap();
    let mut guess = code_pair_start(&phone, &keys(8)).unwrap();
    assert!(answer.read(&guess.write(b"").unwrap()).is_err());
    let mut right = code_pair_start(&phone, &keys(7)).unwrap();
    assert!(answer.read(&right.write(b"").unwrap()).is_err());
}

#[test]
fn code_pairing_with_one_wrong_character_fails() {
    let (phone, pc) = (new(), new());
    let start = code_pair_start(&phone, &code_keys("ABCD-2346").unwrap()).unwrap();
    let answer = code_pair_answer(&pc, &code_keys("ABCD-2345").unwrap()).unwrap();
    assert!(pair(start, answer).is_err());
}

#[test]
fn introductions_round_trip_and_long_names_are_cut() {
    let phone = new();
    let intro = PhoneIntro::new(&phone, "My phone");
    let sent = serde_json::to_value(&intro).unwrap();
    assert_eq!(sent["deviceName"], "My phone");
    assert!(sent["signPublic"].is_string());
    let read: PhoneIntro = serde_json::from_value(sent).unwrap();
    assert_eq!(read.sign_public(), phone.sign_public());

    let long = "é".repeat(50);
    let cut = "é".repeat(40);
    assert_eq!(PcIntro::new(&phone, &long).pc_name(), cut);
    // The other side's word isn't enough, so names are cut again when read.
    let sent = serde_json::json!({ "pcId": phone.device_id(), "pcName": long });
    let read: PcIntro = serde_json::from_value(sent).unwrap();
    assert_eq!(read.pc_name(), cut);
}

#[test]
fn names_cannot_hide_or_reorder_text() {
    let name = "  My\n\u{202e}pho\u{61c}ne\u{0}\u{200b}\u{2028}\u{ad}\u{3164}\u{e0041} ";
    assert_eq!(PhoneIntro::new(&new(), name).device_name(), "Myphone");
    assert_eq!(PhoneIntro::new(&new(), "محمد 📱").device_name(), "محمد 📱");
}

#[test]
fn a_device_without_a_name_gets_one() {
    for name in ["", "   ", "\u{200b}\u{3164}"] {
        assert_eq!(PhoneIntro::new(&new(), name).device_name(), "Phone");
        assert_eq!(PcIntro::new(&new(), name).pc_name(), "PC");
    }
}

#[test]
fn a_bad_introduction_is_an_error() {
    let id = new().device_id();
    for sent in [
        serde_json::json!({ "signPublic": "abc", "deviceName": "x" }),
        serde_json::json!({ "signPublic": "", "deviceName": "x" }),
        serde_json::json!({ "deviceName": "x" }),
    ] {
        assert!(serde_json::from_value::<PhoneIntro>(sent).is_err());
    }
    for sent in [
        serde_json::json!({ "pcId": "../x", "pcName": "x" }),
        serde_json::json!({ "pcId": id.as_str().to_uppercase(), "pcName": "x" }),
    ] {
        assert!(serde_json::from_value::<PcIntro>(sent).is_err());
    }
}

#[test]
fn debug_output_hides_one_time_keys() {
    let invite = Invite::new(&new()).unwrap();
    let keys = code_keys("ABCD-2345").unwrap();
    for (shown, key) in [
        (format!("{invite:?}"), invite.key),
        (format!("{keys:?}"), keys.key),
    ] {
        assert!(!shown.contains(&format!("{:?}", key)), "{shown}");
        assert!(shown.contains("Secret(..)"), "{shown}");
    }
}

fn every_handshake() -> Vec<Handshake> {
    let (me, pc) = (new(), new());
    let invite = Invite::new(&pc).unwrap();
    let keys = CodeKeys {
        slot: "slot".into(),
        key: [7; 32],
    };
    let mut started = vec![
        session_start(&me, &pc.noise_public()).unwrap(),
        qr_pair_start(&me, &invite).unwrap(),
        code_pair_start(&me, &keys).unwrap(),
    ];
    for handshake in &mut started {
        handshake.write(b"").unwrap();
    }
    started.extend([
        session_answer(&pc).unwrap(),
        qr_pair_answer(&pc, &invite).unwrap(),
        code_pair_answer(&pc, &keys).unwrap(),
    ]);
    started
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn any_text_as_an_invite_never_panics(text in "\\PC{0,300}") {
        let _ = Invite::from_fragment(&text);
    }

    #[test]
    fn a_cut_or_padded_invite_never_panics(cut in 0usize..170, extra in "[0-9.#]{0,20}") {
        let good = Invite::new(&new()).unwrap().to_fragment();
        let text = format!("{}{extra}", &good[..cut.min(good.len())]);
        if let Ok(read) = Invite::from_fragment(&text) {
            prop_assert_eq!(read.to_fragment(), text);
        }
    }

    #[test]
    fn any_bytes_in_a_handshake_are_refused(bytes in prop::collection::vec(any::<u8>(), 0..400)) {
        for mut handshake in every_handshake() {
            prop_assert!(handshake.read(&bytes).is_err());
        }
    }
}

#[test]
fn a_cut_or_changed_handshake_message_is_refused() {
    let (phone, pc) = (new(), new());
    let mut start = session_start(&phone, &pc.noise_public()).unwrap();
    let first = start.write(b"hi").unwrap();
    let refused = |message: &[u8]| session_answer(&pc).unwrap().read(message).is_err();
    assert!(!refused(&first));
    for at in 0..first.len() {
        assert!(refused(&first[..at]), "cut at {at}");
        let mut changed = first.clone();
        changed[at] ^= 1;
        assert!(refused(&changed), "changed at {at}");
    }
}

#[test]
fn an_oversized_handshake_message_is_refused() {
    for mut handshake in every_handshake() {
        assert!(handshake.read(&vec![0; 70_000]).is_err());
    }
}
