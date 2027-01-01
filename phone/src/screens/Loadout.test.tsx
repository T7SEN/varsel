import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { SwapState } from "../protocol/generated/SwapState";
import { SKINS, inSelect, seat } from "../testing/select";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

const AATROX = 266;
const TWITCH = 29;

const tap = (name: string, detail = 0) => {
  const found = button(name);
  if (!found) throw new Error(`there's no "${name}" on: ${text()}`);
  act(() => void fireEvent.click(found, { detail }));
};
const asked = () =>
  said.flatMap((one) => (one.type === "command" && "value" in one ? [[one.action, one.value]] : []));
const lastId = () => {
  const last = said.at(-1);
  return last?.type === "command" ? last.id : "";
};
const pressed = (name: string) => button(name)?.getAttribute("aria-pressed");

// Spells

const FLASH_HEAL = { first: 4, second: 7 };
const spelled = (spells = FLASH_HEAL, more: Partial<ChampSelectView> = {}) =>
  inSelect({ mine: [seat({ isMe: true, spells }), seat()], ...more });

test("a spell goes on the key that was chosen", () => {
  show(spelled());
  tap("Spells: Flash and Heal");
  expect(titles()).toContain("Spells");
  expect(pressed("D key, Flash")).toBe("true");
  expect(pressed("Flash")).toBe("true");
  expect(text()).toContain("About Flash. Base cooldown: 300 seconds.");

  tap("F key, Heal");
  expect(pressed("Heal")).toBe("true");
  tap("Ignite");
  expect(asked()).toEqual([["champSelectSpells", { first: 4, second: 14 }]]);
  // It shows at once, while League still has the old one.
  expect(pressed("F key, Ignite")).toBe("true");
  expect(text()).toContain("About Ignite.");
  tap("Ignite");
  expect(asked()).toHaveLength(1);

  change({ state: spelled({ first: 4, second: 14 }) });
  tap("Close");
  expect(button("Spells: Flash and Ignite")).not.toBeNull();
});

test("the other key's spell trades places", () => {
  show(spelled());
  tap("Spells: Flash and Heal");
  tap("Heal");
  expect(asked()).toEqual([["champSelectSpells", { first: 7, second: 4 }]]);
});

test("a spell League doesn't take says so", () => {
  show(spelled());
  tap("Spells: Flash and Heal");
  tap("Cleanse");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(button("D key, Flash")).not.toBeNull();
  expect(text()).toContain("League hasn't changed your spells. Check your PC.");
});

test("a turn closes the spells", () => {
  const wait = spelled(FLASH_HEAL, { turn: "wait" });
  show(wait);
  tap("Spells: Flash and Heal");
  // Someone else's turn is none of the player's business here.
  change({ state: { ...wait, champSelect: { ...wait.champSelect!, remainingMs: 30_000 } } });
  expect(titles()).toContain("Spells");
  change({ state: spelled(FLASH_HEAL, { turn: "pick" }) });
  expect(titles()).toContain("Pick your champion!");
});

test("spells have no name until the PC knows it", () => {
  const state = spelled();
  show({ ...state, spells: [] });
  expect(text()).not.toContain("Unknown");
  expect(button("Spells")).not.toBeNull();
  change({ state });
  expect(button("Spells: Flash and Heal")).not.toBeNull();
});

test("spells that don't work on this patch can't be opened", () => {
  const state = spelled();
  show({ ...state, actions: { ...state.actions, champSelectSpells: "offThisPatch" } });
  expect(button("Spells: Flash and Heal")?.disabled).toBe(true);
});

// Skins

const locked = (skin: number | null, more: Partial<ChampSelectView> = {}, skins = SKINS) =>
  inSelect(
    {
      turn: "finish",
      chosen: TWITCH,
      skin,
      mine: [
        seat({ name: "Krug", lane: "TOP", champion: AATROX, locked: true }),
        seat({ isMe: true, lane: "BOTTOM", champion: TWITCH, locked: true, spells: FLASH_HEAL }),
      ],
      ...more,
    },
    { skins },
  );

test("skins and chromas", () => {
  show(locked(29_000));
  expect(pressed("Twitch")).toBe("true");
  expect(button("Original colors")).toBeNull();
  tap("Cheddar Chief Twitch");
  expect(asked()).toEqual([["champSelectSkin", 29_055]]);
  expect(pressed("Cheddar Chief Twitch")).toBe("true");
  change({ state: locked(29_055) });

  expect(pressed("Original colors")).toBe("true");
  tap("Cheddar Chief Twitch (Ruby)");
  expect(asked().at(-1)).toEqual(["champSelectSkin", 29_056]);
  change({ state: locked(29_056) });
  expect(pressed("Original colors")).toBe("false");
  expect(pressed("Cheddar Chief Twitch")).toBe("true");
  // The skin is already on, in another color.
  tap("Cheddar Chief Twitch");
  expect(asked()).toHaveLength(2);
  tap("Original colors");
  expect(asked().at(-1)).toEqual(["champSelectSkin", 29_055]);
});

test("a skin you don't own can't be tapped", () => {
  show(locked(29_000));
  expect(button("Whistler Village Twitch, Not owned")?.disabled).toBe(true);
});

test("a skin League doesn't put on says so", () => {
  show(locked(29_000));
  tap("Cheddar Chief Twitch");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(pressed("Twitch")).toBe("true");
  expect(text()).toContain("League hasn't changed your skin. Check your PC.");
});

test("the pictures of skins are Riot's", () => {
  show(locked(29_056));
  const pictures = [...document.querySelectorAll("img")].map((one) => one.src);
  const at = "https://ddragon.leagueoflegends.com/cdn/img/champion";
  expect(pictures).toContain(`${at}/centered/Twitch_55.jpg`);
  expect(pictures).toContain(`${at}/tiles/Twitch_0.jpg`);
});

test("the teams are behind a button, and it goes back again", () => {
  show(locked(29_000));
  tap("Teams and swaps");
  expect(screen.getByRole("list", { name: "Your team" })).not.toBeNull();
  expect(button("Cheddar Chief Twitch")).toBeNull();
  tap("Teams and swaps");
  expect(button("Cheddar Chief Twitch")).not.toBeNull();
});

test("without skins on this patch, the teams are there instead", () => {
  const state = locked(29_000);
  show({ ...state, actions: { ...state.actions, champSelectSkin: "offThisPatch" } });
  expect(screen.getByRole("list", { name: "Your team" })).not.toBeNull();
  expect(button("Teams and swaps")).toBeNull();
  expect(text()).toContain("Change your skin on your PC.");
});

// Swaps

const swaps = (state: SwapState, turn: ChampSelectView["turn"] = "wait") =>
  inSelect({
    turn,
    chosen: TWITCH,
    mine: [
      seat({
        name: "Krug",
        lane: "JUNGLE",
        champion: AATROX,
        locked: true,
        swaps: [
          { kind: "pickOrder", id: 4, state },
          { kind: "lane", id: 5, state: state === "ready" ? "ready" : "asked" },
        ].slice(0, state === "ready" ? 2 : 1) as never,
      }),
      seat({ name: "Raptor", lane: "TOP" }),
      seat({ isMe: true, lane: "BOTTOM", champion: TWITCH, locked: turn === "finish" }),
    ],
  });

test("the swap sheet says what you'd get", () => {
  show(swaps("ready"));
  expect(button("Swap with Raptor")?.disabled).toBe(true);
  tap("Swap with Krug");
  expect(titles()).toContain("Swap with Krug");
  expect(text()).toContain("Pick orderYou would pick 1st");
  expect(text()).toContain("LanesYou would play Jungle");
  const lanes = screen.getByRole("button", { name: /Lanes/ });
  act(() => void fireEvent.click(lanes));
  expect(asked()).toEqual([["swapAsk", { kind: "lane", id: 5 }]]);
});

test("a request can be taken back", () => {
  show(swaps("asked"));
  expect(text()).toContain("You asked for a pick order swap");
  expect(text()).toContain("Krug hasn't answered yet");
  tap("Take it back");
  expect(asked()).toEqual([["swapCancel", { kind: "pickOrder", id: 4 }]]);
});

const LATE = "Too late, the swap already happened.";
/** The player has asked Krug for their lane, or Krug has agreed already. */
const lanes = (done: boolean) => {
  const swaps = done ? [] : [{ kind: "lane", id: 5, state: "asked" } as const];
  const [krug, me] = done ? (["BOTTOM", "JUNGLE"] as const) : (["JUNGLE", "BOTTOM"] as const);
  const mine = [seat({ name: "Krug", lane: krug, swaps }), seat({ isMe: true, lane: me })];
  return inSelect({ turn: "wait", chosen: TWITCH, mine });
};
const refuse = () =>
  act(() => answered(lastId(), { type: "refused", reason: "notAllowedNow" }));

test("a request that was accepted just before it's taken back says so", () => {
  show(lanes(false));
  tap("Take it back");
  change({ state: lanes(true) });
  refuse();
  expect(text()).toContain(LATE);
  expect(text()).not.toContain("League didn't allow this");
  // Something else in champion select doesn't take it away.
  change({ state: { ...lanes(true) } });
  expect(text()).toContain(LATE);
  change({ state: { ...lanes(true), moment: "pick-9" } });
  expect(text()).not.toContain(LATE);
});

test("it says so as well if the answer comes before the swap, or never", () => {
  for (const answer of [refuse, () => act(() => void vi.advanceTimersByTime(2100))]) {
    show(lanes(false));
    tap("Take it back");
    answer();
    change({ state: lanes(true) });
    expect(text()).toContain(LATE);
    close();
  }
});

test("a new place in the pick order starts a new moment, and it still says so", () => {
  const krug = { name: "Krug", lane: "JUNGLE" } as const;
  const swaps = [{ kind: "pickOrder", id: 4, state: "asked" } as const];
  const select = (mine: ChampSelectView["mine"], moment: string) =>
    inSelect({ turn: "wait", mine }, { moment });
  show(select([seat({ ...krug, swaps }), seat({ isMe: true })], "wait-1"));
  tap("Take it back");
  change({ state: select([seat({ isMe: true }), seat(krug)], "wait-2") });
  act(() => answered(lastId(), { type: "refused", reason: "momentPassed" }));
  expect(text()).toContain(LATE);
});

test("a request that was declined just before it's taken back needs no words", () => {
  show(lanes(false));
  tap("Take it back");
  const state = lanes(false);
  const mine = state.champSelect!.mine.map((one) => ({ ...one, swaps: [] }));
  change({ state: { ...state, champSelect: { ...state.champSelect!, mine } } });
  refuse();
  expect(text()).not.toContain(LATE);
  expect(text()).not.toContain("League didn't allow this");
});

test("a request says what you'd get, and is answered", () => {
  show(swaps("offered", "finish"));
  // It's small enough to be there with the skins.
  expect(screen.getByRole("group", { name: "Skins" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Swap pick order?You would pick 1st");
  tap("Accept");
  expect(asked()).toEqual([["swapAccept", { kind: "pickOrder", id: 4 }]]);
  expect(button("Decline")?.disabled).toBe(true);
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(text()).toContain("League hasn't made the swap. Check your PC.");
  tap("Decline");
  expect(asked().at(-1)).toEqual(["swapDecline", { kind: "pickOrder", id: 4 }]);
  change({ state: swaps("ready", "finish") });
  expect(button("Decline")).toBeNull();
});

test("a champion swap names the champion", () => {
  const state = locked(29_000);
  const [krug, me] = state.champSelect!.mine;
  const offer = { kind: "champion", id: 9, state: "offered" } as const;
  const mine = [{ ...krug!, swaps: [offer] }, me!];
  show({ ...state, champSelect: { ...state.champSelect!, mine } });
  expect(screen.getByRole("alert").textContent).toBe("Swap champions?You would get Aatrox");
});

test("a request during your pick leaves the list and the button", () => {
  show(swaps("ready", "pick"));
  change({ state: swaps("offered", "pick") });
  expect(button("Lock in Twitch")).not.toBeNull();
  expect(button("Jinx")).not.toBeNull();
  expect(text()).toContain("Swap pick order?You would pick 1st");
  tap("Decline");
  expect(asked()).toEqual([["swapDecline", { kind: "pickOrder", id: 4 }]]);
});

test("a request can be answered while the spells are open", () => {
  const before = swaps("ready");
  const spells = { ...before.actions, champSelectSpells: "ready" } as const;
  const mine = before.champSelect!.mine.map((one) => (one.isMe ? { ...one, spells: FLASH_HEAL } : one));
  const champSelect = { ...before.champSelect!, mine };
  show({ ...before, actions: spells, champSelect });
  tap("Spells: Flash and Heal");
  const [krug, ...rest] = mine;
  const [offer] = swaps("offered").champSelect!.mine;
  const asks = { ...champSelect, mine: [{ ...krug!, swaps: offer!.swaps }, ...rest] };
  change({ state: { ...before, actions: spells, champSelect: asks } });
  const open = within(screen.getByRole("dialog"));
  fireEvent.click(open.getByRole("button", { name: "Accept" }));
  expect(asked()).toEqual([["swapAccept", { kind: "pickOrder", id: 4 }]]);
  expect(sheet()).toBe("Spells");
});

test("a request that comes up under the finger isn't answered by that tap", () => {
  show(swaps("ready", "pick"));
  act(() => void vi.advanceTimersByTime(600));
  change({ state: swaps("offered", "pick") });
  tap("Accept", 1);
  expect(asked()).toEqual([]);
  // It has nothing to do with the button that was there before.
  tap("Lock in Twitch", 1);
  expect(asked()).toEqual([["champSelectLock", TWITCH]]);
});

test("a lock-in doesn't wait for a spell or a swap", () => {
  const before: RemoteState = swaps("ready", "pick");
  show(before);
  tap("Teams and swaps");
  tap("Swap with Krug");
  act(() => void fireEvent.click(screen.getByRole("button", { name: /Pick order/ })));
  tap("Lock in Twitch");
  expect(asked().map(([action]) => action)).toEqual(["swapAsk", "champSelectLock"]);
  tap("Teams and swaps");
  tap("Jinx");
  expect(asked()).toHaveLength(2);
});
