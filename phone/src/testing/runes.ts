import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RuneBook } from "../protocol/generated/RuneBook";
import type { RunePageView } from "../protocol/generated/RunePageView";
import type { Runes } from "../protocol/generated/Runes";
import type { RunesView } from "../protocol/generated/RunesView";

const STATS = [
  [5008, 5005, 5007],
  [5008, 5010, 5001],
  [5011, 5013, 5001],
];
const NAMES: Record<number, string> = {
  8005: "Press the Attack",
  8008: "Lethal Tempo",
  8112: "Electrocute",
  8214: "Summon Aery",
};
const tree = (id: number, name: string, seconds: number[], rows: number[][]) => ({
  id,
  name,
  text: `What ${name} is for`,
  icon: `Styles/${id}.png`,
  seconds,
  rows: [...rows, ...STATS],
});
const trees = [
  tree(8000, "Precision", [8100, 8200], [[8005, 8008], [8009, 9101], [9104, 9105], [8014, 8017]]),
  tree(8100, "Domination", [8000, 8200], [[8112, 8128], [8126, 8139], [8137, 8140], [8105, 8106]]),
  tree(8200, "Sorcery", [8000, 8100], [[8214, 8229], [8224, 8226], [8210, 8233], [8232, 8236]]),
];

/** Three trees with two runes in each row. A rune without a name here is called by its number. */
export const BOOK: RuneBook = {
  trees,
  runes: [...new Set(trees.flatMap(({ rows }) => rows.flat()))].map((id) => ({
    id,
    name: NAMES[id] ?? `Rune ${id}`,
    text: `About ${NAMES[id] ?? id}.`,
    icon: `Styles/${id}/${id}.png`,
  })),
};

export const CRIT: Runes = {
  tree: 8000,
  second: 8200,
  picks: [8005, 8009, 9104, 8017, 8233, 8236, 5005, 5008, 5011],
};
export const POKE: Runes = {
  tree: 8200,
  second: 8000,
  picks: [8214, 8226, 8210, 8236, 8009, 9105, 5008, 5008, 5001],
};
export const BURST: Runes = {
  tree: 8100,
  second: 8000,
  picks: [8112, 8126, 8140, 8106, 8009, 9105, 5008, 5010, 5013],
};

export const page = (
  id: number,
  name: string,
  runes: Runes,
  more: Partial<RunePageView> = {},
): RunePageView => ({
  id,
  name,
  runes,
  valid: true,
  canEdit: true,
  canDelete: true,
  recommended: false,
  ...more,
});

export const NO_RUNES: RunesView = {
  current: null,
  pages: [],
  hasRoom: false,
  recommended: [],
  recommendedLane: null,
  usual: null,
};

/** The player has two pages and goes in with the first one. */
export const withRunes = (state: RemoteState, more: Partial<RunesView> = {}): RemoteState => ({
  ...state,
  actions: {
    ...state.actions,
    runesPick: "ready",
    runesUse: "ready",
    runesSave: "ready",
    runesDelete: "ready",
  },
  runeBook: BOOK,
  runes: {
    current: 1,
    pages: [page(1, "Fleet crit", CRIT), page(2, "Poke", POKE)],
    hasRoom: true,
    recommended: [BURST],
    recommendedLane: "BOTTOM",
    usual: null,
    ...more,
  },
});
