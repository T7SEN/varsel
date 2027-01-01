//! Runs in a real browser: `wasm-pack test --headless --chrome crates/varsel-wasm`.
#![cfg(target_arch = "wasm32")]
#![allow(clippy::unwrap_used)]

use varsel_wasm::*;
use wasm_bindgen_test::{wasm_bindgen_test, wasm_bindgen_test_configure};

wasm_bindgen_test_configure!(run_in_browser);

fn connect(mut phone: Handshake, mut pc: Handshake) -> Result<(Channel, Channel), String> {
    while !(phone.done() && pc.done()) {
        pc.read(&phone.write(b"")?)?;
        if !phone.done() {
            phone.read(&pc.write(b"")?)?;
        }
    }
    Ok((phone.finish()?, pc.finish()?))
}

#[wasm_bindgen_test]
fn a_session_round_trips_both_ways() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let start = Handshake::session_start(&phone, &pc.noise_public()).unwrap();
    let (mut on_phone, mut on_pc) =
        connect(start, Handshake::session_answer(&pc).unwrap()).unwrap();
    assert_eq!(on_phone.peer(), pc.noise_public());
    let sealed = on_phone.seal(b"accept").unwrap();
    assert_eq!(on_pc.open(&sealed).unwrap(), b"accept");
    assert!(on_pc.open(&sealed).is_err(), "replayed");
    let sealed = on_pc.seal(b"confirmed").unwrap();
    assert_eq!(on_phone.open(&sealed).unwrap(), b"confirmed");
}

#[wasm_bindgen_test]
fn the_wrong_pc_key_fails_the_handshake() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let start = Handshake::session_start(&phone, &phone.noise_public()).unwrap();
    assert!(connect(start, Handshake::session_answer(&pc).unwrap()).is_err());
}

#[wasm_bindgen_test]
fn code_pairing_shows_the_same_four_digits_on_both_sides() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let keys = code_keys("abcd 2345").unwrap();
    // The same slot as on the PC, which checks it against another implementation.
    assert_eq!(keys.slot(), "7vhfdufi77kj735lymvq6xodwi");
    let start = Handshake::code_pair_start(&phone, &keys).unwrap();
    let answer = Handshake::code_pair_answer(&pc, &keys).unwrap();
    let (on_phone, on_pc) = connect(start, answer).unwrap();
    let digits = on_phone.four_digits();
    assert_eq!(digits.as_ref().unwrap().len(), 4);
    assert_eq!(digits, on_pc.four_digits());

    let start = Handshake::code_pair_start(&phone, &code_keys("ABCD-2346").unwrap()).unwrap();
    assert!(connect(start, Handshake::code_pair_answer(&pc, &keys).unwrap()).is_err());
}

#[wasm_bindgen_test]
fn a_scanned_invite_pairs_with_the_pc() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let shown = Invite::create(&pc).unwrap();
    let scanned = Invite::from_fragment(&shown.to_fragment()).unwrap();
    assert_eq!(scanned.pc_public(), pc.noise_public());
    assert_eq!(scanned.slot(), shown.slot());
    let start = Handshake::qr_pair_start(&phone, &scanned).unwrap();
    let answer = Handshake::qr_pair_answer(&pc, &shown).unwrap();
    assert!(connect(start, answer).is_ok());
}

#[wasm_bindgen_test]
fn a_saved_identity_is_the_same_identity() {
    let made = Identity::generate().unwrap();
    let loaded = Identity::from_bytes(&made.to_bytes()).unwrap();
    assert_eq!(loaded.device_id(), made.device_id());
    assert_eq!(loaded.sign(b"hello"), made.sign(b"hello"));
    let intro = String::from_utf8(loaded.intro("My phone").unwrap()).unwrap();
    assert!(intro.contains(r#""deviceName":"My phone""#), "{intro}");
}

#[wasm_bindgen_test]
fn bad_input_is_an_error_and_never_a_crash() {
    assert!(Identity::from_bytes(&[0; 63]).is_err());
    let me = Identity::generate().unwrap();
    assert!(Handshake::session_start(&me, &[1; 31]).is_err());
    assert!(
        Handshake::session_answer(&me)
            .unwrap()
            .read(b"junk")
            .is_err()
    );
    assert_eq!(
        Invite::from_fragment("#hello").err().unwrap(),
        "this isn't a Varsel pairing code"
    );
}
