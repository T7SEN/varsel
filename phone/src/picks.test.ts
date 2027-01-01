import { expect, test } from "vitest";
import { changePick, isWhole, samePick, spellsFor } from "./picks";
import type { LobbyPick } from "./protocol/generated/LobbyPick";
import { CRIT, POKE } from "./testing/runes";

const FLASH = 4;
const [HEAL, EXHAUST, SMITE, TELEPORT, IGNITE] = [7, 3, 11, 12, 14];
const pair = (first: number, second: number) => ({ first, second });

const twitch: LobbyPick = {
  champion: 29,
  lane: "BOTTOM",
  spells: pair(HEAL, FLASH),
  runes: CRIT,
  skin: 29_055,
};
const ahri: LobbyPick = {
  champion: 103,
  lane: "MIDDLE",
  spells: pair(FLASH, IGNITE),
  runes: POKE,
  skin: 103_000,
};
const empty: LobbyPick = { champion: null, lane: null, spells: null, runes: null, skin: null };

test("a pick without spells gets the usual ones for its lane", () => {
  expect(spellsFor("TOP", null, null)).toEqual(pair(FLASH, TELEPORT));
  expect(spellsFor("JUNGLE", null, null)).toEqual(pair(FLASH, SMITE));
  expect(spellsFor("MIDDLE", null, null)).toEqual(pair(FLASH, IGNITE));
  expect(spellsFor("BOTTOM", null, null)).toEqual(pair(FLASH, HEAL));
  expect(spellsFor("UTILITY", null, null)).toEqual(pair(FLASH, EXHAUST));
});

test("Flash goes on the key where the player has it on the other pick", () => {
  expect(spellsFor("TOP", null, twitch.spells)).toEqual(pair(TELEPORT, FLASH));
  expect(spellsFor("TOP", null, ahri.spells)).toEqual(pair(FLASH, TELEPORT));
});

test("the jungle gets Smite on the key without Flash", () => {
  expect(spellsFor("JUNGLE", pair(HEAL, FLASH), null)).toEqual(pair(SMITE, FLASH));
  expect(spellsFor("JUNGLE", pair(FLASH, HEAL), null)).toEqual(pair(FLASH, SMITE));
  expect(spellsFor("JUNGLE", pair(SMITE, HEAL), null)).toEqual(pair(SMITE, HEAL));
});

test("outside the jungle, Smite makes room for the lane's usual spell", () => {
  expect(spellsFor("TOP", pair(SMITE, FLASH), null)).toEqual(pair(TELEPORT, FLASH));
  // It's on the other key already.
  expect(spellsFor("BOTTOM", pair(HEAL, SMITE), null)).toEqual(pair(HEAL, FLASH));
});

test("the player's own spells stay in any other lane", () => {
  expect(spellsFor("MIDDLE", pair(HEAL, FLASH), null)).toEqual(pair(HEAL, FLASH));
});

test("another champion comes with League's usual runes and skin", () => {
  expect(changePick([twitch, ahri], 0, { champion: 222, lane: "BOTTOM" })).toEqual([
    { ...twitch, champion: 222, runes: null, skin: null },
    null,
  ]);
});

test("another lane keeps the champion's runes and skin", () => {
  expect(changePick([twitch, ahri], 0, { champion: 29, lane: "JUNGLE" })).toEqual([
    { ...twitch, lane: "JUNGLE", spells: pair(SMITE, FLASH) },
    null,
  ]);
});

test("the lane of the other pick makes the two trade lanes", () => {
  const jungle = { ...twitch, lane: "JUNGLE" as const, spells: pair(SMITE, FLASH) };
  expect(changePick([jungle, ahri], 0, { champion: 29, lane: "MIDDLE" })).toEqual([
    { ...jungle, lane: "MIDDLE", spells: pair(IGNITE, FLASH) },
    { ...ahri, lane: "JUNGLE", spells: pair(FLASH, SMITE) },
  ]);
});

test("a second pick is added without touching the first", () => {
  expect(changePick([twitch, empty], 1, { champion: 103, lane: "MIDDLE" })).toEqual([
    null,
    { champion: 103, lane: "MIDDLE", spells: pair(IGNITE, FLASH), runes: null, skin: null },
  ]);
});

test("an empty pick has no lane to trade", () => {
  const half = { ...empty, lane: "MIDDLE" as const };
  expect(changePick([twitch, half], 0, { champion: 29, lane: "MIDDLE" })[1]).toBeNull();
});

test("a pick needs a champion and a lane", () => {
  expect(isWhole(twitch)).toBe(true);
  expect(isWhole({ ...twitch, champion: null })).toBe(false);
  expect(isWhole({ ...twitch, lane: null })).toBe(false);
  expect(isWhole(undefined)).toBe(false);
});

test("a pick is the same when everything the phone asked for is there", () => {
  expect(samePick({ ...twitch, runes: null, skin: null }, twitch)).toBe(true);
  expect(samePick(twitch, { ...twitch, skin: 29_000 })).toBe(false);
  expect(samePick(twitch, { ...twitch, runes: POKE })).toBe(false);
  expect(samePick(twitch, { ...twitch, spells: pair(FLASH, HEAL) })).toBe(false);
  expect(samePick(twitch, { ...twitch, lane: "TOP" })).toBe(false);
  expect(samePick(twitch, empty)).toBe(false);
});
