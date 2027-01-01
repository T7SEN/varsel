#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::fs;

use tempfile::TempDir;
use varsel_app::store::{Found, Phone, Store, StoreError, Wants};
use varsel_protocol::{Identity, PushAddress};

const FILE: &str = "varsel.dat";

fn phone(name: &str) -> Phone {
    let id = Identity::generate().unwrap();
    Phone {
        name: name.into(),
        named: false,
        sign_public: id.sign_public(),
        noise_public: id.noise_public(),
        address: Some(PushAddress {
            endpoint: "https://alerts.example/secret-address".into(),
            p256dh: "key".into(),
            auth: "auth".into(),
        }),
        wants: Wants {
            match_found: true,
            invites: false,
            turns: true,
        },
        last_seen: Some(1_798_000_000),
    }
}

fn contains(bytes: &[u8], part: &[u8]) -> bool {
    bytes.windows(part.len()).any(|window| window == part)
}

#[test]
fn keys_and_phones_survive_a_restart() {
    let folder = TempDir::new().unwrap();
    let (mut store, found) = Store::open(folder.path()).unwrap();
    assert_eq!(found, Found::Nothing);
    let keys = store.identity().to_bytes();
    let mine = phone("My phone");
    store.change(|phones| phones.push(mine.clone())).unwrap();
    drop(store);

    let (store, found) = Store::open(folder.path()).unwrap();
    assert_eq!(found, Found::Saved);
    assert_eq!(store.identity().to_bytes(), keys);
    assert_eq!(store.phones(), [mine]);
}

#[test]
fn keys_are_saved_before_any_phone_is_paired() {
    let folder = TempDir::new().unwrap();
    let (store, _) = Store::open(folder.path()).unwrap();
    let (again, found) = Store::open(folder.path()).unwrap();
    assert_eq!(found, Found::Saved);
    assert_eq!(again.identity().to_bytes(), store.identity().to_bytes());
}

#[test]
fn nothing_private_can_be_read_from_the_file() {
    let folder = TempDir::new().unwrap();
    let (mut store, _) = Store::open(folder.path()).unwrap();
    store
        .change(|phones| phones.push(phone("My phone")))
        .unwrap();

    let keys = store.identity().to_bytes();
    let written = data_encoding::BASE64URL_NOPAD.encode(&keys);
    let bytes = fs::read(folder.path().join(FILE)).unwrap();
    for private in [
        &keys[..32],
        &keys[32..],
        written.as_bytes(),
        b"My phone",
        b"secret-address",
    ] {
        assert!(!contains(&bytes, private));
    }
}

#[test]
fn a_damaged_file_is_kept_and_varsel_starts_again() {
    let folder = TempDir::new().unwrap();
    let (store, _) = Store::open(folder.path()).unwrap();
    let path = folder.path().join(FILE);
    let mut bytes = fs::read(&path).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 1;
    fs::write(&path, &bytes).unwrap();

    let (new, found) = Store::open(folder.path()).unwrap();
    assert_eq!(found, Found::Damaged);
    assert_ne!(new.identity().to_bytes(), store.identity().to_bytes());
    assert!(new.phones().is_empty());
    assert_eq!(
        fs::read(folder.path().join("varsel.dat.damaged")).unwrap(),
        bytes
    );
}

#[test]
fn a_file_that_cannot_be_read_right_now_is_left_alone() {
    let folder = TempDir::new().unwrap();
    // Reading a folder as a file fails, but not because it's missing.
    fs::create_dir(folder.path().join(FILE)).unwrap();
    let error = Store::open(folder.path()).err();
    assert!(matches!(error, Some(StoreError::Read(_))), "{error:?}");
    assert!(folder.path().join(FILE).is_dir());
}

#[test]
fn a_change_that_cannot_be_saved_does_not_count() {
    let folder = TempDir::new().unwrap();
    let (mut store, _) = Store::open(folder.path()).unwrap();
    // Something is in the way of the new file.
    fs::create_dir(folder.path().join("varsel.dat.new")).unwrap();
    let error = store.change(|phones| phones.push(phone("My phone")));
    assert!(matches!(error, Err(StoreError::Write(_))), "{error:?}");
    assert!(store.phones().is_empty());
}
