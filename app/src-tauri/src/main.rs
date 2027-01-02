// No console window behind the tray.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "headless")]
mod headless;
mod tray;
mod updates;
mod window;

use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_notification::NotificationExt;
use varsel_app::autostart::Autostart;
use varsel_app::background::{Config, PairingStage, Varsel};
use varsel_app::log;
use varsel_app::prefs::Prefs;
use varsel_app::resting;
use varsel_app::store::Found;
use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

use crate::updates::Updates;
use crate::window::{NextStart, Page, open_window};

/// Where the relay and the phone app are. Until Varsel has its web address, that's this PC.
const SITE: &str = match option_env!("VARSEL_SITE") {
    Some(site) => site,
    None => "http://127.0.0.1:8787",
};

/// Set for tests, which bring their own relay, League client and folder.
#[cfg(any(debug_assertions, feature = "headless"))]
fn test_folder() -> Option<PathBuf> {
    std::env::var_os("VARSEL_FOLDER").map(Into::into)
}

#[cfg(not(any(debug_assertions, feature = "headless")))]
fn test_folder() -> Option<PathBuf> {
    None
}

#[cfg(any(debug_assertions, feature = "headless"))]
fn for_tests(config: &mut Config) {
    if let Ok(site) = std::env::var("VARSEL_SITE") {
        config.site = site;
    }
    if let Some(path) = std::env::var_os("VARSEL_LOCKFILE") {
        config.league.lockfile = varsel_lcu::LockfileSource::At(path.into());
    }
    if let Ok(name) = std::env::var("VARSEL_PROCESS") {
        config.league.process_name = name;
    }
}

fn config(folder: PathBuf) -> Config {
    let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into());
    #[cfg_attr(not(any(debug_assertions, feature = "headless")), expect(unused_mut))]
    let mut config = Config::new(SITE.into(), folder, name);
    #[cfg(any(debug_assertions, feature = "headless"))]
    for_tests(&mut config);
    config
}

fn main() {
    #[cfg(feature = "headless")]
    if std::env::args().any(|arg| arg == "--headless") {
        return headless::run();
    }
    let mut context = tauri::generate_context!();
    if cfg!(debug_assertions) {
        // So it never gets in the way of an installed Varsel.
        context.config_mut().identifier = "com.t7sen.varsel-dev".into();
    }
    let mut builder = tauri::Builder::default();
    if test_folder().is_none() {
        // First, so a second launch does nothing but open the window of the first.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            open_window(app, Page::Usual);
        }));
    }
    let app = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            window::get_view,
            window::start_pairing,
            window::approve_pairing,
            window::remove_phone,
            window::get_settings,
            window::set_autostart,
            window::get_log,
            window::save_report,
            window::open_form,
            window::open_source,
            window::get_crash,
            window::forget_crash,
            window::rename_phone,
            window::try_alerts,
            window::get_home,
            window::open_league,
            window::set_switch,
            window::check_update,
            window::install_update,
            window::end_survey,
        ])
        .setup(|app| {
            let started = folder(app.handle()).and_then(|folder| {
                restart_after_a_crash(app.handle(), folder.clone());
                start(app.handle(), folder)
            });
            if let Err(error) = started {
                give_up(&error.to_string());
            }
            Ok(())
        })
        .build(context);
    match app {
        Ok(app) => app.run(|app, event| {
            // The last window closed. Quit gives a code.
            if let RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
                if !window::stays(app) {
                    tray::quit(app);
                }
            }
        }),
        Err(error) => give_up(&error.to_string()),
    }
}

/// Half of Varsel would be worse than none: the tray would go on showing the last thing it knew.
fn restart_after_a_crash(app: &AppHandle, folder: PathBuf) {
    let (app, start) = (app.clone(), Instant::now());
    let main = std::thread::current().id();
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |crash| {
        usual(crash);
        let too_many = note_crash(&folder, crash);
        // It would only crash again.
        if too_many || start.elapsed() < Duration::from_secs(60) {
            give_up("Something went wrong inside Varsel. Try to open it again.");
        }
        NextStart::write(&folder, NextStart::Tray);
        if std::thread::current().id() == main {
            // Nothing would be left that could act on a request.
            app.restart();
        }
        app.request_restart();
    }));
}

/// For the next start, so a report can say why. A text that was put together could hold anything,
/// so only one that's written in the code counts. Returns whether there were too many.
fn note_crash(folder: &Path, crash: &PanicHookInfo) -> bool {
    let place = crash.location().map_or_else(String::new, |place| {
        let file = place.file().rsplit(['/', '\\']).next().unwrap_or_default();
        format!("{file}:{}", place.line())
    });
    log::crashed(folder, &place, crash.payload().downcast_ref().copied())
}

/// Where Varsel keeps everything.
fn folder(app: &AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    Ok(match test_folder() {
        Some(folder) => folder,
        None => app.path().app_local_data_dir()?,
    })
}

/// Right after Windows starts, a file may be in use for a moment, or its key store isn't there yet.
const START_AGAIN: [Duration; 4] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
];

fn keep_trying<T, E>(waits: &[Duration], mut start: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    for wait in waits {
        if let Ok(started) = start() {
            return Ok(started);
        }
        std::thread::sleep(*wait);
    }
    start()
}

fn start(app: &AppHandle, folder: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    // One that restarted during a game is still as slow as the one before it.
    let _ = resting::rest(false);
    // A build for development never gets in the way of an installed Varsel.
    let name = if cfg!(debug_assertions) {
        "Varsel-dev"
    } else {
        "Varsel"
    };
    let autostart = Autostart::new(name, std::env::current_exe()?, &folder);
    let varsel = keep_trying(&START_AGAIN, || {
        let config = config(folder.clone());
        tauri::async_runtime::block_on(async { Varsel::start(config) })
    })?;
    let mut view = varsel.view();
    let found = varsel.found();
    let first = found == Found::Nothing;
    let installed = !cfg!(debug_assertions) && test_folder().is_none();
    autostart.begin(first && installed);
    app.manage(autostart);
    let prefs = Prefs::open(&folder);
    let (switches, damaged) = (prefs.switches(), prefs.damaged());
    varsel.allow_phone_control(switches.phone_control);
    // Only an installed Varsel can be replaced.
    let updates = if installed {
        updates::start(app, &varsel, &folder)
    } else {
        Updates::never()
    };
    let (mut league, mut activity) = (varsel.league(), varsel.activity());
    let mut update = updates.view();
    app.manage(prefs);
    app.manage(updates);
    app.manage(varsel);
    tray::build(app, &view.borrow_and_update().status)?;
    if found == Found::Damaged {
        let text = "Your saved phones couldn't be read. Pair them again.";
        notify(app, "Varsel had to start over", text);
    }
    if damaged {
        let text = "Your settings couldn't be read. Phones can only watch until you turn Phone \
                    control on again.";
        notify(app, "Check Varsel's settings", text);
    }

    if NextStart::opens(NextStart::take(&folder), first, switches.start_in_tray) {
        open_window(app, Page::Usual);
    }

    let window = app.clone();
    tauri::async_runtime::spawn(async move {
        // An error means that Varsel is closing.
        while tokio::select! {
            changed = league.changed() => changed.is_ok(),
            changed = activity.changed() => changed.is_ok(),
        } {
            // Only the newest counts.
            league.mark_unchanged();
            activity.mark_unchanged();
            window::tell_home(&window);
        }
    });
    let window = app.clone();
    tauri::async_runtime::spawn(async move {
        // It ends at once in a build that can't be replaced.
        while update.changed().await.is_ok() {
            window::tell_update(&window, &update.borrow_and_update());
        }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut comparing = false;
        while view.changed().await.is_ok() {
            let view = view.borrow_and_update().clone();
            window::tell(&app, &view);
            window::rest_during_a_game(&app);
            let compare = matches!(view.pairing, Some(PairingStage::Compare { .. }));
            if compare && !comparing && !window::in_front(&app) {
                let text = "Open Varsel from the tray and compare the digits.";
                notify(&app, "A phone wants to pair", text);
            }
            comparing = compare;
            let handle = app.clone();
            // An error means that Varsel is closing.
            let _ = app.run_on_main_thread(move || tray::show(&handle, &view.status));
        }
    });
    Ok(())
}

fn notify(app: &AppHandle, title: &str, text: &str) {
    // The player may have turned them off. Then the window still shows everything.
    let _ = app.notification().builder().title(title).body(text).show();
}

/// Varsel can't run and has no tray yet, so a box says why.
fn give_up(why: &str) -> ! {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let (why, title) = (wide(why), wide("Varsel can't run"));
    // SAFETY: both texts end with a zero and live through the call.
    unsafe {
        MessageBoxW(
            null_mut(),
            why.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        )
    };
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_start_that_fails_for_a_moment_is_tried_again() {
        let mut tries = 0;
        let mut works_at = |at: i32| {
            tries = 0;
            keep_trying(&[Duration::ZERO; 2], || {
                tries += 1;
                if tries == at { Ok(tries) } else { Err(tries) }
            })
        };
        assert_eq!(
            [1, 2, 3, 4].map(&mut works_at),
            [Ok(1), Ok(2), Ok(3), Err(3)]
        );
    }
}
