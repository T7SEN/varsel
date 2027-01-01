//! The PC's keys and its paired phones, in one file that only this Windows user can read.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::slice;
use std::sync::Arc;

use data_encoding::BASE64URL_NOPAD;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use varsel_protocol::{Identity, PushAddress};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Foundation::{
    ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER, ERROR_PASSWORD_RESTRICTION, NTE_BAD_KEY_STATE,
    STATUS_INVALID_PARAMETER,
};
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

const FILE: &str = "varsel.dat";
const VERSION: u32 = 1;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("Varsel can't read its saved data: {0}")]
    Read(io::Error),
    #[error("Varsel can't save its data: {0}")]
    Write(io::Error),
    #[error("The saved data is from a newer Varsel. Install the newest version.")]
    Newer,
    #[error("Varsel can't make its keys: {0}")]
    Keys(#[from] varsel_protocol::Error),
}

/// What was there when Varsel started.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    Nothing,
    Saved,
    /// The file couldn't be used. It was kept under another name, and every phone has to be
    /// paired again.
    Damaged,
}

/// What a phone wants an alert for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Wants {
    pub match_found: bool,
    /// Older files don't have these two.
    #[serde(default)]
    pub invites: bool,
    #[serde(default)]
    pub turns: bool,
}

impl Wants {
    fn any(self) -> bool {
        self.match_found || self.invites || self.turns
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Phone {
    pub name: String,
    /// The player gave it this name on the PC.
    #[serde(default)]
    pub named: bool,
    #[serde(serialize_with = "write_key", deserialize_with = "read_key")]
    pub sign_public: [u8; 32],
    #[serde(serialize_with = "write_key", deserialize_with = "read_key")]
    pub noise_public: [u8; 32],
    /// Where its alerts go.
    pub address: Option<PushAddress>,
    #[serde(flatten)]
    pub wants: Wants,
    /// Seconds since 1970.
    pub last_seen: Option<u64>,
}

impl Phone {
    /// The alerts it gets, if there are any.
    pub fn alerts(&self) -> Option<Wants> {
        Some(self.wants).filter(|wants| wants.any() && self.address.is_some())
    }
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u32,
    keys: String,
    phones: Vec<Phone>,
}

pub struct Store {
    path: PathBuf,
    identity: Arc<Identity>,
    phones: Vec<Phone>,
}

impl Store {
    pub fn open(folder: &Path) -> Result<(Self, Found), StoreError> {
        fs::create_dir_all(folder).map_err(StoreError::Write)?;
        let path = folder.join(FILE);
        let found = match fs::read(&path) {
            Ok(sealed) => match read_saved(&sealed)? {
                Some((identity, phones)) => {
                    let identity = Arc::new(identity);
                    let store = Self {
                        path,
                        identity,
                        phones,
                    };
                    return Ok((store, Found::Saved));
                }
                None => {
                    fs::rename(&path, path.with_extension("dat.damaged"))
                        .map_err(StoreError::Write)?;
                    Found::Damaged
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Found::Nothing,
            // Starting over would lose the keys because of a problem that may pass.
            Err(error) => return Err(StoreError::Read(error)),
        };
        let store = Self {
            path,
            identity: Arc::new(Identity::generate()?),
            phones: Vec::new(),
        };
        store.save(&store.phones)?;
        Ok((store, found))
    }

    pub fn identity(&self) -> &Arc<Identity> {
        &self.identity
    }

    pub fn phones(&self) -> &[Phone] {
        &self.phones
    }

    /// Changes the phones, unless that can't be saved.
    pub fn change(&mut self, change: impl FnOnce(&mut Vec<Phone>)) -> Result<(), StoreError> {
        let mut phones = self.phones.clone();
        change(&mut phones);
        if phones != self.phones {
            self.save(&phones)?;
            self.phones = phones;
        }
        Ok(())
    }

    fn save(&self, phones: &[Phone]) -> Result<(), StoreError> {
        let saved = Saved {
            version: VERSION,
            keys: BASE64URL_NOPAD.encode(&self.identity.to_bytes()),
            phones: phones.to_vec(),
        };
        let write = || {
            let sealed = protect(&serde_json::to_vec(&saved)?)?;
            // Written next to the old file first, so a crash leaves one of the two whole.
            let new = self.path.with_extension("dat.new");
            let mut file = File::create(&new)?;
            file.write_all(&sealed)?;
            file.sync_all()?;
            fs::rename(new, &self.path)
        };
        write().map_err(StoreError::Write)
    }
}

/// `None` if this isn't a file that this Windows user's Varsel wrote.
fn read_saved(sealed: &[u8]) -> Result<Option<(Identity, Vec<Phone>)>, StoreError> {
    #[derive(Deserialize)]
    struct OnlyVersion {
        version: u32,
    }
    let plain = match unprotect(sealed) {
        Ok(plain) => plain,
        Err(error) if is_damage(&error) => return Ok(None),
        // Windows may only need a moment. Starting over would lose the phones.
        Err(error) => return Err(StoreError::Read(error)),
    };
    if serde_json::from_slice::<OnlyVersion>(&plain).is_ok_and(|saved| saved.version > VERSION) {
        return Err(StoreError::Newer);
    }
    let read = || {
        let saved: Saved = serde_json::from_slice(&plain).ok()?;
        let keys = BASE64URL_NOPAD.decode(saved.keys.as_bytes()).ok()?;
        let keys: [u8; 64] = keys.try_into().ok()?;
        Some((Identity::from_bytes(&keys), saved.phones))
    };
    Ok(read())
}

/// Whether this will never be readable here: changed bytes, or another user's or PC's file.
fn is_damage(error: &io::Error) -> bool {
    let code = error.raw_os_error().map(i32::cast_unsigned);
    // Which one it is depends on the byte that is wrong.
    let damage = [
        ERROR_INVALID_DATA,
        ERROR_INVALID_PARAMETER,
        ERROR_PASSWORD_RESTRICTION,
        NTE_BAD_KEY_STATE.cast_unsigned(),
        // An older kind of error, wrapped the way `HRESULT_FROM_NT` does it.
        STATUS_INVALID_PARAMETER.cast_unsigned() | 0x1000_0000,
    ];
    code.is_some_and(|code| damage.contains(&code))
}

fn write_key<S: Serializer>(key: &[u8; 32], to: S) -> Result<S::Ok, S::Error> {
    to.serialize_str(&BASE64URL_NOPAD.encode(key))
}

fn read_key<'de, D: Deserializer<'de>>(from: D) -> Result<[u8; 32], D::Error> {
    let text = String::deserialize(from)?;
    let bytes = BASE64URL_NOPAD.decode(text.as_bytes()).ok();
    let key = bytes.and_then(|bytes| bytes.try_into().ok());
    key.ok_or_else(|| serde::de::Error::custom("this isn't a public key"))
}

// Windows encrypts with a key that belongs to the signed-in user.

fn protect(plain: &[u8]) -> io::Result<Vec<u8>> {
    let (from, mut to) = (blob(plain)?, CRYPT_INTEGER_BLOB::default());
    // SAFETY: both blobs live through the call, `from` points at `plain` and has its length, and
    // the other pointers may be null.
    let worked = unsafe {
        CryptProtectData(
            &from,
            null(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut to,
        )
    };
    take(worked, to)
}

fn unprotect(sealed: &[u8]) -> io::Result<Vec<u8>> {
    let (from, mut to) = (blob(sealed)?, CRYPT_INTEGER_BLOB::default());
    // SAFETY: as in `protect`.
    let worked = unsafe {
        CryptUnprotectData(
            &from,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut to,
        )
    };
    take(worked, to)
}

fn blob(bytes: &[u8]) -> io::Result<CRYPT_INTEGER_BLOB> {
    let length = u32::try_from(bytes.len()).map_err(io::Error::other)?;
    Ok(CRYPT_INTEGER_BLOB {
        cbData: length,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

/// Copies what Windows made and gives its memory back.
fn take(worked: i32, made: CRYPT_INTEGER_BLOB) -> io::Result<Vec<u8>> {
    if worked == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call worked, so this points at `cbData` bytes that are ours to free, once.
    unsafe {
        let bytes = slice::from_raw_parts(made.pbData, made.cbData as usize).to_vec();
        LocalFree(made.pbData.cast());
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_that_stays_unreadable_counts_as_damaged() {
        const RPC_S_SERVER_UNAVAILABLE: i32 = 1722;
        let error = io::Error::from_raw_os_error;
        assert!(is_damage(&error(ERROR_INVALID_DATA.cast_signed())));
        assert!(is_damage(&error(NTE_BAD_KEY_STATE)));
        assert!(!is_damage(&error(RPC_S_SERVER_UNAVAILABLE)));
        assert!(!is_damage(&io::Error::other("something else")));
    }

    #[test]
    fn a_file_with_any_broken_part_counts_as_damaged() {
        let sealed = protect(b"{\"version\":1}").unwrap();
        for at in 0..sealed.len() {
            let mut broken = sealed.clone();
            broken[at] ^= 0xff;
            let read = read_saved(&broken).map(|saved| saved.is_none());
            assert!(matches!(read, Ok(true)), "byte {at}: {read:?}");
            // As if Windows had only written the start.
            let mut half = sealed.clone();
            half[at..].fill(0);
            let read = read_saved(&half).map(|saved| saved.is_none());
            assert!(matches!(read, Ok(true)), "zeros from {at}: {read:?}");
        }
    }

    #[test]
    fn anything_that_is_not_sealed_counts_as_damaged() {
        for bytes in [&b""[..], b"{}", &[0; 500], &[255; 500]] {
            assert!(matches!(read_saved(bytes), Ok(None)), "{bytes:?}");
        }
    }
}
