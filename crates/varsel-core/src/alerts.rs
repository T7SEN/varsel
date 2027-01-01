//! Alerts for a phone that is locked or has Varsel closed. The PC encrypts them, so the relay and
//! the alert service can't read them.

use data_encoding::BASE64URL_NOPAD;
use varsel_protocol::{AlertBody, AlertKind, DeviceId, MomentId, PushAddress};
use web_push_native::{Auth, encrypt, p256::PublicKey};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Alert {
    pub kind: AlertKind,
    pub pc: DeviceId,
    pub moment: MomentId,
}

/// More than any alert needs, and far less than the services take.
const LENGTH: usize = 512;

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum AlertError {
    #[error("this phone's alert address can't be used")]
    Address,
    #[error("the alert couldn't be encrypted")]
    Encrypt,
}

/// What came of an alert, from the status in the relay's `pushResult`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlertResult {
    Sent,
    /// The phone turned alerts off or removed Varsel. This address won't work again.
    Gone,
    /// This one didn't arrive. The same one may, a moment later.
    Failed,
    /// The service didn't want this one, so sending it again won't help.
    Refused,
}

/// Encrypts an alert for one phone. The relay signs the result and passes it on.
pub fn build_alert(to: &PushAddress, alert: &Alert) -> Result<Vec<u8>, AlertError> {
    let read = |text: &str| {
        let bytes = BASE64URL_NOPAD.decode(text.as_bytes());
        bytes.map_err(|_| AlertError::Address)
    };
    let key = PublicKey::from_sec1_bytes(&read(&to.p256dh)?).map_err(|_| AlertError::Address)?;
    let auth = Auth::try_from(read(&to.auth)?).map_err(|_| AlertError::Address)?;

    let (title, text) = match alert.kind {
        AlertKind::Match => ("Match found", "Tap to accept. You have a few seconds."),
        // Alerts pass through other companies' servers, so they never say who it is.
        AlertKind::Invite => ("Lobby invite", "Tap to see who wants you to join."),
        AlertKind::Turn => ("Your turn", "Tap to ban or pick a champion."),
        AlertKind::Test => ("Test alert", "Alerts work on this phone."),
    };
    let body = AlertBody {
        kind: alert.kind,
        pc: alert.pc.clone(),
        moment: alert.moment.clone(),
        title: title.into(),
        text: text.into(),
    };
    let mut body = serde_json::to_vec(&body).map_err(|_| AlertError::Encrypt)?;
    // The alert service sees how long it is. Spaces after the text change nothing for the phone.
    body.resize(body.len().max(LENGTH), b' ');
    encrypt(body, &key, &auth).map_err(|_| AlertError::Encrypt)
}

pub fn alert_result(status: u16) -> AlertResult {
    match status {
        200..=299 => AlertResult::Sent,
        404 | 410 => AlertResult::Gone,
        0 | 429 | 500.. => AlertResult::Failed,
        _ => AlertResult::Refused,
    }
}
