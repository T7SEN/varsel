use serde::{Deserialize, Deserializer, Serialize, Serializer};
#[cfg(test)]
use ts_rs::TS;

use crate::{Change, DeviceId, RemoteState};

/// Made by the phone, one for each tap.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
pub struct CommandId(#[serde(deserialize_with = "id")] pub String);

/// Names one stretch of time in the client, such as one ready check. A command carries the
/// moment the player was looking at, so a late tap can't act on the next one.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
pub struct MomentId(#[serde(deserialize_with = "id")] pub String);

/// The PC remembers IDs for a while, so a phone can't be allowed to send endless ones.
const LONGEST_ID: usize = 64;

fn id<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    let id = String::deserialize(from)?;
    if id.len() > LONGEST_ID {
        return Err(serde::de::Error::custom("this ID is too long"));
    }
    Ok(id)
}

/// League's name for an invite the player got.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
pub struct InviteId(#[serde(deserialize_with = "id")] pub String);

/// The number League gives a player. It's text in a message, because it can be larger than the
/// phone can count to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
pub struct PlayerId(
    #[serde(serialize_with = "digits", deserialize_with = "from_digits")]
    #[cfg_attr(test, ts(type = "string"))]
    pub u64,
);

fn digits<S: Serializer>(id: &u64, to: S) -> Result<S::Ok, S::Error> {
    to.collect_str(id)
}

fn from_digits<'de, D: Deserializer<'de>>(from: D) -> Result<u64, D::Error> {
    let text = String::deserialize(from)?;
    let plain = text.bytes().all(|byte| byte.is_ascii_digit());
    let id = text.parse().ok().filter(|_| plain);
    id.ok_or_else(|| serde::de::Error::custom("this isn't a player's number"))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS), ts(export))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PhoneMsg {
    Hello {
        protocol: u16,
    },
    SnapshotRequest,
    Command(Command),
    Check {
        n: u32,
    },
    Alerts {
        address: Option<PushAddress>,
        match_found: bool,
        /// For an invite to someone's lobby.
        invites: bool,
        /// For the player's own turns in champion select.
        turns: bool,
    },
    TestAlert,
    /// Turns champion select on or off for a League version nobody has checked.
    PickEarly {
        on: bool,
    },
    /// What the player is choosing for a Swiftplay pick, so the PC reads its runes and skins.
    LookAt {
        champion: Option<i64>,
        lane: Option<Lane>,
    },
    /// Asks for the PC's log, for a report the player wants to send.
    Log {
        /// How far back. The two clocks can differ, so it isn't a time.
        #[cfg_attr(test, ts(type = "number"))]
        back_ms: u64,
    },
    /// What this phone wrote down since the last time, for the PC's log.
    Notes {
        notes: Vec<Note>,
    },
}

/// One entry of the phone's own log. The phone leaves out everything private.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// The phone's number for it, so it can tell its own entries apart in the PC's log.
    pub id: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub ago_ms: u64,
    pub kind: String,
    /// What a person reads. Without one, it's only a detail.
    pub text: Option<String>,
    pub bad: bool,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS), ts(export))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PcMsg {
    Hello {
        protocol: u16,
        pc_name: String,
    },
    UpdateNeeded {
        side: Side,
    },
    Snapshot {
        seq: u64,
        state: Box<RemoteState>,
    },
    /// Something long from the next snapshot, which is empty there. All of it together could be
    /// too much for one message.
    Part {
        change: Change,
    },
    Update {
        seq: u64,
        change: Change,
    },
    Result {
        id: CommandId,
        outcome: Outcome,
    },
    CheckReply {
        n: u32,
    },
    /// The alert service doesn't know this address anymore, so the phone needs a new one.
    AlertsGone {
        endpoint: String,
    },
    /// One piece of the PC's log, which is too long for one message.
    Log {
        /// Counts from 0.
        piece: u32,
        pieces: u32,
        /// In Base64. All pieces together are one gzip file.
        bytes: String,
    },
}

/// The side that needs a newer version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Phone,
    Pc,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub id: CommandId,
    pub moment: MomentId,
    #[serde(flatten)]
    pub ask: Ask,
}

/// An action with everything it needs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
pub enum Ask {
    QueueStart,
    QueueCancel,
    ReadyAccept,
    ReadyDecline,
    LobbyReturn,
    /// Opens a lobby for this queue, or changes the one that's open.
    LobbyMode(i64),
    LobbyLanes(Lanes),
    LobbyLeave,
    /// Whether friends can join without an invite.
    LobbyOpen(bool),
    LobbyInvite(PlayerId),
    /// Invites someone who isn't on the friends list.
    LobbyInviteName(RiotId),
    /// Changes the two picks of a Swiftplay lobby. One that's left out stays the way it is.
    LobbyPicks(Vec<Option<LobbyPick>>),
    LobbyKick(PlayerId),
    /// Makes someone else the party leader.
    LobbyPromote(PlayerId),
    LobbyPermit(Permit),
    /// Joins someone else's lobby.
    InviteAccept(InviteId),
    InviteDecline(InviteId),
    /// Shows a champion as selected, for the ban or for the pick, whichever is open.
    ChampSelectSelect(i64),
    ChampSelectBan(i64),
    /// Locks a champion in, or chooses a card.
    ChampSelectLock(i64),
    /// Trades the player's champion for one that's there for the whole team, in ARAM.
    ChampSelectTake(i64),
    ChampSelectSpells(Spells),
    /// A skin or a chroma. League numbers them the same way.
    ChampSelectSkin(i64),
    SwapAsk(Swap),
    SwapAccept(Swap),
    SwapDecline(Swap),
    /// Takes back what the player asked for.
    SwapCancel(Swap),
    /// Picks one of the player's rune pages.
    RunesPick(i64),
    /// Uses runes that League recommends.
    RunesUse(Runes),
    RunesSave(RuneSave),
    RunesDelete(i64),
}

impl Ask {
    pub const fn action(&self) -> Action {
        match self {
            Self::QueueStart => Action::QueueStart,
            Self::QueueCancel => Action::QueueCancel,
            Self::ReadyAccept => Action::ReadyAccept,
            Self::ReadyDecline => Action::ReadyDecline,
            Self::LobbyReturn => Action::LobbyReturn,
            Self::LobbyMode(_) => Action::LobbyMode,
            Self::LobbyLanes(_) => Action::LobbyLanes,
            Self::LobbyLeave => Action::LobbyLeave,
            Self::LobbyOpen(_) => Action::LobbyOpen,
            Self::LobbyInvite(_) => Action::LobbyInvite,
            Self::LobbyInviteName(_) => Action::LobbyInviteName,
            Self::LobbyPicks(_) => Action::LobbyPicks,
            Self::LobbyKick(_) => Action::LobbyKick,
            Self::LobbyPromote(_) => Action::LobbyPromote,
            Self::LobbyPermit(_) => Action::LobbyPermit,
            Self::InviteAccept(_) => Action::InviteAccept,
            Self::InviteDecline(_) => Action::InviteDecline,
            Self::ChampSelectSelect(_) => Action::ChampSelectSelect,
            Self::ChampSelectBan(_) => Action::ChampSelectBan,
            Self::ChampSelectLock(_) => Action::ChampSelectLock,
            Self::ChampSelectTake(_) => Action::ChampSelectTake,
            Self::ChampSelectSpells(_) => Action::ChampSelectSpells,
            Self::ChampSelectSkin(_) => Action::ChampSelectSkin,
            Self::SwapAsk(_) => Action::SwapAsk,
            Self::SwapAccept(_) => Action::SwapAccept,
            Self::SwapDecline(_) => Action::SwapDecline,
            Self::SwapCancel(_) => Action::SwapCancel,
            Self::RunesPick(_) => Action::RunesPick,
            Self::RunesUse(_) => Action::RunesUse,
            Self::RunesSave(_) => Action::RunesSave,
            Self::RunesDelete(_) => Action::RunesDelete,
        }
    }
}

/// Only Fill can go without a second lane, because League picks the lane then.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Lanes {
    pub first: Lane,
    pub second: Option<Lane>,
}

/// A name and a tag, such as Fern and EUW.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RiotId {
    #[serde(deserialize_with = "id")]
    pub name: String,
    #[serde(deserialize_with = "id")]
    pub tag: String,
}

/// One of the two picks that a player makes before they queue for Swiftplay. In League, any part
/// can be missing. The phone can leave out the skin and the runes, and then League's usual ones
/// are taken.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct LobbyPick {
    pub champion: Option<i64>,
    pub lane: Option<Lane>,
    pub spells: Option<Spells>,
    pub runes: Option<Runes>,
    pub skin: Option<i64>,
}

/// Whether a player may invite others.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Permit {
    pub player: PlayerId,
    pub allowed: bool,
}

/// Two summoner spells, by League's numbers: the one on the D key and the one on F.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Spells {
    pub first: i64,
    pub second: i64,
}

/// Nine runes by League's numbers: four of the first tree, two of the second one and three stat
/// runes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Runes {
    pub tree: i64,
    pub second: i64,
    pub picks: Vec<i64>,
}

/// Puts these runes on one of the player's pages, or on a new one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RuneSave {
    pub page: Option<i64>,
    /// Without one, the page keeps its name, and a new one gets the champion's.
    pub name: Option<String>,
    pub runes: Runes,
}

/// One swap with one teammate, by League's number for it. An accepted swap gets a new number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct Swap {
    pub kind: SwapKind,
    pub id: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum SwapKind {
    PickOrder,
    Lane,
    Champion,
}

/// In League's own words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "UPPERCASE")]
pub enum Lane {
    Top,
    Jungle,
    Middle,
    Bottom,
    Utility,
    Fill,
}

/// Everything a phone can ask for. The PC runs nothing that isn't listed here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Action {
    QueueStart,
    QueueCancel,
    ReadyAccept,
    ReadyDecline,
    LobbyReturn,
    LobbyMode,
    LobbyLanes,
    LobbyLeave,
    LobbyOpen,
    LobbyInvite,
    LobbyInviteName,
    LobbyPicks,
    LobbyKick,
    LobbyPromote,
    LobbyPermit,
    InviteAccept,
    InviteDecline,
    ChampSelectSelect,
    ChampSelectBan,
    ChampSelectLock,
    ChampSelectTake,
    ChampSelectSpells,
    ChampSelectSkin,
    SwapAsk,
    SwapAccept,
    SwapDecline,
    SwapCancel,
    RunesPick,
    RunesUse,
    RunesSave,
    RunesDelete,
}

impl Action {
    pub const ALL: [Self; 31] = [
        Self::QueueStart,
        Self::QueueCancel,
        Self::ReadyAccept,
        Self::ReadyDecline,
        Self::LobbyReturn,
        Self::LobbyMode,
        Self::LobbyLanes,
        Self::LobbyLeave,
        Self::LobbyOpen,
        Self::LobbyInvite,
        Self::LobbyInviteName,
        Self::LobbyPicks,
        Self::LobbyKick,
        Self::LobbyPromote,
        Self::LobbyPermit,
        Self::InviteAccept,
        Self::InviteDecline,
        Self::ChampSelectSelect,
        Self::ChampSelectBan,
        Self::ChampSelectLock,
        Self::ChampSelectTake,
        Self::ChampSelectSpells,
        Self::ChampSelectSkin,
        Self::SwapAsk,
        Self::SwapAccept,
        Self::SwapDecline,
        Self::SwapCancel,
        Self::RunesPick,
        Self::RunesUse,
        Self::RunesSave,
        Self::RunesDelete,
    ];

    /// Whether it's a part of champion select. All of them stay off on a League version nobody
    /// has checked.
    pub const fn needs_check(self) -> bool {
        self.chooses()
            || matches!(
                self,
                Self::ChampSelectTake
                    | Self::ChampSelectSpells
                    | Self::ChampSelectSkin
                    | Self::SwapAsk
                    | Self::SwapAccept
                    | Self::SwapDecline
                    | Self::SwapCancel
                    | Self::RunesPick
                    | Self::RunesUse
                    | Self::RunesSave
                    | Self::RunesDelete
            )
    }

    /// Whether champion select can't work on the phone without it.
    pub const fn chooses(self) -> bool {
        matches!(
            self,
            Self::ChampSelectSelect | Self::ChampSelectBan | Self::ChampSelectLock
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Outcome {
    /// The client's state changed as asked.
    Confirmed,
    /// The client took the command, but its state didn't change in time.
    NotConfirmed,
    Refused {
        reason: RefuseReason,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum RefuseReason {
    MomentPassed,
    AlreadyAnswered,
    ActionOff,
    NotAllowedNow,
    LeagueClosed,
    ClientError,
    /// League took the invite back, or it ran out.
    InviteGone,
    /// Nobody has this Riot ID.
    NoSuchPlayer,
    /// Someone else on the team took the champion first.
    ChampionTaken,
}

/// Where a phone's alerts go, as its browser gave it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct PushAddress {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum AlertKind {
    Match,
    Invite,
    /// It's the player's turn to ban or pick.
    Turn,
    Test,
}

/// What an alert says, once the phone has decrypted it. Alerts pass through other companies, so
/// this never has a Riot ID or a player's name in it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AlertBody {
    pub kind: AlertKind,
    #[cfg_attr(test, ts(type = "string"))]
    pub pc: DeviceId,
    pub moment: MomentId,
    pub title: String,
    pub text: String,
}
