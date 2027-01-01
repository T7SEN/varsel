//! The relay checks who is connecting. It has the same sample in `relay/test/auth.test.ts`, so
//! a change on one side alone fails a test.

use data_encoding::BASE64URL_NOPAD;
use varsel_protocol::Identity;

const NONCE: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

#[test]
fn the_relay_can_check_this_signature() {
    let me = Identity::from_bytes(&[7; 64]);
    let id = me.device_id();
    let signature = me.sign(format!("varsel-relay-v1{NONCE}{}", id.as_str()).as_bytes());

    assert_eq!(
        BASE64URL_NOPAD.encode(&me.sign_public()),
        "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw"
    );
    assert_eq!(id.as_str(), "72asyextvngonlc5w2nmguxzay");
    assert_eq!(
        BASE64URL_NOPAD.encode(&signature),
        "HvyF8wQg5-DImW2t3JCh-avWwZMV1ij7LpW5e1jzzuvL3u1YzWA9iUKG0Jo_roT3C51hMFdDAE2DvYJCw9dcBA"
    );
}
