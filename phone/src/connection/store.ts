// What the screens show. Only the connection writes here.

import { useSyncExternalStore } from "react";
import type { BlockView } from "../protocol/generated/BlockView";
import type { Change } from "../protocol/generated/Change";
import type { Command } from "../protocol/generated/Command";
import type { Lane } from "../protocol/generated/Lane";
import type { ReceivedView } from "../protocol/generated/ReceivedView";
import type { RefuseReason } from "../protocol/generated/RefuseReason";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { Side } from "../protocol/generated/Side";

export type LinkStatus =
  | "connecting"
  | "live"
  | "pcOffline"
  | "lost"
  | "updateNeeded"
  /** Another page on this phone took the connection. */
  | "replaced"
  /** The relay takes no new connections for now. */
  | "relayFull"
  /** This phone was removed on the PC. */
  | "unpaired";

/** What the player tapped, with the moment they tapped it in. */
export type PendingCommand = Command & {
  phase: "sending" | "confirmed" | "notConfirmed" | "refused";
  reason?: RefuseReason;
  /** The invite it answers. League can drop it before the tap is settled. */
  invite?: ReceivedView;
  /** Another moment that still shows it. On the way to their lobby, there can be none. */
  shownIn?: string;
  /** The favorite it opens. */
  favorite?: object;
  /** What the teammate had when the player took a swap back. */
  theirs?: { place: number; lane: Lane | null; champion: number | null };
  /** They had accepted it by then. */
  swapped?: true;
};

export interface VarselStore {
  status: LinkStatus;
  /**
   * Null unless `status` is `live`, with one exception: a match that was found and champion select
   * stay while the connection is `lost` or the PC is `pcOffline`, so the countdown can go on.
   */
  state: RemoteState | null;
  /** When every time in `state` was right, by `performance.now()`. */
  receivedAt: number;
  /** The last tap. It is dropped once it's settled and the next moment starts. */
  pending: PendingCommand | null;
  /** The player answered an alert, and its match was gone already. */
  missed: boolean;
  /** The side to update while `status` is `updateNeeded`. */
  update: Side | null;
  /** When the connection tries again, by `performance.now()`. Only right while it isn't there. */
  retryAt: number;
}

const EMPTY: VarselStore = {
  status: "connecting",
  state: null,
  receivedAt: 0,
  pending: null,
  missed: false,
  update: null,
  retryAt: 0,
};

/** Whether a tap has anything to do with what's on screen in this moment. */
export const belongs = (tap: PendingCommand, moment: string | undefined) =>
  tap.moment === moment || tap.shownIn === moment;

let varsel = EMPTY;
const listeners = new Set<() => void>();

export const getVarsel = () => varsel;

export function setVarsel(change: Partial<VarselStore>) {
  varsel = { ...varsel, ...change };
  for (const listener of listeners) listener();
}

export const resetVarsel = () => setVarsel(EMPTY);

/** Calls `listener` after every change, until the function it returns is called. */
export function onVarsel(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** `pick` has to return a part of the store. A new object each time would never settle. */
export function useVarsel<T>(pick: (varsel: VarselStore) => T): T {
  return useSyncExternalStore(onVarsel, () => pick(varsel));
}

/** Milliseconds left of `ms`. The phone's clock can be wrong, so it isn't used. */
export function remaining(ms: number, receivedAt: number): number {
  return Math.max(0, ms - (performance.now() - receivedAt));
}

export function applyChange(change: Change) {
  if (!varsel.state) return;
  const now = performance.now();
  const state = withChange(later(varsel.state, now - varsel.receivedAt), change);
  setVarsel({ state, receivedAt: now });
}

/** A change brings only its own time. `receivedAt` is for all of them, so the others move on. */
function later(state: RemoteState, by: number): RemoteState {
  const less = (ms: number) => Math.max(0, ms - by);
  const { lobby, queue, readyCheck, champSelect, game } = state;
  const block = (one: BlockView): BlockView =>
    one.type === "penalty" ? { ...one, remainingMs: less(one.remainingMs) } : one;
  return {
    ...state,
    lobby: lobby && { ...lobby, blocks: lobby.blocks.map(block) },
    queue: queue && { ...queue, elapsedMs: queue.elapsedMs + by },
    readyCheck: readyCheck && { ...readyCheck, remainingMs: less(readyCheck.remainingMs) },
    champSelect: champSelect && {
      ...champSelect,
      remainingMs: champSelect.remainingMs === null ? null : less(champSelect.remainingMs),
    },
    game:
      !game || game.over || game.elapsedMs === null
        ? game
        : { ...game, elapsedMs: game.elapsedMs + by },
  };
}

export function withChange(state: RemoteState, change: Change): RemoteState {
  switch (change.type) {
    case "phase":
      return { ...state, ...change.value };
    case "league":
      return { ...state, league: change.value };
    case "lobby":
      return { ...state, lobby: change.value };
    case "queue":
      return { ...state, queue: change.value };
    case "readyCheck":
      return { ...state, readyCheck: change.value };
    case "actions":
      return { ...state, actions: change.value };
    case "friends":
      return { ...state, friends: change.value };
    case "received":
      return { ...state, received: change.value };
    case "removed":
      return { ...state, removed: change.value };
    case "dodged":
      return { ...state, dodged: change.value };
    case "picking":
      return { ...state, ...change.value };
    case "champSelect":
      return { ...state, champSelect: change.value };
    case "champions":
      return { ...state, champions: change.value };
    case "spells":
      return { ...state, spells: change.value };
    case "skins":
      return { ...state, skins: change.value };
    case "runes":
      return { ...state, runes: change.value };
    case "runeBook":
      return { ...state, runeBook: change.value };
    case "game":
      return { ...state, game: change.value };
    case "watchOnly":
      return { ...state, watchOnly: change.value };
    default:
      // From a newer Varsel on the PC.
      return state;
  }
}
