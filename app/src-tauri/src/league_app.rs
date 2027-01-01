//! Opens League the way its own shortcut does. Since 2026 that's its page in the Riot Client, where
//! the player clicks Play.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs, io};

use serde_json::Value;
use windows_sys::Win32::System::Threading::NORMAL_PRIORITY_CLASS;

/// Where Riot writes down where its client is installed.
const INSTALLS: &str = r"Riot Games\RiotClientInstalls.json";
const PROGRAM: &str = "RiotClientServices.exe";

/// `None` if League isn't on this PC, as far as Riot's own list knows.
fn program(data: &Path) -> Option<PathBuf> {
    let list = fs::read(data.join(INSTALLS)).ok()?;
    let list: Value = serde_json::from_slice(&list).ok()?;
    let places = ["rc_live", "rc_default"].into_iter();
    let mut places = places
        .filter_map(|name| list[name].as_str())
        .map(PathBuf::from);
    places.find(|place| {
        let name = place.file_name().unwrap_or_default();
        place.is_absolute() && name.eq_ignore_ascii_case(PROGRAM) && place.is_file()
    })
}

/// League itself comes later, after a click on Play.
pub fn open() -> io::Result<()> {
    let data = env::var_os("ProgramData").map(PathBuf::from);
    let program = data.and_then(|data| program(&data));
    let program = program.ok_or(io::ErrorKind::NotFound)?;
    start(&program).spawn()?;
    Ok(())
}

pub(crate) fn start(program: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .args([
            "--launch-product=league_of_legends",
            "--launch-patchline=live",
        ])
        .current_dir(program.parent().unwrap_or(program))
        // Varsel can be at low priority, and whatever it starts would inherit that, even the game.
        .creation_flags(NORMAL_PRIORITY_CLASS);
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn installs(folder: &TempDir, list: &Value) {
        fs::create_dir_all(folder.path().join("Riot Games")).unwrap();
        fs::write(folder.path().join(INSTALLS), list.to_string()).unwrap();
    }

    #[test]
    fn finds_the_client_that_riot_lists() {
        let folder = TempDir::new().unwrap();
        assert_eq!(program(folder.path()), None);
        let there = folder.path().join(PROGRAM);
        installs(
            &folder,
            &json!({ "rc_live": there, "rc_default": "C:/gone/RiotClientServices.exe" }),
        );
        assert_eq!(program(folder.path()), None);
        fs::write(&there, "").unwrap();
        assert_eq!(program(folder.path()).as_ref(), Some(&there));
        installs(
            &folder,
            &json!({ "rc_live": "C:/gone/RiotClientServices.exe", "rc_default": there }),
        );
        assert_eq!(program(folder.path()), Some(there));
    }

    #[test]
    fn starts_nothing_else() {
        let folder = TempDir::new().unwrap();
        let other = folder.path().join("something-else.exe");
        fs::write(&other, "").unwrap();
        for list in [
            json!({ "rc_live": other }),
            json!({ "rc_live": PROGRAM }),
            json!({ "rc_live": 3 }),
            json!([]),
        ] {
            installs(&folder, &list);
            assert_eq!(program(folder.path()), None, "{list}");
        }
    }
}
