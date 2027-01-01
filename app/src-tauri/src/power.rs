//! Keeps the PC from falling asleep while a match can be found. The screen may still turn off.

use std::io;

use varsel_protocol::Phase;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Power::{
    PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
};
use windows_sys::Win32::System::Threading::{
    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
};

/// `POWER_REQUEST_CONTEXT_VERSION` in the Windows headers.
const CONTEXT_VERSION: u32 = 0;
const REASON: &str = "Waiting for a League of Legends match";

pub fn needs_awake(phase: Phase) -> bool {
    matches!(
        phase,
        Phase::InQueue | Phase::MatchFound | Phase::ChampSelect
    )
}

pub struct Power {
    request: HANDLE,
    awake: bool,
}

// SAFETY: a handle can be used from any thread, and only the owner of `Power` uses this one.
unsafe impl Send for Power {}

impl Power {
    pub fn new() -> io::Result<Self> {
        let mut reason: Vec<u16> = REASON.encode_utf16().chain([0]).collect();
        let context = REASON_CONTEXT {
            Version: CONTEXT_VERSION,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: reason.as_mut_ptr(),
            },
        };
        // SAFETY: the context and its text live through the call, and Windows copies them.
        let request = unsafe { PowerCreateRequest(&context) };
        if request.is_null() || request == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            request,
            awake: false,
        })
    }

    pub fn awake(&self) -> bool {
        self.awake
    }

    pub fn keep_awake(&mut self, awake: bool) -> io::Result<()> {
        // Windows counts these requests, so asking twice would mean taking it back twice.
        if awake == self.awake {
            return Ok(());
        }
        let change = if awake {
            PowerSetRequest
        } else {
            PowerClearRequest
        };
        // SAFETY: the handle is open until this is dropped.
        if unsafe { change(self.request, PowerRequestSystemRequired) } == 0 {
            return Err(io::Error::last_os_error());
        }
        self.awake = awake;
        Ok(())
    }
}

impl Drop for Power {
    fn drop(&mut self) {
        // SAFETY: the handle was checked when it was made and is closed only here. That also ends
        // the request.
        unsafe { CloseHandle(self.request) };
    }
}
