import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered, sendCommand } from "../connection/commands";
import { getVarsel } from "../connection/store";
import type { LanesView } from "../protocol/generated/LanesView";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby, modes } from "../testing/desk";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

const solo = {
  queue: 420,
  name: "Ranked Solo/Duo",
  section: "summonersRift",
  lanes: { first: "MIDDLE", second: "TOP" },
};
const aram = { queue: 450, name: "ARAM", section: "aram", lanes: null };
const save = (...favorites: object[]) =>
  localStorage.setItem("favorites", JSON.stringify(favorites));

const home: RemoteState = {
  ...inPhase("noLobby"),
  league: { version: "", modes },
  actions: { lobbyMode: "ready" },
};
const inLobby = (change: Partial<LobbyView>, moment = "lobby-1"): RemoteState => ({
  ...lobby,
  moment,
  league: { version: "", modes },
  lobby: { ...(lobby.lobby as LobbyView), ...change },
  actions: { queueStart: "ready", lobbyMode: "ready", lobbyLanes: "ready", lobbyLeave: "ready" },
});
const withLanes = (first: LanesView["first"], second: LanesView["second"] = null) =>
  inLobby({ lanes: { first, second } });

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const list = () => screen.queryAllByRole("listitem").map((one) => one.textContent);
const star = () => button("Favorite");

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  close();
  localStorage.clear();
  vi.useRealTimers();
});

test("without favorites, the home screen says how to save one", () => {
  show(home);
  expect(text()).toContain("Choose a mode to open a lobby.");
  expect(text()).toContain("Save modes you play a lot");
  expect(button("Edit favorites")).toBeNull();
});

test("a player who was removed from the lobby hears about it", () => {
  show({ ...home, removed: true });
  expect(screen.getByRole("alert").textContent).toBe("You were removed from the lobby");
  change({ state: home });
  expect(screen.queryByRole("alert")).toBeNull();
  // Even when Varsel can't open a lobby itself.
  change({ state: { ...home, removed: true, actions: {} } });
  expect(screen.getByRole("alert").textContent).toBe("You were removed from the lobby");
});

test("favorites are listed with their lanes", () => {
  save(solo, aram);
  show(home);
  expect(text()).toContain("Tap a favorite, or choose a mode.");
  expect(list()).toEqual(["Ranked Solo/DuoMid, Top", "ARAMAll random"]);
});

test("a favorite League doesn't offer now can't be tapped", () => {
  save({ queue: 440, name: "Ranked Flex", section: "summonersRift", lanes: null }, aram);
  show(home);
  expect(list()).toEqual(["Ranked FlexNot available now", "ARAMAll random"]);
  const flex = screen.getByRole<HTMLButtonElement>("button", { name: /^Ranked Flex/ });
  expect(flex.disabled).toBe(true);
});

test("saved favorites that can't be read are left out", () => {
  for (const bad of ["{", "3", "null", '{"queue":420}']) {
    localStorage.setItem("favorites", bad);
    show(home);
    expect(text()).toContain("Save modes you play a lot");
    close();
  }
  save({ queue: "420" }, { ...solo, lanes: { first: "ROAMING", second: null } }, aram);
  show(home);
  expect(list()).toEqual(["ARAMAll random"]);
});

test("a favorite opens its lobby and then sets its lanes", () => {
  save(solo);
  show(home);
  tap(/^Ranked Solo/);
  expect(said).toMatchObject([{ action: "lobbyMode", value: 420, moment: "noLobby-1" }]);
  expect(list()).toEqual(["Ranked Solo/DuoOpening"]);
  // League can say for a moment that the new lobby has no lanes.
  change({ state: inLobby({ lanes: null }) });
  expect(said).toHaveLength(1);
  change({ state: withLanes("BOTTOM", "UTILITY") });
  expect(said).toHaveLength(2);
  expect(said[1]).toMatchObject({ action: "lobbyLanes", value: solo.lanes, moment: "lobby-1" });
  // Only once, whatever the player picks after that.
  change({ state: withLanes("MIDDLE", "TOP") });
  change({ state: withLanes("JUNGLE", "TOP") });
  expect(said).toHaveLength(2);
});

test("lanes that League remembered aren't sent again", () => {
  save(solo);
  show(home);
  tap(/^Ranked Solo/);
  change({ state: withLanes("MIDDLE", "TOP") });
  change({ state: withLanes("JUNGLE", "TOP") });
  expect(said).toHaveLength(1);
});

test.each<[string, () => void]>([
  ["another tap", () => act(() => sendCommand({ action: "lobbyLeave" }))],
  ["another mode", () => change({ state: inLobby({ queue: 450, lanes: null }, "lobby-0") })],
  ["a queue", () => change({ state: inPhase("inQueue") })],
  ["too much time", () => act(() => void vi.advanceTimersByTime(10_000))],
])("the lanes of a favorite are dropped after %s", (_, between) => {
  save(solo);
  show(home);
  tap(/^Ranked Solo/);
  act(() => answered(getVarsel().pending?.id ?? "", { type: "confirmed" }));
  between();
  said.length = 0;
  change({ state: withLanes("BOTTOM", "UTILITY") });
  expect(said).toEqual([]);
});

test("a favorite that didn't open says so", () => {
  save(aram);
  show(home);
  tap(/^ARAM/);
  act(() => vi.advanceTimersByTime(10_000));
  expect(text()).toContain("League hasn't changed the mode. Check your PC.");
  expect(list()).toEqual(["ARAMAll random"]);
});

test("the star saves the mode with its lanes, and takes it back", () => {
  show(withLanes("MIDDLE", "TOP"));
  expect(star()?.getAttribute("aria-pressed")).toBe("false");
  tap("Favorite");
  expect(star()?.getAttribute("aria-pressed")).toBe("true");
  expect(text()).toContain("Saved as a favoriteRanked Solo/Duo, Mid and Top");
  expect(JSON.parse(localStorage.getItem("favorites") ?? "")).toEqual([solo]);
  act(() => vi.advanceTimersByTime(4_000));
  expect(text()).not.toContain("Saved as a favorite");
  // Other lanes are another favorite.
  change({ state: withLanes("FILL") });
  expect(star()?.getAttribute("aria-pressed")).toBe("false");
  change({ state: withLanes("MIDDLE", "TOP") });
  tap("Favorite");
  expect(star()?.getAttribute("aria-pressed")).toBe("false");
  expect(localStorage.getItem("favorites")).toBe("[]");
});

test("a mode without lanes, or with one missing, is saved without them", () => {
  show(withLanes("MIDDLE"));
  tap("Favorite");
  change({ state: inLobby({ queue: 450, mode: "ARAM", lanes: null }) });
  expect(text()).not.toContain("Saved as a favorite");
  tap("Favorite");
  expect(text()).toContain("Saved as a favoriteARAM");
  const saved = JSON.parse(localStorage.getItem("favorites") ?? "");
  expect(saved).toEqual([{ ...solo, lanes: null }, aram]);
});

test("a lobby that Varsel can't open again has no star", () => {
  show(inLobby({ queue: 3140, mode: "Practice Tool" }));
  expect(star()).toBeNull();
});

test("a phone that can't save says so", () => {
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  show(withLanes("MIDDLE", "TOP"));
  tap("Favorite");
  expect(star()?.getAttribute("aria-pressed")).toBe("false");
  expect(text()).toContain("This phone couldn't save it");
  full.mockRestore();
});

test("favorites can be removed one by one", () => {
  save(solo, aram);
  show(home);
  tap("Edit favorites");
  expect(titles()).toEqual(["What are you playing?", "Favorites"]);
  // The rows only take favorites away now.
  expect(screen.queryByRole("button", { name: /^ARAM/ })).toBeNull();
  tap("Remove Ranked Solo/Duo, Mid and Top");
  expect(list()).toEqual(["ARAMAll random"]);
  tap("Remove ARAM");
  expect(list()).toEqual([]);
  expect(titles()).toEqual(["What are you playing?"]);
  expect(text()).toContain("Save modes you play a lot");
});

test("the lanes of a favorite don't wait for the next lobby while the phone sleeps", () => {
  save(solo);
  show(home);
  // The date goes on while a phone sleeps, and its other clock may not.
  const awake = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(awake);
  tap(/^Ranked Solo/);
  act(() => answered(getVarsel().pending?.id ?? "", { type: "confirmed" }));
  vi.setSystemTime(Date.now() + 60_000);
  said.length = 0;
  change({ state: withLanes("BOTTOM", "UTILITY") });
  expect(said).toEqual([]);
});

test("the focus goes back to the button that opened something", () => {
  save(aram);
  show(home);
  const focused = () =>
    document.activeElement?.ariaLabel ??
    document.activeElement?.getAttribute("aria-label") ??
    document.activeElement?.textContent;
  tap("Choose a mode");
  expect(sheet()).toBe("Choose a mode");
  tap("Close");
  expect(focused()).toBe("Choose a mode");
  button("Edit favorites")?.focus();
  tap("Edit favorites");
  tap("Done");
  expect(focused()).toBe("Edit favorites");
  tap("Choose a mode");
  expect(sheet()).toBe("Choose a mode");
  tap("Close");
  expect(focused()).toBe("Choose a mode");
});

test("a phone that can't read anything saved still opens", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("no", "SecurityError");
  });
  show(home);
  expect(titles()[0]).toBe("What are you playing?");
});
