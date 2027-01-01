import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import { getVarsel } from "../connection/store";
import type { ActionStatus } from "../protocol/generated/ActionStatus";
import type { Lane } from "../protocol/generated/Lane";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { MemberView } from "../protocol/generated/MemberView";
import type { RefuseReason } from "../protocol/generated/RefuseReason";
import { lobby, modes } from "../testing/desk";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

const me: MemberView = {
  player: "1",
  name: "T7SEN",
  icon: 29,
  lanes: ["MIDDLE", "TOP"],
  isLeader: true,
  isMe: true,
  canInvite: true,
};
const kestrel: MemberView = {
  player: "2",
  name: "Kestrel",
  icon: null,
  lanes: ["BOTTOM", "UTILITY"],
  isLeader: false,
  isMe: false,
  canInvite: true,
};

/** The usual lobby, with something changed. */
const lobbyWith = (change: Partial<LobbyView>, queueStart: ActionStatus = "notNow") => ({
  ...lobby,
  lobby: { ...(lobby.lobby as LobbyView), members: [me], ...change },
  actions: { queueStart },
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

test("everyone in the lobby is listed, with the leader and the player marked", () => {
  show(lobbyWith({ members: [me, kestrel, { ...kestrel, name: "" }] }, "ready"));
  const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["T7SENParty leader", "Kestrel", "Player"]);
});

test("everyone's lanes are icons below their names", () => {
  const fill = { ...kestrel, name: "Old Moss", lanes: ["FILL" as const] };
  show(lobbyWith({ members: [me, kestrel, fill] }, "ready"));
  const lanes = screen.getAllByRole("listitem").map((row) =>
    within(row)
      .queryAllByRole("img")
      .map((lane) => lane.getAttribute("alt")),
  );
  expect(lanes).toEqual([["Mid", "Top"], ["Bot", "Support"], ["Fill"]]);
});

test("a profile picture fits League's version, and a plain figure takes its place if it's missing", () => {
  const state = lobbyWith({}, "ready");
  const picture = () => document.querySelector("li img[src*=profileicon]");
  const league = { version: "16.24.848.5056", modes: [] };
  show({ ...state, league });
  expect(picture()?.getAttribute("src")).toBe(
    "https://ddragon.leagueoflegends.com/cdn/16.24.1/img/profileicon/29.png",
  );
  fireEvent.error(picture() as Element);
  expect(picture()).toBeNull();
  close();
  show(state);
  expect(picture()).toBeNull();
});

test("Find match starts the queue once", () => {
  show(lobbyWith({}, "ready"));
  fireEvent.click(button("Find match") as HTMLElement);
  expect(button("Find match")).toBeNull();
  expect(button("Starting")?.disabled).toBe(true);
  fireEvent.click(button("Starting") as HTMLElement);
  expect(said).toMatchObject([{ type: "command", action: "queueStart", moment: "lobby-1" }]);
});

test("a player who isn't leader sees why the queue can't start", () => {
  const members = [{ ...kestrel, isLeader: true }, { ...me, isLeader: false }];
  show(lobbyWith({ members, isLeader: false, blocks: [{ type: "notLeader" }] }));
  expect(text()).toContain("Waiting for Kestrel");
  expect(text()).toContain("Only the leader can start");
  expect(button("Find match")).toBeNull();
});

test("without the leader's name, the lobby still says who it waits for", () => {
  show(lobbyWith({ members: [], isLeader: false, blocks: [{ type: "notLeader" }] }));
  expect(text()).toContain("Waiting for the party leader");
});

test("penalty shows its time left", () => {
  show(lobbyWith({ blocks: [{ type: "penalty", remainingMs: 272_000 }] }));
  expect(text()).toContain("Queue penalty");
  expect(text()).toContain("4:32");
  act(() => vi.advanceTimersByTime(3000));
  expect(text()).toContain("4:29");
  expect(button("Find match")).toBeNull();
});

test("a penalty of over an hour is readable", () => {
  show(lobbyWith({ blocks: [{ type: "penalty", remainingMs: 3_725_000 }] }));
  expect(text()).toContain("1:02:05");
});

test("another reason takes the place of the button", () => {
  show(lobbyWith({ blocks: [{ type: "other", text: "Your group is too big for this mode." }] }));
  expect(text()).toContain("Your group is too big for this mode.");
  expect(button("Find match")).toBeNull();
});

test("a reason from the last try doesn't stop the next one", () => {
  show(lobbyWith({ blocks: [{ type: "other", text: "Something went wrong." }] }, "ready"));
  expect(text()).toContain("Something went wrong.");
  expect(button("Find match")?.disabled).toBe(false);
});

test("without a reason, the button waits", () => {
  show(lobbyWith({}));
  expect(button("Find match")?.disabled).toBe(true);
});

test("Find match works as soon as it lights up", () => {
  show(lobbyWith({}));
  act(() => vi.advanceTimersByTime(1000));
  change({ state: lobbyWith({}, "ready") });
  // A finger, unlike a keyboard, has a `detail`.
  fireEvent.click(button("Find match") as HTMLElement, { detail: 1 });
  expect(getVarsel().pending).not.toBeNull();
});

test("a queue that still can't start after a while sends the player to the PC", () => {
  show(lobbyWith({}));
  act(() => vi.advanceTimersByTime(2_900));
  expect(text()).not.toContain("League can't start this queue.");
  act(() => vi.advanceTimersByTime(200));
  expect(text()).toContain("League can't start this queue. Look at your PC to see why.");
  expect(button("Find match")).toBeNull();
  change({ state: lobbyWith({}, "ready") });
  expect(button("Find match")?.disabled).toBe(false);
});

test("a command that's off on this patch sends the player to the PC", () => {
  show(lobbyWith({}, "offThisPatch"));
  expect(text()).toContain("Not working on this patch, use your PC.");
  expect(button("Find match")).toBeNull();
});

test("a tap that League didn't confirm says so, and can be tried again", () => {
  show(lobbyWith({}, "ready"));
  fireEvent.click(button("Find match") as HTMLElement);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByRole("alert").textContent).toBe(
    "League hasn't confirmed this yet. Check your PC.",
  );
  expect(button("Find match")?.disabled).toBe(false);
});

test.each<[RefuseReason, string]>([
  ["actionOff", "Not working on this patch, use your PC."],
  ["notAllowedNow", "League didn't allow this. Check your PC."],
  ["clientError", "League didn't allow this. Check your PC."],
  ["leagueClosed", "League isn't open on your PC."],
])("a refused tap says why: %s", (reason, why) => {
  show(lobbyWith({}, "ready"));
  fireEvent.click(button("Find match") as HTMLElement);
  act(() => answered(getVarsel().pending?.id ?? "", { type: "refused", reason }));
  expect(screen.getByRole("alert").textContent).toBe(why);
});

// Lanes

const lanesOff = "Changing lanes doesn't work on this patch";
const box = (name: RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const tap = (name: RegExp) => fireEvent.click(box(name));

/** A lobby with these lanes, which can be changed. */
const withLanes = (first: Lane | null, second: Lane | null, isLeader = true) => {
  const state = lobbyWith({ lanes: { first, second }, isLeader }, "ready");
  return { ...state, actions: { ...state.actions, lobbyLanes: "ready" as const } };
};

const changeMode = () => screen.queryByRole("button", { name: /, change mode$/ });

/** What the two boxes in the open sheet say. */
const chosen = () => {
  const sheet = within(screen.getByRole("dialog"));
  return [/^First lane/, /^Second lane/].map((name) =>
    sheet.getByRole("button", { name }).textContent?.replace(/^\w+ lane/, ""),
  );
};

test("the player's lanes open a sheet where they can be changed", () => {
  show(withLanes("MIDDLE", "TOP"));
  expect(screen.queryByRole("dialog")).toBeNull();
  tap(/^Second lane: Top/);
  expect(chosen()).toEqual(["Mid", "Top"]);
  tap(/^Support/);
  expect(chosen()).toEqual(["Mid", "Support"]);
  tap(/^Done/);
  const value = { first: "MIDDLE", second: "UTILITY" };
  expect(said).toMatchObject([{ type: "command", action: "lobbyLanes", value, moment: "lobby-1" }]);
  expect(box(/^Sending/).disabled).toBe(true);
  act(() => answered(getVarsel().pending?.id ?? "", { type: "confirmed" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("picking the other box's lane swaps them", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Top/);
  expect(chosen()).toEqual(["Top", "Mid"]);
});

test("Fill first needs no second lane", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Fill/);
  expect(chosen()).toEqual(["Fill", "Not needed"]);
  expect(text()).toContain("With Fill, League picks your lane for you.");
  tap(/^Done/);
  expect(said).toMatchObject([{ value: { first: "FILL", second: null } }]);
});

test("taking Fill back brings the second lane back", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Fill/);
  tap(/^Jungle/);
  expect(chosen()).toEqual(["Jungle", "Top"]);
});

test("a missing lane has to be picked before Done", () => {
  show(withLanes(null, null));
  tap(/^First lane: not picked/);
  expect(box(/^Done/).disabled).toBe(true);
  tap(/^Jungle/);
  // The next tap fills the box that is still empty.
  tap(/^Top/);
  expect(chosen()).toEqual(["Jungle", "Top"]);
  expect(box(/^Done/).disabled).toBe(false);
});

test("Done without a change sends nothing", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Done/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(said).toEqual([]);
});

test("lanes League didn't confirm say so in the lobby", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Jungle/);
  tap(/^Done/);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(
    "League hasn't changed your lanes. Check your PC.",
  );
});

test.each<[Lane | null, Lane | null, string]>([
  ["MIDDLE", null, "Pick a second lane"],
  [null, "MIDDLE", "Pick a first lane"],
  [null, null, "Pick your lanes"],
])("a missing lane takes the place of Find match: %s, %s", (first, second, words) => {
  show(withLanes(first, second));
  expect(button("Find match")).toBeNull();
  expect(button(words)?.disabled).toBe(true);
});

test("Fill alone is enough to find a match", () => {
  show(withLanes("FILL", null));
  expect(button("Find match")?.disabled).toBe(false);
  expect(text()).toContain("None");
});

test("a mode without lanes shows none", () => {
  show(lobbyWith({ queue: 450, mode: "ARAM" }, "ready"));
  expect(screen.queryByRole("button", { name: /lane/i })).toBeNull();
  expect(button("Find match")?.disabled).toBe(false);
});

test("tapping outside the lanes, or Escape, changes nothing", () => {
  const ways = [
    (sheet: HTMLElement) => fireEvent.click(sheet),
    // What the browser does with Escape and with Android's back button.
    (sheet: HTMLElement) => fireEvent(sheet, new Event("close")),
  ];
  for (const leave of ways) {
    show(withLanes("MIDDLE", "TOP"));
    tap(/^First lane: Mid/);
    tap(/^Jungle/);
    leave(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(box(/^First lane: Mid/)).not.toBeNull();
    expect(said).toEqual([]);
    close();
  }
});

test("the lanes close when the mode no longer has them", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  change({ state: lobbyWith({ queue: 450, mode: "ARAM" }, "ready") });
  expect(screen.queryByRole("dialog")).toBeNull();
  change({ state: withLanes("MIDDLE", "TOP") });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the warning goes away when League follows late", () => {
  const state = withLanes("MIDDLE", "TOP");
  show(state);
  tap(/^First lane: Mid/);
  tap(/^Jungle/);
  tap(/^Done/);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.queryByRole("alert")).not.toBeNull();
  change({ state: withLanes("JUNGLE", "TOP") });
  expect(screen.queryByRole("alert")).toBeNull();
  // A later change on the PC has nothing to do with that tap.
  change({ state: withLanes("BOTTOM", "TOP") });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("there's no warning when the answer is lost but the lanes have changed", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  tap(/^Jungle/);
  tap(/^Done/);
  change({ state: withLanes("JUNGLE", "TOP") });
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("with Fill first, both boxes open the sheet at the first lane", () => {
  show(withLanes("FILL", null));
  tap(/^Second lane: Not needed/);
  tap(/^Jungle/);
  expect(chosen()).toEqual(["Jungle", "Pick one"]);
  tap(/^Top/);
  expect(chosen()).toEqual(["Jungle", "Top"]);
});

test("Done without a tap sends nothing, even if the lanes changed on the PC meanwhile", () => {
  show(withLanes("MIDDLE", "TOP"));
  tap(/^First lane: Mid/);
  change({ state: withLanes("JUNGLE", "UTILITY") });
  tap(/^Done/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(said).toEqual([]);
});

test("a missing lane that can't be picked here doesn't promise a queue", () => {
  const state = withLanes("MIDDLE", null);
  show({ ...state, actions: { queueStart: "ready", lobbyLanes: "offThisPatch" } });
  expect(text()).toContain("Use your PC for that.");
  expect(text()).not.toContain("You can still queue here.");
});

// Changing the mode

const choosing = (change: Partial<LobbyView> = {}) => {
  const state = lobbyWith(change, "ready");
  const actions = { ...state.actions, lobbyMode: "ready" as const };
  return { ...state, league: { version: "", modes }, actions };
};

test("the mode the lobby already has just goes back", () => {
  show(choosing());
  fireEvent.click(changeMode() as HTMLElement);
  expect(sheet()).toBe("Choose a mode");
  const now = screen.getByRole("button", { pressed: true });
  expect(now.textContent).toContain("Ranked Solo/Duo");
  fireEvent.click(now);
  expect(sheet()).toBeUndefined();
  expect(said).toEqual([]);
});

test("a mode League didn't confirm says so in the lobby", () => {
  show(choosing());
  fireEvent.click(changeMode() as HTMLElement);
  tap(/^ARAM/);
  expect(said).toMatchObject([{ action: "lobbyMode", value: 450, moment: "lobby-1" }]);
  act(() => vi.advanceTimersByTime(10_000));
  expect(sheet()).toBeUndefined();
  expect(screen.getByRole("alert").textContent).toBe(
    "League hasn't changed the mode. Check your PC.",
  );
});

test("the mode screen closes when the mode can't be changed anymore", () => {
  show(choosing());
  fireEvent.click(changeMode() as HTMLElement);
  const joined = choosing({ members: [me, kestrel] });
  change({ state: { ...joined, actions: { ...joined.actions, lobbyMode: "notNow" } } });
  expect(sheet()).toBeUndefined();
  expect(changeMode()).toBeNull();
  expect(text()).toContain("Change the mode on your PC while you're in a group.");
});

test("only the leader hears about changing the mode", () => {
  const members = [{ ...kestrel, isLeader: true }, { ...me, isLeader: false }];
  show(lobbyWith({ members, isLeader: false, blocks: [{ type: "notLeader" }] }));
  expect(changeMode()).toBeNull();
  expect(text()).not.toContain("Change the mode");
  const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["KestrelParty leader", "T7SEN"]);
});

test("a mode Varsel knows goes by the name players use", () => {
  show(lobbyWith({ queue: 400, mode: "Normal" }, "ready"));
  expect(titles()[0]).toBe("Draft Pick");
  close();
  show(lobbyWith({ queue: null, mode: "Unknown mode" }, "ready"));
  expect(titles()[0]).toBe("Unknown mode");
});

test("lobby changes that are off on this patch say so, and the queue still works", () => {
  const state = withLanes("MIDDLE", "TOP");
  const off = "offThisPatch" as const;
  const actions = { queueStart: "ready" as const, lobbyLanes: off };
  show({ ...state, actions: { ...actions, lobbyMode: off } });
  expect(text()).toContain("Lobby changes don't work on this patch");
  expect(changeMode()).toBeNull();
  expect(screen.queryByRole("button", { name: /lane/i })).toBeNull();
  expect(text()).toContain("Mid");
  expect(button("Find match")?.disabled).toBe(false);
  close();
  show({ ...state, actions: { ...actions, lobbyMode: "ready" } });
  expect(text()).toContain(lanesOff);
  expect(changeMode()).not.toBeNull();
});

// What takes the place of Find match

test("only the first reason takes the button's place, and the others move up", () => {
  const blocks = [
    { type: "penalty" as const, remainingMs: 60_000 },
    { type: "other" as const, text: "Someone in your group isn't ready." },
  ];
  show(lobbyWith({ blocks }));
  const slot = document.querySelector("[data-slot]");
  expect(slot?.textContent).toContain("Queue penalty");
  expect(slot?.textContent).not.toContain("isn't ready");
  expect(text()).toContain("Someone in your group isn't ready.");
});
