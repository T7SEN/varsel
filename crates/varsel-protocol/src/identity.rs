use std::fmt;

use curve25519_dalek::MontgomeryPoint;
use data_encoding::BASE32_NOPAD;
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{Error, Result, random};

/// A device's two private keys: one for encryption, one for signing. It is made once and stays
/// on the device.
pub struct Identity {
    noise: [u8; 32],
    sign: SigningKey,
}

impl Identity {
    pub fn generate() -> Result<Self> {
        Ok(Self::from_bytes(&random()?))
    }

    pub fn from_bytes(bytes: &[u8; 64]) -> Self {
        let (mut noise, mut sign) = ([0; 32], [0; 32]);
        noise.copy_from_slice(&bytes[..32]);
        sign.copy_from_slice(&bytes[32..]);
        let sign = SigningKey::from_bytes(&sign);
        Self { noise, sign }
    }

    /// The private keys, for saving on this device only.
    pub fn to_bytes(&self) -> [u8; 64] {
        let mut bytes = [0; 64];
        bytes[..32].copy_from_slice(&self.noise);
        bytes[32..].copy_from_slice(self.sign.as_bytes());
        bytes
    }

    pub fn noise_public(&self) -> [u8; 32] {
        MontgomeryPoint::mul_base_clamped(self.noise).to_bytes()
    }

    pub fn sign_public(&self) -> [u8; 32] {
        self.sign.verifying_key().to_bytes()
    }

    pub fn sign(&self, message: &[u8]) -> [u8; 64] {
        self.sign.sign(message).to_bytes()
    }

    pub fn device_id(&self) -> DeviceId {
        let hash = Sha256::digest(self.sign_public());
        DeviceId(short_id(&hash[..16]))
    }

    pub(crate) fn noise_private(&self) -> &[u8; 32] {
        &self.noise
    }
}

impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Identity({})", self.device_id().as_str())
    }
}

/// The relay's name for a device, made from its public signing key.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct DeviceId(String);

impl DeviceId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for DeviceId {
    type Error = Error;

    fn try_from(text: String) -> Result<Self> {
        if is_short_id(&text) {
            Ok(Self(text))
        } else {
            Err(Error::DeviceId)
        }
    }
}

impl From<DeviceId> for String {
    fn from(id: DeviceId) -> Self {
        id.0
    }
}

/// 16 bytes as 26 lowercase letters and digits.
pub(crate) fn short_id(bytes: &[u8]) -> String {
    BASE32_NOPAD.encode(bytes).to_ascii_lowercase()
}

pub(crate) fn is_short_id(text: &str) -> bool {
    let decoded = BASE32_NOPAD.decode(text.to_ascii_uppercase().as_bytes());
    decoded.is_ok_and(|bytes| bytes.len() == 16) && !text.contains(|c: char| c.is_uppercase())
}
