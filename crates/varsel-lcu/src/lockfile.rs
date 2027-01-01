use std::fmt;

use crate::LcuError;

/// The client's password. It has no `Display`, and `Debug` hides the value.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(..)")
    }
}

#[derive(Clone, Debug)]
pub struct Lockfile {
    pub pid: u32,
    pub port: u16,
    pub password: Secret,
}

/// Reads `name:pid:port:password:protocol`. Errors never repeat the file's text, because any
/// field could hold the password when the file is damaged.
pub fn parse_lockfile(text: &str) -> Result<Lockfile, LcuError> {
    let fields: Vec<&str> = text.trim_end_matches(['\r', '\n']).split(':').collect();
    let [_name, pid, port, password, _protocol] = fields[..] else {
        return Err(LcuError::Lockfile("it doesn't have five fields"));
    };
    let pid = pid.parse().ok().filter(|pid| *pid != 0);
    let port = port.parse().ok().filter(|port| *port != 0);
    Ok(Lockfile {
        pid: pid.ok_or(LcuError::Lockfile("the process ID isn't a number"))?,
        port: port.ok_or(LcuError::Lockfile("the port isn't valid"))?,
        password: Secret(password.to_owned()),
    })
}
