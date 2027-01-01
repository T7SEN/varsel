//! Saving a report and opening the form for it.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::fs;

use tempfile::TempDir;
use varsel_app::report::{SOURCE, form, save};

#[test]
fn a_report_never_takes_the_place_of_another_file() {
    let folder = TempDir::new().unwrap();
    let names = ["one", "two", "three"].map(|text| {
        let path = save(folder.path(), text.as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
        path.file_name().unwrap().to_str().unwrap().to_owned()
    });
    let expected = [
        "varsel-report.zip",
        "varsel-report (2).zip",
        "varsel-report (3).zip",
    ];
    assert_eq!(names, expected);
}

#[test]
fn the_form_is_always_varsels_own() {
    let address = form("template=problem.yml&when=Just+now&versions=Varsel%200.1.0").unwrap();
    let start = "https://github.com/T7SEN/varsel/issues/new?template=problem.yml&";
    assert!(address.starts_with(start), "{address}");
    // The link to the source code in About goes to the same place.
    assert!(address.starts_with(&format!("{SOURCE}/")), "{address}");
    for bad in ["a b", "a\"b", "a#b", "a\\b", "a\nb", "a/../b", "\u{e9}"] {
        assert_eq!(form(bad), None, "{bad}");
    }
}
