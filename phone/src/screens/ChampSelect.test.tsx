import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { CHAMPIONS, inSelect, seat } from "../testing/select";
import { button, change, close, said, show, text, titles } from "../testing/show";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

const TWITCH = 29;
const JINX = 222;
const AHRI = 103;
const AATROX = 266;
const MEL = 800;

const pick = (more: Partial<ChampSelectView> = {}, rest: Partial<RemoteState> = {}) =>
  inSelect({ turn: "pick", ...more }, rest);
const ban = (more: Partial<ChampSelectView> = {}) => inSelect({ turn: "ban", ...more });

const tap = (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`there's no "${name}" on: ${text()}`);
  act(() => void fireEvent.click(found));
};
const all = (name: string) => screen.getAllByRole<HTMLButtonElement>("button", { name });
const asked = () =>
  said.flatMap((one) => (one.type === "command" && "value" in one ? [[one.action, one.value]] : []));
const lastId = () => {
  const last = said.at(-1);
  return last?.type === "command" ? last.id : "";
};
const names = () =>
  within(screen.getByRole("region", { name: "All champions" }))
    .getAllByRole("button")
    .map((one) => one.getAttribute("aria-label"));

test("the button names the champion and sends it", () => {
  show(pick());
  expect(titles()).toContain("Pick your champion!");
  expect(button("Choose a champion")?.disabled).toBe(true);

  tap("Twitch");
  expect(asked()).toEqual([["champSelectSelect", TWITCH]]);
  expect(button("Lock in Twitch")?.disabled).toBe(false);
  change({ state: pick({ chosen: TWITCH }) });

  tap("Lock in Twitch");
  expect(asked().at(-1)).toEqual(["champSelectLock", TWITCH]);
  expect(button("Locking in Twitch")?.disabled).toBe(true);
});

test("nothing is banned before the button is pressed", () => {
  show(ban());
  expect(titles()).toContain("Ban a champion!");
  tap("Mel");
  expect(asked()).toEqual([["champSelectSelect", MEL]]);
  tap("Ban Mel");
  expect(asked().at(-1)).toEqual(["champSelectBan", MEL]);
});

test("the last tap wins while a selection is on its way", () => {
  show(pick());
  tap("Twitch");
  tap("Jinx");
  expect(asked()).toEqual([
    ["champSelectSelect", TWITCH],
    ["champSelectSelect", JINX],
  ]);
  // League can still show the first one.
  change({ state: pick({ chosen: TWITCH }) });
  expect(button("Lock in Jinx")).not.toBeNull();
  expect(all("Jinx")[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(all("Twitch")[0]?.getAttribute("aria-pressed")).toBe("false");
  change({ state: pick({ chosen: JINX }) });
  expect(button("Lock in Jinx")).not.toBeNull();
});

test("a champion selected on the PC shows up here", () => {
  show(pick());
  tap("Twitch");
  change({ state: pick({ chosen: AHRI }) });
  expect(button("Lock in Ahri")).not.toBeNull();
});

test("a lock-in on its way can't be replaced", () => {
  show(pick({ chosen: TWITCH }));
  tap("Lock in Twitch");
  tap("Jinx");
  expect(asked()).toEqual([["champSelectLock", TWITCH]]);
  expect(button("Locking in Twitch")).not.toBeNull();
});

test("a champion League doesn't select says so for a pick, but not for a ban", async () => {
  show(ban());
  tap("Mel");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(button("Ban Mel")?.disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  close();

  show(pick());
  tap("Twitch");
  act(() => answered(lastId(), { type: "notConfirmed" }));
  expect(button("Lock in Twitch")?.disabled).toBe(false);
  expect(text()).toContain("League hasn't selected this champion. Check your PC.");
});

test("what can't be chosen stays in the list and says why", () => {
  const mine = [
    seat({ isMe: true }),
    seat({ champion: AHRI, ban: MEL }),
    seat({ champion: AATROX, locked: true }),
  ];
  show(pick({ mine }));
  expect(button("Mel, Banned")?.disabled).toBe(true);
  expect(button("Aatrox, Selected")?.disabled).toBe(true);
  expect(button("Zed, Disabled")?.disabled).toBe(true);
  // Only a wish, so anyone can still take it.
  expect(button("Ahri")?.disabled).toBe(false);
  // One the player doesn't have is only in the way.
  expect(text()).not.toContain("Yasuo");
  close();

  show(ban({ mine }));
  expect(button("Ahri, Ally pick")?.disabled).toBe(true);
  expect(button("Yasuo")?.disabled).toBe(false);
});

test("a champion that was banned meanwhile can't be locked in", () => {
  const theirs = [seat({ ban: TWITCH })];
  show(pick({ chosen: TWITCH, theirs }));
  expect(button("Choose a champion")?.disabled).toBe(true);
});

test("the last five seconds say what happens", () => {
  const at = (more: Partial<ChampSelectView>) => {
    close();
    show(pick({ chosen: TWITCH, remainingMs: 6000, ...more }));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => void vi.advanceTimersByTime(1500));
    return screen.getByRole("alert").textContent;
  };
  expect(at({ late: "lobbyEnds" })).toBe("Lock in now or the lobby ends.");
  expect(at({ late: "locksIn" })).toBe("Twitch will be locked in");
  expect(at({ late: "unknown" })).toBe("Lock in now.");
  expect(at({ late: "locksIn", chosen: null })).toBe("Lock in now.");
  expect(at({ turn: "ban" })).toBe("Ban now, time is almost up.");
});

test("the clock shows the same second as League", () => {
  show(pick({ remainingMs: 14_900 }));
  const clock = () => screen.getByRole("timer").textContent;
  // Plain text, so its digits don't move.
  expect(screen.getByRole("timer").children).toHaveLength(0);
  expect(clock()).toBe("0:14");
  change({ state: pick({ remainingMs: 25_000 }) });
  expect(clock()).toBe("0:25");
  // The last second is a zero there, and the turn isn't over yet.
  change({ state: pick({ remainingMs: 900, chosen: TWITCH }) });
  expect(clock()).toBe("0:00");
  expect(button("Lock in Twitch")?.disabled).toBe(false);
});

test("a turn that starts under the finger isn't tapped", () => {
  const touch = (name: string) => {
    const found = button(name);
    if (found) act(() => void fireEvent.click(found, { detail: 1 }));
  };
  show(pick({ chosen: TWITCH }));
  touch("Lock in Twitch");
  expect(asked()).toEqual([]);
  act(() => void vi.advanceTimersByTime(600));
  change({ state: { ...pick({ chosen: JINX }), moment: "pick-2" } });
  touch("Lock in Jinx");
  expect(asked()).toEqual([]);
  act(() => void vi.advanceTimersByTime(600));
  touch("Lock in Jinx");
  expect(asked()).toEqual([["champSelectLock", JINX]]);
});

test("a lost connection keeps the clock until it runs out", () => {
  show(pick({ chosen: TWITCH, remainingMs: 14_000 }));
  change({ status: "lost" });
  expect(text()).toContain("Pick there if you can.");
  expect(text()).toContain("0:14");
  expect(text()).toContain("Twitch was selectedNot locked in yet.");
  expect(button("Lock in Twitch")).toBeNull();
  act(() => void vi.advanceTimersByTime(14_500));
  expect(titles()).toContain("Lost connection to your PC");
  expect(text()).not.toContain("Pick there if you can.");
});

test("a lock-in that was on its way when the connection broke is left open", () => {
  show(pick({ chosen: TWITCH }));
  tap("Lock in Twitch");
  change({ status: "lost" });
  expect(text()).toContain("Check your PC to see if it's locked in.");
});

test("before the bans, the team sees what the player wants", () => {
  show(inSelect({ turn: "plan" }));
  expect(text()).toContain("Choose a champion");
  tap("Twitch");
  change({ state: inSelect({ turn: "plan", chosen: TWITCH }) });
  expect(text()).toContain("Your team sees Twitch");
  expect(button("Lock in Twitch")).toBeNull();
});

test("a long name isn't broken in the middle", () => {
  const mine = [seat({ name: "Old Thistlewood", spells: { first: 4, second: 7 } })];
  show(inSelect({ turn: "wait", mine }));
  const [name] = screen.getAllByRole("listitem").map((row) => row.querySelector("b"));
  expect(name?.textContent).toBe("Old Thistlewood");
  const words = [...(name?.children ?? [])].map((word) => word.textContent);
  expect(words).toEqual(["Old", "Thistlewood"]);
  expect(name?.dataset.long).toBe("very");
});

test("someone else's turn shows both teams", () => {
  const mine = [
    seat({ name: "Krug", lane: "JUNGLE", doing: "picking" }),
    seat({ champion: TWITCH, lane: "BOTTOM", isMe: true }),
    seat({ lane: "TOP" }),
  ];
  const theirs = [seat({ champion: AATROX, locked: true }), seat()];
  show(inSelect({ turn: "wait", chosen: TWITCH, mine, theirs }));
  expect(titles()).toContain("Krug is picking");
  const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["KrugPicking...", "TwitchBot", "Summoner 3Top", "Aatrox", "Enemy 2"]);

  tap("Choose another champion");
  tap("Jinx");
  expect(asked()).toEqual([["champSelectSelect", JINX]]);
  tap("Back to the teams");
  expect(button("Choose another champion")).not.toBeNull();
});

test("several players at once are a team", () => {
  const two = [seat({ doing: "picking" }), seat({ doing: "picking" })];
  const title = (more: Partial<ChampSelectView>) => {
    close();
    show(inSelect({ turn: "wait", ...more }));
    return titles()[0];
  };
  const me = seat({ isMe: true, champion: TWITCH, locked: true });
  expect(title({ mine: [me, ...two] })).toBe("Your team is picking");
  expect(title({ mine: [me], theirs: two })).toBe("Enemy team is picking");
  expect(title({ mine: [me, seat({ doing: "banning" })], theirs: two })).toBe(
    "Waiting for others",
  );
  expect(button("Choose another champion")).toBeNull();
});

test("only what doesn't work on this patch is on the PC", () => {
  const mine = [seat({ isMe: true, champion: TWITCH, locked: true })];
  const finish = inSelect({ turn: "finish", mine, chosen: TWITCH });
  show(finish);
  expect(titles()).toContain("Prepare your loadout!");
  expect(text()).not.toContain("on your PC.");
  const off = "offThisPatch" as const;
  const without = (...actions: ("champSelectSpells" | "runesPick")[]) => ({
    ...finish.actions,
    ...Object.fromEntries(actions.map((action) => [action, off])),
  });
  change({ state: { ...finish, actions: without("runesPick") } });
  expect(text()).toContain("Change your runes on your PC.");
  change({ state: { ...finish, actions: without("runesPick", "champSelectSpells") } });
  expect(text()).toContain("Change your runes and spells on your PC.");
});

test("the line about the PC is there from the lock-in on", () => {
  const mine = [seat({ isMe: true, champion: TWITCH }), seat({ doing: "picking" })];
  const off = (state: RemoteState): RemoteState => ({
    ...state,
    actions: { ...state.actions, runesPick: "offThisPatch" },
  });
  show(off(inSelect({ turn: "wait", mine })));
  expect(text()).not.toContain("Change your runes");
  const [me, other] = mine;
  if (!me || !other) throw new Error("nobody there");
  change({ state: off(inSelect({ turn: "wait", mine: [{ ...me, locked: true }, other] })) });
  expect(text()).toContain("Change your runes on your PC.");
});

test("the search makes room while the keyboard is up", () => {
  const view = Object.assign(new EventTarget(), { height: window.innerHeight, scale: 1 });
  vi.stubGlobal("visualViewport", view);
  const keyboard = (share: number) => {
    view.height = window.innerHeight * share;
    act(() => void view.dispatchEvent(new Event("resize")));
    return document.documentElement.dataset.typing;
  };
  show(pick());
  // Without a search, it's only the browser's own bar that came or went.
  expect(keyboard(0.6)).toBeUndefined();
  expect(keyboard(1)).toBeUndefined();
  tap("Search");
  expect(keyboard(0.6)).toBe("");
  expect(keyboard(1)).toBeUndefined();
  expect(keyboard(0.6)).toBe("");
  close();
  expect(document.documentElement.dataset.typing).toBeUndefined();
  vi.unstubAllGlobals();
});

test("the search finds a name without its signs", () => {
  show(pick());
  tap("Search");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "kaisa" } });
  expect(button("Kai'Sa")).not.toBeNull();
  expect(button("Twitch")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "xx" } });
  expect(text()).toContain("No champion with that name");
  tap("Close search");
  expect(button("Twitch")).not.toBeNull();
});

test("a search goes on when the player's turn to pick begins", () => {
  show(inSelect({ turn: "wait", chosen: TWITCH }));
  tap("Choose another champion");
  tap("Search");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ji" } });
  change({ state: pick({ chosen: TWITCH }) });
  expect(titles()).toContain("Pick your champion!");
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("ji");
  expect(button("Jinx")).not.toBeNull();
  // Bans are a list of their own.
  change({ state: ban() });
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("the list can show one lane, and the champions played most first", () => {
  show(pick());
  expect(names()).toEqual([
    "Aatrox",
    "Ahri",
    "Jinx",
    "Kai'Sa",
    "Mel",
    "Twitch",
    "Zed, Disabled",
  ]);
  tap("Most mastery first");
  expect(names().slice(0, 2)).toEqual(["Twitch", "Jinx"]);
  tap("Bot");
  const bot = screen.getByRole("region", { name: "Bot champions" });
  expect(within(bot).getAllByRole("button").map((one) => one.getAttribute("aria-label"))).toEqual([
    "Twitch",
    "Jinx",
    "Kai'Sa",
  ]);
});

test("filters without anything to filter by aren't there", () => {
  const bare = CHAMPIONS.map((one) => ({ ...one, lanes: [], mastery: 0 }));
  show(pick({}, { champions: bare }));
  expect(button("Bot")).toBeNull();
  expect(button("Most mastery first")).toBeNull();
  expect(button("Search")).not.toBeNull();
});

test("a favorite this phone can't save says so", () => {
  show(inSelect({ turn: "pick", chosen: 29 }));
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("no room", "QuotaExceededError");
  });
  tap("Add Twitch to favorites");
  full.mockRestore();
  expect(text()).toContain("This phone couldn't save it");
  expect(button("Add Twitch to favorites")).not.toBeNull();
  tap("Add Twitch to favorites");
  expect(text()).not.toContain("This phone couldn't save it");
});

test("bans and picks have their own favorites", () => {
  show(pick({ chosen: TWITCH }));
  tap("Add Twitch to favorites");
  const favorites = screen.getByRole("region", { name: "Favorites" });
  expect(within(favorites).getAllByRole("button")).toHaveLength(1);
  close();

  show(ban({ chosen: MEL }));
  expect(screen.queryByRole("region", { name: "Favorites" })).toBeNull();
  close();

  show(pick({ chosen: TWITCH }));
  tap("Remove Twitch from favorites");
  expect(screen.queryByRole("region", { name: "Favorites" })).toBeNull();
});

test("an unchecked patch is named next to the connection", () => {
  show(pick({}, { early: true }));
  expect(screen.getAllByRole("status")[0]?.textContent).toContain("Unchecked patch");
});

test("Riot names one picture differently", () => {
  show(pick({}, { league: { version: "16.24.848.5056", modes: [] } }));
  const pictures = [...document.querySelectorAll("img")].map((one) => one.src);
  expect(pictures).toContain(
    "https://ddragon.leagueoflegends.com/cdn/16.24.1/img/champion/Kaisa.png",
  );
});

test("a ban that is switched off in the middle of a turn doesn't break the screen", () => {
  const state = ban();
  show(state);
  expect(button("Choose a champion")).not.toBeNull();
  const actions = { ...state.actions, champSelectBan: "offThisPatch" as const };
  change({ state: { ...state, actions } });
  expect(titles()).toContain("Ban a champion!");
  expect(button("Choose a champion")).toBeNull();
  change({ state });
  expect(button("Choose a champion")).not.toBeNull();
});
