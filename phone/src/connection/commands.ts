// What happens to a tap, from the button until League's answer.

import type { Command } from "../protocol/generated/Command";
import type { Lanes } from "../protocol/generated/Lanes";
import type { LanesView } from "../protocol/generated/LanesView";
import type { Outcome } from "../protocol/generated/Outcome";
import type { PhoneMsg } from "../protocol/generated/PhoneMsg";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { SeatView } from "../protocol/generated/SeatView";
import type { Swap } from "../protocol/generated/Swap";
import { samePick } from "../picks";
import { sameRunes } from "../runes";
import { type PendingCommand, belongs, getVarsel, setVarsel } from "./store";

const CONFIRM_TIME = 2000;
/** League can take this long to open a lobby or to find a player. The PC waits just as long. */
const OPEN_TIME = 10_000;
const SLOW = new Set<Ask["action"]>(["lobbyMode", "inviteAccept", "lobbyInviteName"]);
/** No match waits longer for an answer. */
const MATCH_TIME = 15_000;
/** The PC sends an alert together with the match, so after this long the match is gone. */
const EARLY_TIME = 3000;

type Say = (message: PhoneMsg) => void;

/** An action with everything it needs. */
export type Ask = AskOf<Command>;
type AskOf<T> = T extends unknown ? Omit<T, "id" | "moment"> : never;

/** Null while there's no session with the PC. */
let say: Say | null = null;
/** The last moment on screen. */
let shown = "";
/** The invites that were on screen last. */
let invites = new Set<string>();
/** The champion that was selected on screen last. */
let chosen: number | null = null;
/** Every champion the player tapped in this turn. */
const tapped = new Set<number>();
let timer: ReturnType<typeof setTimeout> | undefined;
/**
 * The lanes of a favorite, until its lobby is open or that date. `performance.now()` may stand
 * still while the phone sleeps.
 */
let next: { queue: number; lanes: Lanes; until: number } | null = null;
type Answer = "readyAccept" | "readyDecline";
/** What the player tapped on an alert, until its match is on screen. Null for the alert itself. */
let early: { action: Answer | null; moment: string; until: number } | null = null;
let missing: ReturnType<typeof setTimeout> | undefined;
/** The player has heard that the match is gone. */
let said = false;

const inSelect = (action: Ask["action"]) => /^(champSelect|swap|runes)/.test(action);

/** Uses the moment on screen, so a late tap can't act on the next match. */
export function sendCommand(ask: Ask, favorite?: object): boolean {
  const { status, state, pending } = getVarsel();
  if (!say || status !== "live" || !state) return false;
  // A tap from an earlier moment doesn't count. Accept can't wait for a slow Cancel queue.
  const { moment } = state;
  // In champion select, a tap takes the place of one that's still on its way, because the seconds
  // for a lock-in run out. Only a ban and a lock-in keep their place.
  const last = pending?.action === "champSelectBan" || pending?.action === "champSelectLock";
  const replaces = pending && !last && inSelect(pending.action) && inSelect(ask.action);
  if (pending?.phase === "sending" && belongs(pending, moment) && !replaces) return false;
  next = null;
  const id = crypto.randomUUID();
  clearTimeout(timer);
  const time = SLOW.has(ask.action) ? OPEN_TIME : CONFIRM_TIME;
  timer = setTimeout(() => settle("notConfirmed"), time);
  const command: Command = { ...ask, id, moment };
  if (ask.action === "champSelectSelect") tapped.add(ask.value);
  const answers = ask.action === "inviteAccept" || ask.action === "inviteDecline";
  const invite = answers && state.received.find((one) => one.id === ask.value);
  const theirs = ask.action === "swapCancel" && partner(state, ask.value);
  setVarsel({
    missed: false,
    pending: {
      ...command,
      phase: "sending",
      ...(invite && { invite }),
      ...(favorite && { favorite }),
      ...(theirs && { theirs }),
    },
  });
  say({ type: "command", ...command });
  return true;
}

/** Opens a lobby in this mode, and then picks the lanes unless League remembered the same ones. */
export function openFavorite(favorite: { queue: number; lanes: Lanes | null }) {
  const { queue, lanes } = favorite;
  if (!sendCommand({ action: "lobbyMode", value: queue }, favorite)) return;
  if (lanes) next = { queue, lanes, until: Date.now() + OPEN_TIME };
}

/** A favorite's lobby is open, or opening, and its lanes aren't sent yet. */
export const lanesWait = () => next !== null;

function sendNext({ phase, lobby, actions }: RemoteState) {
  if (!next || !say) return;
  const { queue, lanes, until } = next;
  const opening = phase === "noLobby" || (phase === "lobby" && !lobby);
  if (Date.now() >= until || (!opening && (phase !== "lobby" || lobby?.queue !== queue))) {
    next = null;
    return;
  }
  // League can say for a moment that the new lobby has no lanes.
  if (opening || !lobby?.lanes || actions.lobbyLanes !== "ready") return;
  if (sameLanes(lobby.lanes, lanes)) next = null;
  else sendCommand({ action: "lobbyLanes", value: lanes });
}

/** Answers this match as soon as it's on screen, and no other one. It says so if it's gone. */
export function answerMatch(moment: string, action: Answer | null) {
  forgetEarly();
  early = { action, moment, until: performance.now() + MATCH_TIME };
  const { status, state } = getVarsel();
  if (status === "live" && state) sendEarly(state);
}

function sendEarly({ moment, readyCheck, actions }: RemoteState) {
  if (!early || !say) return;
  const { action, until } = early;
  const late = performance.now() >= until;
  if (early.moment !== moment) {
    const miss = () => {
      said = true;
      setVarsel({ missed: true });
    };
    if (!late) return void (missing ??= setTimeout(miss, EARLY_TIME));
    if (!said) miss();
    return forgetEarly();
  }
  if (!action || late || (readyCheck && readyCheck.answer !== "none")) return forgetEarly();
  // The rest of the match comes right behind its phase.
  if (!readyCheck || actions[action] !== "ready") return;
  forgetEarly();
  sendCommand({ action });
}

function forgetEarly() {
  early = null;
  said = false;
  clearTimeout(missing);
  missing = undefined;
}

/** With Fill first, the second lane means nothing. */
export const sameLanes = (one: LanesView, other: LanesView) =>
  one.first === other.first && (one.first === "FILL" || one.second === other.second);

/**
 * The PC can hear this phone again. A tap that is still waiting is sent once more, with the same
 * ID, and the PC runs each ID only once.
 */
export function lineUp(line: Say) {
  say = line;
  const { state, pending: before } = getVarsel();
  if (state) sendEarly(state);
  const { pending } = getVarsel();
  if (pending !== before) return;
  if (pending?.phase !== "sending") return state ? sendNext(state) : undefined;
  if (!belongs(pending, state?.moment)) {
    // The new screen shows how it ended.
    clearTimeout(timer);
    setVarsel({ pending: null });
    return state ? sendNext(state) : undefined;
  }
  const { phase, reason, invite, shownIn, favorite, ...command } = pending;
  say({ type: "command", ...command });
}

/** For what isn't a command. False when there's no session with the PC. */
export function tellPc(message: PhoneMsg): boolean {
  say?.(message);
  return say !== null;
}

export function lineDown() {
  say = null;
  clearTimeout(missing);
  missing = undefined;
}

export function answered(id: string, outcome: Outcome) {
  if (getVarsel().pending?.id !== id) return;
  // This can also come after the time is up. It is still what happened.
  if (outcome.type === "refused") settle("refused", outcome.reason);
  else settle(outcome.type);
}

/** Drops the last tap's result once its moment is over, or once League did it after all. */
export function stateShown(state: RemoteState) {
  const { pending } = getVarsel();
  const { moment, phase, received, champSelect } = state;
  const accepts = pending?.action === "inviteAccept";
  if (accepts && pending.phase === "sending" && moment !== shown && phase === "noLobby") {
    setVarsel({ pending: { ...pending, shownIn: moment } });
  }
  // A new place in the pick order also starts a new moment, and the result has to show there too.
  const late = pending !== null && !pending.swapped && wasSwapped(pending, state);
  if (late) setVarsel({ pending: { ...pending, shownIn: moment, swapped: true } });
  // Once a new invite is on screen, the player doesn't have to be told to ask for one.
  const invited = accepts && received.some(({ id }) => !invites.has(id));
  if (moment !== shown) tapped.clear();
  // The player selected something else on the PC since. It isn't an earlier tap that League only
  // shows now.
  const selected = champSelect?.chosen ?? null;
  const elsewhere = selected !== chosen && !(selected !== null && tapped.has(selected));
  if (elsewhere && pending?.action === "champSelectSelect") {
    clearTimeout(timer);
    setVarsel({ pending: null });
  }
  const over =
    !late && (moment !== shown || invited || (pending !== null && happened(pending, state)));
  if (over && pending && pending.phase !== "sending") setVarsel({ pending: null });
  if (moment !== shown && getVarsel().missed) setVarsel({ missed: false });
  shown = moment;
  invites = new Set(received.map(({ id }) => id));
  chosen = selected;
  sendEarly(state);
  sendNext(state);
}

const swapState = (mine: SeatView[], { kind, id }: Swap) =>
  mine.flatMap(({ swaps }) => swaps).find((one) => one.kind === kind && one.id === id)?.state;

/** What the teammate of this swap has now. */
function partner({ champSelect }: RemoteState, { kind, id }: Swap) {
  const mine = champSelect?.mine ?? [];
  const has = ({ swaps }: SeatView) => swaps.some((one) => one.kind === kind && one.id === id);
  const place = mine.findIndex(has);
  const seat = mine[place];
  return seat && { place, lane: seat.lane, champion: seat.champion };
}

/** Whether the player has what the teammate had, although they were taking the swap back. */
function wasSwapped(tap: PendingCommand, { champSelect }: RemoteState): boolean {
  if (tap.action !== "swapCancel" || !tap.theirs || !champSelect) return false;
  if (tap.phase === "confirmed") return false;
  const { place, lane, champion } = tap.theirs;
  const now = champSelect.mine.findIndex(({ isMe }) => isMe);
  const me = champSelect.mine[now];
  switch (tap.value.kind) {
    case "pickOrder":
      return now === place;
    case "lane":
      return lane !== null && me?.lane === lane;
    case "champion":
      return champion !== null && me?.champion === champion;
  }
}

/** Whether the screen shows what this tap was for. */
function happened(tap: PendingCommand, state: RemoteState): boolean {
  // It didn't, and the player should know.
  if (tap.swapped) return false;
  const { lobby, received, champSelect, runes } = state;
  if (champSelect) {
    const page = runes.pages.find(({ id }) => id === runes.current);
    const me = champSelect.mine.find(({ isMe }) => isMe);
    switch (tap.action) {
      case "champSelectSelect":
        return champSelect.chosen === tap.value;
      case "champSelectBan":
        return me?.ban === tap.value;
      case "champSelectLock":
        return me?.locked === true && me.champion === tap.value;
      case "champSelectTake":
        return me?.champion === tap.value;
      case "champSelectSpells":
        return me?.spells?.first === tap.value.first && me.spells.second === tap.value.second;
      case "champSelectSkin":
        return champSelect.skin === tap.value;
      case "swapAsk":
        return swapState(champSelect.mine, tap.value) === "asked";
      case "swapDecline":
        return swapState(champSelect.mine, tap.value) !== "offered";
      case "swapCancel":
        return swapState(champSelect.mine, tap.value) !== "asked";
      case "runesPick":
        return runes.current === tap.value;
      case "runesUse":
        return page !== undefined && sameRunes(page.runes, tap.value);
      case "runesSave": {
        // A new page can have the runes of the one before, so only the PC knows whether it's there.
        const saved = page?.id === tap.value.page && page;
        const { name, runes } = tap.value;
        return saved ? sameRunes(saved.runes, runes) && (!name || saved.name === name) : false;
      }
      case "runesDelete":
        return !runes.pages.some(({ id }) => id === tap.value);
    }
  }
  if (tap.action === "inviteDecline") return !received.some(({ id }) => id === tap.value);
  if (!lobby) return false;
  const member = (id: string) => lobby.members.find(({ player }) => player === id);
  switch (tap.action) {
    case "lobbyMode":
      return lobby.queue === tap.value;
    case "lobbyLanes":
      return lobby.lanes !== null && sameLanes(lobby.lanes, tap.value);
    case "lobbyOpen":
      return lobby.open === tap.value;
    case "lobbyInvite":
      return (
        member(tap.value) !== undefined ||
        lobby.invites.some(({ player, declined }) => player === tap.value && !declined)
      );
    case "lobbyPicks":
      return tap.value.every((pick, place) => {
        const now = lobby.picks?.[place];
        return !pick || (now !== undefined && samePick(pick, now));
      });
    case "lobbyKick":
      return member(tap.value) === undefined;
    case "lobbyPromote":
      return member(tap.value)?.isLeader === true;
    case "lobbyPermit": {
      const them = member(tap.value.player);
      // Once they've left, it doesn't matter anymore.
      return !them || them.canInvite === tap.value.allowed;
    }
    default:
      // The next screen shows these.
      return false;
  }
}

export function forgetCommands() {
  clearTimeout(timer);
  lineDown();
  shown = "";
  invites = new Set();
  chosen = null;
  tapped.clear();
  next = null;
  forgetEarly();
}

function settle(phase: PendingCommand["phase"], reason?: PendingCommand["reason"]) {
  clearTimeout(timer);
  const { pending, state } = getVarsel();
  if (!pending) return;
  // The lobby can show it while the PC's answer got lost.
  if (phase === "notConfirmed" && state && happened(pending, state)) phase = "confirmed";
  // A swap that was declined can't be taken back anymore, and doesn't have to be.
  const gone = phase === "refused" && pending.action === "swapCancel";
  if (gone && state && happened(pending, state)) phase = "confirmed";
  if (pending.action === "lobbyMode" && phase !== "confirmed") next = null;
  const why = phase === "refused" && reason ? { reason } : {};
  setVarsel({ pending: { ...pending, phase, ...why } });
}
