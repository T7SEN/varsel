//! The tray icon and its menu.

use std::sync::{Mutex, PoisonError};

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use varsel_app::background::{Status, Varsel};
use varsel_app::glance::{Light, icon_part};
use windows_registry::CURRENT_USER;

use crate::window::{Page, open_window};

const ID: &str = "main";
const OPEN: &str = "open";
const PAIR: &str = "pair";
const QUIT: &str = "quit";

/// Only used on the main thread, so its lock never waits.
struct Shown {
    line: MenuItem<Wry>,
    icon: Mutex<Option<Icon>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Icon {
    light: Light,
    dark_taskbar: bool,
    px: u32,
}

/// Call this on the main thread, like everything here.
pub fn build(app: &AppHandle, status: &Status) -> tauri::Result<()> {
    let item = |id, text: &str, enabled| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let line = item("line", &status.summary, false)?;
    let menu = Menu::with_items(
        app,
        &[
            &line,
            &PredefinedMenuItem::separator(app)?,
            &item(OPEN, "Open Varsel", true)?,
            &item(PAIR, "Pair a phone", true)?,
            &PredefinedMenuItem::separator(app)?,
            &item(QUIT, "Quit", true)?,
        ],
    )?;
    TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN => open_window(app, Page::Usual),
            PAIR => open_window(app, Page::Pair),
            QUIT => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => open_window(tray.app_handle(), Page::Usual),
            // The taskbar may have changed its color or size since the last look.
            TrayIconEvent::Enter { .. } => {
                let app = tray.app_handle();
                if let Some(varsel) = app.try_state::<Varsel>() {
                    // Copied first, because Windows can take a while.
                    let status = varsel.view().borrow().status.clone();
                    show(app, &status);
                }
            }
            _ => {}
        })
        .build(app)?;
    app.manage(Shown {
        line,
        icon: Mutex::default(),
    });
    show(app, status);
    Ok(())
}

/// Brings the icon and the menu up to date.
pub fn show(app: &AppHandle, status: &Status) {
    let (Some(shown), Some(tray)) = (app.try_state::<Shown>(), app.tray_by_id(ID)) else {
        return;
    };
    // If Windows doesn't take one of these, the next change tries again.
    let _ = shown.line.set_text(&status.summary);
    let _ = tray.set_tooltip(Some(format!("Varsel: {}", status.summary)));
    let icon = Icon {
        light: Light::of(status.phase, status.relay),
        dark_taskbar: dark_taskbar(),
        px: tray_px(app),
    };
    let mut last = shown.icon.lock().unwrap_or_else(PoisonError::into_inner);
    if *last != Some(icon)
        && let Some(image) = image(icon)
        && tray.set_icon(Some(image)).is_ok()
    {
        *last = Some(icon);
    }
}

fn image(icon: Icon) -> Option<Image<'static>> {
    macro_rules! file {
        ($name:literal) => {
            include_bytes!(concat!("../icons/tray/", $name, ".ico"))
        };
    }
    let file: &'static [u8] = match (icon.light, icon.dark_taskbar) {
        (Light::Closed, true) => file!("closed-dark"),
        (Light::Closed, false) => file!("closed-light"),
        (Light::Connected, true) => file!("connected-dark"),
        (Light::Connected, false) => file!("connected-light"),
        (Light::Match, true) => file!("match-dark"),
        (Light::Match, false) => file!("match-light"),
        (Light::Lost, true) => file!("lost-dark"),
        (Light::Lost, false) => file!("lost-light"),
    };
    Image::from_bytes(icon_part(file, icon.px)?).ok()
}

/// The taskbar is dark unless Windows says otherwise.
fn dark_taskbar() -> bool {
    let key = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
    let light = CURRENT_USER.open(key);
    let light = light.and_then(|key| key.get_u32("SystemUsesLightTheme"));
    light.map_or(true, |light| light == 0)
}

/// Tray icons are 16 pixels wide, and grow with the screen's scaling.
fn tray_px(app: &AppHandle) -> u32 {
    let monitor = app.primary_monitor().ok().flatten();
    let scale = monitor.map_or(2.0, |monitor| monitor.scale_factor());
    (16.0 * scale.clamp(1.0, 5.0)).round() as u32
}

pub fn quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(varsel) = app.try_state::<Varsel>() {
            varsel.stop().await;
        }
        app.exit(0);
    });
}
