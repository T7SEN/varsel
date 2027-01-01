use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;
use tokio::time::sleep;
use varsel_lcu::ClientApi;
use varsel_protocol::Action;

/// The client's own description of its functions and data. It's there even when no lobby or match
/// is.
const LIST: &str = "/help?format=Full";

const PHASE: &str = "GetLolGameflowV1GameflowPhase";
const LOBBY: &str = "GetLolLobbyV2Lobby";
const READY_CHECK: &str = "GetLolMatchmakingV1ReadyCheck";
const FRIENDS: &str = "GetLolChatV1Friends";
const RECEIVED: &str = "GetLolLobbyV2ReceivedInvitations";
const SELECT: &str = "GetLolChampSelectV1Session";
const PICKS: &str = "GetLolLobbyV1LobbyMembersLocalMemberPlayerSlots";
const SKINS: &str = "GetLolChampSelectV1SkinCarouselSkins";
const PAGES: &str = "GetLolPerksV1Pages";
const CURRENT_PAGE: &str = "GetLolPerksV1Currentpage";
const SLOTS: &str = "GetLolPerksV1Inventory";
const RECOMMENDED: &str =
    "GetLolPerksV1RecommendedPagesChampionByChampionIdPositionByPositionMapByMapId";

const AGAIN: Duration = Duration::from_secs(5);
const LONGEST: Duration = Duration::from_secs(10 * 60);

/// What a value has to be. `Word` also has to know these words.
#[derive(Clone, Copy)]
enum Is {
    Flag,
    Number,
    Word(&'static [&'static str]),
}

const LANE: Is = Is::Word(&["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY", "FILL"]);

/// Any text.
const TEXT: Is = Is::Word(&[]);

/// On the way to a value: whatever is in the list.
const EACH: &str = "[]";

/// A function that reads data, the way to a value in it, and what that value has to be.
type Need = (&'static str, &'static [&'static str], Is);

/// What an action can't work without: the functions it calls and the values Varsel reads to know
/// when it's possible and whether it worked.
fn needs(action: Action) -> (Vec<&'static str>, Vec<Need>) {
    let phases = |names| (PHASE, &[][..], Is::Word(names));
    let answer = |words| {
        vec![
            phases(&["ReadyCheck"]),
            (READY_CHECK, &["state"], Is::Word(&["InProgress"])),
            (READY_CHECK, &["playerResponse"], Is::Word(words)),
            (READY_CHECK, &["timer"], Is::Number),
        ]
    };
    // What the actions on the group have in common.
    let group = |more: &[Need]| {
        let mut needs = vec![
            phases(&["Lobby"]),
            (LOBBY, &["gameConfig", "isCustom"][..], Is::Flag),
        ];
        needs.extend(more);
        needs
    };
    let leader: Need = (LOBBY, &["localMember", "isLeader"], Is::Flag);
    let may_permit: Need = (LOBBY, &["localMember", "allowedToggleInvite"], Is::Flag);
    let player: Need = (LOBBY, &["members", EACH, "summonerId"], Is::Number);
    let received = |more: &[Need]| {
        let mut needs = vec![
            phases(&["None", "Lobby"]),
            (RECEIVED, &[EACH, "invitationId"][..], TEXT),
            (RECEIVED, &[EACH, "fromSummonerId"], Is::Number),
            (RECEIVED, &[EACH, "state"], Is::Word(&["Pending"])),
        ];
        needs.extend(more);
        needs
    };
    // What everything in champion select has in common.
    let select = |more: &[Need]| {
        let mut needs = vec![
            phases(&["ChampSelect"]),
            (SELECT, &["localPlayerCellId"][..], Is::Number),
            (SELECT, &["myTeam", EACH, "cellId"], Is::Number),
        ];
        needs.extend(more);
        needs
    };
    // Every change ends with the right page picked, and with the right runes on it.
    let runes = |call: &'static str, more: &[Need]| {
        let mut needs = vec![
            (PAGES, &[EACH, "id"][..], Is::Number),
            (PAGES, &[EACH, "isValid"], Is::Flag),
            (PAGES, &[EACH, "primaryStyleId"], Is::Number),
            (PAGES, &[EACH, "subStyleId"], Is::Number),
            (PAGES, &[EACH, "selectedPerkIds", EACH], Is::Number),
            (CURRENT_PAGE, &["id"], Is::Number),
        ];
        needs.extend(more);
        (vec![call, "PutLolPerksV1Currentpage"], select(&needs))
    };
    let swaps = |calls, word: &'static [&'static str]| {
        let lists: [[&'static [&'static str]; 3]; 3] = [
            [
                &["pickOrderSwaps", EACH, "id"],
                &["pickOrderSwaps", EACH, "cellId"],
                &["pickOrderSwaps", EACH, "state"],
            ],
            [
                &["positionSwaps", EACH, "id"],
                &["positionSwaps", EACH, "cellId"],
                &["positionSwaps", EACH, "state"],
            ],
            [
                &["trades", EACH, "id"],
                &["trades", EACH, "cellId"],
                &["trades", EACH, "state"],
            ],
        ];
        let lists = lists.into_iter().flat_map(|[id, cell, state]| {
            [
                (SELECT, id, Is::Number),
                (SELECT, cell, Is::Number),
                (SELECT, state, Is::Word(word)),
            ]
        });
        (calls, select(&lists.collect::<Vec<_>>()))
    };
    let (call, values) = match action {
        Action::QueueStart => (
            "PostLolLobbyV2LobbyMatchmakingSearch",
            vec![
                phases(&["Lobby", "Matchmaking"]),
                (LOBBY, &["localMember", "allowedStartActivity"], Is::Flag),
                (LOBBY, &["canStartActivity"], Is::Flag),
                (LOBBY, &["gameConfig", "isCustom"], Is::Flag),
            ],
        ),
        Action::QueueCancel => (
            "DeleteLolLobbyV2LobbyMatchmakingSearch",
            vec![phases(&["Lobby", "Matchmaking"])],
        ),
        Action::ReadyAccept => (
            "PostLolMatchmakingV1ReadyCheckAccept",
            answer(&["None", "Accepted"]),
        ),
        Action::ReadyDecline => (
            "PostLolMatchmakingV1ReadyCheckDecline",
            answer(&["None", "Declined"]),
        ),
        Action::LobbyReturn => (
            "PostLolLobbyV2PlayAgain",
            vec![phases(&["EndOfGame", "Lobby"])],
        ),
        Action::LobbyMode => (
            "PostLolLobbyV2Lobby",
            vec![
                phases(&["None", "Lobby"]),
                (LOBBY, &["localMember", "allowedChangeActivity"], Is::Flag),
                (LOBBY, &["gameConfig", "isCustom"], Is::Flag),
                (LOBBY, &["gameConfig", "queueId"], Is::Number),
            ],
        ),
        Action::LobbyLanes => (
            "PutLolLobbyV2LobbyMembersLocalMemberPositionPreferences",
            vec![
                phases(&["Lobby"]),
                (LOBBY, &["gameConfig", "isCustom"], Is::Flag),
                (LOBBY, &["gameConfig", "showPositionSelector"], Is::Flag),
                (LOBBY, &["localMember", "firstPositionPreference"], LANE),
                (LOBBY, &["localMember", "secondPositionPreference"], LANE),
            ],
        ),
        Action::LobbyLeave => ("DeleteLolLobbyV2Lobby", vec![phases(&["None", "Lobby"])]),
        Action::LobbyOpen => (
            "PutLolLobbyV2LobbyPartyType",
            group(&[
                leader,
                may_permit,
                (LOBBY, &["partyType"], Is::Word(&["open", "closed"])),
            ]),
        ),
        Action::LobbyInvite => (
            "PostLolLobbyV2LobbyInvitations",
            group(&[
                player,
                (LOBBY, &["localMember", "allowedInviteOthers"], Is::Flag),
                (LOBBY, &["invitations", EACH, "toSummonerId"], Is::Number),
                (
                    LOBBY,
                    &["invitations", EACH, "state"],
                    Is::Word(&["Pending", "Declined"]),
                ),
                (FRIENDS, &[EACH, "summonerId"], Is::Number),
                (
                    FRIENDS,
                    &[EACH, "availability"],
                    Is::Word(&["chat", "away"]),
                ),
            ]),
        ),
        Action::LobbyInviteName => {
            let calls = vec![
                "PostLolLobbyV2LobbyInvitations",
                "GetLolSummonerV2SummonersPuuidByPuuid",
            ];
            let needs = group(&[
                (LOBBY, &["localMember", "allowedInviteOthers"], Is::Flag),
                (LOBBY, &["invitations", EACH, "toSummonerId"], Is::Number),
                (
                    LOBBY,
                    &["invitations", EACH, "state"],
                    Is::Word(&["Pending"]),
                ),
                ("GetLolSummonerV1AliasLookup", &["puuid"], TEXT),
                (
                    "GetLolSummonerV2SummonersPuuidByPuuid",
                    &["summonerId"],
                    Is::Number,
                ),
            ]);
            return (calls, needs);
        }
        Action::LobbyPicks => {
            let calls = vec![
                "PutLolLobbyV1LobbyMembersLocalMemberPlayerSlots",
                "GetLolPerksV1QuickPlaySelectionsChampionByChampionIdPositionByPosition",
                "GetLolChampionsV1InventoriesBySummonerIdByQueueIdChampionsMinimalPerQueue",
            ];
            let config: &[&str] = &["gameConfig", "showQuickPlaySlotSelection"];
            let mut needs = vec![(LOBBY, config, Is::Flag)];
            let parts: [[&'static [&'static str]; 2]; 4] = [
                [
                    &[EACH, "championId"],
                    &["localMember", "playerSlots", EACH, "championId"],
                ],
                [
                    &[EACH, "skinId"],
                    &["localMember", "playerSlots", EACH, "skinId"],
                ],
                [
                    &[EACH, "spell1"],
                    &["localMember", "playerSlots", EACH, "spell1"],
                ],
                [
                    &[EACH, "spell2"],
                    &["localMember", "playerSlots", EACH, "spell2"],
                ],
            ];
            for [own, shown] in parts {
                needs.extend([(PICKS, own, Is::Number), (LOBBY, shown, Is::Number)]);
            }
            needs.extend([
                (PICKS, &[EACH, "positionPreference"][..], TEXT),
                (PICKS, &[EACH, "perks"], TEXT),
                (
                    LOBBY,
                    &["localMember", "playerSlots", EACH, "positionPreference"],
                    TEXT,
                ),
                (LOBBY, &["localMember", "playerSlots", EACH, "perks"], TEXT),
            ]);
            return (calls, group(&needs));
        }
        Action::LobbyKick => (
            "PostLolLobbyV2LobbyMembersBySummonerIdKick",
            group(&[
                leader,
                player,
                (LOBBY, &["localMember", "allowedKickOthers"], Is::Flag),
            ]),
        ),
        Action::LobbyPromote => (
            "PostLolLobbyV2LobbyMembersBySummonerIdPromote",
            group(&[
                leader,
                player,
                (LOBBY, &["members", EACH, "isLeader"], Is::Flag),
            ]),
        ),
        Action::InviteAccept => (
            "PostLolLobbyV2ReceivedInvitationsByInvitationIdAccept",
            received(&[player, (RECEIVED, &[EACH, "canAcceptInvitation"], Is::Flag)]),
        ),
        Action::InviteDecline => (
            "PostLolLobbyV2ReceivedInvitationsByInvitationIdDecline",
            received(&[]),
        ),
        Action::ChampSelectSelect | Action::ChampSelectBan | Action::ChampSelectLock => (
            "PatchLolChampSelectV1SessionActionsById",
            select(&[
                (SELECT, &["myTeam", EACH, "championPickIntent"], Is::Number),
                (SELECT, &["theirTeam", EACH, "cellId"], Is::Number),
                (SELECT, &["timer", "phase"], TEXT),
                (SELECT, &["timer", "adjustedTimeLeftInPhase"], Is::Number),
                (SELECT, &["benchEnabled"], Is::Flag),
            ]),
        ),
        Action::ChampSelectTake => (
            "PostLolChampSelectV1SessionBenchSwapByChampionId",
            select(&[
                (SELECT, &["myTeam", EACH, "championId"], Is::Number),
                (SELECT, &["benchEnabled"], Is::Flag),
                (SELECT, &["benchChampions", EACH, "championId"], Is::Number),
                (SELECT, &["timer", "phase"], TEXT),
            ]),
        ),
        Action::ChampSelectSpells => (
            "PatchLolChampSelectV1SessionMySelection",
            select(&[
                (SELECT, &["myTeam", EACH, "spell1Id"], Is::Number),
                (SELECT, &["myTeam", EACH, "spell2Id"], Is::Number),
            ]),
        ),
        Action::ChampSelectSkin => (
            "PatchLolChampSelectV1SessionMySelection",
            select(&[
                (SELECT, &["myTeam", EACH, "championId"], Is::Number),
                (SELECT, &["myTeam", EACH, "selectedSkinId"], Is::Number),
                (SELECT, &["allowSkinSelection"], Is::Flag),
                (SKINS, &[EACH, "id"], Is::Number),
                (SKINS, &[EACH, "championId"], Is::Number),
                (SKINS, &[EACH, "unlocked"], Is::Flag),
            ]),
        ),
        Action::SwapAsk => {
            let calls = vec![
                "PostLolChampSelectV1SessionPickOrderSwapsByIdRequest",
                "PostLolChampSelectV1SessionPositionSwapsByIdRequest",
                "PostLolChampSelectV1SessionChampionSwapsByIdRequest",
            ];
            return swaps(calls, &["AVAILABLE", "SENT"]);
        }
        Action::SwapAccept => {
            let calls = vec![
                "PostLolChampSelectV1SessionPickOrderSwapsByIdAccept",
                "PostLolChampSelectV1SessionPositionSwapsByIdAccept",
                "PostLolChampSelectV1SessionChampionSwapsByIdAccept",
            ];
            return swaps(calls, &["RECEIVED"]);
        }
        Action::SwapDecline => {
            let calls = vec![
                "PostLolChampSelectV1SessionPickOrderSwapsByIdDecline",
                "PostLolChampSelectV1SessionPositionSwapsByIdDecline",
                "PostLolChampSelectV1SessionChampionSwapsByIdDecline",
            ];
            return swaps(calls, &["RECEIVED"]);
        }
        Action::SwapCancel => {
            let calls = vec![
                "PostLolChampSelectV1SessionPickOrderSwapsByIdCancel",
                "PostLolChampSelectV1SessionPositionSwapsByIdCancel",
                "PostLolChampSelectV1SessionChampionSwapsByIdCancel",
            ];
            return swaps(calls, &["SENT"]);
        }
        Action::RunesPick => return runes("PutLolPerksV1Currentpage", &[]),
        Action::RunesUse => {
            let needs = [
                (PAGES, &[EACH, "isTemporary"][..], Is::Flag),
                (RECOMMENDED, &[EACH, "position"], TEXT),
                (RECOMMENDED, &[EACH, "perks", EACH, "id"], Is::Number),
                (RECOMMENDED, &[EACH, "primaryPerkStyleId"], Is::Number),
                (RECOMMENDED, &[EACH, "secondaryPerkStyleId"], Is::Number),
            ];
            return runes("PostLolPerksV1Pages", &needs);
        }
        Action::RunesSave => {
            let needs = [
                (PAGES, &[EACH, "isEditable"][..], Is::Flag),
                (SLOTS, &["canAddCustomPage"], Is::Flag),
            ];
            let (mut calls, values) = runes("PutLolPerksV1PagesById", &needs);
            calls.push("PostLolPerksV1Pages");
            return (calls, values);
        }
        Action::RunesDelete => {
            let needs = [(PAGES, &[EACH, "isDeletable"][..], Is::Flag)];
            return runes("DeleteLolPerksV1PagesById", &needs);
        }
        Action::LobbyPermit => {
            let calls = vec![
                "PostLolLobbyV2LobbyMembersBySummonerIdGrantInvite",
                "PostLolLobbyV2LobbyMembersBySummonerIdRevokeInvite",
            ];
            let allowed = (
                LOBBY,
                &["members", EACH, "allowedInviteOthers"][..],
                Is::Flag,
            );
            return (calls, group(&[leader, may_permit, player, allowed]));
        }
    };
    (vec![call], values)
}

/// The actions that can't work with the client on this PC. It only reads. `None` means that the
/// client didn't describe itself, so nothing is known.
pub async fn startup_check(api: &dyn ClientApi) -> Option<BTreeSet<Action>> {
    let list = api.get(LIST).await.ok()??;
    let list = List::read(&list)?;
    let failed = Action::ALL.into_iter().filter(|action| {
        let (calls, values) = needs(*action);
        let fits = |(function, way, is): &Need| list.fits(function, way, *is);
        let there = |call: &&str| list.functions.contains_key(call);
        !calls.iter().all(there) || !values.iter().all(fits)
    });
    Some(failed.collect())
}

/// Checks a client that just opened, and again until everything passes. An action has to fail
/// twice in a row, because a client that's still starting may not list everything yet.
pub async fn check_until_fine(api: Arc<dyn ClientApi>, found: mpsc::Sender<BTreeSet<Action>>) {
    let mut before = BTreeSet::new();
    let mut wait = AGAIN;
    loop {
        if let Some(failed) = startup_check(&*api).await {
            let twice = failed.intersection(&before).copied().collect();
            if found.send(twice).await.is_err() || failed.is_empty() {
                return;
            }
            before = failed;
        }
        sleep(wait).await;
        wait = (wait * 2).min(LONGEST);
    }
}

#[derive(Clone, Copy)]
struct Kind<'a> {
    name: &'a str,
    /// What's in it, if it's a list.
    inside: &'a str,
}

impl<'a> Kind<'a> {
    fn read(kind: &'a Value) -> Option<Self> {
        Some(Self {
            name: kind["type"].as_str()?,
            inside: kind["elementType"].as_str().unwrap_or_default(),
        })
    }
}

struct List<'a> {
    /// The type each function returns.
    functions: HashMap<&'a str, Kind<'a>>,
    types: HashMap<&'a str, &'a Value>,
}

impl<'a> List<'a> {
    fn read(list: &'a Value) -> Option<Self> {
        let functions = list["functions"].as_array()?.iter();
        let functions = functions.filter_map(|function| {
            Some((
                function["name"].as_str()?,
                Kind::read(&function["returns"])?,
            ))
        });
        let functions: HashMap<_, _> = functions.collect();
        let types = list["types"].as_array()?.iter();
        let types = types.filter_map(|kind| Some((kind["name"].as_str()?, kind)));
        // Without this one the list isn't finished, or it's written in a way Varsel can't read.
        functions.contains_key(PHASE).then(|| Self {
            functions,
            types: types.collect(),
        })
    }

    /// Whether a value is what Varsel expects. A type the list doesn't describe passes, because
    /// only a clear difference should switch an action off.
    fn fits(&self, function: &str, way: &[&str], is: Is) -> bool {
        let Some(mut kind) = self.functions.get(function).copied() else {
            return false;
        };
        for name in way {
            if *name == EACH {
                if kind.name != "vector" {
                    return false;
                }
                kind = Kind {
                    name: kind.inside,
                    inside: "",
                };
                continue;
            }
            let Some(described) = self.types.get(kind.name) else {
                return true;
            };
            let mut fields = described["fields"].as_array().into_iter().flatten();
            let Some(field) = fields.find(|field| field["name"] == *name) else {
                return false;
            };
            kind = Kind::read(&field["type"]).unwrap_or(Kind {
                name: "",
                inside: "",
            });
        }
        let kind = kind.name;
        let described = self.types.get(kind);
        let basic = match kind {
            "bool" => return matches!(is, Is::Flag),
            "string" => return matches!(is, Is::Word(_)),
            "vector" | "map" => return false,
            _ => ["int", "uint", "float", "double"],
        };
        if basic.iter().any(|number| kind.starts_with(number)) {
            return matches!(is, Is::Number);
        }
        match (described, is) {
            (None, _) => true,
            (Some(kind), Is::Word(words)) => {
                let known: Vec<_> = kind["values"].as_array().into_iter().flatten().collect();
                words
                    .iter()
                    .all(|word| known.iter().any(|value| value["name"] == *word))
            }
            (Some(_), Is::Flag | Is::Number) => false,
        }
    }
}
