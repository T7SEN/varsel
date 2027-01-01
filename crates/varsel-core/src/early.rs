use std::path::{Path, PathBuf};
use std::{fs, io};

use tokio::sync::watch;

use crate::patch::short;

/// The League version that nobody has checked and the player turned champion select on for. The
/// next version starts without it.
#[derive(Default)]
pub struct Early {
    /// `None` when it only counts until Varsel closes.
    saved: Option<PathBuf>,
    /// Such as `16.24`, or empty.
    version: watch::Sender<String>,
}

impl Early {
    pub fn open(saved: PathBuf) -> Self {
        let version = fs::read_to_string(&saved).unwrap_or_default();
        Self {
            saved: Some(saved),
            version: watch::Sender::new(version.trim().to_owned()),
        }
    }

    pub fn is_on(&self, version: &str) -> bool {
        short(version).is_some_and(|version| *self.version.borrow() == version)
    }

    pub fn set(&self, version: &str, on: bool) {
        let version = short(version).filter(|_| on).unwrap_or_default();
        if let Some(saved) = &self.saved {
            // If it can't be saved, it still counts until Varsel closes.
            let _ = save(saved, &version);
        }
        self.version.send_replace(version);
    }

    pub fn changes(&self) -> watch::Receiver<String> {
        self.version.subscribe()
    }
}

fn save(path: &Path, version: &str) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    fs::write(path, version)
}
