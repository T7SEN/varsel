import { type Page, expect, test } from "@playwright/test";
import type { VarselStore } from "../src/connection/store";
import type { LobbyView } from "../src/protocol/generated/LobbyView";
import type { MemberView } from "../src/protocol/generated/MemberView";
import type { ModeSection } from "../src/protocol/generated/ModeSection";
import type { Phase } from "../src/protocol/generated/Phase";
import type { RemoteState } from "../src/protocol/generated/RemoteState";
import { champions, selects, skins, spells } from "./champions";
import { swiftplay } from "./picks";
import { withRunes } from "./runes";

const lobby: LobbyView = {
  queue: 420,
  mode: "Ranked Solo/Duo",
  lanes: { first: "MIDDLE", second: "TOP" },
  picks: null,
  members: [
    {
      player: "1",
      name: "T7SEN",
      icon: null,
      lanes: ["MIDDLE", "TOP"],
      isLeader: true,
      isMe: true,
      canInvite: true,
    },
  ],
  invites: [],
  open: false,
  isLeader: true,
  blocks: [],
};
const list: [number, string, ModeSection][] = [
  [480, "Swiftplay", "summonersRift"],
  [400, "Normal", "summonersRift"],
  [420, "Ranked Solo/Duo", "summonersRift"],
  [440, "Ranked Flex", "summonersRift"],
  [450, "ARAM", "aram"],
  [2400, "ARAM: Mayhem", "aram"],
  [4310, "Classic", "other"],
  [1750, "Arena 3x6", "other"],
  [9999, "Unforgettablemode with a very long name", "other"],
];
const modes = list.map(([queue, name, section]) => ({ queue, name, section }));
const inPhase = (phase: Phase, more: Partial<RemoteState> = {}): RemoteState => ({
  phase,
  moment: `${phase}-1`,
  // Without a version, no profile pictures are loaded.
  league: { version: "", modes },
  lobby,
  queue: null,
  readyCheck: null,
  actions: { lobbyReturn: "ready" },
  champSelectOnPhone: false,
  early: null,
  champSelect: null,
  champions: [],
  spells: [],
  skins: [],
  runes: {
    current: null,
    pages: [],
    hasRoom: false,
    recommended: [],
    recommendedLane: null,
    usual: null,
  },
  runeBook: { runes: [], trees: [] },
  friends: [],
  received: [],
  removed: false,
  dodged: null,
  game: null,
  watchOnly: false,
  ...more,
});
const match = inPhase("matchFound", {
  readyCheck: { remainingMs: 12_000, answer: "none" },
  actions: { readyAccept: "ready", readyDecline: "ready" },
});
const game = {
  champion: { id: 136, name: "Aurelion Sol", alias: "AurelionSol" },
  lane: "MIDDLE",
  mode: "Ranked Solo/Duo",
  elapsedMs: 3_724_000,
  over: false,
} as const;
const names = ["Kestrel", "Old Moss", "WWWWWWWWWWWWWWWW", "iiiiiiiiiiiiiiii"];
const group = names.map(
  (name, place): MemberView => ({
    player: `${place + 2}`,
    name,
    icon: null,
    lanes: ["BOTTOM", "UTILITY"],
    isLeader: false,
    isMe: false,
    canInvite: true,
  }),
);
const fullLobby = { ...lobby, members: [...lobby.members, ...group] };

const canChange = {
  queueStart: "ready",
  lobbyMode: "ready",
  lobbyLanes: "ready",
  lobbyLeave: "ready",
  lobbyInvite: "ready",
  lobbyOpen: "ready",
} as const;
/** For the leader of a group. */
const leads = {
  ...canChange,
  lobbyMode: "notNow",
  lobbyKick: "ready",
  lobbyPromote: "ready",
  lobbyPermit: "ready",
  lobbyInviteName: "ready",
} as const;
const isOff = "offThisPatch";
const canAnswer = { inviteAccept: "ready", inviteDecline: "ready" } as const;
const received = names.map((name, place) => ({
  id: `invite-${place}`,
  player: `${place + 20}`,
  name,
  icon: null,
  queue: list[place * 2 + 2]?.[0] ?? 0,
  mode: "A mode with a very long name",
  canAccept: place !== 1,
}));
const invited = (count: number, state = inPhase("noLobby")) => ({
  status: "live" as const,
  state: {
    ...state,
    actions: { ...state.actions, ...canAnswer, lobbyMode: "ready" as const },
    received: received.slice(0, count),
  },
});
const penalty = { type: "penalty", remainingMs: 3_725_000 } as const;
const inLobby = (change: Partial<LobbyView>, actions: RemoteState["actions"] = canChange) => ({
  status: "live" as const,
  state: inPhase("lobby", { lobby: { ...lobby, ...change }, actions }),
});

const answered = (answer: "accepted" | "declined"): Partial<VarselStore> => ({
  status: "live",
  state: { ...match, readyCheck: { remainingMs: 12_000, answer } },
});

/** A Swiftplay lobby with this many of its two picks, and a friend with a long name. */
const swift = (count: 0 | 1 | 2, long = false) => ({
  status: "live" as const,
  state: swiftplay(inLobby({ members: [...lobby.members, group[2]!] }, leads).state, count, long),
});
const swiftOff = swift(2);

/** Everything that can be at the bottom of the lobby. */
const bottoms: Record<string, Partial<VarselStore>> = {
  lobby: inLobby({}),
  "lobby, starting": {
    ...inLobby({}),
    pending: { id: "1", moment: "lobby-1", action: "queueStart", phase: "sending" },
  },
  "lobby without a lane": inLobby({ lanes: { first: "MIDDLE", second: null } }),
  "lobby with a penalty": inLobby({ blocks: [penalty] }, { queueStart: "notNow" }),
  "lobby with a short penalty": inLobby(
    { blocks: [{ type: "penalty", remainingMs: 872_000 }] },
    { queueStart: "notNow" },
  ),
  "the lobby of someone with a wide name": inLobby(
    {
      isLeader: false,
      blocks: [{ type: "notLeader" }],
      members: [{ ...group[2]!, isLeader: true }, { ...lobby.members[0]!, isLeader: false }],
    },
    { queueStart: "notNow" },
  ),
  "someone else's lobby": inLobby(
    { isLeader: false, blocks: [{ type: "notLeader" }] },
    { queueStart: "notNow" },
  ),
  "lobby with a long reason": inLobby(
    {
      blocks: [
        { type: "other", text: "The roles your group picked don't work for this queue." },
      ],
    },
    { queueStart: "notNow" },
  ),
  "Swiftplay without picks": swift(0),
  "Swiftplay with one pick": swift(1),
  "Swiftplay with long names": swift(2, true),
  "Swiftplay without changing picks": {
    ...swiftOff,
    state: { ...swiftOff.state, actions: { ...swiftOff.state.actions, lobbyPicks: isOff } },
  },
  "lobby where nothing works": inLobby(
    {},
    { queueStart: isOff, lobbyMode: isOff, lobbyLanes: isOff },
  ),
};

const SELECT_ACTIONS = [
  ...["champSelectSelect", "champSelectBan", "champSelectLock", "champSelectTake"],
  ...["champSelectSpells", "champSelectSkin"],
  ...["runesPick", "runesUse", "runesSave", "runesDelete"],
  ...["swapAsk", "swapAccept", "swapDecline", "swapCancel"],
];
const picking = Object.fromEntries(
  Object.entries(selects).map(([name, champSelect]) => [
    `select: ${name}`,
    {
      status: "live" as const,
      state: withRunes(
        inPhase("champSelect", {
          champSelect,
          champions,
          spells,
          skins: champSelect.turn === "finish" ? skins : [],
          champSelectOnPhone: true,
          actions: Object.fromEntries(SELECT_ACTIONS.map((action) => [action, "ready"])),
        }),
      ),
    },
  ]),
);
const pickNow = picking["select: pick"]!;
const lockIn = {
  id: "1",
  moment: pickNow.state.moment,
  action: "champSelectLock",
  value: pickNow.state.champSelect?.chosen ?? 0,
} as const;

const states: Record<string, Partial<VarselStore>> = {
  ...picking,
  "select: locking in": { ...pickNow, pending: { ...lockIn, phase: "sending" } },
  "select: not confirmed": { ...pickNow, pending: { ...lockIn, phase: "notConfirmed" } },
  "select: unchecked patch": { ...pickNow, state: { ...pickNow.state, early: true } },
  "select: lost": { ...pickNow, status: "lost" },
  ...bottoms,
  "lobby with Fill": inLobby({ lanes: { first: "FILL", second: null } }),
  "mode not changed": {
    ...inLobby({}),
    pending: {
      id: "1",
      moment: "lobby-1",
      action: "lobbyMode",
      value: 450,
      phase: "notConfirmed",
    },
  },
  "group with invites": inLobby(
    {
      members: [...lobby.members, ...group.slice(0, 2)],
      invites: names.slice(2).map((name, place) => ({
        player: `${place + 10}`,
        name,
        icon: null,
        declined: false,
      })),
    },
    leads,
  ),
  "full lobby": {
    status: "live",
    state: inPhase("lobby", { lobby: fullLobby, actions: { queueStart: "ready" } }),
  },
  "full lobby with a penalty": {
    status: "live",
    state: inPhase("lobby", {
      lobby: { ...fullLobby, blocks: [{ type: "penalty", remainingMs: 3_725_000 }] },
      actions: { queueStart: "notNow" },
    }),
  },
  queue: {
    status: "live",
    state: inPhase("inQueue", {
      queue: { elapsedMs: 754_000, estimateMs: 180_000 },
      actions: { queueCancel: "ready" },
    }),
  },
  "queue for hours": {
    status: "live",
    state: inPhase("inQueue", {
      queue: { elapsedMs: 38_325_000, estimateMs: 180_000 },
      actions: { queueCancel: "ready" },
    }),
  },
  match: { status: "live", state: match },
  "match in a new mode": {
    status: "live",
    state: { ...match, lobby: { ...lobby, queue: 9999, mode: "Unforgettablemode with a name" } },
  },
  "match, accepted": answered("accepted"),
  "match, declined": answered("declined"),
  "match, accepted and lost": { ...answered("accepted"), status: "lost" },
  "match, not confirmed": {
    status: "live",
    state: match,
    pending: { id: "1", moment: match.moment, action: "readyAccept", phase: "notConfirmed" },
  },
  "match, lost": { status: "lost", state: match },
  closed: { status: "live", state: inPhase("leagueClosed") },
  "no lobby": { status: "live", state: inPhase("noLobby") },
  "no lobby, modes": {
    status: "live",
    state: inPhase("noLobby", { actions: { lobbyMode: "ready" } }),
  },
  "one invite": invited(1),
  "several invites": invited(4),
  "invite in a lobby": invited(4, inPhase("lobby", { actions: canChange })),
  "invite that is gone": {
    ...invited(0),
    pending: {
      id: "1",
      moment: "noLobby-1",
      action: "inviteAccept",
      value: "gone",
      phase: "refused",
      reason: "inviteGone",
    },
  },
  "champion select": { status: "live", state: inPhase("champSelect") },
  "Swiftplay, starting": {
    status: "live",
    state: { ...inPhase("champSelect"), lobby: swift(2).state.lobby },
  },
  "kicked, modes": { ...invited(0), state: { ...invited(0).state, removed: true } },
  "kicked, no modes": { status: "live", state: { ...inPhase("noLobby"), removed: true } },
  "kicked, one invite": { ...invited(1), state: { ...invited(1).state, removed: true } },
  "in game": { status: "live", state: inPhase("inGame") },
  honor: { status: "live", state: inPhase("honor") },
  results: { status: "live", state: inPhase("afterGame") },
  "in a long game": { status: "live", state: inPhase("inGame", { game }) },
  "honor with the game": {
    status: "live",
    state: inPhase("honor", { game: { ...game, over: true }, actions: { lobbyReturn: "ready" } }),
  },
  "nothing but watching": {
    status: "live",
    state: inPhase("lobby", {
      lobby: fullLobby,
      actions: { queueStart: "notNow" },
      watchOnly: true,
    }),
  },
  "nothing but watching, no lobby": {
    status: "live",
    state: inPhase("noLobby", { watchOnly: true }),
  },
  unsupported: { status: "live", state: inPhase("unsupported") },
  connecting: { status: "connecting" },
  "PC offline": { status: "pcOffline" },
  lost: { status: "lost" },
  removed: { status: "unpaired" },
  "update the phone": { status: "updateNeeded", update: "phone" },
  "update the PC": { status: "updateNeeded", update: "pc" },
};

async function open(page: Page, varsel: Partial<VarselStore> = states.match ?? {}) {
  await page.goto("/e2e/stage.html");
  await page.waitForFunction(() => "stage" in window);
  await page.evaluate((varsel) => window.stage(varsel), varsel);
  await page.evaluate(() => document.fonts.ready);
}

const accept = (page: Page) => page.getByRole("button", { name: "Accept" });

test("Accept is at least 64 px tall and reachable without scrolling", async ({ page }) => {
  await open(page);
  const box = await accept(page).boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(64);
  await expect(accept(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Decline" })).toBeInViewport({ ratio: 1 });
});

test("text at 200% does not hide Accept", async ({ page }) => {
  await open(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await expect(accept(page)).toBeInViewport({ ratio: 1 });
});

test("the page zoomed to 200% does not hide Accept", async ({ page, viewport }) => {
  if (!viewport) throw new Error("no viewport");
  const half = (side: number) => Math.round(side / 2);
  await page.setViewportSize({ width: half(viewport.width), height: half(viewport.height) });
  await open(page);
  await expect(accept(page)).toBeInViewport({ ratio: 1 });
});

for (const size of ["100%", "200%"]) {
  test(`a phone on its side shows every answer with text at ${size}`, async ({ page, viewport }) => {
    if (!viewport) throw new Error("no viewport");
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await open(page);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const decline = page.getByRole("button", { name: "Decline" });
    for (const part of [accept(page), decline, page.getByRole("timer")]) {
      await expect(part).toBeInViewport({ ratio: 1 });
    }
    expect((await accept(page).boundingBox())?.height).toBeGreaterThanOrEqual(64);
    if (size === "100%") {
      await expect(page.getByText("You'll need your PC")).toBeInViewport({ ratio: 1 });
    }
  });
}

test("the countdown stays where it is, whatever happens to the match", async ({ page }) => {
  await open(page);
  const tops: Record<string, number> = {};
  for (const [name, varsel] of Object.entries(states)) {
    if (!name.startsWith("match") || name.includes("not confirmed")) continue;
    await page.evaluate((varsel) => window.stage(varsel), { pending: null, ...varsel });
    await settled(page);
    tops[name] = Math.round((await page.locator(".bar").boundingBox())?.y ?? 0);
  }
  expect(tops).toEqual(Object.fromEntries(Object.keys(tops).map((name) => [name, tops.match])));
});

/**
 * What doesn't fit on the screen that's open. `innerWidth` is no help, because it grows with a page
 * that is too wide.
 */
function misfits(width: number): string[] {
  const found: string[] = [];
  if (!document.querySelector("h1")?.textContent) found.push("there's no title");
  const over = document.documentElement.scrollWidth - width;
  if (over > 0) found.push(`the page is ${over}px too wide`);
  for (const element of document.querySelectorAll<HTMLElement>("#root *")) {
    if (element.closest("svg")) continue;
    const { left, right, width: wide, height } = element.getBoundingClientRect();
    const what = `${element.tagName} "${element.textContent?.slice(0, 30)}"`;
    // The row of skins is there to be swiped.
    const swiped = element.closest(".skins > *");
    if (!swiped && (left < 0 || right > width)) found.push(`${what} leaves the screen`);
    if (element.tagName === "BUTTON" && height < 44) found.push(`${what} is ${height}px tall`);
    // Three runes next to the first tree get this much on a narrow phone.
    if (element.tagName === "BUTTON" && wide < 42) found.push(`${what} is ${wide}px wide`);
  }
  const texts = document.createTreeWalker(document.querySelector("#root") ?? document, 4);
  while (texts.nextNode()) {
    let place = texts.currentNode.parentElement;
    while (place && getComputedStyle(place).display === "inline") place = place.parentElement;
    if (!place || place.closest(".sr-only") || getComputedStyle(place).overflowX !== "visible") {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(texts.currentNode);
    const spills = range.getBoundingClientRect().right - place.getBoundingClientRect().right;
    const text = texts.currentNode.textContent?.slice(0, 40);
    if (spills > 1) found.push(`"${text}" is ${Math.round(spills)}px longer than its place`);
  }
  for (const word of document.querySelectorAll(".seat b > span")) {
    const range = document.createRange();
    range.selectNodeContents(word);
    // The "..." can have a box of its own, but on the same line.
    const lines = new Set([...range.getClientRects()].map(({ bottom }) => Math.round(bottom)));
    if (lines.size > 1) found.push(`the name "${word.textContent}" is split`);
  }
  // A long word is cut in two instead of leaving the screen, which is hard to read in a title.
  const words = document.createTreeWalker(document.querySelector("h1") ?? document, 4);
  while (words.nextNode()) {
    const { data } = words.currentNode as Text;
    for (const { 0: word, index } of data.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(words.currentNode, index);
      range.setEnd(words.currentNode, index + word.length);
      if (range.getClientRects().length > 1 && word.length < 13) found.push(`${word} is split`);
    }
  }
  const camera = document.querySelector(".camera")?.getBoundingClientRect();
  const warning = document.querySelector(".camera > .card")?.getBoundingClientRect();
  if (camera && warning && warning.top < camera.top) found.push("the camera's warning is cut off");
  return found;
}

/** Brings everything to its place at once, which is what a player sees after a moment. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    // Copies on their way out are taken away by a timer.
    while (document.querySelector("[data-ghost]")) await new Promise(requestAnimationFrame);
    for (const one of document.getAnimations()) {
      // The lights that never stop don't count.
      if (one.effect?.getComputedTiming().endTime !== Infinity) one.finish();
    }
  });

async function fits(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  // Also on the way in, or the whole page could be pushed sideways.
  const size = () => {
    const { scrollWidth, scrollHeight } = document.documentElement;
    return { wide: scrollWidth - innerWidth, tall: scrollHeight };
  };
  const { wide, tall } = await page.evaluate(size);
  await settled(page);
  const found = await page.evaluate(misfits, width);
  if (wide > 0) found.push(`the page is ${wide}px too wide while it comes in`);
  const taller = tall - (await page.evaluate(size)).tall;
  if (taller > 0) found.push(`the page is ${taller}px taller while it comes in`);
  return found;
}

for (const size of ["100%", "200%"]) {
  test(`every screen fits with text at ${size}`, async ({ page }) => {
    await open(page);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const problems: Record<string, string[]> = {};
    const check = async (name: string) => {
      const found = await fits(page);
      if (found.length > 0) problems[name] = found;
    };
    for (const [name, varsel] of Object.entries(states)) {
      const all = { state: null, pending: null, update: null, ...varsel };
      await page.evaluate((varsel) => window.stage(varsel), all);
      await check(name);
    }
    await page.evaluate(() => window.stage({ status: "live" }));
    for (const name of await page.evaluate(() => window.setups)) {
      await page.evaluate((name) => window.stageSetup(name), name);
      await check(name);
    }
    expect(problems).toEqual({});
  });
}

/** What just came up ignores touches for half a second, so this comes before a tap on it. */
const look = (page: Page) => page.waitForTimeout(500);

for (const size of ["100%", "130%", "200%"]) {
  test(`the modes and the lanes fit with text at ${size}`, async ({ page }) => {
    await open(page, bottoms.lobby);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    expect(await fits(page)).toEqual([]);
    await page.getByRole("button", { name: "change mode" }).click();
    await expect(page.getByRole("heading", { name: "Choose a mode" })).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await look(page);
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Second lane" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await page.getByRole("button", { name: "Done" }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Done" })).toBeInViewport({ ratio: 1 });
  });
}

for (const size of ["100%", "200%"]) {
  test(`the sheets of Settings fit with text at ${size}`, async ({ page }) => {
    await open(page, { status: "live", state: inPhase("lobby", { lobby, early: false }) });
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const sheets = [
      ["settings", "Forget Laptop"],
      ["settings", "Use it on this patch"],
      ["about", "What's new"],
      ["about", "Licenses"],
      ["report a problem", "What's in the zip"],
    ] as const;
    for (const [setup, name] of sheets) {
      await page.evaluate((setup) => window.stageSetup(setup), setup);
      await look(page);
      await page.getByLabel(name, { exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      expect(await fits(page), name).toEqual([]);
      await look(page);
      await page.getByRole("button", { name: "Close" }).click();
    }
  });
}

test("a long list starts with the champions that fit", async ({ page }) => {
  await open(page, picking["select: wait"]);
  const many = Array.from({ length: 180 }, (_, place) => ({
    ...champions[place % champions.length],
    id: 1000 + place,
    name: `Champion ${place}`,
  }));
  const state = { ...pickNow.state, champions: many };
  const atOnce = await page.evaluate((varsel) => {
    window.stage(varsel);
    return document.querySelectorAll(".pool .champion").length;
  }, { ...pickNow, state } as Partial<VarselStore>);
  expect(atOnce).toBeGreaterThan(20);
  expect(atOnce).toBeLessThan(60);
  await expect(page.locator(".pool .champion")).toHaveCount(180);
});

test("a tap counts even if the picture under it changes", async ({ page }) => {
  // The picture fails to load while the finger is down, and a letter takes its place.
  const fail: (() => void)[] = [];
  await page.route("https://ddragon.leagueoflegends.com/**", async (route) => {
    await new Promise<void>((done) => fail.push(done));
    await route.abort();
  });
  const choosing = picking["select: pick, nothing chosen"]!;
  const league = { version: "16.24.1.1", modes };
  await open(page, { ...choosing, state: { ...choosing.state, league } });
  const champion = page.locator(".pool").getByRole("button", { name: "Alistar", exact: true });
  const picture = champion.locator("img");
  await expect(picture).toBeVisible();
  await champion.evaluate((button) => {
    button.addEventListener("click", () => button.setAttribute("data-tapped", ""));
  });
  // It slides into place first.
  await page.waitForTimeout(600);
  const box = await picture.boundingBox();
  if (!box) throw new Error("no picture");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (const done of fail) done();
  await expect(picture).toBeHidden();
  await page.mouse.up();
  await expect(champion).toHaveAttribute("data-tapped");
});

test("the search and its button fit above the keyboard", async ({ page }) => {
  await open(page, pickNow);
  await look(page);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
  for (const room of [490, 400]) {
    await page.evaluate((height) => {
      const view = window.visualViewport;
      if (!view) throw new Error("no viewport");
      Object.defineProperty(view, "height", { configurable: true, value: height });
      view.dispatchEvent(new Event("resize"));
    }, room);
    await expect(page.locator(".loadout")).toBeHidden();
    const bottom = async (name: string) => {
      const box = await page.locator(name).first().boundingBox();
      return box ? box.y + box.height : Number.NaN;
    };
    await expect.poll(() => bottom(".action-main")).toBeLessThanOrEqual(room);
    // At least one whole row of champions, with their names.
    expect(await bottom(".pool .champion")).toBeLessThanOrEqual(await bottom(".pool"));
  }
});

for (const size of ["100%", "130%", "200%"]) {
  test(`the spells and the swaps fit with text at ${size}`, async ({ page }) => {
    await open(page, picking["select: wait"]);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    await look(page);
    await button("Swap with Aatrox").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await button("Spells: Flash and Heal").click();
    await expect(page.getByRole("heading", { name: "Spells" })).toBeVisible();
    // Its text is the longest.
    await button("F key, Heal").dispatchEvent("click");
    await button("Teleport").dispatchEvent("click");
    expect(await fits(page)).toEqual([]);
  });
}

for (const size of ["100%", "130%", "200%"]) {
  test(`the runes fit with text at ${size}`, async ({ page }) => {
    await open(page, picking["select: wait"]);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const title = (name: string) => page.getByRole("heading", { name, exact: true });
    await look(page);
    await button("Rune page: Fleet crit").click();
    await expect(title("Runes")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button("Edit Fleet crit").click();
    await expect(title("Fleet crit")).toBeVisible();
    // Its name and its text are the longest.
    await button("Fleet Footwork").dispatchEvent("click");
    expect(await fits(page)).toEqual([]);
    if (size === "100%") {
      await expect(button("Save")).toBeInViewport({ ratio: 1 });
    }
    await look(page);
    await button("Domination, change tree").click();
    await expect(title("Second tree")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button(/^Inspiration/).click();
    await expect(title("Fleet crit")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button("Delete Fleet crit").click();
    const question = page.getByRole("dialog", { name: "Delete Fleet crit?" });
    await expect(question).toBeVisible();
    expect(await fits(page)).toEqual([]);
    // A no leads back to the page.
    await look(page);
    await button("Keep it").click();
    await expect(question).toHaveCount(0);
    await expect(title("Fleet crit")).toBeVisible();
  });
}

for (const size of ["100%", "130%", "200%"]) {
  test(`a pick for Swiftplay fits with text at ${size}`, async ({ page }) => {
    await open(page, swift(2, true));
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const title = (name: string) => page.getByRole("heading", { name, exact: true });
    const seen = async (name: string) => {
      await expect(title(name)).toBeVisible();
      expect(await fits(page)).toEqual([]);
      await look(page);
    };
    await look(page);
    await button(/^First pick/).click();
    await seen("First pick");
    // The other pick moves, and says so.
    await button("Mid").click();
    await expect(page.getByText("Your second pick moves to Support.")).toBeVisible();
    await seen("First pick");
    if (size === "100%") {
      const main = page.locator(".action-main");
      await expect(main).toBeInViewport({ ratio: 1 });
      const [row, pool] = await Promise.all(
        [".pool .champion", ".pool"].map((name) => page.locator(name).first().boundingBox()),
      );
      expect((row?.y ?? 0) + (row?.height ?? 0)).toBeLessThanOrEqual(
        (pool?.y ?? 0) + (pool?.height ?? 0),
      );
    }
    await button("Support").click();
    await button(/^Runes/).click();
    await seen("Runes");
    await button("Edit these runes").click();
    await seen("Edit runes");
    // The pick behind the sheet has one as well.
    await page.getByRole("dialog").getByRole("button", { name: "Back" }).click();
    await seen("Runes");
    await button("Close").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await seen("First pick");
    await button(/^Spells/).click();
    await seen("Spells");
    await button("Close").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await seen("First pick");
    await button(/^Skin/).click();
    await seen("Skin");
  });
}

test("the names of the lanes for a pick are never cut off", async ({ page }) => {
  await open(page, swift(2));
  await look(page);
  await page.getByRole("button", { name: /^First pick/ }).click();
  for (const size of ["100%", "130%", "200%"]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, size);
    await settled(page);
    const cut = await page.locator(".five > .lane").evaluateAll((lanes) =>
      lanes.filter((lane) => lane.scrollWidth > lane.clientWidth).map((lane) => lane.textContent),
    );
    expect(cut, size).toEqual([]);
  }
});

test("the search for a pick fits above the keyboard", async ({ page }) => {
  await open(page, swift(2));
  await look(page);
  await page.getByRole("button", { name: /^First pick/ }).click();
  await look(page);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("searchbox")).toBeFocused();
  for (const room of [490, 400]) {
    await page.evaluate((height) => {
      const view = window.visualViewport;
      if (!view) throw new Error("no viewport");
      Object.defineProperty(view, "height", { configurable: true, value: height });
      view.dispatchEvent(new Event("resize"));
    }, room);
    const bottom = async (name: string) => {
      const box = await page.locator(name).first().boundingBox();
      return box ? box.y + box.height : Number.NaN;
    };
    await expect.poll(() => bottom(".action-main")).toBeLessThanOrEqual(room);
    expect(await bottom(".pool .champion")).toBeLessThanOrEqual(await bottom(".pool"));
  }
});

test("the rune page stays where it is, whatever is on it", async ({ page }) => {
  await open(page, picking["select: wait"]);
  await look(page);
  await page.getByRole("button", { name: "Rune page: Fleet crit" }).click();
  await look(page);
  await page.getByRole("button", { name: "Edit Fleet crit" }).click();
  await settled(page);
  const place = () => page.locator(".runes").boundingBox();
  const before = await place();
  for (const name of ["Lethal Tempo", "Transcendence", "Scorch"]) {
    const rune = page.getByRole("button", { name, exact: true });
    if (await rune.count()) await rune.click();
    expect(await place()).toEqual(before);
  }
});

for (const size of ["100%", "200%"]) {
  test(`naming a rune page moves nothing with text at ${size}`, async ({ page }) => {
    await open(page, picking["select: wait"]);
    await page.evaluate((to) => void (document.documentElement.style.fontSize = to), size);
    await look(page);
    await page.getByRole("button", { name: "Rune page: Fleet crit" }).click();
    await look(page);
    await page.getByRole("button", { name: "Edit Fleet crit" }).click();
    await look(page);
    await settled(page);
    // From the title, because the page can scroll to it.
    const gap = async () => {
      const title = await page.locator(".page-name").boundingBox();
      const runes = await page.locator(".runes").boundingBox();
      return [title?.height, (runes?.y ?? 0) - (title?.y ?? 0)];
    };
    const before = await gap();
    await page.getByRole("button", { name: "Fleet crit", exact: true }).click();
    const field = page.getByRole("textbox", { name: "Page name" });
    await expect(field).toBeFocused();
    expect(await gap()).toEqual(before);
    await field.fill("The longest name there is");
    expect(await gap()).toEqual(before);
    await field.press("Enter");
    await expect(page.getByRole("heading", { name: "The longest name there is" })).toBeVisible();
    expect(await gap()).toEqual(before);
  });
}

test("a swap request leaves the button for the pick where it is", async ({ page }) => {
  const top = async (name: string) => {
    await page.evaluate((varsel) => window.stage(varsel), picking[name] ?? {});
    await settled(page);
    return (await page.getByRole("button", { name: "Lock in Twitch" }).boundingBox())?.y;
  };
  await open(page);
  const before = await top("select: pick");
  expect(before).toBeGreaterThan(0);
  expect(await top("select: pick, swap offered")).toBe(before);
  await expect(page.getByRole("button", { name: "Accept" })).toBeInViewport({ ratio: 1 });
});

test("the skins stay where they are, whatever is picked", async ({ page }) => {
  await open(page);
  const tops = [];
  for (const name of ["finish", "finish, chromas", "finish, another skin"]) {
    await page.evaluate((varsel) => window.stage(varsel), picking[`select: ${name}`] ?? {});
    await settled(page);
    tops.push((await page.getByRole("group", { name: "Skins" }).boundingBox())?.y);
    // The picked one is in the middle.
    const middle = (page.viewportSize()?.width ?? 0) / 2;
    await expect
      .poll(async () => {
        const now = await page.locator(".skins > [aria-pressed=true]").boundingBox();
        return Math.abs((now?.x ?? 0) + (now?.width ?? 0) / 2 - middle);
      })
      .toBeLessThan(2);
  }
  expect(new Set(tops).size).toBe(1);
});

/** Someone for every part of the list, with the widest names. */
const friends = (["online", "away", "champSelect", "otherGame"] as const).flatMap((status) =>
  names.map((name, place) => ({ player: `${status}${place}`, name, icon: null, status })),
);
const invites = names.map((name, place) => ({
  player: `${place + 10}`,
  name,
  icon: null,
  declined: place % 2 === 1,
}));

for (const size of ["100%", "130%", "200%"]) {
  test(`the group and the friends fit with text at ${size}`, async ({ page }) => {
    const members = [...lobby.members, ...group.slice(2)];
    const { status, state } = inLobby({ members, invites }, leads);
    await open(page, { status, state: { ...state, friends } });
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const sheet = page.getByRole("dialog");
    const inView = async (name: string) => {
      await button(name).scrollIntoViewIfNeeded();
      await expect(button(name)).toBeInViewport({ ratio: 1 });
      expect(await fits(page)).toEqual([]);
    };
    for (const [step, last] of [
      ["Kick from lobby", "Cancel"],
      ["Make party leader", "Stay leader"],
    ] as const) {
      await button(/^WWWW/).click();
      await expect(sheet).toBeVisible();
      await inView("Close");
      await look(page);
      await button(step).click();
      await inView(last);
      await look(page);
      await button(last).click();
      await expect(sheet).toHaveCount(0);
    }
    await button("Leave").click();
    await inView("Stay");
    await look(page);
    await button("Stay").click();
    await button("Invite friends").click();
    await expect(page.getByRole("heading", { name: "Invite friends" })).toBeFocused();
    expect(await fits(page)).toEqual([]);
    await page.getByRole("searchbox").fill("WWWWWWWWWWWWWWWW#WWWWW");
    await expect(button("Invite WWWWWWWWWWWWWWWW#WWWWW")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button("Close").click();
    await expect(button("Invite friends")).toBeFocused();
  });
}

for (const size of ["100%", "130%", "200%"]) {
  test(`the favorites fit with text at ${size}`, async ({ page }) => {
    await open(page, bottoms.lobby);
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Favorite").click();
    await expect(page.getByText("Saved as a favorite")).toBeVisible();
    expect(await fits(page)).toEqual([]);
    const other = inLobby({ queue: 9999, lanes: null });
    await page.evaluate((varsel) => window.stage(varsel), other);
    await button("Favorite").click();
    await page.evaluate((varsel) => window.stage(varsel), invited(0));
    await expect(page.getByRole("listitem")).toHaveCount(2);
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button("Edit favorites").click();
    await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(2);
    expect(await fits(page)).toEqual([]);
    await look(page);
    await button("Done").click();
    await expect(button("Edit favorites")).toBeVisible();
  });
}

test("the focus goes to the title when an invite was answered", async ({ page }) => {
  await open(page, invited(1));
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Decline" }).focus();
  await page.keyboard.press("Enter");
  await page.evaluate((varsel) => window.stage(varsel), invited(0));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What are you playing?");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("the focus goes back to the player whose sheet was open", async ({ page }) => {
  await open(page, inLobby({ members: [...lobby.members, ...group.slice(0, 1)] }, leads));
  const kestrel = page.getByRole("button", { name: /^Kestrel/ });
  await kestrel.click();
  await page.keyboard.press("Escape");
  await expect(kestrel).toBeFocused();
  await kestrel.click();
  await look(page);
  await page.getByRole("button", { name: "Kick from lobby" }).click();
  // The question's title is read out, and the first Tab goes to its buttons.
  await expect(page.getByRole("dialog").getByRole("heading")).toBeFocused();
  await look(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(kestrel).toBeFocused();
});

test("the focus isn't lost with what had it", async ({ page }) => {
  const change = (varsel: Partial<VarselStore>) =>
    page.evaluate((varsel) => window.stage(varsel), varsel);
  await open(page, inLobby({ members: [...lobby.members, ...group.slice(0, 1)] }, leads));
  await page.getByRole("button", { name: /^Kestrel/ }).click();
  await look(page);
  await page.getByRole("button", { name: "Kick from lobby" }).click();
  await change(inLobby({}));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("h1")).toBeFocused();

  const sable = { player: "9", name: "Sable", icon: null };
  const withSable = (invites: LobbyView["invites"]) => {
    const { status, state } = inLobby({ invites });
    return { status, state: { ...state, friends: [{ ...sable, status: "online" as const }] } };
  };
  await change(withSable([]));
  await page.getByRole("button", { name: "Invite friends" }).click();
  await page.getByRole("button", { name: "Invite Sable" }).focus();
  await page.keyboard.press("Enter");
  await change(withSable([{ ...sable, declined: false }]));
  await expect(page.getByRole("heading", { name: "Invited" })).toBeFocused();
});

test("the names of the lanes are never cut off or on two lines", async ({ page }) => {
  await open(page, bottoms.lobby);
  await namesFit(page, "100%");
  await namesFit(page, "130%");
  await namesFit(page, "200%");
});

async function namesFit(page: Page, size: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, size);
  const heights = new Set<number>();
  for (const lanes of [
    { first: "UTILITY", second: "JUNGLE" },
    { first: "BOTTOM", second: null },
    { first: null, second: null },
    { first: "FILL", second: null },
  ] satisfies LobbyView["lanes"][]) {
    await page.evaluate((varsel) => window.stage(varsel), inLobby({ lanes }));
    await settled(page);
    for (const box of await page.locator(".lane-card").all()) {
      heights.add((await box.boundingBox())?.height ?? 0);
      const cut = await box.locator("b").evaluate((name) => name.scrollWidth - name.clientWidth);
      expect(cut, (await box.textContent()) ?? "").toBe(0);
    }
  }
  expect(heights.size).toBe(1);
}

test("the focus follows the lanes and the modes", async ({ page }) => {
  await open(page, bottoms.lobby);
  const second = page.getByRole("button", { name: "Second lane: Top" });
  await second.click();
  await look(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(second).toBeFocused();
  await second.click();
  await look(page);
  await page.mouse.click(20, 20);
  await expect(second).toBeFocused();
  const mode = page.getByRole("button", { name: "change mode" });
  await mode.click();
  await expect(page.getByRole("heading", { name: "Choose a mode" })).toBeFocused();
  await look(page);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(mode).toBeFocused();
});

test("Escape and a tap outside close the lanes", async ({ page }) => {
  await open(page, bottoms.lobby);
  const sheet = page.getByRole("dialog");
  for (const leave of [
    () => page.keyboard.press("Escape"),
    () => page.mouse.click(180, 60),
  ]) {
    await page.getByRole("button", { name: "First lane" }).click();
    await expect(sheet).toBeVisible();
    await look(page);
    // Inside the sheet, but not on a button.
    await sheet.getByRole("heading").click();
    await expect(sheet).toBeVisible();
    await leave();
    await expect(sheet).toHaveCount(0);
  }
});

test("Find match and what takes its place are the same size", async ({ page }) => {
  await open(page);
  const sizes: Record<string, unknown> = {};
  for (const [name, varsel] of Object.entries(bottoms)) {
    await page.evaluate((varsel) => window.stage(varsel), { pending: null, ...varsel });
    await settled(page);
    sizes[name] = await page.locator("[data-slot]").evaluate((slot) => {
      const { height } = slot.getBoundingClientRect();
      const inside = slot.firstElementChild?.getBoundingClientRect().height;
      return [height, inside];
    });
  }
  const same = Object.keys(bottoms).map((name) => [name, [56, 56]]);
  expect(sizes).toEqual(Object.fromEntries(same));
});

interface Line {
  text: string;
  color: string;
  /** How much brighter it has to be than what's behind it. */
  needs: number;
  box: [x: number, y: number, width: number, height: number];
}

/** Every line of text that's on the picture itself, not on a button or a card. */
function linesOnPicture(): Line[] {
  const NOT_ON_PICTURE =
    "button, .card, .glass, .hint, .answered, .lost, .list, .slot, .code, .digits, .sample";
  const lines: Line[] = [];
  const texts = document.createTreeWalker(document.querySelector("#root")!, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode.textContent?.trim();
    const parent = texts.currentNode.parentElement;
    if (!text || !parent || parent.closest(NOT_ON_PICTURE)) continue;
    // The list of champions fades out at its end, and so does a report.
    const end = (parent.closest(".pool, .roll")?.getBoundingClientRect().bottom ?? Infinity) - 30;
    const { color, fontSize, fontWeight } = getComputedStyle(parent);
    const size = parseFloat(fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700);
    const range = document.createRange();
    range.selectNodeContents(texts.currentNode);
    // Lines that were cut off with "..." still have a place on the page.
    const cut = getComputedStyle(parent).overflowY === "hidden";
    const last = cut ? parent.getBoundingClientRect().bottom + 2 : Infinity;
    for (const { x, y, width, height } of range.getClientRects()) {
      if (y + height > Math.min(end, last)) continue;
      lines.push({ text, color, needs: large ? 3 : 4.5, box: [x, y, width, height] });
    }
  }
  return lines;
}

/** The lines that are hard to read on this picture of the page, which has no text in it. */
async function hardToRead({ lines, picture }: { lines: Line[]; picture: string }) {
  const image = new Image();
  image.src = `data:image/png;base64,${picture}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [innerWidth, innerHeight];
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const brightness = (at: number, pixels: Uint8ClampedArray) => {
    const [red, green, blue] = [0, 1, 2].map((part) => {
      const value = (pixels[at + part] ?? 0) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const found: string[] = [];
  for (const { text, color, needs, box } of lines) {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const own = brightness(0, context.getImageData(0, 0, 1, 1).data);
    context.drawImage(image, 0, 0, innerWidth, innerHeight);
    const { data } = context.getImageData(...(box.map(Math.ceil) as Line["box"]));
    const behind = Array.from({ length: data.length / 4 }, (_, pixel) => brightness(pixel * 4, data));
    // A few stars and the thin beam don't count.
    const bright = behind.sort((a, b) => b - a)[Math.floor(behind.length / 20)] ?? 0;
    const ratio = (own + 0.05) / (bright + 0.05);
    if (ratio < needs) found.push(`"${text}" has ${ratio.toFixed(1)} of ${needs}`);
  }
  return found;
}

const READ = {
  "the pictures": [
    ...["lobby", "queue", "match", "match, lost", "no lobby, modes", "in game", "lost"],
    ...["Swiftplay with long names", "Swiftplay, starting"],
    "champion select",
  ],
  "champion select": Object.keys(states).filter((name) => name.startsWith("select: ")),
};
const reading = Object.entries(READ).flatMap(([what, shown]) =>
  ["upright", "on its side"].map((side) => ({ what, shown, side })),
);
for (const { what, shown, side } of reading) {
  test(`text on ${what} is easy to read on a phone ${side}`, async ({ page, viewport }) => {
    if (!viewport) throw new Error("no viewport");
    const { width, height } = viewport;
    if (side !== "upright") await page.setViewportSize({ width: height, height: width });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Nothing is harder to read on than a white skin.
    const white =
      '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9">' +
      '<path fill="#fff" d="M0 0h9v9H0z"/></svg>';
    await page.route("**/centered/*", (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: white }),
    );
    await open(page);
    const problems: Record<string, string[]> = {};
    const check = async (name: string) => {
      const lines = await page.evaluate(linesOnPicture);
      const inView = lines.filter(({ box: [, y, , height] }) => {
        return y >= 0 && y + height <= (page.viewportSize()?.height ?? 0);
      });
      const hidden = await page.addStyleTag({
        // The countdown keeps its shadow, because its dark edge is what makes it readable.
        content: `* { color: transparent !important }
          :not(.countdown, .countdown *) { text-shadow: none !important }`,
      });
      const picture = (await page.screenshot({ scale: "css" })).toString("base64");
      await hidden.evaluate((style) => (style as Element).remove());
      const found = await page.evaluate(hardToRead, { lines: inView, picture });
      if (found.length > 0) problems[name] = found;
    };
    for (const name of shown) {
      const all = { state: null, pending: null, update: null, ...states[name] };
      await page.evaluate((varsel) => window.stage(varsel), all);
      // The skin that's on. The one from the state before can still be there, under it.
      const skin = all.state?.champSelect?.skin;
      if (skin && (await page.locator(".skin-art").count()) > 0) {
        const picture = `[src$="_${skin % 1000}.jpg"][data-on]:last-child`;
        await page.locator(`.skin-art > ${picture}`).waitFor();
      }
      await check(name);
    }
    for (const name of what === "the pictures" ? await page.evaluate(() => window.setups) : []) {
      await page.evaluate((name) => window.stageSetup(name), name);
      await check(name);
    }
    expect(problems).toEqual({});
  });
}

for (const size of ["100%", "200%"]) {
  test(`the notice about alerts fits with text at ${size}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("alertsOn", "yes");
      // The browser that stands in for an iPhone has no alerts.
      const Notification = class {
        static permission = "default";
      };
      Object.assign(window, { Notification, PushManager: class {} });
    });
    await open(page, states["group with invites"]);
    // The narrowest phones.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` });
    const turnOn = page.getByRole("button", { name: "Turn on" });
    const leaveOff = page.getByRole("button", { name: "Leave alerts off" });
    await turnOn.scrollIntoViewIfNeeded();
    for (const part of [page.getByText("You could miss a match."), turnOn, leaveOff]) {
      const box = await part.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
    }
    for (const button of [turnOn, leaveOff]) {
      const box = await button.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  });
}

test("Find match stays in view in a full lobby", async ({ page }) => {
  await open(page, states["group with invites"]);
  await page.setViewportSize({ width: 360, height: 660 });
  const find = page.getByRole("button", { name: "Find match" });
  await expect(find).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(find).toBeInViewport({ ratio: 1 });
  // At the end of the page, the warning isn't hidden behind the button.
  const above = await page.getByText("You'll need your PC").boundingBox();
  const button = await find.boundingBox();
  expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThan(button?.y ?? 0);
});

test("the countdown stays where it was after Accept", async ({ page }) => {
  await open(page);
  const top = async () => {
    await settled(page);
    return (await page.getByRole("timer").boundingBox())?.y;
  };
  const before = await top();
  const accepted = { ...match, readyCheck: { remainingMs: 9000, answer: "accepted" as const } };
  await page.evaluate((state) => window.stage({ state }), accepted);
  await expect(page.getByText("Accepted")).toBeVisible();
  expect(await top()).toBeCloseTo(before ?? 0, 0);
});

test("the scene for a lost connection shows without a network", async ({ page, context }) => {
  await open(page);
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await page.evaluate((varsel) => window.stage(varsel), { status: "lost" as const, state: null });
  const width = await page.locator(".art.on").evaluate(async (scene) => {
    const picture = new Image();
    picture.src = getComputedStyle(scene).backgroundImage.slice(5, -2);
    await picture.decode();
    return picture.naturalWidth;
  });
  expect(width).toBe(780);
});

test("Update now loads the page again", async ({ page }) => {
  await open(page, { status: "updateNeeded", update: "phone" });
  const loaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Update now" }).click();
  await loaded;
});

test("nothing moves for a player who asked for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, states.lost);
  const moving = await page.evaluate(() => document.getAnimations().length);
  expect(moving).toBe(0);
});

test("setup can be finished with text at 200%", async ({ page }) => {
  await open(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const problems = await page.evaluate(() => {
    window.stage({ status: "live" });
    return window.setups.flatMap((name) => {
      window.stageSetup(name);
      const wide = document.documentElement.scrollWidth - window.innerWidth;
      return wide > 0 ? [`${name} is ${wide}px too wide`] : [];
    });
  });
  expect(problems).toEqual([]);
});
