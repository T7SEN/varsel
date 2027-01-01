#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::time::{Duration, Instant};

use varsel_app::pairing::{Guest, PAIRING_TIME, Pairing, Step, Way};
use varsel_app::picture;
use varsel_protocol::{
    Handshake, Identity, Invite, PcIntro, PhoneIntro, code_keys, code_pair_start, qr_pair_start,
};

const SITE: &str = "https://varsel.example";

fn new() -> Identity {
    Identity::generate().unwrap()
}

/// The phone's side, up to where the PC has read its last message.
fn finish(pc: &Identity, guest: &mut Guest, mut phone: Handshake, intro: &[u8]) -> (Step, Vec<u8>) {
    let hello = PcIntro::new(pc, "Desk");
    let mut from_pc = Vec::new();
    loop {
        match guest.read(&phone.write(intro).unwrap(), &hello) {
            Ok(Step::Reply(reply)) => from_pc = phone.read(&reply).unwrap(),
            Ok(done) => return (done, from_pc),
            Err(error) => panic!("{error}"),
        }
    }
}

fn intro(phone: &Identity) -> Vec<u8> {
    serde_json::to_vec(&PhoneIntro::new(phone, "My phone")).unwrap()
}

fn scan(pairing: &Pairing) -> Invite {
    let link = pairing.link(SITE);
    assert_eq!(pairing.link(&format!("{SITE}/")), link);
    let (site, fragment) = link.split_once("/app#").unwrap();
    assert_eq!(site, SITE);
    Invite::from_fragment(fragment).unwrap()
}

#[test]
fn a_scanned_phone_and_the_pc_learn_about_each_other() {
    let (pc, phone) = (new(), new());
    let pairing = Pairing::new(&pc, PAIRING_TIME).unwrap();
    let invite = scan(&pairing);
    let mut guest = pairing.guest(&pc, &invite.slot).unwrap();
    assert_eq!(guest.way(), Way::Qr);

    let start = qr_pair_start(&phone, &invite).unwrap();
    let (step, from_pc) = finish(&pc, &mut guest, start, &intro(&phone));
    let Step::Done { channel, intro } = step else {
        panic!("not done");
    };
    assert_eq!(channel.peer(), phone.noise_public());
    assert_eq!(intro.sign_public(), phone.sign_public());
    assert_eq!(intro.device_name(), "My phone");
    let from_pc: PcIntro = serde_json::from_slice(&from_pc).unwrap();
    assert_eq!(from_pc.pc_id(), &pc.device_id());
    assert_eq!(from_pc.pc_name(), "Desk");
}

#[test]
fn a_typed_code_leads_to_the_same_digits() {
    let (pc, phone) = (new(), new());
    let pairing = Pairing::new(&pc, PAIRING_TIME).unwrap();
    let keys = code_keys(pairing.code()).unwrap();
    let mut guest = pairing.guest(&pc, &keys.slot).unwrap();
    assert_eq!(guest.way(), Way::Code);

    let start = code_pair_start(&phone, &keys).unwrap();
    let (step, _) = finish(&pc, &mut guest, start, &intro(&phone));
    let Step::Done { channel, .. } = step else {
        panic!("not done");
    };
    assert_eq!(channel.four_digits().unwrap().len(), 4);
}

#[test]
fn a_phone_that_does_not_introduce_itself_is_not_paired() {
    let (pc, phone) = (new(), new());
    let pairing = Pairing::new(&pc, PAIRING_TIME).unwrap();
    let invite = scan(&pairing);
    let mut guest = pairing.guest(&pc, &invite.slot).unwrap();
    let mut start = qr_pair_start(&phone, &invite).unwrap();
    let hello = PcIntro::new(&pc, "Desk");
    let Ok(Step::Reply(reply)) = guest.read(&start.write(&intro(&phone)).unwrap(), &hello) else {
        panic!("no reply");
    };
    start.read(&reply).unwrap();
    // Only the last message proves who sent it, so an introduction in the first isn't enough.
    assert!(guest.read(&start.write(b"").unwrap(), &hello).is_err());
}

#[test]
fn an_unknown_slot_gets_nothing() {
    let pc = new();
    let pairing = Pairing::new(&pc, PAIRING_TIME).unwrap();
    assert!(pairing.guest(&pc, "aaaaaaaaaaaaaaaaaaaaaaaaaa").is_none());
}

#[test]
fn a_pairing_lasts_two_minutes() {
    let asked = Instant::now();
    let pairing = Pairing::new(&new(), PAIRING_TIME).unwrap();
    let start = pairing.until() - Duration::from_secs(120);
    assert!(start > asked && start <= Instant::now());
    assert_eq!(pairing.time_left(start), Duration::from_secs(120));
    assert!(!pairing.over(start + Duration::from_secs(119)));
    assert!(pairing.over(start + Duration::from_secs(120)));
    assert_eq!(
        pairing.time_left(start + Duration::from_secs(200)),
        Duration::ZERO
    );
}

#[test]
fn a_player_always_has_a_minute_to_compare_the_digits() {
    let mut pairing = Pairing::new(&new(), PAIRING_TIME).unwrap();
    let start = pairing.until() - PAIRING_TIME;
    pairing.compare(start + Duration::from_secs(5));
    assert!(!pairing.over(start + Duration::from_secs(119)));

    let mut pairing = Pairing::new(&new(), PAIRING_TIME).unwrap();
    let start = pairing.until() - PAIRING_TIME;
    let late = start + Duration::from_secs(118);
    pairing.compare(late);
    assert!(!pairing.over(late + Duration::from_secs(59)));
    assert!(pairing.over(late + Duration::from_secs(60)));
}

#[test]
fn five_failed_tries_end_a_pairing() {
    let mut pairing = Pairing::new(&new(), PAIRING_TIME).unwrap();
    let now = Instant::now();
    for _ in 0..4 {
        pairing.failed();
        assert!(!pairing.over(now));
    }
    pairing.failed();
    assert!(pairing.over(now));
}

/// The picture in light and dark, without the logo and the round corners. This reader needs sharp
/// ones. The phone's tests read the picture as it is.
struct Photo {
    size: usize,
    dark: Vec<bool>,
}

/// How many dots of the photo go into one square of the code.
const SHARP: f64 = 8.0;

fn photo(svg: &str) -> Photo {
    let value = |tag: &str, name: &str| -> Option<String> {
        let (_, rest) = tag.split_once(&format!(" {name}=\""))?;
        Some(rest.split_once('"')?.0.to_owned())
    };
    let number = |tag: &str, name: &str| -> f64 {
        value(tag, name).map_or(0.0, |it| it.parse().expect("a number"))
    };
    let view = value(svg, "viewBox").unwrap();
    let view: Vec<f64> = view.split(' ').map(|it| it.parse().unwrap()).collect();
    let size = (view[2] * SHARP) as usize;
    let mut dark = vec![false; size * size];
    // A shape without a color of its own has the one of the group it's in.
    let mut group = String::new();
    for tag in svg.split('<') {
        if tag.starts_with("g ") {
            group = value(tag, "fill").unwrap_or_default();
        }
        if !tag.starts_with("rect ") {
            continue;
        }
        let fill = value(tag, "fill").unwrap_or_else(|| group.clone());
        let is_dark = fill != "url(#plate)";
        let [left, top] = ["x", "y"].map(|name| number(tag, name));
        let [width, height] = ["width", "height"].map(|name| number(tag, name));
        for (at, dot) in dark.iter_mut().enumerate() {
            let x = ((at % size) as f64 + 0.5) / SHARP + view[0] - left;
            let y = ((at / size) as f64 + 0.5) / SHARP + view[1] - top;
            if (0.0..width).contains(&x) && (0.0..height).contains(&y) {
                *dot = is_dark;
            }
        }
    }
    Photo { size, dark }
}

fn read(svg: &str) -> String {
    let Photo { size, dark } = photo(svg);
    let mut photo = rqrr::PreparedImage::prepare_from_bitmap(size, size, |x, y| dark[y * size + x]);
    let grids = photo.detect_grids();
    let grid = grids.first().expect("a code in the photo");
    grid.decode().expect("a code that can be read").1
}

#[test]
fn the_qr_code_says_the_link() {
    for _ in 0..5 {
        let pairing = Pairing::new(&new(), PAIRING_TIME).unwrap();
        assert_eq!(read(&pairing.qr_svg(SITE).unwrap()), pairing.link(SITE));
    }
}

#[test]
fn the_logo_has_clear_space_all_around() {
    let svg = picture::of(&format!("{SITE}/app#2.{}", "7".repeat(160))).unwrap();
    let Photo { size, dark } = photo(&svg);
    // A ray doesn't come closer than this to the middle, to any side. The logo reaches 3.8 squares.
    let clear = (5.4 * SHARP) as usize;
    let middle = size / 2 - clear..size / 2 + clear;
    for y in middle.clone() {
        for x in middle.clone() {
            assert!(!dark[y * size + x], "a ray is at {x}, {y}");
        }
    }
}

#[test]
fn an_address_too_long_for_a_qr_code_is_no_code() {
    assert_eq!(picture::of(&"https://varsel.example/".repeat(200)), None);
}

#[test]
fn a_longer_address_makes_a_larger_code_that_still_works() {
    let link = format!(
        "https://a-much-longer-name.varsel.example/app#2.{}",
        "7".repeat(160)
    );
    assert_eq!(read(&picture::of(&link).unwrap()), link);
}

/// The phone's tests read this file with the reader that the app has.
#[test]
fn the_picture_for_the_phones_tests_is_the_one_that_varsel_draws() {
    let digits: String = (0..160_u32)
        .map(|at| (at * at % 11 % 10).to_string())
        .collect();
    let svg = picture::of(&format!("{SITE}/app#2.{digits}")).unwrap();
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../phone/e2e/code.svg");
    if std::env::var_os("VARSEL_WRITE").is_some() {
        std::fs::write(file, &svg).unwrap();
    }
    assert!(
        std::fs::read_to_string(file).is_ok_and(|saved| saved == svg),
        "run this test again with VARSEL_WRITE=1"
    );
}
