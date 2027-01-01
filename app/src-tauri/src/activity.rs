//! What happened lately, for Home. It's only in memory, so it starts over with Varsel.

use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::watch;
use tokio::time::Instant;
use varsel_protocol::{
    Action, Answer, ChampSelectView, Change, Lane, LanesView, LobbyView, Phase, SeatView,
};

/// Home has room for nine.
const MOST: usize = 20;
const PHONE: &str = "Phone connected";
/// League needs a moment to do what was tapped.
const TAP: Duration = Duration::from_secs(10);
/// A phone connects again each time it's unlocked. That's only news after a while.
const AWAY: Duration = Duration::from_secs(30 * 60);
/// The longest Varsel needs to see what League is already doing.
const FIRST_LOOK: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../../app/ui/src/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Counts up, so the window can tell two of them apart.
    pub id: u32,
    /// Milliseconds since 1970.
    #[cfg_attr(test, ts(type = "number"))]
    pub at: u64,
    pub text: String,
    pub from_phone: bool,
}

pub struct Activity {
    inside: Mutex<Inside>,
    shown: watch::Sender<Vec<Entry>>,
}

struct Inside {
    entries: VecDeque<Entry>,
    count: u32,
    phase: Phase,
    /// A lobby is on its way, and its mode isn't known yet.
    opening: Option<bool>,
    lobby: Option<(String, Option<LanesView>)>,
    answer: Answer,
    /// What the player banned and locked in.
    chosen: (Option<i64>, Option<i64>),
    /// Those that have no name yet.
    unnamed: Vec<(u32, i64, &'static str)>,
    names: Vec<(i64, String)>,
    tapped: Vec<(Action, Instant)>,
    phone_seen: Option<Instant>,
    /// Until then, whatever League shows was already going on.
    quiet_until: Option<Instant>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            inside: Mutex::new(Inside {
                entries: VecDeque::new(),
                count: 0,
                phase: Phase::LeagueClosed,
                opening: None,
                lobby: None,
                answer: Answer::None,
                chosen: (None, None),
                unnamed: Vec::new(),
                names: Vec::new(),
                tapped: Vec::new(),
                phone_seen: None,
                quiet_until: None,
            }),
            shown: watch::Sender::new(Vec::new()),
        }
    }
}

impl Activity {
    /// For the moment Varsel starts, when League may have been open for hours.
    pub fn starting() -> Self {
        let activity = Self::default();
        let until = Instant::now() + FIRST_LOOK;
        activity.with(|inside| inside.quiet_until = Some(until));
        activity
    }

    /// The newest first.
    pub fn entries(&self) -> watch::Receiver<Vec<Entry>> {
        self.shown.subscribe()
    }

    pub fn league(&self, change: &Change) {
        self.with(|inside| {
            inside.league(change);
            if inside
                .quiet_until
                .is_some_and(|until| Instant::now() < until)
            {
                inside.entries.retain(|entry| entry.text == PHONE);
                inside.unnamed.clear();
            }
        });
    }

    /// A phone sent this, and League may do it now.
    pub fn tapped(&self, action: Action) {
        self.with(|inside| {
            let now = Instant::now();
            inside.tapped.retain(|(_, at)| now - *at < TAP);
            inside.tapped.push((action, now));
        });
    }

    pub fn match_alert_sent(&self) {
        self.with(|inside| {
            let found = inside.entries.iter_mut().rev();
            let mut found = found.take_while(|entry| entry.text.starts_with("Match found"));
            if let Some(entry) = found.next() {
                entry.text = "Match found, alert sent".into();
            }
        });
    }

    pub fn phone_came(&self) {
        self.with(|inside| {
            let last = inside.phone_seen.replace(Instant::now());
            if last.is_none_or(|last| last.elapsed() > AWAY) {
                inside.add(PHONE, None);
            }
        });
    }

    pub fn phone_left(&self) {
        self.with(|inside| inside.phone_seen = Some(Instant::now()));
    }

    fn with(&self, change: impl FnOnce(&mut Inside)) {
        let mut inside: MutexGuard<'_, Inside> =
            self.inside.lock().unwrap_or_else(PoisonError::into_inner);
        change(&mut inside);
        let entries: Vec<_> = inside.entries.iter().rev().cloned().collect();
        self.shown.send_if_modified(|shown| {
            let changed = *shown != entries;
            *shown = entries;
            changed
        });
    }
}

impl Inside {
    /// `action` is what a phone would have tapped for it.
    fn add(&mut self, text: impl Into<String>, action: Option<Action>) {
        let from_phone = action.is_some_and(|action| self.was_tapped(action));
        self.push(text.into(), from_phone);
    }

    fn was_tapped(&self, action: Action) -> bool {
        let mut taps = self.tapped.iter();
        taps.any(|(tapped, at)| *tapped == action && at.elapsed() < TAP)
    }

    fn push(&mut self, text: String, from_phone: bool) {
        self.count += 1;
        let at = SystemTime::now().duration_since(UNIX_EPOCH);
        self.entries.push_back(Entry {
            id: self.count,
            at: at.map_or(0, |at| at.as_millis() as u64),
            text,
            from_phone,
        });
        if self.entries.len() > MOST {
            self.entries.pop_front();
        }
    }

    fn league(&mut self, change: &Change) {
        match change {
            Change::Phase { phase, moment: _ } => {
                let before = std::mem::replace(&mut self.phase, *phase);
                if before != *phase {
                    self.phase_changed(before, *phase);
                }
            }
            Change::Lobby(lobby) => self.lobby_changed(lobby.as_ref()),
            Change::ReadyCheck(check) => {
                let answer = check.as_ref().map_or(Answer::None, |check| check.answer);
                if answer != self.answer {
                    match answer {
                        Answer::None => {}
                        Answer::Accepted => self.add("Match accepted", Some(Action::ReadyAccept)),
                        Answer::Declined => self.add("Match declined", Some(Action::ReadyDecline)),
                    }
                }
                self.answer = answer;
            }
            Change::ChampSelect(select) => self.select_changed(select.as_ref()),
            Change::Champions(champions) if !champions.is_empty() => {
                let names = champions.iter().map(|one| (one.id, one.name.clone()));
                self.names = names.collect();
                for (id, champion, what) in std::mem::take(&mut self.unnamed) {
                    let text = self.about(champion, what);
                    let mut entries = self.entries.iter_mut();
                    if let (Some(text), Some(entry)) = (text, entries.find(|it| it.id == id)) {
                        entry.text = text;
                    }
                }
            }
            _ => {}
        }
    }

    fn phase_changed(&mut self, before: Phase, phase: Phase) {
        self.opening = None;
        if before == Phase::LeagueClosed {
            self.add("League opened", None);
        }
        let playing = |phase| matches!(phase, Phase::InGame | Phase::Honor | Phase::AfterGame);
        match phase {
            Phase::LeagueClosed => self.add("League closed", None),
            Phase::NoLobby if before == Phase::Lobby => {
                self.add("Lobby closed", Some(Action::LobbyLeave));
            }
            Phase::Lobby => match before {
                Phase::InQueue => self.add("Queue canceled", Some(Action::QueueCancel)),
                // The declined match is already in the list.
                Phase::MatchFound if self.answer == Answer::Declined => {}
                Phase::MatchFound => self.add("The match didn't start", None),
                Phase::ChampSelect => self.add("Champion select ended early", None),
                _ if playing(before) => self.add("Back in the lobby", Some(Action::LobbyReturn)),
                _ => {
                    let actions = [Action::LobbyMode, Action::InviteAccept];
                    let tapped = actions.iter().any(|action| self.was_tapped(*action));
                    self.opening = Some(tapped);
                    self.say_opened();
                }
            },
            Phase::InQueue => match before {
                Phase::MatchFound | Phase::ChampSelect => self.add("Back in the queue", None),
                _ => self.add("Queue started", Some(Action::QueueStart)),
            },
            Phase::MatchFound => self.add("Match found", None),
            Phase::ChampSelect => self.chosen = (None, None),
            Phase::InGame => self.add("Game started", None),
            Phase::Honor | Phase::AfterGame if before == Phase::InGame => {
                self.add("Game over", None);
            }
            _ => {}
        }
    }

    fn say_opened(&mut self) {
        if let (Some((mode, _)), Some(tapped)) = (&self.lobby, self.opening) {
            let text = format!("{mode} lobby opened");
            self.opening = None;
            self.push(text, tapped);
        }
    }

    fn lobby_changed(&mut self, lobby: Option<&LobbyView>) {
        let new = lobby.map(|lobby| (lobby.mode.clone(), lobby.lanes));
        let old = std::mem::replace(&mut self.lobby, new.clone());
        if self.phase != Phase::Lobby {
            return;
        }
        if self.opening.is_some() {
            return self.say_opened();
        }
        let (Some((old_mode, old_lanes)), Some((mode, lanes))) = (old, new) else {
            return;
        };
        if old_mode != mode {
            self.add(format!("Mode changed to {mode}"), Some(Action::LobbyMode));
        } else if let Some(lanes) = lanes.filter(|_| lanes != old_lanes)
            && let Some(names) = lanes_in_words(lanes)
        {
            self.add(names, Some(Action::LobbyLanes));
        }
    }

    fn select_changed(&mut self, select: Option<&ChampSelectView>) {
        let mut mine = select.into_iter().flat_map(|select| &select.mine);
        let Some(me) = mine.find(|seat| seat.is_me) else {
            return;
        };
        let SeatView {
            ban,
            champion,
            locked,
            ..
        } = me;
        let new = (*ban, champion.filter(|_| *locked));
        let old = std::mem::replace(&mut self.chosen, new);
        if old.0.is_none() {
            self.chose(new.0, "banned", Action::ChampSelectBan);
        }
        if old.1.is_none() {
            self.chose(new.1, "locked in", Action::ChampSelectLock);
        }
    }

    fn chose(&mut self, champion: Option<i64>, what: &'static str, action: Action) {
        let Some(champion) = champion else { return };
        let text = self.about(champion, what);
        let known = text.is_some();
        self.add(text.unwrap_or(format!("Champion {what}")), Some(action));
        if !known {
            self.unnamed.push((self.count, champion, what));
        }
    }

    fn about(&self, champion: i64, what: &str) -> Option<String> {
        let (_, name) = self.names.iter().find(|(id, _)| *id == champion)?;
        Some(format!("{name} {what}"))
    }
}

fn lanes_in_words(LanesView { first, second }: LanesView) -> Option<String> {
    Some(match (first?, second) {
        (first, Some(second)) => {
            format!("Lanes changed to {} and {}", word(first), word(second))
        }
        (first, None) => format!("Lane changed to {}", word(first)),
    })
}

const fn word(lane: Lane) -> &'static str {
    match lane {
        Lane::Top => "Top",
        Lane::Jungle => "Jungle",
        Lane::Middle => "Mid",
        Lane::Bottom => "Bot",
        Lane::Utility => "Support",
        Lane::Fill => "Fill",
    }
}

#[cfg(test)]
mod tests {
    use varsel_protocol::{ChampionView, Late, MomentId, ReadyCheckView, Turn};

    use super::*;

    fn phase(phase: Phase) -> Change {
        let moment = MomentId("m".into());
        Change::Phase { phase, moment }
    }

    fn lobby(mode: &str, lanes: Option<(Lane, Lane)>) -> Change {
        let lanes = lanes.map(|(first, second)| LanesView {
            first: Some(first),
            second: (first != Lane::Fill).then_some(second),
        });
        Change::Lobby(Some(LobbyView {
            queue: Some(440),
            mode: mode.into(),
            lanes,
            picks: None,
            members: Vec::new(),
            invites: Vec::new(),
            open: false,
            is_leader: true,
            blocks: Vec::new(),
        }))
    }

    fn check(answer: Answer) -> Change {
        Change::ReadyCheck(Some(ReadyCheckView {
            remaining_ms: 9_000,
            answer,
        }))
    }

    fn select(ban: Option<i64>, champion: Option<i64>, locked: bool) -> Change {
        let seat = |is_me, ban, champion, locked| SeatView {
            name: String::new(),
            lane: None,
            champion,
            locked,
            ban,
            doing: None,
            is_me,
            spells: None,
            swaps: Vec::new(),
            cell: 0,
        };
        Change::ChampSelect(Some(ChampSelectView {
            turn: Turn::Wait,
            remaining_ms: None,
            total_ms: 0,
            chosen: None,
            mine: vec![
                seat(false, Some(9), Some(8), true),
                seat(true, ban, champion, locked),
            ],
            theirs: Vec::new(),
            has_bans: true,
            ally_picks_safe: true,
            late: Late::LobbyEnds,
            skin: None,
            dealt: None,
            has_runes: true,
            action: None,
        }))
    }

    fn champions() -> Change {
        let one = |id, name: &str| ChampionView {
            id,
            name: name.into(),
            alias: name.into(),
            lanes: Vec::new(),
            mastery: 0,
            can_pick: true,
            disabled: false,
        };
        Change::Champions(vec![one(134, "Syndra"), one(29, "Twitch")])
    }

    /// The oldest first. A star stands for what came from a phone.
    fn told(activity: &Activity) -> Vec<String> {
        let entries = activity.entries().borrow().clone().into_iter().rev();
        let mark =
            |entry: Entry| format!("{}{}", entry.text, if entry.from_phone { "*" } else { "" });
        entries.map(mark).collect()
    }

    #[test]
    fn an_evening_with_a_phone() {
        let activity = Activity::default();
        let steps: Vec<(Option<Action>, Vec<Change>)> = vec![
            (None, vec![phase(Phase::NoLobby)]),
            (
                Some(Action::LobbyMode),
                vec![phase(Phase::Lobby), lobby("Ranked Flex", None)],
            ),
            (
                None,
                vec![lobby("Ranked Flex", Some((Lane::Top, Lane::Fill)))],
            ),
            (
                Some(Action::LobbyLanes),
                vec![lobby("Ranked Flex", Some((Lane::Bottom, Lane::Middle)))],
            ),
            (Some(Action::QueueStart), vec![phase(Phase::InQueue)]),
            (None, vec![phase(Phase::MatchFound), check(Answer::None)]),
            (Some(Action::ReadyAccept), vec![check(Answer::Accepted)]),
            (
                None,
                vec![
                    phase(Phase::ChampSelect),
                    Change::ReadyCheck(None),
                    select(None, None, false),
                    champions(),
                ],
            ),
            (
                Some(Action::ChampSelectBan),
                vec![select(Some(134), None, false)],
            ),
            (None, vec![select(Some(134), Some(29), false)]),
            (
                Some(Action::ChampSelectLock),
                vec![select(Some(134), Some(29), true)],
            ),
            // A swap after that isn't something the player locked in.
            (None, vec![select(Some(134), Some(134), true)]),
            (None, vec![phase(Phase::InGame), Change::ChampSelect(None)]),
            (None, vec![phase(Phase::Honor)]),
            (None, vec![phase(Phase::AfterGame)]),
            (None, vec![phase(Phase::Lobby), lobby("Ranked Flex", None)]),
            (None, vec![phase(Phase::NoLobby), Change::Lobby(None)]),
            (None, vec![phase(Phase::LeagueClosed)]),
        ];
        for (tap, changes) in steps {
            if let Some(action) = tap {
                activity.tapped(action);
            }
            for change in changes {
                activity.league(&change);
            }
            if told(&activity).last().unwrap() == "Match found" {
                activity.match_alert_sent();
            }
        }
        let expected = [
            "League opened",
            "Ranked Flex lobby opened*",
            "Lanes changed to Top and Fill",
            "Lanes changed to Bot and Mid*",
            "Queue started*",
            "Match found, alert sent",
            "Match accepted*",
            "Syndra banned*",
            "Twitch locked in*",
            "Game started",
            "Game over",
            "Back in the lobby",
            "Lobby closed",
            "League closed",
        ];
        assert_eq!(told(&activity), expected);
    }

    /// League was open long before Varsel, so nothing of that just happened.
    #[tokio::test(start_paused = true)]
    async fn what_was_there_when_varsel_started_is_no_news() {
        let activity = Activity::starting();
        for change in [
            phase(Phase::LeagueClosed),
            phase(Phase::Lobby),
            lobby("Unknown mode", None),
            lobby("Draft Pick", Some((Lane::Middle, Lane::Bottom))),
        ] {
            activity.league(&change);
        }
        assert_eq!(told(&activity), Vec::<String>::new());
        tokio::time::advance(FIRST_LOOK).await;
        activity.league(&phase(Phase::InQueue));
        assert_eq!(told(&activity), ["Queue started"]);
        let activity = Activity::starting();
        activity.league(&phase(Phase::LeagueClosed));
        tokio::time::advance(FIRST_LOOK).await;
        activity.league(&phase(Phase::NoLobby));
        assert_eq!(told(&activity), ["League opened"]);
    }

    #[test]
    fn a_mode_change_is_no_new_lobby() {
        let activity = Activity::default();
        for change in [
            // The lobby can come before its phase.
            lobby("Draft Pick", None),
            phase(Phase::Lobby),
            lobby("Swiftplay", None),
            lobby("Ranked Flex", Some((Lane::Fill, Lane::Fill))),
            lobby("Ranked Flex", Some((Lane::Top, Lane::Middle))),
            lobby("Ranked Flex", Some((Lane::Fill, Lane::Fill))),
        ] {
            activity.league(&change);
        }
        let expected = [
            "League opened",
            "Draft Pick lobby opened",
            "Mode changed to Swiftplay",
            "Mode changed to Ranked Flex",
            "Lanes changed to Top and Mid",
            "Lane changed to Fill",
        ];
        assert_eq!(told(&activity), expected);
    }

    #[test]
    fn a_match_that_comes_to_nothing() {
        let activity = Activity::default();
        for change in [
            phase(Phase::InQueue),
            phase(Phase::MatchFound),
            phase(Phase::InQueue),
            phase(Phase::MatchFound),
            check(Answer::Declined),
            phase(Phase::Lobby),
            phase(Phase::InQueue),
            phase(Phase::Lobby),
            phase(Phase::InQueue),
            phase(Phase::MatchFound),
            check(Answer::Accepted),
            phase(Phase::Lobby),
        ] {
            activity.league(&change);
        }
        let expected = [
            "League opened",
            "Queue started",
            "Match found",
            "Back in the queue",
            "Match found",
            "Match declined",
            "Queue started",
            "Queue canceled",
            "Queue started",
            "Match found",
            "Match accepted",
            "The match didn't start",
        ];
        assert_eq!(told(&activity), expected);
    }

    #[test]
    fn a_name_that_comes_late_is_put_in() {
        let activity = Activity::default();
        activity.league(&phase(Phase::ChampSelect));
        activity.league(&select(Some(134), None, false));
        assert_eq!(told(&activity).last().unwrap(), "Champion banned");
        activity.league(&champions());
        assert_eq!(told(&activity).last().unwrap(), "Syndra banned");
    }

    #[tokio::test(start_paused = true)]
    async fn a_phone_that_is_unlocked_again_is_no_news() {
        let activity = Activity::default();
        activity.phone_came();
        activity.phone_left();
        tokio::time::advance(Duration::from_secs(60)).await;
        activity.phone_came();
        assert_eq!(told(&activity), ["Phone connected"]);
        activity.phone_left();
        tokio::time::advance(AWAY * 2).await;
        activity.phone_came();
        assert_eq!(told(&activity).len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn an_old_tap_has_nothing_to_do_with_it() {
        let activity = Activity::default();
        activity.league(&phase(Phase::Lobby));
        activity.tapped(Action::QueueStart);
        tokio::time::advance(TAP * 2).await;
        activity.league(&phase(Phase::InQueue));
        assert_eq!(told(&activity).last().unwrap(), "Queue started");
    }

    #[test]
    fn only_the_last_ones_are_kept() {
        let activity = Activity::default();
        for _ in 0..MOST {
            activity.league(&phase(Phase::InQueue));
            activity.league(&phase(Phase::MatchFound));
        }
        assert_eq!(told(&activity).len(), MOST);
    }
}
