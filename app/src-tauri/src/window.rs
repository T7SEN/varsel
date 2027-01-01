//! The window and what its page can ask for. It only opens from the tray, a second launch, or at the
//! start if the player wants that.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{fs, io};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Webview, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use varsel_app::autostart::Autostart;
use varsel_app::background::{Home, Offer, PairingStage, Varsel, View};
use varsel_app::prefs::{Prefs, Switch, Switches};
use varsel_app::{league_app, report, resting};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    ICoreWebView2_19,
};
use windows_core::Interface;
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GetAncestor, GetForegroundWindow, GetWindowRect, IsWindow, SW_SHOWNORMAL,
    WindowFromPoint,
};

use crate::updates::{Ask, UpdateView, Updates};

pub const WINDOW: &str = "main";
const PAIR_EVENT: &str = "pair";
const VIEW_EVENT: &str = "view";
const HOME_EVENT: &str = "home";
const UPDATE_EVENT: &str = "update";
const COVERED_EVENT: &str = "covered";
/// Without a graphics card, the window needs a browser of its own, with a folder of its own.
const PLAIN_FOLDER: &str = "window-without-graphics-card";
/// The first part is the default. Setting anything else replaces it, so it's repeated here.
const PLAIN: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-gpu";
/// The survey's address, once there is one. Until then, nobody is asked.
const SURVEY: Option<&str> = None;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Page {
    Usual,
    Pair,
    /// Where the player was when the window had to open again.
    Settings,
}

/// What a start after an update or a crash does, whatever the switch in the settings says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextStart {
    Tray,
    Window,
}

impl NextStart {
    pub fn write(folder: &Path, next: Self) {
        let text = match next {
            Self::Tray => "tray",
            Self::Window => "window",
        };
        // If this fails, it's a start like any other.
        let _ = fs::write(folder.join("next-start"), text);
    }

    /// Whether the window opens. The very first time, a player who sees nothing but a new icon
    /// next to the clock would think that Varsel doesn't work.
    pub fn opens(next: Option<Self>, first: bool, in_tray: bool) -> bool {
        next.map_or(first || !in_tray, |next| next == Self::Window)
    }

    /// It only counts once.
    pub fn take(folder: &Path) -> Option<Self> {
        let path = folder.join("next-start");
        let text = fs::read_to_string(&path).ok()?;
        let _ = fs::remove_file(path);
        match text.as_str() {
            "tray" => Some(Self::Tray),
            "window" => Some(Self::Window),
            _ => None,
        }
    }
}

/// The window is about to open again, so it wasn't the player who closed it.
static REOPENING: AtomicBool = AtomicBool::new(false);

/// Whether Varsel goes on after its window closed.
pub fn stays(app: &AppHandle) -> bool {
    let prefs = app.try_state::<Prefs>();
    REOPENING.load(Ordering::Relaxed) || prefs.is_none_or(|prefs| prefs.switches().close_to_tray)
}

/// Held until a new window exists, so two quick clicks don't make two.
static OPENING: Mutex<()> = Mutex::new(());

/// Brings the window to the front, or makes one. Making one on the main thread can hang.
pub fn open_window(app: &AppHandle, page: Page) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _opening = OPENING.lock().unwrap_or_else(PoisonError::into_inner);
        // The tray stays, so a failure only means another click.
        let _ = show_window(&app, page);
    });
}

/// Which browser draws the window is settled when it opens.
fn open_again(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _opening = OPENING.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(window) = app.get_webview_window(WINDOW) else {
            return;
        };
        let place = (
            window.outer_position(),
            window.inner_size(),
            window.is_maximized(),
        );
        REOPENING.store(true, Ordering::Relaxed);
        if window.destroy().is_ok() {
            while app.get_webview_window(WINDOW).is_some() {
                std::thread::sleep(Duration::from_millis(10));
            }
            // The tray stays, so a failure only means another click.
            let _ = show_window(&app, Page::Settings);
            if let (Some(window), (Ok(at), Ok(size), Ok(maximized))) =
                (app.get_webview_window(WINDOW), place)
            {
                put_back(&window, at, size, maximized);
            }
        }
        REOPENING.store(false, Ordering::Relaxed);
    });
}

fn put_back(window: &WebviewWindow, at: PhysicalPosition<i32>, size: PhysicalSize<u32>, max: bool) {
    // Otherwise, it's in the middle of the screen.
    let _ = if max {
        window.maximize()
    } else {
        window.set_size(size).and_then(|()| window.set_position(at))
    };
}

fn show_window(app: &AppHandle, page: Page) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        if page == Page::Pair {
            app.emit_to(WINDOW, PAIR_EVENT, ())?;
        }
        return Ok(());
    }
    let start = match page {
        Page::Usual => "index.html",
        Page::Pair => "index.html#pair",
        Page::Settings => "index.html#settings",
    };
    let mut window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App(start.into()))
        .title("Varsel")
        .inner_size(900.0, 560.0)
        .min_inner_size(760.0, 520.0)
        .background_color((5, 11, 20).into())
        // The page has its own buttons at the top right. Without this, Windows' white bar is above it.
        .decorations(false)
        .center();
    let prefs = app.try_state::<Prefs>();
    if prefs.is_some_and(|prefs| !prefs.switches().hardware) {
        let folder = app.path().app_local_data_dir()?.join(PLAIN_FOLDER);
        window = window.additional_browser_args(PLAIN).data_directory(folder);
    }
    let window = window.build()?;
    if let Some(varsel) = app.try_state::<Varsel>() {
        keep_off_streams(&window, &varsel.view().borrow());
    }
    if RESTING.load(Ordering::Relaxed) {
        save_memory(&window, true);
    }
    let page: Webview = window.as_ref().clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Resized(_) = event {
            rest_while_minimized(&page);
        }
    });
    std::thread::spawn(move || rest_while_covered(&window));
    Ok(())
}

/// Whether Varsel leaves the PC to the game now.
static RESTING: AtomicBool = AtomicBool::new(false);

/// Leaves the PC to the game that's running, if the player wants that.
pub fn rest_during_a_game(app: &AppHandle) {
    let (Some(varsel), Some(prefs)) = (app.try_state::<Varsel>(), app.try_state::<Prefs>()) else {
        return;
    };
    let on = varsel.view().borrow().status.playing && prefs.switches().performance;
    if RESTING.swap(on, Ordering::Relaxed) == on {
        return;
    }
    // If Windows says no, Varsel runs as it always does.
    let _ = resting::rest(on);
    if let Some(window) = app.get_webview_window(WINDOW) {
        save_memory(&window, on);
    }
}

fn save_memory(window: &WebviewWindow, on: bool) {
    let level = if on {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    // An old WebView2 can't do this, and works without it.
    let _ = window.with_webview(move |webview| {
        // SAFETY: this runs on the thread the view belongs to, while it's there.
        let _ = unsafe {
            let view = webview.controller().CoreWebView2();
            view.and_then(|view| view.cast::<ICoreWebView2_19>())
                .and_then(|view| view.SetMemoryUsageTargetLevel(level))
        };
    });
}

/// WebView2 goes on drawing in a minimized window unless it's told that nobody sees it.
fn rest_while_minimized(page: &Webview) {
    // If this fails, it only draws for nothing.
    let _ = match page.window().is_minimized() {
        Ok(true) => page.hide(),
        _ => page.show(),
    };
}

/// It also goes on drawing behind other windows, such as League's. So the page is told, and stops
/// everything that moves by itself. Ends with the window.
fn rest_while_covered(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    // The page has to be there to hear it.
    std::thread::sleep(Duration::from_secs(3));
    let mut before = false;
    // SAFETY: this only asks, and a window that's gone is an answer too.
    while unsafe { IsWindow(handle.0) } != 0 {
        let now = is_covered(handle.0);
        if now != before && window.emit_to(WINDOW, COVERED_EVENT, now).is_ok() {
            before = now;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Looks at 96 places all over the window. A strip too thin for them can stand still for a while.
fn is_covered(window: HWND) -> bool {
    const ACROSS: i32 = 12;
    const DOWN: i32 = 8;
    let mut at = RECT::default();
    // SAFETY: `at` lives through the call, and a window that's gone only makes it fail.
    let (front, found) = unsafe { (GetForegroundWindow(), GetWindowRect(window, &mut at)) };
    if front == window || found == 0 {
        return false;
    }
    let (width, height) = (at.right - at.left, at.bottom - at.top);
    let mut places = (0..ACROSS * DOWN).map(|place| POINT {
        x: at.left + width * (2 * (place % ACROSS) + 1) / (2 * ACROSS),
        y: at.top + height * (2 * (place / ACROSS) + 1) / (2 * DOWN),
    });
    // SAFETY: both only ask. The page is a window inside of this one.
    !places.any(|place| unsafe { GetAncestor(WindowFromPoint(place), GA_ROOT) } == window)
}

/// Whether the player is looking at the window.
pub fn in_front(app: &AppHandle) -> bool {
    let window = app.get_webview_window(WINDOW);
    window.is_some_and(|window| window.is_focused().unwrap_or(false))
}

/// While there's a pairing code in the window, streams and recordings don't show the window at all.
/// Otherwise, somebody watching could scan it before the player does.
fn keep_off_streams(window: &WebviewWindow, view: &View) {
    let shows_code = matches!(
        view.pairing,
        Some(PairingStage::Open | PairingStage::Compare { .. })
    );
    // If it fails, pairing still works.
    let _ = window.set_content_protected(shows_code);
}

pub fn tell(app: &AppHandle, view: &View) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        keep_off_streams(&window, view);
    }
    // An error means that there's no window.
    let _ = app.emit_to(WINDOW, VIEW_EVENT, view);
}

/// What Home shows. Putting it together is only worth it if someone can see it.
pub fn tell_home(app: &AppHandle) {
    if app.get_webview_window(WINDOW).is_some()
        && let Some(home) = app.state::<Varsel>().home()
    {
        let _ = app.emit_to(WINDOW, HOME_EVENT, home);
    }
}

pub fn tell_update(app: &AppHandle, update: &UpdateView) {
    let _ = app.emit_to(WINDOW, UPDATE_EVENT, update);
}

#[tauri::command]
pub fn get_view(varsel: State<'_, Varsel>) -> View {
    varsel.view().borrow().clone()
}

#[tauri::command]
pub async fn start_pairing(varsel: State<'_, Varsel>) -> Result<Offer, String> {
    varsel.start_pairing().await.map_err(|it| it.to_string())
}

#[tauri::command]
pub async fn approve_pairing(varsel: State<'_, Varsel>, id: u32, same: bool) -> Result<(), String> {
    varsel.approve_pairing(id, same).await;
    Ok(())
}

#[tauri::command]
pub async fn remove_phone(varsel: State<'_, Varsel>, id: String) -> Result<(), String> {
    varsel.remove_phone(&id).await.map_err(|it| it.to_string())
}

#[tauri::command]
pub async fn rename_phone(
    varsel: State<'_, Varsel>,
    id: String,
    name: String,
) -> Result<(), String> {
    let renamed = varsel.rename_phone(&id, &name).await;
    renamed.map_err(|it| it.to_string())
}

#[tauri::command]
pub async fn try_alerts(varsel: State<'_, Varsel>) -> Result<(), String> {
    varsel.try_alerts().await.map_err(|it| it.to_string())
}

#[tauri::command]
pub fn get_home(varsel: State<'_, Varsel>) -> Option<Home> {
    varsel.home()
}

#[tauri::command]
pub async fn open_league(varsel: State<'_, Varsel>) -> Result<(), String> {
    let opened = league_app::open();
    varsel.log_open_league(opened.as_ref().map(|_| ()).map_err(io::Error::kind));
    opened.map_err(|error| {
        let text = match error.kind() {
            io::ErrorKind::NotFound => "Varsel couldn't find League on this PC.",
            _ => "Windows couldn't open League. Open it yourself this time.",
        };
        text.into()
    })
}

#[derive(Serialize)]
pub struct Settings {
    autostart: bool,
    switches: Switches,
    version: String,
    update: UpdateView,
    /// Whether to ask the player how it's going.
    survey: bool,
}

#[tauri::command]
pub fn get_settings(
    app: AppHandle,
    autostart: State<'_, Autostart>,
    prefs: State<'_, Prefs>,
    updates: State<'_, Updates>,
) -> Settings {
    Settings {
        autostart: autostart.is_on(),
        switches: prefs.switches(),
        version: app.package_info().version.to_string(),
        update: updates.view().borrow().clone(),
        survey: SURVEY.is_some() && prefs.survey_due(now()),
    }
}

/// Returns all of them as they are now.
#[tauri::command]
pub fn set_switch(
    app: AppHandle,
    prefs: State<'_, Prefs>,
    varsel: State<'_, Varsel>,
    switch: Switch,
    on: bool,
) -> Result<Switches, String> {
    let before = prefs.switches();
    let saved = prefs.set(switch, on);
    saved.map_err(|_| "Varsel couldn't save this. Check that your disk isn't full.")?;
    let switches = prefs.switches();
    match switch {
        Switch::PhoneControl => varsel.allow_phone_control(on),
        Switch::Performance => rest_during_a_game(&app),
        Switch::Hardware if before != switches => open_again(&app),
        _ => {}
    }
    Ok(switches)
}

#[tauri::command]
pub fn check_update(updates: State<'_, Updates>) {
    updates.ask(Ask::Check);
}

#[tauri::command]
pub fn install_update(updates: State<'_, Updates>) {
    updates.ask(Ask::Install);
}

/// The player wants to answer the survey, or not to be asked.
#[tauri::command]
pub fn end_survey(prefs: State<'_, Prefs>, answer: bool) -> Result<(), String> {
    prefs.survey_done(now());
    match SURVEY.filter(|_| answer) {
        Some(address) => browse(address),
        None => Ok(()),
    }
}

/// Seconds since 1970.
fn now() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    now.map_or(0, |now| now.as_secs())
}

/// Returns what it's set to now.
#[tauri::command]
pub fn set_autostart(autostart: State<'_, Autostart>, on: bool) -> Result<bool, String> {
    let changed = autostart.set(on);
    changed.map_err(|_| "Windows didn't allow this. Try again.")?;
    Ok(autostart.is_on())
}

/// The log from this long ago until now, as a gzip file.
#[tauri::command]
pub async fn get_log(varsel: State<'_, Varsel>, back_ms: u64) -> Result<Response, String> {
    Ok(Response::new(
        varsel.pack_log(Duration::from_millis(back_ms)).await,
    ))
}

/// The report that was saved last, to show it next to the form.
static SAVED: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Saves the zip the page made in the Downloads folder, and returns its name.
#[tauri::command]
pub async fn save_report(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let failed = "Varsel couldn't save the report. Check that your disk isn't full.";
    let InvokeBody::Raw(zip) = request.body() else {
        return Err(failed.into());
    };
    let folder = app.path().download_dir().map_err(|_| failed)?;
    let path = report::save(&folder, zip).map_err(|_| failed)?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned());
    *SAVED.lock().unwrap_or_else(PoisonError::into_inner) = Some(path);
    Ok(name.unwrap_or_default())
}

/// Shows the saved report in its folder, and opens the form in the player's browser.
#[tauri::command]
pub async fn open_form(fields: String) -> Result<(), String> {
    let address = report::form(&fields).ok_or("Varsel couldn't open the form.")?;
    let saved = SAVED.lock().unwrap_or_else(PoisonError::into_inner).clone();
    if let Some(saved) = saved {
        // Explorer wants the quotes around the path alone. If it fails, the page says the name.
        let select = format!("/select,\"{}\"", saved.display());
        let _ = Command::new("explorer.exe").raw_arg(select).spawn();
    }
    browse(&address)
}

/// Opens Varsel's page on GitHub in the player's browser. The window can't choose the address.
#[tauri::command]
pub async fn open_source() -> Result<(), String> {
    browse(report::SOURCE)
}

/// Opens an address in the player's browser.
fn browse(address: &str) -> Result<(), String> {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let (open, address) = (wide("open"), wide(address));
    // SAFETY: both texts end with a zero and live through the call.
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            open.as_ptr(),
            address.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    // It's a number that only looks like a handle, and up to 32 is an error.
    if result as usize > 32 {
        Ok(())
    } else {
        Err("Varsel couldn't open your browser.".into())
    }
}

#[tauri::command]
pub fn get_crash(varsel: State<'_, Varsel>) -> Option<u64> {
    varsel.crashed()
}

#[tauri::command]
pub fn forget_crash(varsel: State<'_, Varsel>) {
    varsel.forget_crash();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_start_counts_once() {
        let folder = tempfile::tempdir().unwrap();
        assert_eq!(NextStart::take(folder.path()), None);
        for next in [NextStart::Tray, NextStart::Window] {
            NextStart::write(folder.path(), next);
            assert_eq!(NextStart::take(folder.path()), Some(next));
            assert_eq!(NextStart::take(folder.path()), None);
        }
    }

    #[test]
    fn the_first_start_ever_opens_the_window() {
        assert!(NextStart::opens(None, true, true));
        assert!(!NextStart::opens(None, false, true));
        assert!(NextStart::opens(None, false, false));
        // After an update or a crash, only this counts.
        assert!(!NextStart::opens(Some(NextStart::Tray), true, false));
        assert!(NextStart::opens(Some(NextStart::Window), false, true));
    }
}
