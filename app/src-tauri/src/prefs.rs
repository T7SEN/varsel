//! What the player switched on or off in the window. Everything starts out as set in
//! `Default`.

use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

const FILE: &str = "settings.json";
const DAY: u64 = 24 * 60 * 60;
/// Nobody has an opinion on something they just installed.
const FIRST_SURVEY: u64 = 14 * DAY;
const NEXT_SURVEY: u64 = 90 * DAY;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum Switch {
    /// No window opens when Varsel starts.
    StartInTray,
    /// Closing the window leaves Varsel running.
    CloseToTray,
    /// Phones can tap things, and not only watch.
    PhoneControl,
    /// The graphics card draws the window.
    Hardware,
    Animations,
    /// Varsel uses less power and memory during a game.
    Performance,
    Surveys,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase", default)]
pub struct Switches {
    pub start_in_tray: bool,
    pub close_to_tray: bool,
    pub phone_control: bool,
    pub hardware: bool,
    pub animations: bool,
    pub performance: bool,
    pub surveys: bool,
}

impl Default for Switches {
    fn default() -> Self {
        Self {
            start_in_tray: true,
            close_to_tray: true,
            phone_control: true,
            hardware: true,
            animations: true,
            performance: true,
            surveys: true,
        }
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    #[serde(flatten)]
    switches: Switches,
    /// When to ask how it's going, in seconds since 1970.
    next_survey: Option<u64>,
}

pub struct Prefs {
    path: PathBuf,
    saved: Mutex<Saved>,
    damaged: bool,
}

impl Prefs {
    /// With a file that can't be read, everything is as if Varsel was new, but phones can only
    /// watch. The player may have wanted that, and nobody can tell anymore.
    pub fn open(folder: &Path) -> Self {
        let path = folder.join(FILE);
        let read = match fs::read(&path) {
            Ok(text) => serde_json::from_slice(&text).ok(),
            Err(error) if error.kind() == ErrorKind::NotFound => Some(Saved::default()),
            Err(_) => None,
        };
        let damaged = read.is_none();
        let saved = read.unwrap_or_else(|| {
            let mut saved = Saved::default();
            saved.switches.phone_control = false;
            saved
        });
        Self {
            path,
            saved: Mutex::new(saved),
            damaged,
        }
    }

    /// Whether there was a file and it couldn't be read.
    pub fn damaged(&self) -> bool {
        self.damaged
    }

    pub fn switches(&self) -> Switches {
        self.saved().switches
    }

    /// Nothing changes if it can't be saved.
    pub fn set(&self, switch: Switch, on: bool) -> io::Result<()> {
        self.change(|saved| {
            let switches = &mut saved.switches;
            *match switch {
                Switch::StartInTray => &mut switches.start_in_tray,
                Switch::CloseToTray => &mut switches.close_to_tray,
                Switch::PhoneControl => &mut switches.phone_control,
                Switch::Hardware => &mut switches.hardware,
                Switch::Animations => &mut switches.animations,
                Switch::Performance => &mut switches.performance,
                Switch::Surveys => &mut switches.surveys,
            } = on;
        })
    }

    /// Whether it's time to ask the player how it's going. `now` is in seconds since 1970.
    pub fn survey_due(&self, now: u64) -> bool {
        let Saved {
            switches,
            next_survey,
        } = *self.saved();
        if next_survey.is_none() {
            // If this can't be saved, the wait only starts at the next check.
            let _ = self.change(|saved| saved.next_survey = Some(now + FIRST_SURVEY));
        }
        switches.surveys && next_survey.is_some_and(|next| next <= now)
    }

    /// The player answered, or doesn't want to.
    pub fn survey_done(&self, now: u64) {
        // If this can't be saved, the question comes back.
        let _ = self.change(|saved| saved.next_survey = Some(now + NEXT_SURVEY));
    }

    fn saved(&self) -> MutexGuard<'_, Saved> {
        self.saved.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, change: impl FnOnce(&mut Saved)) -> io::Result<()> {
        let mut saved = self.saved();
        let mut new = *saved;
        change(&mut new);
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder)?;
        }
        // Written next to the old file first, so a crash leaves one of the two whole.
        let next = self.path.with_extension("new");
        let mut file = File::create(&next)?;
        file.write_all(&serde_json::to_vec_pretty(&new)?)?;
        file.sync_all()?;
        drop(file);
        fs::rename(next, &self.path)?;
        *saved = new;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn everything_starts_the_way_varsel_always_was() {
        let folder = TempDir::new().unwrap();
        assert_eq!(Prefs::open(folder.path()).switches(), Switches::default());
    }

    #[test]
    fn a_switch_stays_where_it_was_put() {
        let folder = TempDir::new().unwrap();
        for switch in [
            Switch::StartInTray,
            Switch::CloseToTray,
            Switch::PhoneControl,
            Switch::Hardware,
            Switch::Animations,
            Switch::Performance,
            Switch::Surveys,
        ] {
            let prefs = Prefs::open(folder.path());
            prefs.set(switch, false).unwrap();
            let again = Prefs::open(folder.path()).switches();
            assert_eq!(again, prefs.switches());
            let off = serde_json::to_value(again).unwrap();
            let off = off.as_object().unwrap().values().filter(|on| **on == false);
            assert_eq!(off.count(), 1, "{switch:?}");
            prefs.set(switch, true).unwrap();
        }
    }

    #[test]
    fn an_older_file_does_no_harm() {
        let folder = TempDir::new().unwrap();
        let path = folder.path().join(FILE);
        fs::write(&path, r#"{ "animations": false, "somethingOld": 3 }"#).unwrap();
        let expected = Switches {
            animations: false,
            ..Switches::default()
        };
        assert_eq!(Prefs::open(folder.path()).switches(), expected);
        assert!(!Prefs::open(folder.path()).damaged());
    }

    /// Nobody knows anymore whether the player had turned it off.
    #[test]
    fn a_damaged_file_does_not_turn_phone_control_back_on() {
        let folder = TempDir::new().unwrap();
        let path = folder.path().join(FILE);
        fs::write(&path, "{").unwrap();
        let prefs = Prefs::open(folder.path());
        assert!(prefs.damaged());
        let expected = Switches {
            phone_control: false,
            ..Switches::default()
        };
        assert_eq!(prefs.switches(), expected);
        prefs.set(Switch::PhoneControl, true).unwrap();
        let prefs = Prefs::open(folder.path());
        assert!(!prefs.damaged());
        assert_eq!(prefs.switches(), Switches::default());
    }

    #[test]
    fn a_switch_that_cannot_be_saved_does_not_move() {
        let folder = TempDir::new().unwrap();
        // A folder where the file should be.
        fs::create_dir(folder.path().join(FILE)).unwrap();
        let prefs = Prefs::open(folder.path());
        assert!(prefs.damaged());
        assert!(prefs.set(Switch::Animations, false).is_err());
        assert!(prefs.switches().animations);
    }

    #[test]
    fn the_player_is_asked_every_three_months_at_most() {
        let folder = TempDir::new().unwrap();
        let prefs = Prefs::open(folder.path());
        let start = 1_800_000_000;
        assert!(!prefs.survey_due(start));
        assert!(!prefs.survey_due(start + 13 * DAY));
        let later = start + 15 * DAY;
        assert!(prefs.survey_due(later));
        prefs.set(Switch::Surveys, false).unwrap();
        assert!(!prefs.survey_due(later));
        prefs.set(Switch::Surveys, true).unwrap();
        prefs.survey_done(later);
        let prefs = Prefs::open(folder.path());
        assert!(!prefs.survey_due(later + 89 * DAY));
        assert!(prefs.survey_due(later + 90 * DAY));
    }
}
