import { type PendingCommand, belongs, useVarsel } from "../connection/store";
import { leaves } from "../motion";
import { Card } from "./Card";
import { Warning } from "./icons";

export const OFF = "Not working on this patch, use your PC.";

const NOT_CONFIRMED: Partial<Record<PendingCommand["action"], string>> = {
  lobbyMode: "League hasn't changed the mode. Check your PC.",
  lobbyLanes: "League hasn't changed your lanes. Check your PC.",
  lobbyLeave: "League hasn't left the lobby. Check your PC.",
  lobbyOpen: "League hasn't changed who can join. Check your PC.",
  lobbyInvite: "League hasn't sent your invite. Check your PC.",
  lobbyInviteName: "League hasn't sent your invite. Check your PC.",
  lobbyPicks: "League hasn't changed your pick. Check your PC.",
  lobbyKick: "League hasn't kicked them. Check your PC.",
  lobbyPromote: "League hasn't changed the leader. Check your PC.",
  lobbyPermit: "League hasn't changed who can invite. Check your PC.",
  inviteAccept: "League hasn't opened their lobby. Check your PC.",
  inviteDecline: "League hasn't declined the invite. Check your PC.",
  champSelectSelect: "League hasn't selected this champion. Check your PC.",
  champSelectTake: "League hasn't given you this champion. Check your PC.",
  champSelectSpells: "League hasn't changed your spells. Check your PC.",
  champSelectSkin: "League hasn't changed your skin. Check your PC.",
  runesPick: "League hasn't changed your rune page. Check your PC.",
  runesUse: "League hasn't used these runes. Check your PC.",
  runesSave: "League hasn't saved this page. Check your PC.",
  runesDelete: "League hasn't deleted this page. Check your PC.",
  swapAsk: "League hasn't asked for the swap. Check your PC.",
  swapAccept: "League hasn't made the swap. Check your PC.",
  swapDecline: "League hasn't declined the swap. Check your PC.",
  swapCancel: "League hasn't canceled the swap. Check your PC.",
};

/** The last tap. One from an earlier moment has nothing to do with this screen. */
export function useTap(): PendingCommand | null {
  const moment = useVarsel(({ state }) => state?.moment);
  const pending = useVarsel((varsel) => varsel.pending);
  return pending && belongs(pending, moment) ? pending : null;
}

/** What the player has to know about a tap. */
export function problem(tap: PendingCommand): string | undefined {
  const { action, phase, reason } = tap;
  if (tap.swapped) return "Too late, the swap already happened.";
  if (phase === "notConfirmed") {
    return NOT_CONFIRMED[action] ?? "League hasn't confirmed this yet. Check your PC.";
  }
  switch (reason) {
    case "actionOff":
      return OFF;
    case "notAllowedNow":
    case "clientError":
      return "League didn't allow this. Check your PC.";
    case "noSuchPlayer":
      if (tap.action !== "lobbyInviteName") return undefined;
      return `Nobody is called ${tap.value.name}#${tap.value.tag}`;
    case "leagueClosed":
      return "League isn't open on your PC.";
    case "inviteGone":
      // If they were declining it, it doesn't matter.
      return action === "inviteAccept" ? "That invite is gone" : undefined;
    default:
      // The next screen says the rest.
      return undefined;
  }
}

export function Problem({ tap }: { tap: PendingCommand | null }) {
  const why = tap && problem(tap);
  if (!why) return null;
  return (
    <div ref={leaves} className="problem">
      <Card role="alert" look="warning" icon={<Warning />} title={why}>
        {tap.reason === "inviteGone" && `Ask ${tap.invite?.name || "them"} for a new one.`}
        {tap.reason === "noSuchPlayer" && "Check the name and the part after the #."}
      </Card>
    </div>
  );
}
