//! Chores for this project. Run one with `cargo xtask`.

mod alert_key;
mod licenses;
mod patch_file;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::ExitCode;

const HELP: &str = "\
cargo xtask patch-file sign             Sign relay/public/patch.json
cargo xtask patch-file new-key <file>   Make a new signing key
cargo xtask alert-key new <file>        Make a new key for match alerts
cargo xtask licenses                    Collect the license texts for both apps

`sign` reads the private key from the file that VARSEL_PATCH_KEY names. Keep both key files
outside this folder.";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match args[..] {
        ["patch-file", "sign"] => patch_file::sign_project(),
        ["patch-file", "new-key", file] => patch_file::new_key(Path::new(file)),
        ["alert-key", "new", file] => alert_key::new_key(Path::new(file)),
        ["licenses"] => licenses::write(),
        _ => Err(HELP.to_owned()),
    };
    match done {
        Ok(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
        Err(text) => {
            eprintln!("{text}");
            ExitCode::FAILURE
        }
    }
}

/// Never replaces a file, because a lost key can't be made again.
fn save_new(path: &Path, text: &str) -> Result<(), String> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(|error| failed(folder, error))?;
    }
    let file = OpenOptions::new().write(true).create_new(true).open(path);
    let mut file = file.map_err(|error| failed(path, error))?;
    writeln!(file, "{text}").map_err(|error| failed(path, error))
}

fn failed(path: &Path, error: std::io::Error) -> String {
    format!("{}: {error}", path.display())
}
