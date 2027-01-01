// Champion select for the browser tests, with the longest names there are.

import type { ChampSelectView } from "../src/protocol/generated/ChampSelectView";
import type { Lane } from "../src/protocol/generated/Lane";
import type { SeatView } from "../src/protocol/generated/SeatView";
import type { SkinView } from "../src/protocol/generated/SkinView";
import type { SpellView } from "../src/protocol/generated/SpellView";
import type { SwapState } from "../src/protocol/generated/SwapState";
import type { SwapView } from "../src/protocol/generated/SwapView";

const NAMES: [id: number, name: string, alias: string][] = [
  [266, "Aatrox", "Aatrox"],
  [103, "Ahri", "Ahri"],
  [84, "Akali", "Akali"],
  [166, "Akshan", "Akshan"],
  [12, "Alistar", "Alistar"],
  [799, "Ambessa", "Ambessa"],
  [32, "Amumu", "Amumu"],
  [34, "Anivia", "Anivia"],
  [1, "Annie", "Annie"],
  [523, "Aphelios", "Aphelios"],
  [22, "Ashe", "Ashe"],
  [136, "Aurelion Sol", "AurelionSol"],
  [893, "Aurora", "Aurora"],
  [268, "Azir", "Azir"],
  [432, "Bard", "Bard"],
  [200, "Bel'Veth", "Belveth"],
  [53, "Blitzcrank", "Blitzcrank"],
  [51, "Caitlyn", "Caitlyn"],
  [69, "Cassiopeia", "Cassiopeia"],
  [9, "Fiddlesticks", "FiddleSticks"],
  [74, "Heimerdinger", "Heimerdinger"],
  [222, "Jinx", "Jinx"],
  [145, "Kai'Sa", "Kaisa"],
  [121, "Kha'Zix", "Khazix"],
  [99, "Lux", "Lux"],
  [800, "Mel", "Mel"],
  [82, "Mordekaiser", "Mordekaiser"],
  [25, "Morgana", "Morgana"],
  [76, "Nidalee", "Nidalee"],
  [20, "Nunu & Willump", "Nunu"],
  [888, "Renata Glasc", "Renata"],
  [16, "Soraka", "Soraka"],
  [223, "Tahm Kench", "TahmKench"],
  [91, "Talon", "Talon"],
  [4, "Twisted Fate", "TwistedFate"],
  [29, "Twitch", "Twitch"],
  [77, "Udyr", "Udyr"],
  [234, "Viego", "Viego"],
  [112, "Viktor", "Viktor"],
  [8, "Vladimir", "Vladimir"],
  [238, "Zed", "Zed"],
];

const LANES: Lane[] = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];

export const champions = NAMES.map(([id, name, alias], place) => ({
  id,
  name,
  alias,
  lanes: LANES.slice(place % 5, (place % 5) + 1),
  mastery: id * 100,
  canPick: true,
  disabled: name === "Zed",
}));

const idOf = (name: string) => NAMES.find((one) => one[1] === name)?.[0] ?? null;
const SPELLS: [id: number, name: string, text: string, cooldown: number][] = [
  [1, "Cleanse", "Removes all disables and summoner spell debuffs affecting your champion.", 240],
  [3, "Exhaust", "Slows target enemy champion and reduces their damage dealt.", 240],
  [4, "Flash", "Teleports you a short distance toward your cursor.", 300],
  [6, "Ghost", "Gain Move Speed and ignore unit collision for the duration.", 240],
  [7, "Heal", "Restores Health and grants Move Speed to you and target allied champion.", 240],
  [11, "Smite", "Deals true damage to a monster or minion.", 15],
  [
    12,
    "Teleport",
    "After a brief channel, become untargetable and travel to an allied unit. Upgrades into " +
      "Unleashed Teleport, which significantly increases travel speed. ",
    300,
  ],
  [14, "Ignite", "Deals true damage over time to target enemy champion.", 180],
  [21, "Barrier", "Gain a brief Shield.", 180],
];
export const spells: SpellView[] = SPELLS.map(([id, name, text, cooldown]) => ({
  id,
  name,
  text,
  cooldown,
}));

const COLORS = ["#D33528", "#DF9117", "#73BFBE", "#2756CE", "#54209B", "#E58BA5", "#27211C"];
const SKINS: [number: number, name: string, owned: boolean, chromas: number][] = [
  [0, "Twitch", true, 0],
  [1, "Kingpin Twitch", true, 0],
  [3, "Medieval Twitch", true, 0],
  [5, "Vandal Twitch", true, 0],
  [45, "High Noon Twitch", true, 7],
  [55, "Cheddar Chief Twitch", true, 5],
  [2, "Whistler Village Twitch", false, 0],
  [6, "Pickpocket Twitch", false, 0],
];
export const skins: SkinView[] = SKINS.map(([number, name, owned, many]) => ({
  id: 29_000 + number,
  name,
  owned,
  chromas: COLORS.slice(0, many).map((color, place) => ({
    id: 29_100 + number + place,
    name: `${name} (${place + 1})`,
    colors: place === 1 ? [color, "#95ECFF"] : [color],
  })),
}));

const two = (first: number, second: number) => ({ spells: { first, second } });
const swaps = (id: number, state: SwapState, kinds: SwapView["kind"][]): Partial<SeatView> => ({
  swaps: kinds.map((kind) => ({ kind, id, state })),
});
const seat = (more: Partial<SeatView>): SeatView => ({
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
const lock = (name: string) => ({ champion: idOf(name), locked: true });
const ban = (name: string) => ({ ban: idOf(name) });

const both = (id: number) => swaps(id, "ready", ["pickOrder", "lane"]);
const early = LANES.map((lane, place) => seat({ lane, isMe: place === 3, ...two(4, 7) }));
const mine = [
  seat({ lane: "TOP", ...lock("Aatrox"), ...ban("Vladimir"), ...two(4, 12), ...both(4) }),
  seat({ lane: "JUNGLE", name: "WWWWWWWWWWWWWWWW", doing: "picking", ...ban("Zed"), ...two(4, 11), ...both(5) }),
  seat({ lane: "MIDDLE", ...lock("Aurelion Sol"), ...ban("Caitlyn"), ...two(4, 14) }),
  seat({ lane: "BOTTOM", champion: idOf("Twitch"), isMe: true, ...ban("Mel"), ...two(4, 7) }),
  seat({ lane: "UTILITY", champion: idOf("Bard"), ...ban("Akali"), ...two(4, 3), ...both(8) }),
];
const theirs = [
  seat({ ...lock("Heimerdinger"), ...ban("Ahri") }),
  seat({ ...lock("Twisted Fate"), ...ban("Azir") }),
  seat({ ...ban("Ashe") }),
  seat({}),
  seat({}),
];

const base: ChampSelectView = {
  turn: "pick",
  remainingMs: 21_000,
  totalMs: 30_000,
  chosen: idOf("Twitch"),
  mine,
  theirs,
  hasBans: true,
  allyPicksSafe: true,
  late: "lobbyEnds",
  skin: null,
  dealt: null,
  hasRunes: true,
};
const planning = { mine: early, theirs: LANES.map(() => seat({})) };

const offered = (kind: SwapView["kind"], mine: SeatView[]) =>
  mine.map((one, place) => (place === 4 ? { ...one, ...swaps(9, "offered", [kind]) } : one));
const end: ChampSelectView = {
  ...base,
  turn: "finish",
  remainingMs: 65_000,
  skin: 29_000,
  mine: mine.map((one) => ({ ...one, doing: null, locked: true })),
};

// ARAM

const MATES = ["WWWWWWWWWWWWWWWW", "Old Moss", "Juniper", "Sable"];
const LEFT = ["Heimerdinger", "Anivia", "Talon", "Viktor", "Aurora", "Akali", "Kha'Zix"];
const ids = (names: string[]) => names.map((name) => idOf(name) ?? 0);
const aramTeam = (own: string, theirs: string[], state?: SwapState): SeatView[] => [
  seat({ name: "T7SEN", isMe: true, ...two(4, 6), ...(own ? lock(own) : {}) }),
  ...MATES.map((name, place) =>
    seat({
      name,
      ...(theirs[place] ? lock(theirs[place]) : {}),
      ...(state ? swaps(place + 20, state, ["champion"]) : {}),
    }),
  ),
];
const TEAM = aramTeam("Azir", ["Lux", "Soraka", "Tahm Kench", "Nidalee"], "ready");
const oneSwap = (place: number, state: SwapState, rest: SwapState | null) =>
  TEAM.map((one, at) => {
    const now = at === place ? state : rest;
    if (at === 0) return one;
    return { ...one, swaps: [], ...(now ? swaps(at + 19, now, ["champion"]) : {}) };
  });
const aram: ChampSelectView = {
  ...base,
  turn: "finish",
  remainingMs: 38_000,
  totalMs: 45_000,
  chosen: idOf("Azir"),
  mine: TEAM,
  theirs: [],
  hasBans: false,
  late: "unknown",
  skin: 268_000,
  dealt: { cards: ids(["Azir", "Kha'Zix"]), bench: ids(LEFT) },
};
const cards: ChampSelectView = {
  ...aram,
  turn: "pick",
  remainingMs: 12_000,
  totalMs: 15_000,
  chosen: null,
  mine: aramTeam("", ["Lux", "", "Soraka", ""]),
  dealt: { cards: ids(["Azir", "Kha'Zix"]), bench: ids(["Heimerdinger", "Anivia"]) },
};

/** Every screen of champion select in ARAM. */
const arams: Record<string, ChampSelectView> = {
  "aram, cards": cards,
  "aram, three cards": {
    ...cards,
    mine: aramTeam("", ["", "Renata Glasc", "", ""]),
    dealt: { cards: ids(["Viego", "Heimerdinger", "Nunu & Willump"]), bench: ids(["Mel"]) },
  },
  "aram, no cards": { ...cards, dealt: { cards: [], bench: [] } },
  "aram, wait": {
    ...aram,
    turn: "wait",
    remainingMs: 5000,
    totalMs: 15_000,
    mine: aramTeam("Azir", ["Lux", "Soraka", "", ""]),
    dealt: { cards: [], bench: ids(LEFT.slice(0, 3)) },
  },
  aram,
  "aram, without runes": {
    ...aram,
    hasRunes: false,
    mine: aramTeam("Viego", ["Twisted Fate", "Ashe", "Aurelion Sol", "Mordekaiser"], "ready"),
    dealt: { cards: [], bench: ids([...LEFT, "Udyr", "Morgana", "Cassiopeia"]) },
  },
  "aram, trade asked": { ...aram, mine: oneSwap(1, "asked", null) },
  "aram, trade offered": { ...aram, mine: oneSwap(4, "offered", null) },
  "aram, said no": { ...aram, mine: oneSwap(1, "declined", "ready") },
};

/** Every screen of champion select. */
export const selects: Record<string, ChampSelectView> = {
  plan: { ...base, ...planning, turn: "plan" },
  "plan, nothing chosen": { ...base, ...planning, turn: "plan", chosen: null },
  ban: { ...base, ...planning, turn: "ban", chosen: idOf("Mel") },
  pick: base,
  "pick, nothing chosen": { ...base, chosen: null },
  "pick, a long name": { ...base, chosen: idOf("Nunu & Willump") },
  "pick, last seconds": { ...base, remainingMs: 4000 },
  wait: { ...base, turn: "wait" },
  "wait, alone": { ...base, turn: "wait", mine: mine.slice(3, 4), theirs: [], hasBans: false },
  "pick, swap offered": { ...base, mine: offered("pickOrder", mine) },
  "wait, swap asked": {
    ...base,
    turn: "wait",
    mine: mine.map((one, place) => (place === 1 ? { ...one, ...swaps(5, "asked", ["lane"]) } : one)),
  },
  "wait, swap offered": { ...base, turn: "wait", mine: offered("lane", mine) },
  finish: end,
  "finish, chromas": { ...end, skin: 29_045 },
  "finish, another skin": { ...end, skin: 29_001 },
  "finish, swap offered": { ...end, mine: offered("champion", end.mine) },
  ...arams,
};
