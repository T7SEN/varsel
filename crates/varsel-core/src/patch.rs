use std::collections::{BTreeMap, BTreeSet};

use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::json;
use varsel_protocol::{Action, ActionStatus};

/// The public half of the key that signs the patch file. Only the maintainer has the other half.
pub const PATCH_KEY: [u8; 32] = [
    2, 200, 243, 57, 226, 23, 224, 252, 51, 79, 77, 126, 63, 92, 95, 72, 108, 29, 177, 4, 31, 205,
    211, 113, 193, 9, 71, 8, 94, 49, 180, 168,
];

/// Which actions a League patch broke.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchFile {
    /// When it was signed, in seconds since 1970. An older file never replaces a newer one.
    pub issued: u64,
    /// By the first two parts of League's version, such as `16.24`.
    pub versions: BTreeMap<String, VersionEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionEntry {
    /// Names of actions. They're text because a newer Varsel can have more of them.
    pub off: BTreeSet<String>,
    /// Whether the champion select actions were tried on this version.
    pub champ_select_checked: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PatchError {
    #[error("the patch file's signature is wrong")]
    Signature,
    #[error("the patch file couldn't be read")]
    Content,
}

impl PatchFile {
    fn entry(&self, version: &str) -> Option<&VersionEntry> {
        self.versions.get(&short(version)?)
    }

    pub fn champ_select_checked(&self, version: &str) -> bool {
        let entry = self.entry(version);
        entry.is_some_and(|entry| entry.champ_select_checked)
    }
}

/// The first two parts of League's version, such as `16.24`.
pub fn short(version: &str) -> Option<String> {
    let mut parts = version.split('.');
    let (major, minor) = (parts.next()?, parts.next()?);
    Some(format!("{major}.{minor}"))
}

/// Reads a patch file, if it's exactly the one that was signed.
pub fn verify_patch_file(
    json: &[u8],
    sig: &[u8; 64],
    key: &[u8; 32],
) -> Result<PatchFile, PatchError> {
    let key = VerifyingKey::from_bytes(key).map_err(|_| PatchError::Signature)?;
    let checked = key.verify_strict(json, &Signature::from_bytes(sig));
    checked.map_err(|_| PatchError::Signature)?;
    serde_json::from_slice(json).map_err(|_| PatchError::Content)
}

/// Whether an action works on this League version. `failed` are the ones that didn't pass the
/// startup check on this PC. An action nobody knows anything about stays on, except for champion
/// select. There, a button that doesn't work can cost a dodge penalty, so it needs a version
/// somebody has checked, or a player who turned it on `early`.
pub fn action_status(
    file: Option<&PatchFile>,
    version: &str,
    failed: &BTreeSet<Action>,
    early: bool,
    action: Action,
) -> ActionStatus {
    let name = json!(action);
    let entry = file.and_then(|file| file.entry(version));
    let listed = entry.is_some_and(|entry| entry.off.iter().any(|off| name == **off));
    let checked = file.is_some_and(|file| file.champ_select_checked(version));
    let locked = action.needs_check() && !checked && !early;
    if listed || failed.contains(&action) || locked {
        ActionStatus::OffThisPatch
    } else {
        ActionStatus::Ready
    }
}
