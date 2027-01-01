import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { Lane } from "../protocol/generated/Lane";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { SeatView } from "../protocol/generated/SeatView";
import type { SkinView } from "../protocol/generated/SkinView";
import type { SpellView } from "../protocol/generated/SpellView";
import { inPhase } from "./desk";
import { BOOK, CRIT, NO_RUNES, page } from "./runes";

type Row = [id: number, name: string, alias: string, lanes: Lane[], mastery: number];

const ROWS: Row[] = [
  [266, "Aatrox", "Aatrox", ["TOP"], 0],
  [103, "Ahri", "Ahri", ["MIDDLE"], 1200],
  [222, "Jinx", "Jinx", ["BOTTOM"], 40_000],
  [145, "Kai'Sa", "Kaisa", ["BOTTOM"], 0],
  [800, "Mel", "Mel", ["MIDDLE", "UTILITY"], 0],
  [29, "Twitch", "Twitch", ["BOTTOM"], 250_000],
  [157, "Yasuo", "Yasuo", ["MIDDLE"], 0],
  [238, "Zed", "Zed", ["MIDDLE"], 0],
];

/** The player doesn't have Yasuo, and Riot turned Zed off. */
export const CHAMPIONS: ChampionView[] = ROWS.map(([id, name, alias, lanes, mastery]) => ({
  id,
  name,
  alias,
  lanes,
  mastery,
  canPick: name !== "Yasuo" && name !== "Zed",
  disabled: name === "Zed",
}));

const spell = (id: number, name: string, cooldown: number): SpellView => ({
  id,
  name,
  text: `About ${name}.`,
  cooldown,
});

export const SPELLS = [
  spell(1, "Cleanse", 240),
  spell(4, "Flash", 300),
  spell(7, "Heal", 240),
  spell(14, "Ignite", 180),
];

/** Twitch's. The player doesn't have the last one. */
export const SKINS: SkinView[] = [
  { id: 29_000, name: "Twitch", owned: true, chromas: [] },
  {
    id: 29_055,
    name: "Cheddar Chief Twitch",
    owned: true,
    chromas: [{ id: 29_056, name: "Cheddar Chief Twitch (Ruby)", colors: ["#D33528"] }],
  },
  { id: 29_002, name: "Whistler Village Twitch", owned: false, chromas: [] },
];

export const seat = (more: Partial<SeatView> = {}): SeatView => ({
  name: "",
  lane: null,
  champion: null,
  locked: false,
  ban: null,
  doing: null,
  isMe: false,
  spells: null,
  swaps: [],
  ...more,
});

/** Champion select, in a normal game unless the test says otherwise. */
export const inSelect = (
  more: Partial<ChampSelectView>,
  rest: Partial<RemoteState> = {},
): RemoteState => ({
  ...inPhase("champSelect"),
  moment: `${more.turn}-1`,
  champSelectOnPhone: true,
  actions: {
    champSelectSelect: "ready",
    champSelectBan: "ready",
    champSelectLock: "ready",
    champSelectTake: "notNow",
    champSelectSpells: "ready",
    champSelectSkin: "ready",
    runesPick: "ready",
    runesUse: "notNow",
    runesSave: "ready",
    runesDelete: "ready",
    swapAsk: "ready",
    swapAccept: "ready",
    swapDecline: "ready",
    swapCancel: "ready",
  },
  runes: { ...NO_RUNES, pages: [page(1, "Fleet crit", CRIT)], current: 1 },
  runeBook: BOOK,
  champions: CHAMPIONS,
  spells: SPELLS,
  champSelect: {
    turn: "pick",
    remainingMs: 25_000,
    totalMs: 30_000,
    chosen: null,
    mine: [seat({ isMe: true }), seat(), seat(), seat(), seat()],
    theirs: [seat(), seat(), seat(), seat(), seat()],
    hasBans: true,
    allyPicksSafe: true,
    late: "lobbyEnds",
    skin: null,
    dealt: null,
    hasRunes: true,
    ...more,
  },
  ...rest,
});

/** Kestrel asked for nothing yet, and all of the team can trade. */
export const TEAM = [
  seat({
    name: "T7SEN",
    champion: 103,
    locked: true,
    isMe: true,
    spells: { first: 4, second: 1 },
  }),
  seat({
    name: "Kestrel",
    champion: 222,
    locked: true,
    swaps: [{ kind: "champion", id: 6, state: "ready" }],
  }),
  seat({
    name: "Old Moss",
    champion: 145,
    locked: true,
    swaps: [{ kind: "champion", id: 7, state: "ready" }],
  }),
];

/** ARAM, once everyone has chosen a card, unless the test says otherwise. */
export const inAram = (
  more: Partial<ChampSelectView> = {},
  actions: RemoteState["actions"] = {},
): RemoteState => {
  const { actions: usual, ...state } = inSelect({
    turn: "finish",
    chosen: 103,
    mine: TEAM,
    theirs: [],
    hasBans: false,
    late: "unknown",
    dealt: { cards: [103, 29], bench: [29, 266] },
    ...more,
  });
  const off = { champSelectSelect: "notNow", champSelectBan: "notNow" } as const;
  const lock = { champSelectLock: "notNow", champSelectTake: "ready" } as const;
  return { ...state, moment: "aram", actions: { ...usual, ...off, ...lock, ...actions } };
};
