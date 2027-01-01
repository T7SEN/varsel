//! Leaves the PC to the game while one is running.

use std::io;

use windows_sys::Win32::System::Threading::{
    BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, NORMAL_PRIORITY_CLASS,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_STATE, ProcessPowerThrottling, SetPriorityClass,
    SetProcessInformation,
};

/// Turns Windows' efficiency mode for Varsel on, or gives the choice back to Windows.
pub fn rest(on: bool) -> io::Result<()> {
    let speed = if on {
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED
    } else {
        0
    };
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: speed,
        StateMask: speed,
    };
    let priority = if on {
        BELOW_NORMAL_PRIORITY_CLASS
    } else {
        NORMAL_PRIORITY_CLASS
    };
    // SAFETY: the handle always stands for this process and needs no closing, and `state` lives
    // through the call and has the size given.
    let worked = unsafe {
        let me = GetCurrentProcess();
        let size = size_of_val(&state) as u32;
        let saves =
            SetProcessInformation(me, ProcessPowerThrottling, (&raw const state).cast(), size);
        SetPriorityClass(me, priority) != 0 && saves != 0
    };
    if worked {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(test)]
mod tests {
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::process::Stdio;

    use windows_sys::Win32::System::Threading::{GetPriorityClass, GetProcessInformation};

    use super::*;
    use crate::league_app;

    fn now() -> (u32, u32) {
        let mut state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ..Default::default()
        };
        let size = size_of_val(&state) as u32;
        // SAFETY: as above.
        unsafe {
            let me = GetCurrentProcess();
            let read =
                GetProcessInformation(me, ProcessPowerThrottling, (&raw mut state).cast(), size);
            assert_ne!(read, 0);
            (GetPriorityClass(me), state.StateMask)
        }
    }

    /// What the Riot Client would get from Varsel now, and League and the game from that.
    fn priority_of_league() -> u32 {
        let mut waits = league_app::start(Path::new(r"C:\Windows\System32\cmd.exe"))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // SAFETY: the handle is open until `waits` is dropped.
        let priority = unsafe { GetPriorityClass(waits.as_raw_handle()) };
        waits.kill().unwrap();
        waits.wait().unwrap();
        priority
    }

    #[test]
    fn rests_and_wakes_up_again() {
        rest(true).unwrap();
        let speed = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
        assert_eq!(now(), (BELOW_NORMAL_PRIORITY_CLASS, speed));
        assert_eq!(priority_of_league(), NORMAL_PRIORITY_CLASS);
        rest(false).unwrap();
        assert_eq!(now(), (NORMAL_PRIORITY_CLASS, 0));
    }
}
