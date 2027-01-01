//! Signs the file that switches off actions a League patch broke.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use data_encoding::HEXLOWER;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{Value, json};
use varsel_core::{PATCH_KEY, PatchFile};
use varsel_protocol::Action;

use crate::{failed, save_new};

const KEY_VARIABLE: &str = "VARSEL_PATCH_KEY";

pub fn sign_project() -> Result<String, String> {
    let key = std::env::var_os(KEY_VARIABLE).map(PathBuf::from);
    let key = key.ok_or(format!(
        "Set {KEY_VARIABLE} to the file with the signing key."
    ))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let now = now.map_err(|_| "This PC's clock is wrong.")?.as_secs();
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../relay/public");
    sign(&folder, &key, &PATCH_KEY, now)
}

/// Signs `patch.json` in this folder and writes `patch.sig` next to it.
fn sign(folder: &Path, key: &Path, trusted: &[u8; 32], now: u64) -> Result<String, String> {
    let (json_path, sig_path) = (folder.join("patch.json"), folder.join("patch.sig"));
    let text = fs::read(&json_path).map_err(|error| failed(&json_path, error))?;
    let mut file = read_strictly(&text)?;
    let key = read_key(key)?;
    if key.verifying_key().as_bytes() != trusted {
        return Err(
            "Varsel doesn't trust this key. PATCH_KEY in varsel-core has another one.".into(),
        );
    }
    file.issued = now.max(file.issued.saturating_add(1));

    let mut json = serde_json::to_vec_pretty(&file).map_err(|error| error.to_string())?;
    json.push(b'\n');
    let sig = key.sign(&json).to_bytes();
    fs::write(&json_path, json).map_err(|error| failed(&json_path, error))?;
    fs::write(&sig_path, sig).map_err(|error| failed(&sig_path, error))?;

    let mut text = String::from("Signed.");
    for (version, entry) in &file.versions {
        let off: Vec<_> = entry.off.iter().map(String::as_str).collect();
        let off = if off.is_empty() {
            "nothing".to_owned()
        } else {
            off.join(", ")
        };
        text += &format!("\n{version}: {off} switched off");
    }
    Ok(text)
}

/// Varsel skips over what it doesn't know, so a typing mistake would go unnoticed there.
fn read_strictly(text: &[u8]) -> Result<PatchFile, String> {
    let unreadable = |error| format!("patch.json can't be read: {error}");
    let written: Value = serde_json::from_slice(text).map_err(unreadable)?;
    let file: PatchFile = serde_json::from_slice(text).map_err(unreadable)?;
    let known = json!(file);
    same_names(&written, &known)?;
    for (version, entry) in &file.versions {
        same_names(&written["versions"][version], &known["versions"][version])?;
        let parts: Vec<_> = version.split('.').collect();
        let number = |part: &&str| {
            part.parse::<u16>()
                .is_ok_and(|number| number.to_string() == **part)
        };
        if parts.len() != 2 || !parts.iter().all(number) {
            return Err(format!("\"{version}\" isn't a version like 16.24."));
        }
        let actions = Action::ALL.map(|action| json!(action));
        if let Some(off) = entry.off.iter().find(|off| !actions.contains(&json!(off))) {
            return Err(format!("There is no action called \"{off}\"."));
        }
    }
    Ok(file)
}

fn same_names(written: &Value, known: &Value) -> Result<(), String> {
    let mut names = written
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, _)| name);
    match names.find(|name| known.get(name.as_str()).is_none()) {
        Some(name) => Err(format!("patch.json has \"{name}\", which means nothing.")),
        None => Ok(()),
    }
}

/// Makes a signing key. The private half only goes into the file.
pub fn new_key(path: &Path) -> Result<String, String> {
    let mut private = [0; 32];
    getrandom::fill(&mut private).map_err(|_| "Windows didn't give a random key.")?;
    save_new(path, &HEXLOWER.encode(&private))?;
    let public = SigningKey::from_bytes(&private).verifying_key().to_bytes();
    Ok(format!(
        "The private key is in {}. Keep it secret and keep a copy.\n\
         PATCH_KEY in crates/varsel-core/src/patch.rs has to be:\n{public:?}",
        path.display()
    ))
}

fn read_key(path: &Path) -> Result<SigningKey, String> {
    let text = fs::read_to_string(path).map_err(|error| failed(path, error))?;
    let bytes = HEXLOWER.decode(text.trim().as_bytes()).ok();
    let bytes = bytes.and_then(|bytes| bytes.try_into().ok());
    let bytes = bytes.ok_or(format!("There is no signing key in {}.", path.display()))?;
    Ok(SigningKey::from_bytes(&bytes))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use tempfile::TempDir;
    use varsel_core::verify_patch_file;

    use super::*;

    const NOW: u64 = 1_800_000_000;

    struct Desk {
        folder: TempDir,
        key: PathBuf,
        public: [u8; 32],
    }

    impl Desk {
        fn new(file: &Value) -> Self {
            let folder = tempfile::tempdir().unwrap();
            let key = folder.path().join("key");
            new_key(&key).unwrap();
            let public = read_key(&key).unwrap().verifying_key().to_bytes();
            let desk = Self {
                folder,
                key,
                public,
            };
            desk.write(file);
            desk
        }

        fn write(&self, file: &Value) {
            fs::write(self.json(), file.to_string()).unwrap();
        }

        fn json(&self) -> PathBuf {
            self.folder.path().join("patch.json")
        }

        fn sign(&self) -> Result<String, String> {
            sign(self.folder.path(), &self.key, &self.public, NOW)
        }

        fn read(&self) -> PatchFile {
            let json = fs::read(self.json()).unwrap();
            let sig = fs::read(self.folder.path().join("patch.sig")).unwrap();
            verify_patch_file(&json, &sig.try_into().unwrap(), &self.public).unwrap()
        }
    }

    fn file(version: &str, off: &[&str]) -> Value {
        json!({ "issued": 1, "versions": {
            version: { "off": off, "champSelectChecked": false },
        }})
    }

    #[test]
    fn a_signed_file_passes_the_check_varsel_does() {
        let desk = Desk::new(&file("16.24", &["readyAccept"]));
        desk.sign().unwrap();
        let read = desk.read();
        assert_eq!(read.issued, NOW);
        assert!(read.versions["16.24"].off.contains("readyAccept"));
        // Easy to edit by hand the next time.
        let text = fs::read_to_string(desk.json()).unwrap();
        assert!(text.lines().count() > 5 && text.ends_with("}\n"), "{text}");
    }

    #[test]
    fn signing_again_is_always_newer() {
        let desk = Desk::new(&file("16.24", &[]));
        desk.sign().unwrap();
        desk.sign().unwrap();
        // The clock didn't move, or was wrong before.
        assert_eq!(desk.read().issued, NOW + 1);
    }

    #[test]
    fn mistakes_in_the_file_are_refused() {
        let mut misspelled = file("16.24", &[]);
        misspelled["versions"]["16.24"] = json!({ "of": [], "champSelectChecked": false });
        let mut extra = file("16.24", &[]);
        extra["versions"]["16.24"]["on"] = json!(["readyAccept"]);
        let cases = [
            (file("16.24", &["readyAcept"]), "readyAcept"),
            (file("16.24.1", &[]), "16.24.1"),
            (file("16.x", &[]), "16.x"),
            (file("16", &[]), "16"),
            (file("16.04", &[]), "16.04"),
            (misspelled, "off"),
            (extra, "on"),
        ];
        for (file, named) in cases {
            let desk = Desk::new(&file);
            let error = desk.sign().unwrap_err();
            assert!(error.contains(named), "{error}");
            assert!(!desk.folder.path().join("patch.sig").exists());
            assert_eq!(fs::read_to_string(desk.json()).unwrap(), file.to_string());
        }
    }

    #[test]
    fn a_key_varsel_does_not_trust_is_refused() {
        let mut desk = Desk::new(&file("16.24", &[]));
        desk.public[0] ^= 1;
        assert!(desk.sign().unwrap_err().contains("PATCH_KEY"));
        assert!(!desk.folder.path().join("patch.sig").exists());
    }

    #[test]
    fn a_new_key_never_replaces_a_file_and_is_never_printed() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("key");
        let printed = new_key(&path).unwrap();
        let private = fs::read_to_string(&path).unwrap();
        assert!(!printed.contains(private.trim()));
        let public = read_key(&path).unwrap().verifying_key().to_bytes();
        assert!(printed.contains(&format!("{public:?}")), "{printed}");

        assert!(new_key(&path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), private);
        assert_ne!(new_key(&folder.path().join("other")).unwrap(), printed);
    }

    #[test]
    fn an_unusable_key_file_is_named_but_not_shown() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("key");
        assert!(read_key(&path).unwrap_err().contains("key"));
        for text in ["", "secret", &"ab".repeat(31), &"zz".repeat(32)] {
            fs::write(&path, text).unwrap();
            let error = read_key(&path).unwrap_err();
            assert!(text.is_empty() || !error.contains(text), "{error}");
        }
    }
}
