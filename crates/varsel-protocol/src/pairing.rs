use std::fmt;

use argon2::{Algorithm, Argon2, Params, Version};
use data_encoding::BASE64URL_NOPAD;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use sha2::{Digest, Sha256};
#[cfg(test)]
use ts_rs::TS;

use crate::identity::short_id;
use crate::{DeviceId, Error, Identity, Result, random};

const INVITE_VERSION: u32 = 2;
/// Digits need the least space in a QR code. The most that 8 bytes can hold has 20 of them.
const DIGITS: usize = 20;
const SLOT_NAME: &[u8] = b"varsel-slot-v2";

/// What the QR code carries. It goes after the `#` in the address, which browsers don't send to
/// the web server. Good for one phone and two minutes; the PC app enforces both.
pub struct Invite {
    pub pc_public: [u8; 32],
    /// Where the two sides meet on the relay. It comes from the key, but nobody can get back from
    /// it to the key.
    pub slot: String,
    pub key: [u8; 32],
}

impl Invite {
    pub fn new(pc: &Identity) -> Result<Self> {
        Ok(Self::from_keys(pc.noise_public(), random()?))
    }

    fn from_keys(pc_public: [u8; 32], key: [u8; 32]) -> Self {
        let slot = Sha256::new().chain_update(SLOT_NAME).chain_update(key);
        let slot = short_id(&slot.finalize()[..16]);
        Self {
            pc_public,
            slot,
            key,
        }
    }

    pub fn to_fragment(&self) -> String {
        let (public, key) = (to_digits(&self.pc_public), to_digits(&self.key));
        format!("{INVITE_VERSION}.{public}{key}")
    }

    pub fn from_fragment(text: &str) -> Result<Self> {
        let text = text.strip_prefix('#').unwrap_or(text);
        let (version, digits) = text.split_once('.').unwrap_or((text, ""));
        match version.parse::<u32>() {
            Ok(INVITE_VERSION) => {}
            Ok(newer) if newer > INVITE_VERSION => return Err(Error::NewerInvite),
            _ => return Err(Error::Invite),
        }
        let (public, key) = digits.split_at_checked(4 * DIGITS).ok_or(Error::Invite)?;
        let public = from_digits(public).ok_or(Error::Invite)?;
        let key = from_digits(key).ok_or(Error::Invite)?;
        Ok(Self::from_keys(public, key))
    }
}

impl fmt::Debug for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Invite(Secret(..))")
    }
}

fn to_digits(key: &[u8; 32]) -> String {
    let (parts, _) = key.as_chunks::<8>();
    let digits = parts.iter().map(|part| u64::from_be_bytes(*part));
    digits.map(|part| format!("{part:0DIGITS$}")).collect()
}

fn from_digits(text: &str) -> Option<[u8; 32]> {
    if text.len() != 4 * DIGITS || !text.bytes().all(|it| it.is_ascii_digit()) {
        return None;
    }
    let mut key = [0; 32];
    let (parts, _) = key.as_chunks_mut::<8>();
    for (at, part) in parts.iter_mut().enumerate() {
        let digits = &text[at * DIGITS..(at + 1) * DIGITS];
        *part = digits.parse::<u64>().ok()?.to_be_bytes();
    }
    Some(key)
}

fn read_key(text: &str) -> Option<[u8; 32]> {
    let bytes = BASE64URL_NOPAD.decode(text.as_bytes()).ok()?;
    bytes.try_into().ok()
}

// Backup codes, for when the camera doesn't work.

/// No 0, 1, I or O, because they look alike.
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 8;

/// The relay sees the slot and could try to guess the code from it, so each guess has to be slow.
const MEMORY_KIB: u32 = 64 * 1024;
const PASSES: u32 = 3;
const LANES: u32 = 1;
const SALT: &[u8] = b"varsel-code-v1";

/// What both sides work out from the same typed code.
pub struct CodeKeys {
    pub slot: String,
    pub key: [u8; 32],
}

impl fmt::Debug for CodeKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CodeKeys(Secret(..))")
    }
}

/// A random code, shown as `XXXX-XXXX`.
pub fn new_code() -> Result<String> {
    let mut code = String::with_capacity(CODE_LENGTH + 1);
    for (at, byte) in random::<CODE_LENGTH>()?.into_iter().enumerate() {
        if at == CODE_LENGTH / 2 {
            code.push('-');
        }
        // 256 divides evenly by 32, so every character is equally likely.
        code.push(char::from(ALPHABET[usize::from(byte) % ALPHABET.len()]));
    }
    Ok(code)
}

/// Slow on purpose, so don't call it on a thread that draws the screen.
pub fn code_keys(code: &str) -> Result<CodeKeys> {
    let typed = code.chars().filter(|c| *c != '-' && !c.is_whitespace());
    let typed: String = typed.map(|c| c.to_ascii_uppercase()).collect();
    if typed.len() != CODE_LENGTH || !typed.bytes().all(|b| ALPHABET.contains(&b)) {
        return Err(Error::Code);
    }
    let mut keys = [0; 48];
    let params = Params::new(MEMORY_KIB, PASSES, LANES, Some(keys.len()));
    let params = params.map_err(|_| Error::CodeKeys)?;
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(typed.as_bytes(), SALT, &mut keys)
        .map_err(|_| Error::CodeKeys)?;
    let (slot, key) = keys.split_at(16);
    Ok(CodeKeys {
        slot: short_id(slot),
        key: key.try_into().map_err(|_| Error::CodeKeys)?,
    })
}

// Introductions, sent inside the pairing handshake.

const LONGEST_NAME: usize = 40;
const UNNAMED_PHONE: &str = "Phone";
const UNNAMED_PC: &str = "PC";

/// What the phone says about itself while pairing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PhoneIntro {
    #[serde(serialize_with = "write_key", deserialize_with = "key")]
    #[cfg_attr(test, ts(type = "string"))]
    sign_public: [u8; 32],
    #[serde(deserialize_with = "phone_name")]
    device_name: String,
}

impl PhoneIntro {
    pub fn new(me: &Identity, device_name: &str) -> Self {
        Self {
            sign_public: me.sign_public(),
            device_name: clean_name(device_name, UNNAMED_PHONE),
        }
    }

    pub fn sign_public(&self) -> [u8; 32] {
        self.sign_public
    }

    pub fn device_name(&self) -> &str {
        &self.device_name
    }
}

/// What the PC says about itself while pairing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PcIntro {
    #[cfg_attr(test, ts(type = "string"))]
    pc_id: DeviceId,
    #[serde(deserialize_with = "pc_name")]
    pc_name: String,
}

impl PcIntro {
    pub fn new(me: &Identity, pc_name: &str) -> Self {
        Self {
            pc_id: me.device_id(),
            pc_name: clean_name(pc_name, UNNAMED_PC),
        }
    }

    pub fn pc_id(&self) -> &DeviceId {
        &self.pc_id
    }

    pub fn pc_name(&self) -> &str {
        &self.pc_name
    }
}

/// What the player calls a phone. `None` if nothing is left of it.
pub fn given_name(name: &str) -> Option<String> {
    Some(clean_name(name, "")).filter(|name| !name.is_empty())
}

/// Names come from the other device and are shown to the player, so characters that are
/// invisible or change the direction of the text are left out.
fn clean_name(name: &str, unnamed: &str) -> String {
    let shown: String = name.chars().filter(|c| !is_hidden(*c)).collect();
    let short: String = shown.trim().chars().take(LONGEST_NAME).collect();
    match short.trim_end() {
        "" => unnamed.to_owned(),
        short => short.to_owned(),
    }
}

fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{180e}' | '\u{2800}' | '\u{feff}')
        || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}')
        // Blank Korean letters.
        || matches!(c, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}')
        // Tags.
        || matches!(c, '\u{e0000}'..='\u{e007f}')
}

fn phone_name<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    Ok(clean_name(&String::deserialize(from)?, UNNAMED_PHONE))
}

fn pc_name<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    Ok(clean_name(&String::deserialize(from)?, UNNAMED_PC))
}

fn write_key<S: Serializer>(key: &[u8; 32], to: S) -> Result<S::Ok, S::Error> {
    to.serialize_str(&BASE64URL_NOPAD.encode(key))
}

fn key<'de, D: Deserializer<'de>>(from: D) -> Result<[u8; 32], D::Error> {
    let text = String::deserialize(from)?;
    read_key(&text).ok_or_else(|| serde::de::Error::custom("this isn't a public key"))
}
