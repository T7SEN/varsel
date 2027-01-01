import { expect, test } from "vitest";
import { changeSecond, changeTree, complete, fitted, putRune, sameRunes } from "./runes";
import { BOOK, CRIT, POKE } from "./testing/runes";

test("the second pair can come in either order", () => {
  const turned = { ...CRIT, picks: [8005, 8009, 9104, 8017, 8236, 8233, 5005, 5008, 5011] };
  expect(sameRunes(CRIT, turned)).toBe(true);
  const other = { ...CRIT, picks: [8005, 9104, 8009, 8017, 8233, 8236, 5005, 5008, 5011] };
  expect(sameRunes(CRIT, other)).toBe(false);
  expect(sameRunes(CRIT, POKE)).toBe(false);
});

test("a rune goes into its own row", () => {
  expect(putRune(BOOK, CRIT, "tree", 0, 8008).picks[0]).toBe(8008);
  expect(putRune(BOOK, CRIT, "tree", 3, 8014).picks[3]).toBe(8014);
  expect(putRune(BOOK, CRIT, "stats", 1, 5001).picks.slice(6)).toEqual([5005, 5001, 5011]);
});

test("a third rune in the second tree replaces the older one", () => {
  const pair = (runes: typeof CRIT) => runes.picks.slice(4, 6);
  // 8233 was first.
  const third = putRune(BOOK, CRIT, "second", 1, 8224);
  expect(pair(third)).toEqual([8236, 8224]);
  // One from the same row takes its place, and then it's the newer one.
  const same = putRune(BOOK, third, "second", 3, 8232);
  expect(pair(same)).toEqual([8224, 8232]);
  expect(pair(putRune(BOOK, same, "second", 3, 8232))).toEqual([8224, 8232]);
});

test("picking the other tree trades the two", () => {
  const traded = changeTree(BOOK, CRIT, 8200);
  expect(traded).toMatchObject({ tree: 8200, second: 8000 });
  // What still fits stays, and the keystone is missing.
  expect(traded.picks).toEqual([0, 0, 8233, 8236, 8009, 9104, 5005, 5008, 5011]);
  expect(complete(BOOK, traded)).toBe(false);
});

test("another tree starts empty and keeps the rest", () => {
  const first = changeTree(BOOK, CRIT, 8100);
  expect(first).toMatchObject({ tree: 8100, second: 8200 });
  expect(first.picks).toEqual([0, 0, 0, 0, 8233, 8236, 5005, 5008, 5011]);
  const second = changeSecond(CRIT, 8100);
  expect(second.picks).toEqual([8005, 8009, 9104, 8017, 0, 0, 5005, 5008, 5011]);
  expect(changeSecond(CRIT, 8200)).toBe(CRIT);
  expect(changeTree(BOOK, CRIT, 8000)).toBe(CRIT);
});

test("only a full page can be saved", () => {
  expect(complete(BOOK, CRIT)).toBe(true);
  expect(complete(BOOK, POKE)).toBe(true);
  expect(complete(BOOK, changeSecond(CRIT, 8100))).toBe(false);
});

test("runes that are gone leave their places empty", () => {
  const old = { ...CRIT, picks: [8005, 1, 9104, 8014, 8233, 8210, 5005, 5008] };
  // Two of one row can't be together.
  expect(fitted(BOOK, old).picks).toEqual([8005, 0, 9104, 8014, 0, 8233, 5005, 5008, 0]);
  const unknown = fitted(BOOK, { tree: 1, second: 2, picks: [] });
  expect(unknown).toEqual({ tree: 8000, second: 8100, picks: Array(9).fill(0) });
  expect(fitted(BOOK, CRIT)).toEqual(CRIT);
});
