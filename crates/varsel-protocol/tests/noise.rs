#![allow(clippy::unwrap_used)]

use varsel_protocol::*;

/// Passes messages back and forth until both sides are done.
fn connect(mut phone: Handshake, mut pc: Handshake) -> Result<(Channel, Channel)> {
    while !(phone.done() && pc.done()) {
        pc.read(&phone.write(b"")?)?;
        if !phone.done() {
            phone.read(&pc.write(b"")?)?;
        }
    }
    Ok((phone.finish()?, pc.finish()?))
}

fn session(phone: &Identity, pc: &Identity) -> (Channel, Channel) {
    let start = session_start(phone, &pc.noise_public()).unwrap();
    connect(start, session_answer(pc).unwrap()).unwrap()
}

#[test]
fn a_session_round_trips_both_ways() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let (mut on_phone, mut on_pc) = session(&phone, &pc);
    for text in [&b"accept"[..], b"", b"again"] {
        assert_eq!(on_pc.open(&on_phone.seal(text).unwrap()).unwrap(), text);
        assert_eq!(on_phone.open(&on_pc.seal(text).unwrap()).unwrap(), text);
    }
}

#[test]
fn each_side_learns_who_the_other_is() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let (on_phone, on_pc) = session(&phone, &pc);
    assert_eq!(on_phone.peer(), pc.noise_public());
    assert_eq!(on_pc.peer(), phone.noise_public());
}

#[test]
fn every_connection_has_fresh_keys() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let first = session(&phone, &pc).0.seal(b"accept").unwrap();
    let second = session(&phone, &pc).0.seal(b"accept").unwrap();
    assert_ne!(first, second);
}

#[test]
fn a_message_from_an_older_session_is_refused() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let old = session(&phone, &pc).0.seal(b"accept").unwrap();
    assert!(session(&phone, &pc).1.open(&old).is_err());
}

#[test]
fn a_replayed_skipped_or_changed_message_is_refused() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let (mut on_phone, mut on_pc) = session(&phone, &pc);
    let first = on_phone.seal(b"one").unwrap();
    let second = on_phone.seal(b"two").unwrap();
    assert!(on_pc.open(&second).is_err(), "skipped");
    let mut changed = first.clone();
    changed[0] ^= 1;
    assert!(on_pc.open(&changed).is_err(), "changed");
    assert_eq!(on_pc.open(&first).unwrap(), b"one");
    assert!(on_pc.open(&first).is_err(), "replayed");
    assert_eq!(on_pc.open(&second).unwrap(), b"two");
}

#[test]
fn the_wrong_pc_key_fails_the_handshake() {
    let phone = Identity::generate().unwrap();
    let (pc, other) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let start = session_start(&phone, &other.noise_public()).unwrap();
    assert!(connect(start, session_answer(&pc).unwrap()).is_err());
}

#[test]
fn a_replayed_first_message_never_counts_as_done() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let mut start = session_start(&phone, &pc.noise_public()).unwrap();
    let recorded = start.write(b"").unwrap();
    let mut first = session_answer(&pc).unwrap();
    first.read(&recorded).unwrap();
    start.read(&first.write(b"").unwrap()).unwrap();
    let proof = start.write(b"").unwrap();
    first.read(&proof).unwrap();
    assert!(first.done());

    let mut again = session_answer(&pc).unwrap();
    again.read(&recorded).unwrap();
    again.write(b"").unwrap();
    assert!(!again.done());
    assert!(again.read(&proof).is_err());
    assert!(again.finish().is_err());
}

#[test]
fn messages_out_of_turn_are_refused_without_harm() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let mut start = session_start(&phone, &pc.noise_public()).unwrap();
    let mut answer = session_answer(&pc).unwrap();
    assert!(answer.write(b"").is_err());
    assert!(start.read(b"").is_err());
    assert!(connect(start, answer).is_ok());
}

#[test]
fn an_unfinished_handshake_gives_no_channel() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let mut start = session_start(&phone, &pc.noise_public()).unwrap();
    start.write(b"").unwrap();
    assert!(!start.done());
    assert!(start.finish().is_err());
}

#[test]
fn a_message_too_long_to_send_is_an_error() {
    let (phone, pc) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let (mut on_phone, mut on_pc) = session(&phone, &pc);
    let longest = vec![7; MAX_MESSAGE];
    let sealed = on_phone.seal(&longest).unwrap();
    assert_eq!(on_pc.open(&sealed).unwrap(), longest);
    assert!(on_phone.seal(&vec![7; MAX_MESSAGE + 1]).is_err());
    assert!(on_pc.open(&vec![7; 10_000_000]).is_err());
    // The relay takes 64 KiB at most, and puts a 16-byte address in front.
    assert!(sealed.len() + 16 < 64 * 1024);
}

#[test]
fn a_saved_identity_is_the_same_identity() {
    let made = Identity::generate().unwrap();
    let loaded = Identity::from_bytes(&made.to_bytes());
    assert_eq!(loaded.noise_public(), made.noise_public());
    assert_eq!(loaded.sign_public(), made.sign_public());
    assert_eq!(loaded.device_id(), made.device_id());
    assert_eq!(loaded.sign(b"hello"), made.sign(b"hello"));
}

#[test]
fn an_identity_matches_published_test_values() {
    let hex = |text: &str| data_encoding::HEXLOWER.decode(text.as_bytes()).unwrap();
    // The first key is from RFC 7748, section 6.1. The second is from RFC 8032, section 7.1.
    let private = [
        "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
        "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    ];
    let public = [
        "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    ];
    let made = Identity::from_bytes(&hex(&private.concat()).try_into().unwrap());
    assert_eq!(made.noise_public().to_vec(), hex(public[0]));
    assert_eq!(made.sign_public().to_vec(), hex(public[1]));
    assert_eq!(made.device_id().as_str(), "eh7ddx5bksrgcytl7bkai36se4");
}

#[test]
fn a_device_id_is_short_plain_text() {
    let id = Identity::generate().unwrap().device_id();
    assert_eq!(id.as_str().len(), 26);
    let plain = |c: char| c.is_ascii_lowercase() || ('2'..='7').contains(&c);
    assert!(id.as_str().chars().all(plain), "{id:?}");
}

#[test]
fn debug_output_hides_private_keys() {
    let made = Identity::generate().unwrap();
    assert!(format!("{made:?}").contains(made.device_id().as_str()));
    let private = data_encoding::HEXLOWER.encode(&made.to_bytes()[..4]);
    assert!(!format!("{made:?}").contains(&private));
    assert!(!format!("{made:?}").contains('['));
}
