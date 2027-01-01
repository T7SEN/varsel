// The two picks a player makes before they queue for Swiftplay. A change here does the same as one
// in League's own window.

import type { Lane } from "./protocol/generated/Lane";
import type { LobbyPick } from "./protocol/generated/LobbyPick";
import type { Spells } from "./protocol/generated/Spells";
import { sameRunes } from "./runes";

const [FLASH, SMITE, HEAL, GHOST] = [4, 11, 7, 6];
/** Next to Flash. */
const USUAL: Record<Lane, number> = {
  TOP: 12,
  JUNGLE: SMITE,
  MIDDLE: 14,
  BOTTOM: HEAL,
  UTILITY: 3,
  FILL: HEAL,
};

export type Place = 0 | 1;
/** A pick that League can start with. Its spells, runes and skin can still be missing. */
export type WholePick = LobbyPick & { champion: number; lane: Lane };

export const isWhole = (pick: LobbyPick | undefined): pick is WholePick =>
  pick !== undefined && pick.champion !== null && pick.lane !== null;

/**
 * The player's spells in this lane. The jungle needs Smite and no other lane has a use for it.
 * `other` is what the player has on their other pick.
 */
export function spellsFor(lane: Lane, spells: Spells | null, other: Spells | null): Spells {
  if (!spells) {
    const usual = USUAL[lane];
    return other?.second === FLASH
      ? { first: usual, second: FLASH }
      : { first: FLASH, second: usual };
  }
  const { first, second } = spells;
  const has = (spell: number) => first === spell || second === spell;
  if (lane === "JUNGLE") {
    if (has(SMITE)) return spells;
    return second === FLASH ? { first: SMITE, second } : { first, second: SMITE };
  }
  if (!has(SMITE)) return spells;
  const instead = [USUAL[lane], HEAL, FLASH, GHOST].find((spell) => !has(spell)) ?? FLASH;
  return first === SMITE ? { first: instead, second } : { first, second: instead };
}

/** What to send so this pick has that champion and lane. Null for a pick that stays as it is. */
export function changePick(
  picks: LobbyPick[],
  place: Place,
  { champion, lane }: { champion: number; lane: Lane },
): (LobbyPick | null)[] {
  const before = picks[place];
  const other = picks[1 - place];
  const same = before?.champion === champion;
  const mine: LobbyPick = {
    champion,
    lane,
    spells: spellsFor(lane, before?.spells ?? null, other?.spells ?? null),
    // Without them, the PC takes the ones League would.
    runes: (same && before.runes) || null,
    skin: same ? before.skin : null,
  };
  const trades = isWhole(other) && other.lane === lane && before?.lane;
  const theirs = trades
    ? {
        ...other,
        lane: before.lane,
        spells: spellsFor(trades, other.spells, mine.spells),
      }
    : null;
  return place === 0 ? [mine, theirs] : [theirs, mine];
}

/** Whether League has what was asked for. The PC chooses what was left open. */
export const samePick = (asked: LobbyPick, now: LobbyPick) =>
  asked.champion === now.champion &&
  asked.lane === now.lane &&
  asked.spells?.first === now.spells?.first &&
  asked.spells?.second === now.spells?.second &&
  (asked.skin === null || asked.skin === now.skin) &&
  (asked.runes === null || (now.runes !== null && sameRunes(asked.runes, now.runes)));
