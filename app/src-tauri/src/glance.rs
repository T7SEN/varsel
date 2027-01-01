//! What the tray shows at a glance.

use varsel_protocol::Phase;

use crate::relay_link::RelayState;

/// The light in the tray icon.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Light {
    Closed,
    Connected,
    Match,
    Lost,
}

impl Light {
    pub fn of(phase: Phase, relay: RelayState) -> Self {
        match (phase, relay) {
            // Without League there's nothing to lose.
            (Phase::LeagueClosed, _) => Self::Closed,
            (_, RelayState::Connecting | RelayState::Full) => Self::Lost,
            (Phase::MatchFound, _) => Self::Match,
            _ => Self::Connected,
        }
    }
}

/// One line for the tray menu and the window.
pub fn summary(phase: Phase, relay: RelayState, phones: usize) -> String {
    match relay {
        RelayState::Connecting => return "Connecting to Varsel's server".into(),
        RelayState::Full => return "Varsel is full right now, trying again soon".into(),
        RelayState::Connected => {}
    }
    let league = match phase {
        Phase::LeagueClosed => "Waiting for League to open",
        Phase::NoLobby => "League is open",
        Phase::Lobby => "In a lobby",
        Phase::InQueue => "In queue",
        Phase::MatchFound => "Match found",
        Phase::ChampSelect => "In champion select",
        Phase::InGame => "In a game",
        Phase::Honor | Phase::AfterGame => "Game over",
        Phase::Unsupported => "This mode isn't supported yet",
    };
    match phones {
        0 => league.into(),
        1 => format!("{league}, 1 phone connected"),
        _ => format!("{league}, {phones} phones connected"),
    }
}

/// The part of an icon file that was drawn for `px` pixels, as a PNG. If there's none, it's the
/// next larger one, because shrinking looks better than growing.
pub fn icon_part(ico: &'static [u8], px: u32) -> Option<&'static [u8]> {
    let number = |at: usize, length: usize| {
        let bytes = ico.get(at..at + length)?;
        let bytes = bytes.iter().rev();
        Some(bytes.fold(0, |all, byte| all << 8 | *byte as usize))
    };
    let parts = (0..number(4, 2)?).filter_map(|part| {
        let at = 6 + 16 * part;
        // A width of 256 is written as 0.
        let width = match number(at, 1)? {
            0 => 256,
            width => width as u32,
        };
        let (length, start) = (number(at + 8, 4)?, number(at + 12, 4)?);
        Some((width, ico.get(start..start + length)?))
    });
    let parts: Vec<_> = parts.collect();
    let larger = parts.iter().filter(|(width, _)| *width >= px);
    let best = larger.min_by_key(|(width, _)| *width);
    let largest = || parts.iter().max_by_key(|(width, _)| *width);
    best.or_else(largest).map(|(_, png)| *png)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_light_follows_the_app() {
        use RelayState::{Connected, Connecting, Full};
        for (phase, relay, light) in [
            (Phase::LeagueClosed, Connected, Light::Closed),
            (Phase::LeagueClosed, Connecting, Light::Closed),
            (Phase::Lobby, Connected, Light::Connected),
            (Phase::MatchFound, Connected, Light::Match),
            (Phase::MatchFound, Connecting, Light::Lost),
            (Phase::InQueue, Full, Light::Lost),
        ] {
            assert_eq!(Light::of(phase, relay), light, "{phase:?} {relay:?}");
        }
    }

    #[test]
    fn the_line_says_what_is_going_on() {
        let line = |phase, phones| summary(phase, RelayState::Connected, phones);
        assert_eq!(line(Phase::LeagueClosed, 0), "Waiting for League to open");
        assert_eq!(line(Phase::InQueue, 1), "In queue, 1 phone connected");
        assert_eq!(line(Phase::Lobby, 2), "In a lobby, 2 phones connected");
        let lost = summary(Phase::Lobby, RelayState::Connecting, 0);
        assert_eq!(lost, "Connecting to Varsel's server");
    }

    #[test]
    fn an_icon_is_taken_at_the_size_it_was_drawn_for() {
        let ico = include_bytes!("../icons/tray/match-dark.ico");
        // The width in a PNG's header.
        let width = |px| {
            let png = icon_part(ico, px).unwrap();
            u32::from_be_bytes(png[16..20].try_into().unwrap())
        };
        assert_eq!(
            [16, 20, 24, 28, 32, 48].map(width),
            [16, 20, 24, 32, 32, 48]
        );
        assert_eq!(width(64), 48);
    }

    #[test]
    fn a_broken_icon_is_no_icon() {
        let ico: &'static [u8] = include_bytes!("../icons/tray/match-dark.ico");
        for length in [0, 5, 6, 20, 100] {
            assert!(icon_part(&ico[..length], 16).is_none());
        }
    }
}
