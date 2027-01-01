//! Runs Varsel itself, tray and all, through a recorded evening of League.

#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used, unsafe_code)]

use std::collections::BTreeSet;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tempfile::TempDir;
use varsel_app::store::Store;
use varsel_core::PHASE;
use varsel_fake_client::FakeClient;
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    IsWindowVisible,
};
use windows_sys::core::BOOL;

fn owner(window: HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: `pid` lives through the call. A window that's gone gives 0.
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn describe(window: HWND) -> String {
    let (mut name, mut at) = ([0u16; 128], RECT::default());
    // SAFETY: both live through their calls, and the length is the buffer's own.
    let length = unsafe {
        GetWindowRect(window, &mut at);
        GetClassNameW(window, name.as_mut_ptr(), name.len() as i32)
    };
    let name = String::from_utf16_lossy(&name[..length.max(0) as usize]);
    let (width, height) = (at.right - at.left, at.bottom - at.top);
    format!("{name}, {width} x {height}")
}

/// The window library's mailbox. It counts as visible, but nothing is ever drawn on it.
const MAILBOX: &str = "Tao Thread Event Target";

/// The windows of a program that can be seen.
fn windows_of(pid: u32) -> Vec<String> {
    static FOUND: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());
    unsafe extern "system" fn found(window: HWND, _: LPARAM) -> BOOL {
        // SAFETY: Windows gives a window that exists.
        if unsafe { IsWindowVisible(window) } != 0 {
            FOUND
                .lock()
                .unwrap()
                .push((owner(window), describe(window)));
        }
        1
    }
    FOUND.lock().unwrap().clear();
    // SAFETY: `found` has the right shape and doesn't outlive the call.
    unsafe { EnumWindows(Some(found), 0) };
    let mut all = FOUND.lock().unwrap();
    let own = all.drain(..);
    let own = own.filter(|(owner, window)| *owner == pid && !window.starts_with(MAILBOX));
    own.map(|(_, window)| window).collect()
}

/// Ends Varsel with the test, however that goes.
struct Ends(Child);

impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn no_window_opens_during_a_replayed_full_game() {
    let (fake, folder) = (FakeClient::start().await, TempDir::new().unwrap());
    // The window only opens on the very first start.
    drop(Store::open(folder.path()).unwrap());
    let varsel = Command::new(env!("CARGO_BIN_EXE_varsel"))
        // Nothing answers there.
        .env("VARSEL_SITE", "http://127.0.0.1:9")
        .env("VARSEL_FOLDER", folder.path())
        .env("VARSEL_LOCKFILE", fake.lockfile())
        .env("VARSEL_PROCESS", FakeClient::process_name())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut varsel = Ends(varsel);
    let pid = varsel.0.id();
    let over = Arc::new(AtomicBool::new(false));
    let watch = {
        let over = over.clone();
        std::thread::spawn(move || {
            let mut seen = BTreeSet::new();
            while !over.load(Ordering::Relaxed) {
                seen.extend(windows_of(pid));
                // SAFETY: plain call.
                if owner(unsafe { GetForegroundWindow() }) == pid {
                    seen.insert("the one in front".to_owned());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            seen
        })
    };

    let ready = tokio::time::timeout(Duration::from_secs(20), fake.wait_for_listener()).await;
    let game = async {
        ready.expect("Varsel didn't find the client");
        fake.replay("full-game", 300.0).await;
        // It's still following League at the end.
        tokio::time::timeout(Duration::from_secs(5), fake.wait_for_reading(PHASE)).await
    };
    let game = game.await;
    over.store(true, Ordering::Relaxed);
    let ended = varsel.0.try_wait().unwrap();
    drop(varsel);
    let seen = watch.join().unwrap();
    assert!(seen.is_empty(), "a window opened: {seen:?}");
    assert!(ended.is_none(), "Varsel ended by itself: {ended:?}");
    game.expect("Varsel stopped following League");
}
