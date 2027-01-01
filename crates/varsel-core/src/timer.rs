use std::time::{Duration, Instant};

/// League counts in whole seconds and its messages can be late, so smaller differences are normal.
const SLACK: Duration = Duration::from_millis(1_500);
/// A message can't be early, so a number that is ahead is right. It can still be a little off.
const AHEAD: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, Debug)]
pub enum Counts {
    Up,
    Down,
}

/// One of League's running times. It runs on its own between messages and only jumps when League
/// clearly disagrees, so a message every second doesn't become an update every second.
#[derive(Clone, Debug)]
pub struct Timer {
    counts: Counts,
    value: Duration,
    /// When `value` was right.
    at: Instant,
    /// League's last number. Hearing the same one again says nothing new: after a match falls
    /// through, League repeats an old number for about a second.
    said: Duration,
}

impl Timer {
    pub fn new(counts: Counts, said: Duration, now: Instant) -> Self {
        Self {
            counts,
            value: said,
            at: now,
            said,
        }
    }

    pub fn hear(&mut self, said: Duration, now: Instant) {
        let value = self.value(now);
        let slack = match self.counts {
            Counts::Up if said > value => AHEAD,
            _ => SLACK,
        };
        if said != self.said && value.abs_diff(said) > slack {
            self.value = said;
            self.at = now;
        }
        self.said = said;
    }

    pub fn said(&self) -> Duration {
        self.said
    }

    /// When a timer that counts down gets to 0.
    pub fn end(&self) -> Instant {
        self.at + self.value
    }

    pub fn value(&self, now: Instant) -> Duration {
        let passed = now.saturating_duration_since(self.at);
        match self.counts {
            Counts::Up => self.value.saturating_add(passed),
            Counts::Down => self.value.saturating_sub(passed),
        }
    }
}
