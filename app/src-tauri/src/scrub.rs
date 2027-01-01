//! What the log may keep of League's state and of a tap: everything but who somebody is.
//!
//! Each struct is taken apart without `..`, so a new field doesn't compile until someone has
//! decided whether it's private.

use serde_json::{Value, json};
use varsel_protocol::{
    Ask, BlockView, ChampSelectView, Change, Dodged, InviteView, LeagueView, LobbyView, MemberView,
    ModeView, Permit, ReceivedView, RuneBook, RunePageView, RuneSave, RunesView, SeatView,
};

/// The moment is left out, because League's own number for a lobby is in it.
pub fn change(change: &Change) -> Value {
    match change {
        Change::Phase { phase, moment: _ } => json!({ "phase": phase }),
        Change::League(it) => json!({ "league": league(it) }),
        Change::Lobby(it) => json!({ "lobby": it.as_ref().map(lobby) }),
        Change::Queue(it) => json!({ "queue": it }),
        Change::ReadyCheck(it) => json!({ "readyCheck": it }),
        Change::Actions(it) => json!({ "actions": it }),
        Change::Friends(it) => {
            let status: Vec<_> = it.iter().map(|friend| friend.status).collect();
            json!({ "friends": status })
        }
        Change::Received(it) => {
            json!({ "received": it.iter().map(received).collect::<Vec<_>>() })
        }
        Change::Removed(it) => json!({ "removed": it }),
        Change::Dodged(it) => json!({ "dodged": it.as_ref().map(|dodged| match dodged {
            Dodged::Stranger => "stranger",
            Dodged::Friend { name: _ } => "friend",
        }) }),
        Change::Game(it) => json!({ "game": it }),
        Change::WatchOnly(it) => json!({ "watchOnly": it }),
        Change::Picking {
            champ_select_on_phone,
            early,
        } => json!({ "champSelectOnPhone": champ_select_on_phone, "early": early }),
        Change::ChampSelect(it) => json!({ "champSelect": it.as_ref().map(select) }),
        // Long lists that only change with a patch. What the player owns is a number.
        Change::Champions(it) => {
            let disabled = it.iter().filter(|champion| champion.disabled);
            json!({ "champions": {
                "all": it.len(),
                "canPick": it.iter().filter(|champion| champion.can_pick).count(),
                "disabled": disabled.map(|champion| champion.id).collect::<Vec<_>>(),
            } })
        }
        Change::Spells(it) => {
            json!({ "spells": it.iter().map(|spell| spell.id).collect::<Vec<_>>() })
        }
        Change::Skins(it) => json!({ "skins": {
            "all": it.len(),
            "owned": it.iter().filter(|skin| skin.owned).count(),
        } }),
        Change::Runes(it) => json!({ "runes": runes(it) }),
        Change::RuneBook(RuneBook { runes, trees }) => {
            json!({ "runeBook": { "runes": runes.len(), "trees": trees.len() } })
        }
    }
}

fn league(LeagueView { version, modes }: &LeagueView) -> Value {
    let modes = modes.iter().map(
        |ModeView {
             queue,
             name,
             section: _,
         }| json!({ "queue": queue, "name": name }),
    );
    json!({ "version": version, "modes": modes.collect::<Vec<_>>() })
}

fn lobby(lobby: &LobbyView) -> Value {
    let LobbyView {
        queue,
        mode,
        lanes,
        picks,
        members,
        invites,
        open,
        is_leader,
        blocks,
    } = lobby;
    let blocks = blocks.iter().map(|block| match block {
        BlockView::Penalty { remaining_ms } => json!({ "penaltyMs": remaining_ms }),
        BlockView::NotLeader => json!("notLeader"),
        // The sentence can name a player.
        BlockView::Other { text: _ } => json!("other"),
    });
    json!({
        "queue": queue,
        "mode": mode,
        "lanes": lanes,
        "picks": picks,
        "members": members.iter().map(member).collect::<Vec<_>>(),
        "invites": invites.iter().map(invite).collect::<Vec<_>>(),
        "open": open,
        "isLeader": is_leader,
        "blocks": blocks.collect::<Vec<_>>(),
    })
}

fn member(member: &MemberView) -> Value {
    let MemberView {
        player,
        name: _,
        icon: _,
        lanes,
        is_leader,
        is_me,
        can_invite,
    } = member;
    json!({
        "hasNumber": player.is_some(),
        "lanes": lanes,
        "isLeader": is_leader,
        "isMe": is_me,
        "canInvite": can_invite,
    })
}

fn invite(invite: &InviteView) -> Value {
    let InviteView {
        player: _,
        name: _,
        icon: _,
        declined,
    } = invite;
    json!({ "declined": declined })
}

fn received(invite: &ReceivedView) -> Value {
    let ReceivedView {
        id: _,
        player: _,
        name: _,
        icon: _,
        queue,
        mode,
        can_accept,
    } = invite;
    json!({ "queue": queue, "mode": mode, "canAccept": can_accept })
}

fn select(select: &ChampSelectView) -> Value {
    let ChampSelectView {
        turn,
        remaining_ms,
        total_ms,
        chosen,
        mine,
        theirs,
        has_bans,
        ally_picks_safe,
        late,
        skin,
        dealt,
        has_runes,
        action,
    } = select;
    json!({
        "turn": turn,
        "remainingMs": remaining_ms,
        "totalMs": total_ms,
        "chosen": chosen,
        "mine": mine.iter().map(seat).collect::<Vec<_>>(),
        "theirs": theirs.iter().map(seat).collect::<Vec<_>>(),
        "hasBans": has_bans,
        "allyPicksSafe": ally_picks_safe,
        "late": late,
        "skin": skin,
        "dealt": dealt,
        "hasRunes": has_runes,
        "action": action,
    })
}

fn seat(seat: &SeatView) -> Value {
    let SeatView {
        name,
        lane,
        champion,
        locked,
        ban,
        doing,
        is_me,
        spells,
        swaps,
        cell,
    } = seat;
    json!({
        "hidden": name.is_empty(),
        "lane": lane,
        "champion": champion,
        "locked": locked,
        "ban": ban,
        "doing": doing,
        "isMe": is_me,
        "spells": spells,
        "swaps": swaps,
        "cell": cell,
    })
}

fn runes(runes: &RunesView) -> Value {
    let RunesView {
        current,
        previous,
        pages,
        has_room,
        recommended,
        recommended_lane,
        usual,
    } = runes;
    json!({
        "current": current,
        "previous": previous,
        "pages": pages.iter().map(page).collect::<Vec<_>>(),
        "hasRoom": has_room,
        "recommended": recommended,
        "recommendedLane": recommended_lane,
        "usual": usual,
    })
}

/// The player gives a page its name, so it stays out.
fn page(page: &RunePageView) -> Value {
    let RunePageView {
        id,
        name: _,
        runes,
        valid,
        can_edit,
        can_delete,
        recommended,
    } = page;
    json!({
        "id": id,
        "runes": runes,
        "valid": valid,
        "canEdit": can_edit,
        "canDelete": can_delete,
        "recommended": recommended,
    })
}

/// What a tap was for. Null when that's only a person or an invite.
pub fn ask(ask: &Ask) -> Value {
    match ask {
        Ask::QueueStart
        | Ask::QueueCancel
        | Ask::ReadyAccept
        | Ask::ReadyDecline
        | Ask::LobbyReturn
        | Ask::LobbyLeave
        | Ask::LobbyInvite(_)
        | Ask::LobbyInviteName(_)
        | Ask::LobbyKick(_)
        | Ask::LobbyPromote(_)
        | Ask::InviteAccept(_)
        | Ask::InviteDecline(_) => Value::Null,
        Ask::LobbyMode(it)
        | Ask::ChampSelectSelect(it)
        | Ask::ChampSelectBan(it)
        | Ask::ChampSelectLock(it)
        | Ask::ChampSelectTake(it)
        | Ask::ChampSelectSkin(it)
        | Ask::RunesPick(it)
        | Ask::RunesDelete(it) => json!(it),
        Ask::LobbyLanes(it) => json!(it),
        Ask::LobbyOpen(it) => json!(it),
        Ask::LobbyPicks(it) => json!(it),
        Ask::LobbyPermit(Permit { player: _, allowed }) => json!({ "allowed": allowed }),
        Ask::ChampSelectSpells(it) => json!(it),
        Ask::SwapAsk(it) | Ask::SwapAccept(it) | Ask::SwapDecline(it) | Ask::SwapCancel(it) => {
            json!(it)
        }
        Ask::RunesUse(it) => json!(it),
        Ask::RunesSave(RuneSave { page, name, runes }) => {
            json!({ "page": page, "renamed": name.is_some(), "runes": runes })
        }
    }
}

/// What comes right before a person's or an invite's number in one of League's paths.
const BEFORE_A_PERSON: [&str; 4] = ["members", "received-invitations", "puuid", "inventories"];
/// What comes right before a number that only says which thing it is.
const BEFORE_A_THING: [&str; 9] = [
    "champion",
    "champions",
    "actions",
    "pages",
    "map",
    "pick-order-swaps",
    "position-swaps",
    "champion-swaps",
    "swap",
];

/// A path without anyone's number. What's behind the question mark goes too.
pub fn path(path: &str) -> String {
    let path = path.split_once('?').map_or(path, |(path, _)| path);
    let mut before = "";
    let parts = path.split('/').map(|part| {
        let plain = |c: char| c.is_ascii_alphabetic() || c == '-' || c == '.';
        let version = part
            .strip_prefix('v')
            .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()));
        let number = part.chars().all(|c| c.is_ascii_digit());
        let person = BEFORE_A_PERSON.contains(&before) && part != "localMember";
        let keep =
            part.chars().all(plain) || version || (number && BEFORE_A_THING.contains(&before));
        before = part;
        if keep && !person { part } else { "*" }
    });
    parts.collect::<Vec<_>>().join("/")
}
