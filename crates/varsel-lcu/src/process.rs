//! Checks which programs are running, through the Windows API.

use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, STILL_ACTIVE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle was checked when it was opened and is closed only here.
        unsafe { CloseHandle(self.0) };
    }
}

/// Is this process ID still running a program with this file name? Windows reuses IDs, so the ID
/// alone isn't enough.
pub fn is_running(pid: u32, file_name: &str) -> bool {
    program_path(pid).is_some_and(|path| {
        path.file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(file_name))
    })
}

/// Is any program with this file name running?
pub fn is_open(file_name: &str) -> bool {
    !find(file_name).is_empty()
}

/// The folders of the running programs with this file name. A player can have two installs open,
/// such as the live game and the test server.
pub fn find_folders(file_name: &str) -> Vec<PathBuf> {
    let paths = find(file_name).into_iter().filter_map(program_path);
    paths
        .map(|mut path| {
            path.pop();
            path
        })
        .collect()
}

/// The process IDs of the programs with this file name.
fn find(file_name: &str) -> Vec<u32> {
    let mut found = Vec::new();
    // SAFETY: plain call with no pointers.
    let list = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if list == INVALID_HANDLE_VALUE {
        return found;
    }
    let list = Handle(list);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: the handle is open, and `entry` is valid and has its size set.
    let mut more = unsafe { Process32FirstW(list.0, &mut entry) } != 0;
    while more {
        let end = entry.szExeFile.iter().position(|unit| *unit == 0);
        let name = String::from_utf16_lossy(&entry.szExeFile[..end.unwrap_or(0)]);
        if name.eq_ignore_ascii_case(file_name) {
            found.push(entry.th32ProcessID);
        }
        // SAFETY: as above.
        more = unsafe { Process32NextW(list.0, &mut entry) } != 0;
    }
    found
}

fn program_path(pid: u32) -> Option<PathBuf> {
    // SAFETY: plain call with no pointers.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let process = Handle(process);

    // A process that ended can still be opened while another program holds a handle to it.
    let mut code = 0;
    // SAFETY: the handle is open and `code` outlives the call.
    let read = unsafe { GetExitCodeProcess(process.0, &mut code) } != 0;
    if !read || code != STILL_ACTIVE as u32 {
        return None;
    }

    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: `length` holds the size of `buffer`, and both outlive the call.
    let named = unsafe {
        QueryFullProcessImageNameW(
            process.0,
            PROCESS_NAME_WIN32,
            buffer.as_mut_ptr(),
            &mut length,
        )
    } != 0;
    named.then(|| OsString::from_wide(&buffer[..length as usize]).into())
}
