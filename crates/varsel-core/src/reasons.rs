//! League gives a code for most reasons that stop a queue. This turns them into sentences.

use varsel_protocol::Lane;

const LOOK: &str = "League can't start this queue. Look at your PC to see why.";
/// League never queues for these.
pub const CUSTOM: &str = "You can only start a custom game on your PC.";
pub const NOT_READY: &str = "Waiting for everyone in your group to be ready.";

/// What the phone shows. A sentence from League stays as it is, and a code never gets through.
pub fn explain(reason: &str) -> &str {
    if reason.contains(' ') {
        return reason;
    }
    match reason {
        "TeamSizeRestriction" => "This mode doesn't allow a group of this size.",
        "TeamMaxSizeRestriction" => "Your group is too big for this mode.",
        "TeamMinSizeRestriction" => "Your group is too small for this mode.",
        "TeamHighMMRMaxSizeRestriction" => "Your group is too big for its rank.",
        "TeamDivisionRestriction" | "TeamSkillRestriction" => {
            "Your group's ranks are too far apart."
        }
        "QPInvalidNumberOfPlayerSlotsRestriction" | "QPInvalidChampionSelectionRestriction" => {
            "Someone in your group hasn't made both picks yet."
        }
        "QPPartyChampionCoverageRestriction" => "Everyone needs a different champion.",
        "QPScarcePositionsNotAvailableRestriction" | "SPScarcePositionsNotAvailableRestriction" => {
            "League lost its connection for this mode. Leave this lobby and open another one."
        }
        "QPInvalidPositionSelectionRestriction" | "QPPartyPositionCoverageRestriction" => {
            "The roles your group picked don't work for this queue."
        }
        "PlayerMinLevelRestriction" => "A player's level is too low for this mode.",
        "PlayerMaxLevelRestriction" => "A player's level is too high for this mode.",
        "PlayerAvailableChampionRestriction" => {
            "A player doesn't have enough champions for this mode."
        }
        "PlayerInGameRestriction" => "A player is still in a game.",
        "PlayerDodgeRestriction"
        | "PlayerLeaverBustedRestriction"
        | "PlayerLeaverQueueLockoutRestriction"
        | "PlayerReadyCheckFailRestriction" => "A player has a penalty and can't queue yet.",
        "QueueDisabled" => "This mode is closed right now.",
        _ => LOOK,
    }
}

/// Why League doesn't want the two picks someone made. `mine` says whether that's the player on
/// this PC, and `wanted` has the lanes that are in demand. The rest is up to `explain`.
pub fn explain_pick(reason: &str, mine: bool, wanted: &[Lane]) -> Option<String> {
    let lanes = or(wanted);
    Some(match reason {
        "QPPlayerScarcePositionCoverageRestriction" => match (mine, lanes) {
            (true, Some(lanes)) => format!("One of your lanes has to be {lanes} right now."),
            (true, None) => {
                "One of your lanes has to be one that's in demand right now.".to_owned()
            }
            (false, Some(lanes)) => {
                format!("Everyone needs {lanes} as one of their lanes right now.")
            }
            (false, None) => {
                "Everyone needs a lane that's in demand right now as one of theirs.".to_owned()
            }
        },
        "QPPlayerPositionCoverageRestriction" if mine => {
            "Your two picks need different lanes.".to_owned()
        }
        "QPPlayerPositionCoverageRestriction" => {
            "Someone in your group has the same lane twice.".to_owned()
        }
        "QPPartyPositionCoverageRestriction" => {
            "Everyone's first pick needs a different lane.".to_owned()
        }
        "QPPlayerChampionCoverageRestriction"
        | "QPInsufficientPlayerChampionCoveragePopularChampion"
        | "QPInsufficientPlayerChampionCoveragePopularChampionRestriction" => if mine {
            "Your two picks need different champions."
        } else {
            "Someone in your group has the same champion twice."
        }
        .to_owned(),
        _ => return None,
    })
}

/// Such as `Jungle or Support`.
fn or(lanes: &[Lane]) -> Option<String> {
    let name = |lane: &Lane| match lane {
        Lane::Top => "Top",
        Lane::Jungle => "Jungle",
        Lane::Middle => "Mid",
        Lane::Bottom => "Bot",
        Lane::Utility => "Support",
        Lane::Fill => "Fill",
    };
    let names: Vec<_> = lanes.iter().map(name).collect();
    let (last, rest) = names.split_last()?;
    Some(match rest {
        [] => (*last).to_owned(),
        rest => format!("{} or {last}", rest.join(", ")),
    })
}
