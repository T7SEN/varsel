//! Draws a QR code in Varsel's own look: the squares are joined into upright rays of light, with
//! the logo in the middle. Any phone's camera can read it.

use std::fmt::Write;

use qrcode::{Color, EcLevel, QrCode};

/// Light squares around the code. Cameras need them to find it.
const MARGIN: usize = 4;
/// The large squares in three of the corners.
const EYE: usize = 7;
/// How many squares the logo's spot takes in each direction. The code can repair what's missing
/// there. The logo itself takes 7.5 of them, so no ray comes close to it.
const SPOT: usize = 11;

const DEFS: &str = r##"<linearGradient id="plate" gradientUnits="userSpaceOnUse" x1="-4" y1="-4" x2="20" y2="45"><stop stop-color="#fff"/><stop offset="1" stop-color="#c9f8f0"/></linearGradient><linearGradient id="rays" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="41"><stop stop-color="#085a5b"/><stop offset="1" stop-color="#04232b"/></linearGradient>"##;
const MARK: &str = r##"<path fill="#04232b" d="M7.9 246 51.8 124 95.8 246ZM135.8 246 191.9 90 248.1 246Z"/><path fill="#0c8f88" d="M115.8 6 138.8 144.1 115.8 208 92.8 144.1Z"/>"##;

/// An SVG. `None` if the link is too long for a QR code.
pub fn of(link: &str) -> Option<String> {
    let code = QrCode::with_error_correction_level(link, EcLevel::M).ok()?;
    let size = code.width();
    let full = size + 2 * MARGIN;
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-{MARGIN} -{MARGIN} {full} {full}"><defs>{DEFS}</defs><rect x="-{MARGIN}" y="-{MARGIN}" width="{full}" height="{full}" rx="6.5" fill="url(#plate)"/><g fill="url(#rays)">"#
    );
    let dark = |x: usize, y: usize| {
        code[(x, y)] == Color::Dark && !in_eye(size, x, y) && !under_logo(size, x, y)
    };
    for x in 0..size {
        let mut y = 0;
        while y < size {
            let long = (y..size).take_while(|y| dark(x, *y)).count();
            if long > 0 {
                let (left, top) = (x as f64 + 0.07, y as f64 + 0.03);
                let height = long as f64 - 0.06;
                // Writing to a string can't fail.
                let _ = write!(
                    svg,
                    r#"<rect x="{left:.2}" y="{top:.2}" width=".86" height="{height:.2}" rx=".43"/>"#
                );
            }
            y += long + 1;
        }
    }
    svg.push_str("</g>");
    for (x, y) in [(0, 0), (size - EYE, 0), (0, size - EYE)] {
        for (inside, round, fill) in [
            (0, 2.5, "#04232b"),
            (1, 1.5, "url(#plate)"),
            (2, 0.9, "#0a6a68"),
        ] {
            let (x, y, wide) = (x + inside, y + inside, EYE - 2 * inside);
            let _ = write!(
                svg,
                r#"<rect x="{x}" y="{y}" width="{wide}" height="{wide}" rx="{round}" fill="{fill}"/>"#
            );
        }
    }
    // The logo is drawn on 256 by 256 with a little space around it.
    let corner = size as f64 / 2.0 - 4.0;
    let _ = write!(
        svg,
        r#"<g transform="translate({corner} {corner}) scale(.03125)">{MARK}</g></svg>"#
    );
    Some(svg)
}

fn in_eye(size: usize, x: usize, y: usize) -> bool {
    let far = size - EYE;
    (x < EYE && (y < EYE || y >= far)) || (x >= far && y < EYE)
}

fn under_logo(size: usize, x: usize, y: usize) -> bool {
    let spot = (size - SPOT) / 2..(size + SPOT) / 2;
    spot.contains(&x) && spot.contains(&y)
}
