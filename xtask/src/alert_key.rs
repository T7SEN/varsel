//! Makes the key that signs match alerts.

use std::path::Path;

use data_encoding::BASE64URL_NOPAD;
use p256::SecretKey;
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::pkcs8::EncodePrivateKey;

use crate::save_new;

/// The private half only goes into the file.
pub fn new_key(path: &Path) -> Result<String, String> {
    let private = SecretKey::try_generate().map_err(|_| "Windows didn't give a random key.")?;
    let der = private.to_pkcs8_der().map_err(|error| error.to_string())?;
    save_new(path, &BASE64URL_NOPAD.encode(der.as_bytes()))?;
    let public = private.public_key().to_sec1_point(false);
    Ok(format!(
        "The private key is in {}. Keep it secret and keep a copy.\n\
         It has to be the relay's VAPID_PRIVATE_KEY secret.\n\
         pushKey in relay/public/config.json has to be:\n{}",
        path.display(),
        BASE64URL_NOPAD.encode(public.as_bytes())
    ))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use p256::pkcs8::DecodePrivateKey;

    use super::*;

    #[test]
    fn a_new_key_never_replaces_a_file_and_is_never_printed() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("new folder").join("key");
        let printed = new_key(&path).unwrap();
        let private = fs::read_to_string(&path).unwrap();
        assert!(!printed.contains(private.trim()));

        let der = BASE64URL_NOPAD.decode(private.trim().as_bytes()).unwrap();
        let key = SecretKey::from_pkcs8_der(&der).unwrap();
        let inner = BASE64URL_NOPAD.encode(&key.to_bytes());
        assert!(!printed.contains(&inner));
        let public = key.public_key().to_sec1_point(false);
        let public = BASE64URL_NOPAD.encode(public.as_bytes());
        assert!(printed.contains(&public), "{printed}");
        // The relay reads the public half from the same file.
        assert!(der.ends_with(key.public_key().to_sec1_point(false).as_bytes()));

        assert!(new_key(&path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), private);
        assert_ne!(new_key(&folder.path().join("other")).unwrap(), printed);
    }
}
