use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

use crate::{Action, InviteId, Lane, LobbyPick, MomentId, PlayerId, Runes, Spells, SwapKind};

/// What the phone shows. Times are durations, never clock times, because the phone's clock can
/// be wrong.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RemoteState {
    pub phase: Phase,
    pub moment: MomentId,
    pub league: LeagueView,
    pub lobby: Option<LobbyView>,
    pub queue: Option<QueueView>,
    pub ready_check: Option<ReadyCheckView>,
    pub actions: BTreeMap<Action, ActionStatus>,
    /// Whether champion select works on the phone, as far as the PC knows by now.
    pub champ_select_on_phone: bool,
    /// Only on a League version nobody has checked: whether the player turned champion select on
    /// anyway.
    pub early: Option<bool>,
    /// Only while the phone can take part in it.
    pub champ_select: Option<ChampSelectView>,
    /// Every champion there is, in no order. Empty when there's nothing to pick. Outside champion
    /// select, that's only different in a Swiftplay lobby.
    pub champions: Vec<ChampionView>,
    /// The spells the player can take, at the same times.
    pub spells: Vec<SpellView>,
    /// The skins of the champion the player locked in, or is choosing for Swiftplay. The owned
    /// ones come first.
    pub skins: Vec<SkinView>,
    /// Empty when there's nothing to pick.
    pub runes: RunesView,
    /// Every rune and every tree. Empty when there's nothing to pick.
    pub rune_book: RuneBook,
    /// The friends who aren't offline, while the player can invite. Who can join comes first.
    pub friends: Vec<FriendView>,
    /// The invites the player hasn't answered, in League's order. Only in a lobby or without one.
    pub received: Vec<ReceivedView>,
    /// Somebody took the player out of their lobby, and they haven't been in another one since.
    pub removed: bool,
    /// Somebody left champion select a moment ago, which ended it for everyone.
    pub dodged: Option<Dodged>,
    /// Only while a game is running.
    pub game: Option<GameView>,
    /// Whether the player only lets phones watch.
    pub watch_only: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Dodged {
    /// The others are back in the queue.
    Stranger,
    /// Someone from the lobby, so all of it is out of the queue. The name can be empty.
    Friend { name: String },
}

/// The game the player is in. All of it is `None` if Varsel wasn't there when it started.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct GameView {
    /// Also `None` in a mode whose champion select Varsel doesn't know.
    pub champion: Option<PlayedView>,
    pub lane: Option<Lane>,
    pub mode: Option<String>,
    /// Since League started it, so loading counts too.
    pub elapsed_ms: Option<u64>,
    /// It ended, and the player hasn't gone back to the lobby yet. The time stands still.
    pub over: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct PlayedView {
    pub id: i64,
    pub name: String,
    /// Riot's name for the champion's pictures.
    pub alias: String,
}

/// One change to `RemoteState`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(
    tag = "type",
    content = "value",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Phase {
        phase: Phase,
        moment: MomentId,
    },
    League(LeagueView),
    Lobby(Option<LobbyView>),
    Queue(Option<QueueView>),
    ReadyCheck(Option<ReadyCheckView>),
    Actions(BTreeMap<Action, ActionStatus>),
    Friends(Vec<FriendView>),
    Received(Vec<ReceivedView>),
    Removed(bool),
    Dodged(Option<Dodged>),
    Game(Option<GameView>),
    WatchOnly(bool),
    Picking {
        champ_select_on_phone: bool,
        early: Option<bool>,
    },
    ChampSelect(Option<ChampSelectView>),
    Champions(Vec<ChampionView>),
    Spells(Vec<SpellView>),
    Skins(Vec<SkinView>),
    Runes(RunesView),
    RuneBook(RuneBook),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    LeagueClosed,
    NoLobby,
    Lobby,
    InQueue,
    MatchFound,
    ChampSelect,
    InGame,
    /// The honor screen. Going back to the lobby from here skips honoring.
    Honor,
    /// The screens around it: waiting for the results, and the results.
    AfterGame,
    Unsupported,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum ActionStatus {
    Ready,
    NotNow,
    /// Broken in this League patch, according to the patch file or the check on this PC.
    OffThisPatch,
}

/// What stays the same while League is open. Empty while it's closed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct LeagueView {
    /// Such as `16.24.848.5056`. Pictures have to match it.
    pub version: String,
    /// The modes the player can choose now, in League's order.
    pub modes: Vec<ModeView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ModeView {
    pub queue: i64,
    /// In the language League runs in.
    pub name: String,
    pub section: ModeSection,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum ModeSection {
    SummonersRift,
    Aram,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct LobbyView {
    pub queue: Option<i64>,
    pub mode: String,
    /// The player's own lanes. `None` in a mode without them.
    pub lanes: Option<LanesView>,
    /// The player's two picks. `None` in a mode where they pick later.
    pub picks: Option<Vec<LobbyPick>>,
    pub members: Vec<MemberView>,
    /// The players who were invited and haven't joined.
    pub invites: Vec<InviteView>,
    /// Whether friends can join without an invite.
    pub open: bool,
    /// Whether the player on this PC leads the lobby.
    pub is_leader: bool,
    /// Why the queue can't start, or didn't the last time. The start action says whether it can now.
    pub blocks: Vec<BlockView>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct LanesView {
    pub first: Option<Lane>,
    pub second: Option<Lane>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    /// `None` for a player nothing can be done with, such as a bot.
    pub player: Option<PlayerId>,
    pub name: String,
    /// The number of their profile picture.
    pub icon: Option<i64>,
    /// The lanes they picked, the first one first.
    pub lanes: Vec<Lane>,
    pub is_leader: bool,
    pub is_me: bool,
    /// Whether they may invite others.
    pub can_invite: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct InviteView {
    pub player: PlayerId,
    pub name: String,
    pub icon: Option<i64>,
    /// They said no. Otherwise they haven't answered yet.
    pub declined: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct FriendView {
    pub player: PlayerId,
    pub name: String,
    pub icon: Option<i64>,
    pub status: FriendStatus,
}

/// An invite to someone else's lobby.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ReceivedView {
    pub id: InviteId,
    /// Who sent it.
    pub player: PlayerId,
    pub name: String,
    pub icon: Option<i64>,
    pub queue: Option<i64>,
    pub mode: String,
    /// League can list an invite the player isn't allowed to accept.
    pub can_accept: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum FriendStatus {
    Online,
    Away,
    /// Doing something in League that Varsel doesn't know, such as watching a game.
    Busy,
    InQueue,
    ChampSelect,
    InGame,
    /// In Riot's app on their phone.
    Mobile,
    /// In another one of Riot's games.
    OtherGame,
}

impl FriendStatus {
    pub const fn can_join(self) -> bool {
        matches!(self, Self::Online | Self::Away)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BlockView {
    Penalty {
        remaining_ms: u64,
    },
    NotLeader,
    /// A whole sentence, ready to show.
    Other {
        text: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct QueueView {
    pub elapsed_ms: u64,
    pub estimate_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ReadyCheckView {
    pub remaining_ms: u64,
    pub answer: Answer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    None,
    Accepted,
    Declined,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ChampSelectView {
    pub turn: Turn,
    /// `None` when League doesn't count down.
    pub remaining_ms: Option<u64>,
    /// How long this turn is in full.
    pub total_ms: u64,
    /// The champion the player has selected for this turn, or for their own pick if it's
    /// somebody else's turn.
    pub chosen: Option<i64>,
    /// The player's own team, in League's order.
    pub mine: Vec<SeatView>,
    /// The other team. Empty in a mode that hides it.
    pub theirs: Vec<SeatView>,
    pub has_bans: bool,
    /// Whether League refuses to ban what a teammate wants to play.
    pub ally_picks_safe: bool,
    pub late: Late,
    /// The skin or chroma the player has.
    pub skin: Option<i64>,
    /// What ARAM has instead of the full list. `None` in a mode without it.
    pub dealt: Option<DealtView>,
    /// Whether the mode is played with runes.
    pub has_runes: bool,
    /// League's number for what the player has open. The phone never gets it.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub action: Option<i64>,
}

/// The champions League dealt.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct DealtView {
    /// The player's own cards. Empty until League says them.
    pub cards: Vec<i64>,
    /// The ones nobody has, in League's order. Anyone on the team can take them.
    pub bench: Vec<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Turn {
    /// Before the first ban. Everyone shows what they want to play.
    Plan,
    Ban,
    Pick,
    /// Somebody else is choosing.
    Wait,
    /// Everyone has locked in.
    Finish,
}

/// What League does when the player's time to pick runs out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Late {
    LobbyEnds,
    /// It plays the selected champion.
    LocksIn,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct SeatView {
    /// Empty for everyone League hides.
    pub name: String,
    pub lane: Option<Lane>,
    /// What they locked in, or want to play.
    pub champion: Option<i64>,
    pub locked: bool,
    pub ban: Option<i64>,
    pub doing: Option<Doing>,
    pub is_me: bool,
    /// Only for the player's own team.
    pub spells: Option<Spells>,
    /// What the player can swap with them now.
    pub swaps: Vec<SwapView>,
    /// League's number for the seat. The phone never gets it.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub cell: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct SwapView {
    pub kind: SwapKind,
    pub id: i64,
    pub state: SwapState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum SwapState {
    /// The player can ask for it.
    Ready,
    /// The player asked, and the teammate hasn't answered.
    Asked,
    /// The teammate asked.
    Offered,
    /// The teammate said no, and nothing has changed since.
    Declined,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub enum Doing {
    Banning,
    Picking,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ChampionView {
    pub id: i64,
    /// In the language League runs in.
    pub name: String,
    /// Riot's name for the champion's pictures.
    pub alias: String,
    /// Where League recommends the champion.
    pub lanes: Vec<Lane>,
    /// The player's mastery points.
    #[cfg_attr(test, ts(type = "number"))]
    pub mastery: u64,
    pub can_pick: bool,
    /// Turned off by Riot for now.
    pub disabled: bool,
}

/// A summoner spell, in the language League runs in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct SpellView {
    pub id: i64,
    pub name: String,
    /// What it does.
    pub text: String,
    /// In seconds.
    pub cooldown: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct SkinView {
    pub id: i64,
    pub name: String,
    pub owned: bool,
    /// Only the ones the player owns.
    pub chromas: Vec<ChromaView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct ChromaView {
    pub id: i64,
    pub name: String,
    /// One or two, such as `#D33528`.
    pub colors: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RunesView {
    /// The page the player goes into the match with.
    pub current: Option<i64>,
    /// The one before that. Only the PC needs it.
    #[serde(skip)]
    pub previous: Option<i64>,
    /// In League's order.
    pub pages: Vec<RunePageView>,
    /// Whether the player can make another page.
    pub has_room: bool,
    /// What League recommends for the champion on screen.
    pub recommended: Vec<Runes>,
    /// The lane it recommends them for. It isn't always the player's.
    pub recommended_lane: Option<Lane>,
    /// What League puts on a Swiftplay pick by itself: the runes the player had last on this
    /// champion, or the ones it recommends.
    pub usual: Option<Runes>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RunePageView {
    pub id: i64,
    pub name: String,
    pub runes: Runes,
    /// League keeps pages that can't be used, such as old ones with runes that are gone.
    pub valid: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    /// League made it when the player used what it recommends. It takes up no room.
    pub recommended: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RuneBook {
    pub runes: Vec<RuneView>,
    pub trees: Vec<TreeView>,
}

/// A rune. Its texts are in the language League runs in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct RuneView {
    pub id: i64,
    pub name: String,
    pub text: String,
    /// Where Data Dragon has its picture, in the folder for runes.
    pub icon: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct TreeView {
    pub id: i64,
    pub name: String,
    pub text: String,
    pub icon: String,
    /// The trees that can be the second one next to it.
    pub seconds: Vec<i64>,
    /// The keystones, three rows of runes and three rows of stat runes.
    pub rows: Vec<Vec<i64>>,
}
