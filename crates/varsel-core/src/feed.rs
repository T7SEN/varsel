use std::mem::take;

use varsel_protocol::{Change, PcMsg, RemoteState, RuneBook};

/// Numbers the updates, so a phone notices when it missed one.
#[derive(Debug, Default)]
pub struct Feed {
    /// The number of the last update. The first one is 1.
    seq: u64,
}

impl Feed {
    pub fn publish(&mut self, changes: Vec<Change>) -> Vec<PcMsg> {
        let updates = changes.into_iter().map(|change| {
            self.seq += 1;
            let seq = self.seq;
            PcMsg::Update { seq, change }
        });
        updates.collect()
    }

    /// `state` has to include every change published so far. The next update follows it.
    pub fn snapshot(&self, state: RemoteState) -> PcMsg {
        let seq = self.seq;
        PcMsg::Snapshot {
            seq,
            state: Box::new(state),
        }
    }
}

/// The same snapshot in messages that each fit, the long lists first. In champion select, all of
/// them together can be longer than a message may be.
pub fn in_parts(message: PcMsg) -> Vec<PcMsg> {
    let PcMsg::Snapshot { seq, mut state } = message else {
        return vec![message];
    };
    let mut parts = Vec::new();
    if !state.champions.is_empty() {
        parts.push(Change::Champions(take(&mut state.champions)));
    }
    if !state.spells.is_empty() {
        parts.push(Change::Spells(take(&mut state.spells)));
    }
    if !state.skins.is_empty() {
        parts.push(Change::Skins(take(&mut state.skins)));
    }
    if state.rune_book != RuneBook::default() {
        parts.push(Change::RuneBook(take(&mut state.rune_book)));
    }
    if !state.friends.is_empty() {
        parts.push(Change::Friends(take(&mut state.friends)));
    }
    let parts = parts.into_iter().map(|change| PcMsg::Part { change });
    parts.chain([PcMsg::Snapshot { seq, state }]).collect()
}
