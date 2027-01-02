//! Starting with Windows. The entry is only for this Windows user, even if Varsel runs as
//! administrator. Otherwise a normal Varsel couldn't take it back.

use std::path::{Path, PathBuf};
use std::{fs, io};

use windows_registry::{CURRENT_USER, Type};

const WINDOWS: &str = r"Software\Microsoft\Windows\CurrentVersion";
/// How Task Manager writes that an entry is on.
const ON: [u8; 12] = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

pub struct Autostart {
    /// The registry key with the lists.
    windows: String,
    name: String,
    program: PathBuf,
    /// Exists while the player wants this. Installing a new version by hand first takes the old
    /// one away, together with its entry.
    wanted: PathBuf,
}

impl Autostart {
    pub fn new(name: &str, program: PathBuf, folder: &Path) -> Self {
        Self::at(WINDOWS, name, program, folder)
    }

    fn at(windows: &str, name: &str, program: PathBuf, folder: &Path) -> Self {
        Self {
            windows: windows.into(),
            name: name.into(),
            program,
            wanted: folder.join("start-with-windows"),
        }
    }

    pub fn is_on(&self) -> bool {
        // Task Manager leaves the entry and only marks it. The mark ends with when that was.
        let off = CURRENT_USER
            .open(self.marks())
            .and_then(|marks| marks.get_value(&self.name))
            .is_ok_and(|mark| mark.iter().rev().take(8).any(|byte| *byte != 0));
        self.exists() && !off
    }

    pub fn set(&self, on: bool) -> io::Result<()> {
        if on {
            self.add()?;
            fs::write(&self.wanted, "")
        } else {
            match fs::remove_file(&self.wanted) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            if self.exists() {
                let list = CURRENT_USER.options().write().open(self.list())?;
                list.remove_value(&self.name)?;
            }
            Ok(())
        }
    }

    /// For every start of Varsel. The very `first` one turns this on, because a phone only reaches
    /// a PC that Varsel runs on. Later ones put back an entry that went away with an old version.
    /// One that was turned off in Task Manager is still there, and stays off.
    pub fn begin(&self, first: bool) {
        if (first || self.wanted.exists()) && !self.exists() {
            // The switch in the settings shows whether it worked.
            let _ = self.set(true);
        }
    }

    fn add(&self) -> io::Result<()> {
        let program = format!("\"{}\"", self.program.display());
        let list = CURRENT_USER.create(self.list())?;
        list.set_string(&self.name, program)?;
        let marks = CURRENT_USER.create(self.marks())?;
        Ok(marks.set_bytes(&self.name, Type::Bytes, &ON)?)
    }

    fn exists(&self) -> bool {
        let list = CURRENT_USER.open(self.list());
        list.and_then(|list| list.get_string(&self.name)).is_ok()
    }

    fn list(&self) -> String {
        format!(r"{}\Run", self.windows)
    }

    fn marks(&self) -> String {
        format!(r"{}\Explorer\StartupApproved\Run", self.windows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    /// A copy of the registry key that has nothing to do with the real one.
    struct Pc {
        key: String,
        folder: TempDir,
    }

    impl Pc {
        fn new(name: &str) -> Self {
            let key = format!(r"Software\varsel-test-{name}-{}", std::process::id());
            Self {
                key,
                folder: tempfile::tempdir().unwrap(),
            }
        }

        fn autostart(&self) -> Autostart {
            let program = r"C:\Program Files\Varsel\varsel.exe".into();
            Autostart::at(&self.key, "Varsel", program, self.folder.path())
        }

        fn entry(&self) -> Option<String> {
            let list = CURRENT_USER.open(format!(r"{}\Run", self.key)).ok()?;
            list.get_string("Varsel").ok()
        }

        fn remove_entry(&self) {
            let list = CURRENT_USER.create(format!(r"{}\Run", self.key)).unwrap();
            list.remove_value("Varsel").unwrap();
        }

        fn turn_off_in_task_manager(&self) {
            let path = format!(r"{}\Explorer\StartupApproved\Run", self.key);
            let mark = [3, 0, 0, 0, 0x6a, 0x3c, 0x1f, 0x9e, 0x51, 0x78, 0xdc, 1];
            let marks = CURRENT_USER.create(path).unwrap();
            marks.set_bytes("Varsel", Type::Bytes, &mark).unwrap();
        }
    }

    impl Drop for Pc {
        fn drop(&mut self) {
            let _ = CURRENT_USER.remove_tree(&self.key);
        }
    }

    #[test]
    fn turns_on_and_off() {
        let pc = Pc::new("on-off");
        let autostart = pc.autostart();
        assert!(!autostart.is_on());
        autostart.set(false).unwrap();
        autostart.set(true).unwrap();
        assert!(autostart.is_on());
        // Without the quotes, Windows would look for a program called C:\Program.
        let entry = pc.entry();
        assert_eq!(
            entry.as_deref(),
            Some("\"C:\\Program Files\\Varsel\\varsel.exe\"")
        );
        autostart.set(false).unwrap();
        assert!(!autostart.is_on());
        assert_eq!(pc.entry(), None);
    }

    #[test]
    fn task_manager_has_the_last_word_until_the_player_turns_it_on_again() {
        let pc = Pc::new("task-manager");
        let autostart = pc.autostart();
        autostart.set(true).unwrap();
        pc.turn_off_in_task_manager();
        assert!(!autostart.is_on());
        autostart.begin(false);
        assert!(!autostart.is_on());
        autostart.set(true).unwrap();
        assert!(autostart.is_on());
    }

    #[test]
    fn is_on_from_the_very_first_start() {
        let pc = Pc::new("first");
        let autostart = pc.autostart();
        autostart.begin(true);
        assert!(autostart.is_on());
        // Turned off by the player, it stays off.
        autostart.set(false).unwrap();
        autostart.begin(false);
        assert!(!autostart.is_on());
    }

    #[test]
    fn a_first_start_doesnt_change_what_task_manager_says() {
        let pc = Pc::new("first-off");
        let autostart = pc.autostart();
        autostart.set(true).unwrap();
        pc.turn_off_in_task_manager();
        autostart.begin(true);
        assert!(!autostart.is_on());
    }

    #[test]
    fn comes_back_after_a_new_version_was_installed_by_hand() {
        let pc = Pc::new("restore");
        let autostart = pc.autostart();
        autostart.begin(false);
        assert!(!autostart.is_on());
        autostart.set(true).unwrap();
        pc.remove_entry();
        assert!(!autostart.is_on());
        autostart.begin(false);
        assert!(autostart.is_on());
        // Turned off by the player, it stays off.
        autostart.set(false).unwrap();
        autostart.begin(false);
        assert!(!autostart.is_on());
    }
}
