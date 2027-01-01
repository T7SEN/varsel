import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { SwapState } from "../protocol/generated/SwapState";
import { SKINS, TEAM, inAram, seat } from "../testing/select";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

const TWITCH = 29;
const AHRI = 103;
const AATROX = 266;
const ME = seat({ name: "T7SEN", isMe: true });
const MATES = TEAM.slice(1);

const choosing = (more: Partial<ChampSelectView> = {}) =>
  inAram(
    {
      turn: "pick",
      chosen: null,
      remainingMs: 12_000,
      totalMs: 15_000,
      mine: [ME, MATES[0]!, seat({ name: "Old Moss" })].map((one) => ({ ...one, swaps: [] })),
      dealt: { cards: [AHRI, TWITCH], bench: [AATROX] },
      ...more,
    },
    { champSelectLock: "ready", champSelectTake: "notNow" },
  );

const tap = (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`there's no "${name}" on: ${text()}`);
  act(() => void fireEvent.click(found));
};
const asked = () =>
  said.flatMap((one) => (one.type === "command" && "value" in one ? [[one.action, one.value]] : []));
const lastId = () => {
  const last = said.at(-1);
  return last?.type === "command" ? last.id : "";
};
const team = () => screen.getByRole("group", { name: "Your team" });

// Cards

test("a card is chosen with the button, not with the tap", () => {
  show(choosing());
  expect(titles()).toContain("Choose a card!");
  tap("Twitch");
  expect(asked()).toEqual([]);
  expect(button("Twitch")?.getAttribute("aria-pressed")).toBe("true");
  tap("Ahri");
  expect(button("Twitch")?.getAttribute("aria-pressed")).toBe("false");
  tap("Choose Ahri");
  expect(asked()).toEqual([["champSelectLock", AHRI]]);
  expect(button("Choosing Ahri")?.disabled).toBe(true);
  // It's on its way, so another card is too late.
  expect(button("Twitch")?.disabled).toBe(true);
});

test("the button waits until a card is marked", () => {
  show(choosing());
  expect(button("Choose a card")?.disabled).toBe(true);
  expect(text()).toContain("If the time runs out, League picks one for you.");
  tap("Twitch");
  expect(button("Choose Twitch")?.disabled).toBe(false);
});

test("the marked card is still marked after a lost connection", () => {
  show(choosing());
  tap("Twitch");
  change({ status: "lost" });
  expect(titles()).toContain("Choose a card!");
  change({ status: "live" });
  expect(button("Choose Twitch")?.disabled).toBe(false);
});

test("the team shows who has chosen and who hasn't", () => {
  show(choosing());
  expect(team().textContent).toBe("YouChoosingJinxKestrelOld Moss");
  // Nobody can trade or take anything yet.
  expect(within(team()).queryAllByRole("button")).toEqual([]);
  expect(screen.getByRole("img", { name: "Available champions: Aatrox" })).toBeTruthy();
  expect(text()).not.toContain("Tap to");
});

test("cards that don't come send the player to the PC", () => {
  show(choosing({ dealt: { cards: [], bench: [] } }));
  // They usually come a moment later.
  expect(text()).not.toContain("on your PC");
  act(() => void vi.advanceTimersByTime(1100));
  expect(text()).toContain("Choose your card on your PC");
  change({ state: choosing() });
  expect(text()).not.toContain("on your PC");
});

test("a card that can't be chosen on this patch says so", () => {
  const state = choosing();
  show({ ...state, actions: { ...state.actions, champSelectLock: "offThisPatch" } });
  expect(text()).toContain("Not working on this patch, use your PC.");
  expect(button("Choose a card")).toBeNull();
  expect(button("Twitch")?.disabled).toBe(true);
});

test("a card League didn't take can be tried again", () => {
  show(choosing());
  tap("Twitch");
  tap("Choose Twitch");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(text()).toContain("League hasn't confirmed this yet. Check your PC.");
  expect(button("Choose Twitch")?.disabled).toBe(false);
});

// The champions that are left

test("champions can be taken once everyone has chosen", () => {
  show(inAram({ turn: "wait" }, { champSelectTake: "notNow" }));
  expect(titles()).toContain("Waiting for your team");
  expect(button("Take Twitch")?.disabled).toBe(true);
  expect(text()).not.toContain("Tap to");

  change({ state: inAram() });
  expect(titles()).toContain("Prepare your loadout!");
  expect(text()).toContain("Tap to take");
  tap("Take Twitch");
  expect(asked()).toEqual([["champSelectTake", TWITCH]]);
  expect(button("Take Twitch")?.dataset.sending).toBe("true");
  // League puts the one before in its place.
  const mine = [{ ...TEAM[0]!, champion: TWITCH }, ...MATES];
  change({ state: inAram({ mine, dealt: { cards: [], bench: [AHRI, AATROX] } }) });
  expect(titles()).toContain("Twitch");
  expect(button("Take Ahri")?.dataset.sending).toBeUndefined();
});

test("the end of a double tap doesn't take the champion back", () => {
  show(inAram());
  act(() => void vi.advanceTimersByTime(600));
  const touch = (name: string) =>
    act(() => void fireEvent.click(button(name)!, { detail: 1 }));
  touch("Take Twitch");
  const mine = [{ ...TEAM[0]!, champion: TWITCH }, ...MATES];
  change({ state: inAram({ mine, dealt: { cards: [], bench: [AHRI, AATROX] } }) });
  touch("Take Ahri");
  expect(asked()).toEqual([["champSelectTake", TWITCH]]);
  // The one next to it has been there all the time.
  touch("Take Aatrox");
  expect(asked().at(-1)).toEqual(["champSelectTake", AATROX]);
});

test("someone else was faster", () => {
  show(inAram());
  tap("Take Twitch");
  act(() => answered(lastId(), { type: "refused", reason: "championTaken" }));
  const words = "Someone else took Twitch first.";
  expect(screen.getByRole("alert").textContent).toBe(words);
  // It doesn't stay over the picture.
  act(() => void vi.advanceTimersByTime(6000));
  expect(text()).not.toContain(words);
  // It's old news after a lost connection.
  change({ status: "connecting", state: null });
  change({ status: "live", state: inAram() });
  expect(text()).not.toContain(words);
});

test("there is room for ten, so nothing moves", () => {
  show(inAram());
  const all = screen.getByRole("group", { name: "Available champions" });
  expect(all.children.length).toBe(10);
  change({ state: inAram({ dealt: { cards: [], bench: [] } }) });
  expect(all.children.length).toBe(10);
});

test("taking a champion can be off while the rest works", () => {
  show(inAram({}, { champSelectTake: "offThisPatch" }));
  expect(button("Take Twitch")?.disabled).toBe(true);
  expect(text()).toContain("Take one on your PC");
  expect(text()).toContain("Tap to trade");
});

// Trades

const trade = (state: SwapState | null, others: SwapState | null = "ready") => {
  const swaps = (id: number, state: SwapState | null) =>
    state ? [{ kind: "champion" as const, id, state }] : [];
  const mates = MATES.map((one, at) => ({ ...one, swaps: swaps(6 + at, at ? others : state) }));
  return inAram({ mine: [TEAM[0]!, ...mates] });
};

test("a trade shows both champions", () => {
  show(inAram());
  tap("Trade with Kestrel, who has Jinx");
  expect(sheet()).toBe("Trade with Kestrel");
  const words = screen.getByRole("dialog").textContent;
  expect(words).toContain("You giveAhri");
  expect(words).toContain("You getJinx");
  tap("Ask for Jinx");
  expect(asked()).toEqual([["swapAsk", { kind: "champion", id: 6 }]]);
  expect(sheet()).toBeUndefined();
});

test("a request can be taken back, and nobody else can be asked until then", () => {
  show(trade("asked", null));
  expect(text()).toContain("You asked for JinxWaiting for Kestrel");
  expect(button("Trade with Old Moss, who has Kai'Sa")?.disabled).toBe(true);
  tap("Take it back");
  expect(asked()).toEqual([["swapCancel", { kind: "champion", id: 6 }]]);
});

test("a teammate's request says what each of them gets", () => {
  show(trade("offered", null));
  expect(screen.getByRole("alert").textContent).toBe("Trade for Jinx?Kestrel gets your Ahri");
  tap("Accept");
  expect(asked()).toEqual([["swapAccept", { kind: "champion", id: 6 }]]);
});

test("a teammate who said no stays gray", () => {
  show(trade("declined"));
  expect(button("Kestrel said no")?.disabled).toBe(true);
  expect(within(team()).getByText("Said no")).toBeTruthy();
  expect(button("Trade with Old Moss, who has Kai'Sa")?.disabled).toBe(false);
});

test("a trade League doesn't allow has no sign, and a tap says so", () => {
  const sign = (name: string) => button(name)?.querySelector("i");
  show(trade(null));
  expect(sign("Trade with Kestrel, who has Jinx")).toBeNull();
  expect(sign("Trade with Old Moss, who has Kai'Sa")).toBeTruthy();
  tap("Trade with Kestrel, who has Jinx");
  expect(sheet()).toBeUndefined();
  expect(screen.getByRole("alert").textContent).toBe("League doesn't allow a trade for Jinx now.");
  act(() => void vi.advanceTimersByTime(6000));
  expect(screen.queryByRole("alert")).toBeNull();
  tap("Trade with Kestrel, who has Jinx");
  expect(screen.getByRole("alert")).toBeTruthy();
  // It was only for a moment.
  change({ state: trade("ready") });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sign("Trade with Kestrel, who has Jinx")).toBeTruthy();
  // Nobody tapped this time.
  change({ state: trade(null) });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("nothing asks for a tap while phone control is off", () => {
  show({ ...inAram(), watchOnly: true });
  expect(text()).not.toContain("Tap to");
});

test("while a request is open, the other signs stay, in gray", () => {
  show(trade("asked", null));
  const other = button("Trade with Old Moss, who has Kai'Sa");
  expect(other?.disabled).toBe(true);
  expect(other?.querySelector("i")).toBeTruthy();
});

test("the sheet closes when that trade isn't there anymore", () => {
  show(inAram());
  tap("Trade with Kestrel, who has Jinx");
  change({ state: trade(null) });
  expect(sheet()).toBeUndefined();
});

test("a request shows up in an open sheet too", () => {
  show(inAram());
  tap("Spells: Flash and Cleanse");
  change({ state: trade("offered", null) });
  expect(screen.getByRole("dialog").textContent).toContain("Trade for Jinx?");
});

// Runes, spells and skins

test("a mode without runes has the skin in their place", () => {
  show(inAram({ hasRunes: false }));
  expect(button("Rune page: Fleet crit")).toBeNull();
  expect(button("Skin")?.textContent).toBe("Skin");
  close();
  show(inAram());
  expect(button("Rune page: Fleet crit")).not.toBeNull();
  expect(button("Skin")?.textContent).toBe("");
});

test("the skins open over the picture", () => {
  const mine = [{ ...TEAM[0]!, champion: TWITCH }, ...MATES];
  const state = inAram({ mine, skin: 29_000 });
  show({ ...state, skins: SKINS });
  tap("Skin");
  expect(sheet()).toBe("Skin");
  tap("Cheddar Chief Twitch");
  expect(asked()).toEqual([["champSelectSkin", 29_055]]);
  // It stays open to try another one.
  expect(sheet()).toBe("Skin");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("alert").textContent).toContain("League hasn't changed your skin.");
});

test("the last thing on screen is still right without a connection", () => {
  show(inAram(), { status: "lost" });
  expect(titles()).toContain("Prepare your loadout!");
  expect(text()).toContain("Ahri is locked in");
  expect(within(team()).queryAllByRole("button")).toEqual([]);
});

test("the picture is always the one of the champion the player has now", () => {
  const art = () =>
    [...document.querySelectorAll<HTMLImageElement>(".skin-art > img[data-on]")];
  const loaded = () => {
    const last = [...document.querySelectorAll(".skin-art > img")].at(-1);
    act(() => void (last && fireEvent.load(last)));
  };
  const having = (champion: number) =>
    inAram({ mine: [{ ...TEAM[0]!, champion }, ...MATES] });
  show(having(AHRI));
  loaded();
  const others = [[TWITCH, "Twitch"], [AHRI, "Ahri"], [AATROX, "Aatrox"], [AHRI, "Ahri"]] as const;
  for (const [champion, alias] of others) {
    change({ state: having(champion) });
    loaded();
    expect(art().at(-1)?.src).toContain(`/centered/${alias}_0.jpg`);
    // The one before it stays below, so the screen isn't dark in between.
    expect(art().length).toBe(2);
  }
});
