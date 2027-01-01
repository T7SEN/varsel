// Helpers outside the tests themselves may also stop a test.
#![allow(clippy::unwrap_used)]

use std::process::Command;

use varsel_lcu::process::{find_folders, is_open, is_running};

fn own_name() -> String {
    let path = std::env::current_exe().unwrap();
    path.file_name().unwrap().to_str().unwrap().to_owned()
}

#[test]
fn a_running_process_is_found_by_id_and_name() {
    let id = std::process::id();
    assert!(is_running(id, &own_name()));
    assert!(is_running(id, &own_name().to_uppercase()));
}

#[test]
fn a_reused_id_with_another_name_does_not_count() {
    assert!(!is_running(std::process::id(), "LeagueClient.exe"));
}

#[test]
fn a_process_that_ended_does_not_count() {
    // Keeping `child` alive keeps Windows' record of the process, so opening it still works.
    let mut child = Command::new("cmd").args(["/C", "exit"]).spawn().unwrap();
    child.wait().unwrap();
    assert!(!is_running(child.id(), "cmd.exe"));
}

#[test]
fn the_install_folder_comes_from_the_running_process() {
    let exe = std::env::current_exe().unwrap();
    assert_eq!(find_folders(&own_name()), [exe.parent().unwrap()]);
    assert!(find_folders("no-such-program.exe").is_empty());
}

#[test]
fn says_whether_a_program_is_open() {
    assert!(is_open(&own_name().to_uppercase()));
    assert!(!is_open("no-such-program.exe"));
}
