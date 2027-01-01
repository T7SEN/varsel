//! What the window can do with a report: save it, and open the form where the player sends it.

use std::fs::OpenOptions;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

const NAME: &str = "varsel-report";
/// Where Varsel's source code is.
pub const SOURCE: &str = "https://github.com/T7SEN/varsel";
/// More than anyone keeps in their Downloads folder.
const MOST: u32 = 1000;

/// Saves the zip in this folder and returns where it is. It never replaces a file.
pub fn save(folder: &Path, zip: &[u8]) -> io::Result<PathBuf> {
    for number in 1..=MOST {
        let name = match number {
            1 => format!("{NAME}.zip"),
            _ => format!("{NAME} ({number}).zip"),
        };
        let path = folder.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => return file.write_all(zip).map(|()| path),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

/// The address of the form with some fields filled in. The page only gives those, so it can't
/// open anything else.
pub fn form(fields: &str) -> Option<String> {
    let plain = |c: char| c.is_ascii_alphanumeric() || "=&%+-._*".contains(c);
    fields
        .chars()
        .all(plain)
        .then(|| format!("{SOURCE}/issues/new?{fields}"))
}
