// How a rune page is put together. A place without a rune is 0.

import type { RuneBook } from "./protocol/generated/RuneBook";
import type { Runes } from "./protocol/generated/Runes";
import type { TreeView } from "./protocol/generated/TreeView";

/** Which part of a page a row belongs to. */
export type Part = "tree" | "second" | "stats";

/** Where each part begins in the nine runes. */
const [SECOND, STATS, END] = [4, 6, 9];

export const treeOf = ({ trees }: RuneBook, id: number) => trees.find((tree) => tree.id === id);

/** The three rows below the keystones. */
const lower = (tree: TreeView | undefined) => tree?.rows.slice(1, SECOND) ?? [];
const rowOf = (rows: number[][], id: number) => rows.findIndex((row) => row.includes(id));

/** Whether two pages do the same. League can turn the two runes of the second tree around. */
export function sameRunes(one: Runes, other: Runes): boolean {
  const sorted = ({ tree, second, picks }: Runes) =>
    [
      ...[tree, second, ...picks.slice(0, SECOND)],
      ...picks.slice(SECOND, STATS).sort((a, b) => a - b),
      ...picks.slice(STATS),
    ].join();
  return sorted(one) === sorted(other);
}

export const complete = (book: RuneBook, runes: Runes) =>
  runes.picks.length === END && !runes.picks.includes(0) && sameRunes(runes, fitted(book, runes));

/** Puts a rune into a row. A third one in the second tree replaces the older one there. */
export function putRune(book: RuneBook, runes: Runes, part: Part, row: number, id: number): Runes {
  const picks = [...runes.picks];
  if (part !== "second") {
    picks[part === "tree" ? row : STATS + row] = id;
    return { ...runes, picks };
  }
  const rows = lower(treeOf(book, runes.second));
  const rest = picks
    .slice(SECOND, STATS)
    .filter((other) => rowOf(rows, other) !== rowOf(rows, id));
  picks.splice(SECOND, 2, ...[0, ...rest, id].slice(-2));
  return { ...runes, picks };
}

/** Another first tree. If it's the second one, the two trade places, with what still fits. */
export function changeTree(book: RuneBook, runes: Runes, id: number): Runes {
  if (id === runes.tree) return runes;
  const next = treeOf(book, id);
  const pair = runes.picks.slice(SECOND, STATS);
  const stats = runes.picks.slice(STATS);
  if (id === runes.second) {
    const main = lower(next).map((row) => pair.find((rune) => row.includes(rune)) ?? 0);
    const [first = 0, second = 0] = runes.picks.slice(1, SECOND).filter((rune) => rune !== 0);
    return { tree: id, second: runes.tree, picks: [0, ...main, first, second, ...stats] };
  }
  const empty = [0, 0, 0, 0];
  if (!next || next.seconds.includes(runes.second)) {
    return { ...runes, tree: id, picks: [...empty, ...pair, ...stats] };
  }
  return { tree: id, second: next.seconds[0] ?? 0, picks: [...empty, 0, 0, ...stats] };
}

export function changeSecond(runes: Runes, id: number): Runes {
  if (id === runes.second) return runes;
  const picks = [...runes.picks];
  picks.splice(SECOND, 2, 0, 0);
  return { ...runes, second: id, picks };
}

/** What is still right on a page. Runes come and go with the patches. */
export function fitted(book: RuneBook, { tree, second, picks }: Runes): Runes {
  const main = treeOf(book, tree) ?? book.trees[0];
  if (!main) return { tree, second, picks };
  const seconds = main.seconds;
  const other = seconds.includes(second) ? second : (seconds[0] ?? 0);
  const inRow = (row: number[] | undefined, id: number | undefined) =>
    id !== undefined && row?.includes(id) ? id : 0;
  const rows = lower(treeOf(book, other));
  const pair = picks
    .slice(SECOND, STATS)
    .filter((id, place, all) => {
      const row = rowOf(rows, id);
      return row >= 0 && all.findIndex((one) => rowOf(rows, one) === row) === place;
    });
  return {
    tree: main.id,
    second: other,
    picks: [
      ...main.rows.slice(0, SECOND).map((row, place) => inRow(row, picks[place])),
      ...[0, 0, ...pair].slice(-2),
      ...main.rows.slice(SECOND).map((row, place) => inRow(row, picks[STATS + place])),
    ],
  };
}
