//! Reads League's data. Any field can be missing or have another type, because patches and new
//! modes change them. What can't be read counts as unknown.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use varsel_protocol::{
    Answer, FriendStatus, FriendView, InviteId, Lane, LanesView, LobbyPick, ModeSection, ModeView,
    PlayerId, Spells,
};

use crate::reasons::{NOT_READY, explain_pick};
use crate::runes::picked_runes;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lobby {
    /// League's name for the group. It stays the same when the mode changes.
    pub party: Option<String>,
    pub queue: Option<i64>,
    pub custom: bool,
    /// League's word for the kind of game, such as `CLASSIC`.
    pub game_mode: Option<String>,
    /// Whether it's for Teamfight Tactics.
    pub other_game: bool,
    /// The lanes of the player on this PC. `None` in a mode without them.
    pub lanes: Option<LanesView>,
    /// Their two picks. `None` in a mode where they pick later.
    pub picks: Option<Vec<LobbyPick>>,
    pub members: Vec<Member>,
    pub leader: Option<bool>,
    /// Whether the player on this PC may choose another mode.
    pub may_change: bool,
    /// Whether the player on this PC may start the queue now.
    pub may_start: bool,
    /// Why nobody can start the queue.
    pub restrictions: Vec<String>,
    /// Whether friends can join without an invite.
    pub open: bool,
    /// The players who were invited and haven't joined.
    pub invites: Vec<Invite>,
    /// What the player on this PC may do with the others.
    pub may_invite: bool,
    pub may_kick: bool,
    /// Whether they may say who can join or invite.
    pub may_permit: bool,
}

/// Who a player is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Who {
    /// `None` for a player without a usable ID.
    pub puuid: Option<String>,
    /// The name League gives, usually empty. Hidden players have a placeholder here.
    pub given: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invite {
    pub player: PlayerId,
    pub who: Who,
    pub declined: bool,
}

/// An invite to someone else's lobby.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Received {
    pub id: InviteId,
    pub player: PlayerId,
    pub who: Who,
    pub queue: Option<i64>,
    pub can_accept: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Member {
    pub player: Option<PlayerId>,
    pub who: Who,
    pub icon: Option<i64>,
    pub lanes: Vec<Lane>,
    pub leader: bool,
    pub me: bool,
    pub may_invite: bool,
}

impl Who {
    /// The ID to look the name up with. A player League already named is left alone.
    pub fn unnamed(&self) -> Option<&str> {
        self.puuid.as_deref().filter(|_| self.given.is_empty())
    }
}

impl Lobby {
    pub fn read(body: &Value) -> Self {
        let config = &body["gameConfig"];
        let me = &body["localMember"];
        let my_id = puuid(&me["puuid"]);
        // The lanes from the mode before can still be there in a mode without them.
        let has_lanes = config["showPositionSelector"] == true;
        let lanes = |member: &Value| {
            has_lanes.then(|| LanesView {
                first: lane(&member["firstPositionPreference"]),
                second: lane(&member["secondPositionPreference"]),
            })
        };
        // The picks can still be there in another mode too.
        let has_picks = config["showQuickPlaySlotSelection"] == true;
        let members = list(&body["members"]).map(|member| {
            let puuid = puuid(&member["puuid"]);
            let picks = has_picks.then(|| picks(&member["playerSlots"]));
            Member {
                me: puuid.is_some() && puuid == my_id,
                player: player(&member["summonerId"]),
                who: Who {
                    puuid,
                    given: text(&member["summonerName"]),
                },
                icon: icon(&member["summonerIconId"]),
                lanes: lanes(member)
                    .into_iter()
                    .flat_map(|lanes| [lanes.first, lanes.second])
                    .chain(picks.into_iter().flatten().map(|pick| pick.lane))
                    .flatten()
                    .collect(),
                leader: member["isLeader"] == true,
                may_invite: member["allowedInviteOthers"] == true,
            }
        });
        let members: Vec<_> = members.collect();
        let invites = list(&body["invitations"]).filter_map(|invite| {
            let declined = match invite["state"].as_str() {
                Some("Pending") => false,
                Some("Declined") => true,
                _ => return None,
            };
            let player = player(&invite["toSummonerId"])?;
            let joined = members.iter().any(|member| member.player == Some(player));
            let who = Who {
                puuid: puuid(&invite["toPuuid"]),
                given: text(&invite["toSummonerName"]),
            };
            (!joined).then_some(Invite {
                player,
                who,
                declined,
            })
        });
        let invites = invites.collect();
        // League lists a restriction for a moment while a friend joins, though the queue could
        // start. It only counts once League says that it can't.
        let stopped = body["canStartActivity"] == false;
        let picks = has_picks.then(|| picks(&me["playerSlots"]));
        let unfinished = |pick: &LobbyPick| pick.champion.is_none() || pick.lane.is_none();
        let missing = (picks.iter().flatten()).any(unfinished);
        // About the picks it only warns. The lobby still says that the queue can start, although
        // its own window doesn't let anyone start it.
        let about_picks = |code: &str| has_picks && code.starts_with("QP");
        let wanted: Vec<_> = list(&body["scarcePositions"]).filter_map(lane).collect();
        let restrictions: Vec<_> = list(&body["restrictions"])
            .filter_map(|reason| {
                let code = text(&reason["restrictionCode"]);
                let picks = about_picks(&code);
                if !stopped && !picks {
                    return None;
                }
                let mut who = list(&reason["summonerIds"]).peekable();
                let nobody = who.peek().is_none() && members.len() <= 1;
                let mine = nobody || who.any(|id| *id == me["summonerId"]);
                Some((mine, picks, code))
            })
            .collect();
        let bad_picks = missing || restrictions.iter().any(|(_, picks, _)| *picks);
        let restrictions = restrictions.into_iter().filter_map(|(mine, _, code)| {
            let not_made = matches!(
                code.as_str(),
                "QPInvalidNumberOfPlayerSlotsRestriction" | "QPInvalidChampionSelectionRestriction"
            );
            // The phone has a button that says what is missing.
            if not_made && mine && missing {
                return None;
            }
            Some(explain_pick(&code, mine, &wanted).unwrap_or(code))
        });
        // League gives no reason while it waits for a player. When the queue starts, it marks
        // everyone as not ready for a moment, and then nobody is being waited for.
        let is_ready = |ready: bool| list(&body["members"]).any(|member| member["ready"] == ready);
        let waiting = stopped && is_ready(true) && is_ready(false);
        let restrictions = restrictions.chain(waiting.then(|| NOT_READY.to_owned()));
        Self {
            party: puuid(&body["partyId"]),
            queue: config["queueId"].as_i64(),
            custom: config["isCustom"] == true,
            game_mode: game_mode(config),
            other_game: is_other_game(config),
            lanes: lanes(me),
            picks,
            members,
            invites,
            open: body["partyType"] == "open",
            may_invite: me["allowedInviteOthers"] == true,
            may_kick: me["allowedKickOthers"] == true,
            may_permit: me["allowedToggleInvite"] == true,
            leader: me["isLeader"].as_bool(),
            may_change: me["allowedChangeActivity"] == true,
            // `canStartActivity` is about the lobby and `allowedStartActivity` is about the
            // player. Either one can be true while the other is false.
            may_start: me["allowedStartActivity"] == true && !stopped && !bad_picks,
            restrictions: restrictions.filter(|reason| !reason.is_empty()).collect(),
        }
    }

    /// Whether `new` is this lobby with the player's lanes gone.
    pub fn loses_lanes(&self, new: &Self) -> bool {
        let none = Some(LanesView {
            first: None,
            second: None,
        });
        let same = self.queue == new.queue && !differ(&self.party, &new.party);
        same && new.lanes == none && self.lanes.is_some() && self.lanes != none
    }
}

/// Whether both are known and not the same.
pub fn differ<T: PartialEq>(old: &Option<T>, new: &Option<T>) -> bool {
    old.is_some() && new.is_some() && old != new
}

#[derive(Clone, Debug)]
pub struct Search {
    pub elapsed: Duration,
    pub estimate: Option<Duration>,
    /// Time left on a penalty for dodging or leaving.
    pub penalty: Option<Duration>,
    /// Why the last try to queue failed, without the penalties.
    pub reasons: Vec<String>,
    /// Who left champion select last. League keeps this for the matches after it.
    pub dodger: Option<Dodger>,
}

#[derive(Clone, Copy, Debug)]
pub enum Dodger {
    Stranger,
    /// Someone from the lobby, which can also be the player.
    Party(Option<PlayerId>),
}

impl Search {
    pub fn read(body: &Value) -> Self {
        let left = |of: &Value| seconds(&of["penaltyTimeRemaining"]).filter(|left| !left.is_zero());
        let penalties = list(&body["errors"]).chain([&body["lowPriorityData"]]);
        // Every error has a time, and it's 0 if there is no penalty. League can go on listing a
        // penalty that is over.
        let other = list(&body["errors"])
            .filter(|error| left(error).is_none() && error["errorType"] != "QUEUE_DODGER");
        let reasons = other.map(|error| {
            let message = text(&error["message"]);
            if message.is_empty() {
                text(&error["errorType"])
            } else {
                message
            }
        });
        Self {
            elapsed: seconds(&body["timeInQueue"]).unwrap_or_default(),
            estimate: seconds(&body["estimatedQueueTime"]).filter(|time| !time.is_zero()),
            penalty: penalties.filter_map(left).max(),
            reasons: reasons.filter(|reason| !reason.is_empty()).collect(),
            dodger: match body["dodgeData"]["state"].as_str() {
                Some("StrangerDodged") => Some(Dodger::Stranger),
                Some("PartyDodged") => Some(Dodger::Party(player(&body["dodgeData"]["dodgerId"]))),
                _ => None,
            },
        }
    }
}

#[derive(Clone, Debug)]
pub struct ReadyCheck {
    /// Whether the match still waits for answers.
    pub open: bool,
    pub answer: Answer,
    /// Time since the match was found. League counts up.
    pub timer: Duration,
}

impl ReadyCheck {
    pub fn read(body: &Value) -> Self {
        Self {
            open: body["state"] == "InProgress",
            answer: match body["playerResponse"].as_str() {
                Some("Accepted") => Answer::Accepted,
                Some("Declined") => Answer::Declined,
                _ => Answer::None,
            },
            timer: seconds(&body["timer"]).unwrap_or_default(),
        }
    }
}

#[derive(Default)]
pub struct Queues {
    /// Every queue League has a name for, in the language League runs in.
    pub names: HashMap<i64, String>,
    /// The ones the player can choose now, in League's order.
    pub modes: Vec<ModeView>,
    /// How many players fit in the lobby of a queue.
    pub sizes: HashMap<i64, usize>,
    pub game_modes: HashMap<i64, String>,
}

/// Where the player chooses a mode, the client's names for these differ from its list. The
/// phone and the window know them by the same names.
const fn called(queue: i64) -> Option<&'static str> {
    match queue {
        400 => Some("Draft Pick"),
        1750 => Some("Arena"),
        _ => None,
    }
}

impl Queues {
    pub fn read(body: &Value) -> Self {
        let named = |queue: &Value| {
            let id = queue["id"].as_i64()?;
            let names = [&queue["name"], &queue["shortName"], &queue["description"]];
            let own = names.into_iter().map(text).find(|name| !name.is_empty());
            Some((id, called(id).map(str::to_owned).or(own)?))
        };
        let names = list(body).filter_map(named);
        let sizes = list(body).filter_map(|queue| {
            let size = queue["maximumParticipantListSize"].as_u64()?;
            let size = usize::try_from(size).ok().filter(|size| *size > 0)?;
            Some((queue["id"].as_i64()?, size))
        });
        let game_modes =
            list(body).filter_map(|queue| Some((queue["id"].as_i64()?, game_mode(queue)?)));
        let open = list(body).filter(|queue| can_choose(queue));
        let mut modes: Vec<_> = open
            .filter_map(|body| {
                let (queue, name) = named(body)?;
                let section = section(body);
                let mode = ModeView {
                    queue,
                    name,
                    section,
                };
                Some((body["gameSelectPriority"].as_i64().unwrap_or(0), mode))
            })
            .collect();
        modes.sort_by_key(|(priority, mode)| (Reverse(*priority), mode.queue));
        Self {
            names: names.collect(),
            modes: modes.into_iter().map(|(_, mode)| mode).collect(),
            sizes: sizes.collect(),
            game_modes: game_modes.collect(),
        }
    }
}

fn can_choose(queue: &Value) -> bool {
    queue["gameSelectCategory"] == "kPvP"
        && queue["queueAvailability"] == "Available"
        && queue["isEnabled"] == true
        && queue["isCustom"] != true
        && queue["isVisible"] == true
        && !is_other_game(queue)
}

/// Teamfight Tactics has its own launcher, but League still lists its queues.
fn is_other_game(config: &Value) -> bool {
    config["gameMode"] == "TFT"
}

fn game_mode(config: &Value) -> Option<String> {
    Some(text(&config["gameMode"])).filter(|mode| !mode.is_empty())
}

fn section(queue: &Value) -> ModeSection {
    match queue["gameSelectModeGroup"].as_str() {
        Some("kSummonersRift") => ModeSection::SummonersRift,
        Some("kARAM") => ModeSection::Aram,
        _ => ModeSection::Other,
    }
}

/// More than anyone could answer. It keeps the message to the phone short.
const MOST_RECEIVED: usize = 10;

/// The invites the player hasn't answered yet.
pub fn received(body: &Value) -> Vec<Received> {
    let waiting = list(body).filter(|invite| {
        invite["state"] == "Pending"
            && invite["isSelfInvite"] != true
            && !is_other_game(&invite["gameConfig"])
    });
    let received = waiting.filter_map(|invite| {
        Some(Received {
            id: invite_id(&invite["invitationId"])?,
            player: player(&invite["fromSummonerId"])?,
            who: Who {
                puuid: puuid(&invite["fromPuuid"]),
                given: text(&invite["fromSummonerName"]),
            },
            queue: invite["gameConfig"]["queueId"].as_i64(),
            can_accept: invite["canAcceptInvitation"] == true,
        })
    });
    received.take(MOST_RECEIVED).collect()
}

/// The ID becomes part of a path, so an unusual one isn't shown at all.
fn invite_id(value: &Value) -> Option<InviteId> {
    let id = value.as_str()?;
    let plain = |c: u8| c.is_ascii_alphanumeric() || c == b'-' || c == b'_';
    let usable = (1..=64).contains(&id.len()) && id.bytes().all(plain);
    usable.then(|| InviteId(id.to_owned()))
}

/// Whether the player has a champion or a skin. Some come with a subscription or an event.
pub fn owns(ownership: &Value) -> bool {
    let marks = ["owned", "loyaltyReward", "xboxGPReward"];
    marks.iter().any(|mark| ownership[mark] == true) || ownership["rental"]["rented"] == true
}

/// More would make the message to the phone too long.
const MOST_FRIENDS: usize = 100;

/// The friends who aren't offline. Who can join comes first.
pub fn friends(body: &Value) -> Vec<FriendView> {
    let friends = list(body).filter_map(|friend| {
        Some(FriendView {
            player: player(&friend["summonerId"])?,
            name: text(&friend["gameName"]),
            icon: icon(&friend["icon"]),
            status: friend_status(friend)?,
        })
    });
    let mut friends: Vec<_> = friends.collect();
    friends.sort_by_cached_key(|friend| {
        let group = match friend.status {
            FriendStatus::Online => 0,
            FriendStatus::Away => 1,
            _ => 2,
        };
        (group, friend.name.to_lowercase())
    });
    friends.truncate(MOST_FRIENDS);
    friends
}

fn friend_status(friend: &Value) -> Option<FriendStatus> {
    let at = friend["availability"].as_str()?;
    if !matches!(at, "chat" | "away" | "dnd" | "mobile") {
        return None;
    }
    if at == "mobile" {
        return Some(FriendStatus::Mobile);
    }
    if friend["product"] != "league_of_legends" {
        return Some(FriendStatus::OtherGame);
    }
    Some(match (friend["lol"]["gameStatus"].as_str(), at) {
        (Some("inGame"), _) => FriendStatus::InGame,
        (Some("championSelect"), _) => FriendStatus::ChampSelect,
        (Some("inQueue"), _) => FriendStatus::InQueue,
        (_, "chat") => FriendStatus::Online,
        (_, "away") => FriendStatus::Away,
        _ => FriendStatus::Busy,
    })
}

/// How many champions a player picks before the queue.
const PICKS: usize = 2;

/// Always two, even when League lists fewer.
fn picks(slots: &Value) -> Vec<LobbyPick> {
    let picks = list(slots).map(|slot| {
        let number = |name: &str| slot[name].as_i64().filter(|id| *id > 0);
        let champion = number("championId");
        let lane = lane(&slot["positionPreference"]).filter(|lane| *lane != Lane::Fill);
        let spells = number("spell1").zip(number("spell2"));
        LobbyPick {
            champion,
            lane,
            spells: spells.map(|(first, second)| Spells { first, second }),
            runes: picked_runes(&slot["perks"]),
            skin: number("skinId"),
        }
    });
    let empty = std::iter::repeat_with(LobbyPick::default);
    picks.chain(empty).take(PICKS).collect()
}

/// `None` for a lane nobody picked, and for one Varsel doesn't know.
fn lane(value: &Value) -> Option<Lane> {
    Lane::deserialize(value).ok()
}

pub fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

pub fn text(value: &Value) -> String {
    let text = value.as_str().unwrap_or_default();
    if text.trim().is_empty() {
        String::new()
    } else {
        text.to_owned()
    }
}

fn icon(value: &Value) -> Option<i64> {
    value.as_i64().filter(|icon| *icon >= 0)
}

/// Hidden players and bots have zero here.
fn player(value: &Value) -> Option<PlayerId> {
    value.as_u64().filter(|id| *id > 0).map(PlayerId)
}

/// A long ID, unless it's one of the empty ones that hidden players and bots have.
fn puuid(value: &Value) -> Option<String> {
    let id = text(value);
    let real = id.chars().any(|c| c != '0' && c != '-');
    real.then_some(id)
}

fn seconds(value: &Value) -> Option<Duration> {
    Duration::try_from_secs_f64(value.as_f64()?).ok()
}
