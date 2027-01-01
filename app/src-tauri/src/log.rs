//! What happened in the last week, for a report the player can send. It stays on this PC until
//! they do.
//!
//! Only an `Event` can get in, and `scrub` takes out who somebody is, so there are no names, no
//! chat, no keys and no addresses in it.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::Compression;
use flate2::write::GzEncoder;
use serde_json::{Value, json};
use varsel_core::AlertResult;
use varsel_lcu::LcuError;
use varsel_protocol::{
    Action, AlertKind, Ask, Change, MomentId, Note, Outcome, Phase, RefuseReason,
};

use crate::background::PairingStage;
use crate::relay_link::RelayState;
use crate::scrub;
use crate::store::Wants;

const FOLDER: &str = "log";
/// Written while Varsel crashes, and read at the next start.
const CRASH: &str = "crash.json";
/// The same crash, once the log has it. It goes away when the player has answered.
const CRASH_TOLD: &str = "crash-told.json";
/// Crashes this close together count as one problem.
const IN_A_ROW: u64 = 10 * 60 * 1000;
/// How often it may start again for one problem before it gives up.
const MOST_AGAIN: u64 = 2;
const DAY: u64 = 24 * 60 * 60 * 1000;
/// Today counts too.
const DAYS: u64 = 7;
/// A day with more than this only keeps the lines a person reads. No usual day comes close.
const LARGEST_DAY: u64 = 20 * 1024 * 1024;
/// Even those stop after this much. Otherwise, a phone that someone took over could fill the
/// disk with them.
const END_OF_DAY: u64 = LARGEST_DAY + 5 * 1024 * 1024;
/// The most that goes into one report, before it's packed. It makes about a twentieth of that.
const LARGEST_REPORT: usize = 12 * 1024 * 1024;

/// The most a phone may add with one message, and how long one of its entries may be.
const MOST_NOTES: usize = 100;
const LONGEST_NOTE: usize = 8 * 1024;
/// The kind of entry in which a phone says what it is.
const ABOUT: &str = "about";

pub enum Event<'a> {
    Started,
    Stopped,
    /// Something in League changed.
    Change(&'a Change),
    Relay(RelayState),
    PhoneHere,
    PhoneLeft,
    PhoneRemoved,
    /// What a phone wants alerts for, and whether it has an address for them.
    Wants(Wants, bool),
    Pairing(&'a PairingStage),
    /// A click on Open League. The Riot Client doesn't say what it did with it.
    OpenLeague(Result<(), io::ErrorKind>),
    Alert {
        /// `None` for a test alert the player asked for.
        kind: Option<AlertKind>,
        result: AlertResult,
        /// What the alert service said, or 0 if it was never reached.
        status: u16,
    },
    Tap {
        ask: &'a Ask,
        moment: &'a MomentId,
    },
    Answer {
        action: Action,
        outcome: Outcome,
        took: Duration,
    },
    /// Something Varsel asked League's client.
    Request {
        method: &'a str,
        path: &'a str,
        answer: Result<u16, &'a LcuError>,
        took: Duration,
    },
}

pub struct Log {
    folder: PathBuf,
    inside: Mutex<Inside>,
}

struct Inside {
    /// The day it's for, how much is in it, and the file. `None` if there's no way to write.
    file: Option<(u64, u64, File)>,
    phase: Phase,
    /// The moment League is in, and how many there have been. Its own number could be a lobby's.
    moment: Option<MomentId>,
    moments: u32,
    /// Of the last lobby, because League has none during a game.
    mode: Option<String>,
    crashed: Option<u64>,
    /// What the last phone said about itself.
    phone: Option<Value>,
}

impl Log {
    /// Always works. If the folder can't be written, reports have nothing to show, and that must
    /// not keep Varsel from running.
    pub fn open(folder: &Path) -> Self {
        let log = Self {
            folder: folder.to_owned(),
            inside: Mutex::new(Inside {
                file: None,
                phase: Phase::LeagueClosed,
                moment: None,
                moments: 0,
                mode: None,
                crashed: None,
                phone: None,
            }),
        };
        let _ = fs::create_dir_all(folder.join(FOLDER));
        log.clear_old(now());
        log.take_crash();
        log
    }

    pub fn add(&self, event: &Event) {
        let mut inside = self.inside();
        let (kind, texts, bad, data) = inside.read(event);
        let at = now();
        // The first text gets the data, and a second one is a line of its own.
        let mut texts = texts.into_iter().flatten();
        let first = texts.next_back();
        for text in texts {
            self.write(
                &mut inside,
                &line(at, kind, Some(&text), false, &Value::Null),
            );
        }
        self.write(&mut inside, &line(at, kind, first.as_deref(), bad, &data));
    }

    /// Adds what a phone wrote down, at the time it happened there.
    pub fn add_notes(&self, notes: &[Note]) {
        let (now, mut inside) = (now(), self.inside());
        for note in notes.iter().take(MOST_NOTES) {
            let at = now.saturating_sub(note.ago_ms);
            let mut line = line(at, &note.kind, note.text.as_deref(), note.bad, &note.data);
            line["from"] = json!("phone");
            line["id"] = json!(note.id);
            let old = at / DAY + DAYS <= now / DAY;
            if old || line.to_string().len() > LONGEST_NOTE {
                continue;
            }
            if note.kind == ABOUT {
                inside.phone = Some(note.data.clone());
            }
            self.write(&mut inside, &line);
        }
    }

    /// When Varsel crashed, in milliseconds since 1970, if the player hasn't answered it yet.
    pub fn crashed(&self) -> Option<u64> {
        self.inside().crashed
    }

    pub fn forget_crash(&self) {
        self.inside().crashed = None;
        // If it stays, the player is asked once more.
        let _ = fs::remove_file(self.folder.join(CRASH_TOLD));
    }

    /// Everything from this long ago until now, compressed. The first line is `info` with this
    /// PC's time and the mode of the last lobby, and each line after it is one entry.
    pub fn pack(&self, back: Duration, mut info: Value) -> Vec<u8> {
        let now = now();
        info["now"] = json!(now);
        {
            let inside = self.inside();
            info["mode"] = json!(inside.mode);
            info["phone"] = json!(inside.phone);
        }
        let since = now.saturating_sub(back.as_millis() as u64);
        let mut lines = Vec::new();
        let mut size = 0;
        'days: for (_, path) in self.days().into_iter().rev() {
            for line in read(&path).into_iter().rev() {
                // Anything that isn't whole was cut off when the PC went down.
                let Some(at) = time_of(&line) else { continue };
                if at < since {
                    continue;
                }
                size += line.len();
                if size > LARGEST_REPORT {
                    info["cutOff"] = json!(true);
                    break 'days;
                }
                lines.push(line);
            }
        }
        let mut packed = GzEncoder::new(Vec::new(), Compression::default());
        let all = std::iter::once(info.to_string()).chain(lines.into_iter().rev());
        for line in all {
            // Writing to memory can't fail.
            let _ = writeln!(packed, "{line}");
        }
        packed.finish().unwrap_or_default()
    }

    fn inside(&self) -> MutexGuard<'_, Inside> {
        self.inside.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, inside: &mut Inside, line: &Value) {
        let day = line["at"].as_u64().unwrap_or_default() / DAY;
        if inside.file.as_ref().is_none_or(|(of, _, _)| *of != day) {
            self.clear_old(day * DAY);
            inside.file = self
                .open_day(day)
                .ok()
                .map(|(size, file)| (day, size, file));
        }
        let Some((_, size, file)) = &mut inside.file else {
            return;
        };
        let most = if line["text"].is_null() {
            LARGEST_DAY
        } else {
            END_OF_DAY
        };
        if *size > most {
            return;
        }
        let line = format!("{line}\n");
        // In one go, so a crash can only cut off the last line.
        if file.write_all(line.as_bytes()).is_ok() {
            *size += line.len() as u64;
        } else {
            inside.file = None;
        }
    }

    fn open_day(&self, day: u64) -> io::Result<(u64, File)> {
        let path = self.folder.join(FOLDER).join(format!("{day}.jsonl"));
        let whole =
            fs::read(&path).map_or(true, |text| text.last().is_none_or(|end| *end == b'\n'));
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        if !whole {
            file.write_all(b"\n")?;
        }
        Ok((file.metadata()?.len(), file))
    }

    /// The days that are there, the oldest first.
    fn days(&self) -> Vec<(u64, PathBuf)> {
        let files = fs::read_dir(self.folder.join(FOLDER)).into_iter().flatten();
        let mut days: Vec<_> = files
            .flatten()
            .filter_map(|file| {
                let name = file.file_name().into_string().ok()?;
                let day = name.strip_suffix(".jsonl")?.parse().ok()?;
                Some((day, file.path()))
            })
            .collect();
        days.sort();
        days
    }

    fn clear_old(&self, now: u64) {
        let today = now / DAY;
        for (day, path) in self.days() {
            if day + DAYS <= today {
                // If it's in use, the next day tries again.
                let _ = fs::remove_file(path);
            }
        }
    }

    fn take_crash(&self) {
        let (new, told) = (self.folder.join(CRASH), self.folder.join(CRASH_TOLD));
        let mut inside = self.inside();
        if let Some(it) = read_crash(&new) {
            let at = it["at"].as_u64().unwrap_or_else(now);
            let data = json!({ "place": it["place"], "what": it["what"] });
            let line = line(at, "varsel", Some("Varsel crashed"), true, &data);
            self.write(&mut inside, &line);
        }
        let _ = fs::rename(&new, &told);
        inside.crashed = read_crash(&told).and_then(|it| it["at"].as_u64());
    }
}

/// Leaves a note for the next start. The log may be locked by the very thread that crashes, so
/// this doesn't go through it. `what` has to be a text from the code, and never one with data.
///
/// Returns whether it was one too many. Then starting again won't help.
pub fn crashed(folder: &Path, place: &str, what: Option<&'static str>) -> bool {
    let at = now();
    let again = read_crash(&folder.join(CRASH_TOLD)).map_or(0, |last| {
        let since = at.saturating_sub(last["at"].as_u64().unwrap_or_default());
        let again = last["again"].as_u64().unwrap_or_default() + 1;
        if since < IN_A_ROW { again } else { 0 }
    });
    let note = json!({ "at": at, "place": place, "what": what, "again": again });
    let _ = fs::write(folder.join(CRASH), note.to_string());
    again >= MOST_AGAIN
}

fn read_crash(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |since| since.as_millis() as u64)
}

fn line(at: u64, kind: &str, text: Option<&str>, bad: bool, data: &Value) -> Value {
    let mut line = json!({ "at": at, "kind": kind });
    if let Some(text) = text {
        line["text"] = json!(text);
    }
    if bad {
        line["bad"] = json!(true);
    }
    if !data.is_null() {
        line["data"] = data.clone();
    }
    line
}

fn time_of(line: &str) -> Option<u64> {
    serde_json::from_str::<Value>(line).ok()?["at"].as_u64()
}

fn read(path: &Path) -> Vec<String> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    BufReader::new(file).lines().map_while(Result::ok).collect()
}

type Read = (&'static str, [Option<String>; 2], bool, Value);

impl Inside {
    /// The kind of entry, what a person reads, whether something went wrong, and the rest.
    fn read(&mut self, event: &Event) -> Read {
        let one = |kind, text: &str, bad, data| (kind, [Some(text.to_owned()), None], bad, data);
        match event {
            Event::Started => one("varsel", "Varsel started", false, Value::Null),
            Event::Stopped => one("varsel", "Varsel closed", false, Value::Null),
            Event::Change(change) => self.change(change),
            Event::Relay(state) => match state {
                RelayState::Connected => {
                    one("server", "Connected to Varsel's server", false, Value::Null)
                }
                RelayState::Connecting => one("server", "Lost Varsel's server", true, Value::Null),
                RelayState::Full => one("server", "Varsel's server is full", true, Value::Null),
            },
            Event::PhoneHere => one("phone", "A phone connected", false, Value::Null),
            Event::PhoneLeft => one("phone", "A phone disconnected", false, Value::Null),
            Event::PhoneRemoved => one("phone", "A phone was removed", false, Value::Null),
            Event::Wants(wants, address) => {
                let data = json!({ "wants": wants, "hasAddress": address });
                ("alert", [None, None], false, data)
            }
            Event::Pairing(stage) => pairing(stage),
            Event::OpenLeague(result) => {
                let how = match result {
                    Ok(()) => "and the Riot Client was asked",
                    Err(io::ErrorKind::NotFound) => "but Varsel couldn't find League",
                    Err(_) => "but Windows couldn't open it",
                };
                let data = match result {
                    Ok(()) => Value::Null,
                    Err(error) => json!({ "error": error.to_string() }),
                };
                let text = format!("Open League clicked, {how}");
                one("league", &text, result.is_err(), data)
            }
            Event::Alert {
                kind,
                result,
                status,
            } => alert(*kind, *result, *status),
            Event::Tap { ask, moment } => {
                let text = format!("{} reached the PC", name(ask.action()));
                let data = json!({
                    "action": ask.action(),
                    "value": scrub::ask(ask),
                    "onTime": self.moment.as_ref() == Some(moment),
                    "moment": self.moments,
                });
                one("tap", &text, false, data)
            }
            Event::Answer {
                action,
                outcome,
                took,
            } => {
                let (how, bad) = ending(*outcome);
                let text = format!("{} {how}", name(*action));
                let ms = took.as_millis() as u64;
                let data = json!({ "action": action, "outcome": outcome, "ms": ms });
                one("tap", &text, bad, data)
            }
            Event::Request {
                method,
                path,
                answer,
                took,
            } => {
                let mut data = json!({
                    "method": method,
                    "path": scrub::path(path),
                    "ms": took.as_millis() as u64,
                });
                let bad = match answer {
                    Ok(status) => {
                        data["status"] = json!(status);
                        *status >= 400
                    }
                    Err(LcuError::Status(status)) => {
                        data["status"] = json!(status);
                        true
                    }
                    Err(error) => {
                        data["problem"] = json!(error.to_string());
                        true
                    }
                };
                ("request", [None, None], bad, data)
            }
        }
    }

    fn change(&mut self, change: &Change) -> Read {
        let mut data = scrub::change(change);
        match change {
            Change::Phase { phase, moment } => {
                if self.moment.as_ref() != Some(moment) {
                    self.moment = Some(moment.clone());
                    self.moments += 1;
                }
                data["moment"] = json!(self.moments);
                let before = std::mem::replace(&mut self.phase, *phase);
                if before == *phase {
                    return ("league", [None, None], false, data);
                }
                let opened = before == Phase::LeagueClosed;
                let opened = opened.then(|| "League opened".to_owned());
                let text = match phase {
                    Phase::NoLobby if opened.is_some() => None,
                    Phase::NoLobby => Some("Not in a lobby"),
                    Phase::LeagueClosed => Some("League closed"),
                    Phase::Lobby => Some("In a lobby"),
                    Phase::InQueue => Some("Queue started"),
                    Phase::MatchFound => Some("Match found"),
                    Phase::ChampSelect => Some("Champion select started"),
                    Phase::InGame => Some("Game started"),
                    Phase::Honor => Some("Game over"),
                    Phase::AfterGame => Some("The results of the game"),
                    Phase::Unsupported => Some("A part of League that Varsel doesn't know"),
                };
                ("league", [opened, text.map(str::to_owned)], false, data)
            }
            Change::Lobby(Some(lobby)) => {
                self.mode = Some(lobby.mode.clone());
                ("league", [None, None], false, data)
            }
            Change::Dodged(Some(_)) => {
                let text = Some("Somebody left champion select".to_owned());
                ("league", [text, None], false, data)
            }
            Change::Removed(true) => {
                let text = Some("Taken out of the lobby".to_owned());
                ("league", [text, None], false, data)
            }
            _ => ("league", [None, None], false, data),
        }
    }
}

fn pairing(stage: &PairingStage) -> Read {
    let (text, bad) = match stage {
        PairingStage::Open => ("Pairing opened", false),
        PairingStage::Compare { .. } => ("A phone waits for the digits to be compared", false),
        PairingStage::Paired { .. } => ("A phone was paired", false),
        PairingStage::Refused => ("A phone was refused", true),
        PairingStage::Expired => ("The pairing code ran out", false),
        PairingStage::TooManyTries => ("Too many wrong pairing codes", true),
        PairingStage::TooManyPhones => ("Too many phones are paired", true),
        PairingStage::NotSaved => ("The paired phone couldn't be saved", true),
    };
    ("pairing", [Some(text.to_owned()), None], bad, Value::Null)
}

fn alert(kind: Option<AlertKind>, result: AlertResult, status: u16) -> Read {
    let what = match kind {
        Some(AlertKind::Match) => "for a match",
        Some(AlertKind::Invite) => "for an invite",
        Some(AlertKind::Turn) => "for a turn",
        // Test alerts have no kind.
        Some(AlertKind::Test) | None => "to try it",
    };
    let (text, bad) = match result {
        AlertResult::Sent => (format!("Alert {what} sent"), false),
        AlertResult::Failed => (format!("The alert {what} didn't go out"), true),
        AlertResult::Refused => (format!("The alert {what} was refused"), true),
        AlertResult::Gone => (format!("The alert {what} had an address that's gone"), true),
    };
    let data = json!({ "alert": kind, "status": status });
    ("alert", [Some(text), None], bad, data)
}

/// What follows the name of a tap, and whether it went wrong.
fn ending(outcome: Outcome) -> (&'static str, bool) {
    let Outcome::Refused { reason } = outcome else {
        return match outcome {
            Outcome::Confirmed => ("worked", false),
            _ => ("wasn't confirmed by League", true),
        };
    };
    let how = match reason {
        RefuseReason::MomentPassed => "came too late",
        RefuseReason::AlreadyAnswered => "was answered already",
        RefuseReason::ActionOff => "is off on this League version",
        RefuseReason::NotAllowedNow => "isn't possible now, says League",
        RefuseReason::LeagueClosed => "found League closed",
        RefuseReason::ClientError => "got an error from League",
        RefuseReason::InviteGone => "found the invite gone",
        RefuseReason::NoSuchPlayer => "found no player with that name",
        RefuseReason::ChampionTaken => "came after someone else took the champion",
    };
    (how, true)
}

/// What the phone's button for it is called.
const fn name(action: Action) -> &'static str {
    match action {
        Action::QueueStart => "Find match",
        Action::QueueCancel => "Cancel queue",
        Action::ReadyAccept => "Accept",
        Action::ReadyDecline => "Decline",
        Action::LobbyReturn => "Back to lobby",
        Action::LobbyMode => "Change mode",
        Action::LobbyLanes => "Change lanes",
        Action::LobbyLeave => "Leave lobby",
        Action::LobbyOpen => "Open to friends",
        Action::LobbyInvite => "Invite",
        Action::LobbyInviteName => "Invite by Riot ID",
        Action::LobbyPicks => "Swiftplay picks",
        Action::LobbyKick => "Kick",
        Action::LobbyPromote => "Make leader",
        Action::LobbyPermit => "Allow to invite",
        Action::InviteAccept => "Join",
        Action::InviteDecline => "Decline invite",
        Action::ChampSelectSelect => "Select champion",
        Action::ChampSelectBan => "Ban",
        Action::ChampSelectLock => "Lock in",
        Action::ChampSelectTake => "Take champion",
        Action::ChampSelectSpells => "Change spells",
        Action::ChampSelectSkin => "Change skin",
        Action::SwapAsk => "Ask for a swap",
        Action::SwapAccept => "Accept swap",
        Action::SwapDecline => "Decline swap",
        Action::SwapCancel => "Cancel swap",
        Action::RunesPick => "Pick rune page",
        Action::RunesUse => "Use runes",
        Action::RunesSave => "Save rune page",
        Action::RunesDelete => "Delete rune page",
    }
}
