import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LinkStatus } from "../connection/store";
import { inPhase } from "../testing/desk";
import { button, change, close, said, show, text, titles } from "../testing/show";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

test.each<[LinkStatus, string, string]>([
  ["connecting", "Connecting to your PC", "Connecting"],
  ["pcOffline", "Can't reach your PC", "PC not connected"],
  ["lost", "Lost connection to your PC", "PC not connected"],
  ["relayFull", "Varsel is full right now", "PC not connected"],
  ["unpaired", "This phone was removed", "Not paired"],
])("without the PC, the screen says why: %s", (status, title, pill) => {
  show(null, { status });
  expect(titles()).toEqual([title]);
  expect(text()).toContain(pill);
  expect(text()).not.toContain("PC connected");
});

test("a removed phone is asked to pair again, and an old Varsel says which side to update", () => {
  const pair = vi.fn();
  const removed = show(null, { status: "unpaired" }, pair);
  expect(text()).toContain("Someone removed it in Varsel on Desk PC. Pair it again to use it.");
  fireEvent.click(button("Pair again") as HTMLElement);
  expect(pair).toHaveBeenCalledOnce();
  removed.unmount();

  const phone = show(null, { status: "updateNeeded", update: "phone" });
  expect(titles()).toEqual(["Update Varsel on this phone"]);
  expect(button("Update now")).not.toBeNull();
  phone.unmount();

  show(null, { status: "updateNeeded", update: "pc" });
  expect(titles()).toEqual(["Update Varsel on your PC"]);
  expect(button("Update now")).toBeNull();
});

test("while Varsel is full, the time to the next try counts down", () => {
  show(null, { status: "relayFull", retryAt: performance.now() + 872_000 });
  expect(text()).toContain("14:32");
  act(() => vi.advanceTimersByTime(32_000));
  expect(text()).toContain("14:00");
});

test("Back to lobby warns about honoring on the honor screen, and not on the results screen", () => {
  const warning = "Going back skips honoringYou can't honor anyone after that.";
  show({ ...inPhase("honor"), actions: { lobbyReturn: "ready" } });
  expect(text()).toContain(warning);
  fireEvent.click(button("Back to lobby") as HTMLElement);
  expect(said).toMatchObject([{ type: "command", action: "lobbyReturn", moment: "honor-1" }]);
  close();

  show({ ...inPhase("afterGame"), actions: { lobbyReturn: "ready" } });
  expect(button("Back to lobby")?.disabled).toBe(false);
  expect(text()).not.toContain(warning);
});

const twitch = { id: 29, name: "Twitch", alias: "Twitch" };
const game = {
  champion: twitch,
  lane: "BOTTOM",
  mode: "Ranked Flex",
  elapsedMs: 872_000,
  over: false,
} as const;

test("a game shows the champion and how long it's been", () => {
  show({ ...inPhase("inGame"), game });
  expect(text()).toContain("TwitchBot, Ranked Flex");
  expect(screen.getByRole("timer").textContent).toBe("14:32");
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByRole("timer").textContent).toBe("14:35");
});

test("once it's over, its time stands still", () => {
  for (const phase of ["honor", "afterGame"] as const) {
    show({ ...inPhase(phase), game: { ...game, elapsedMs: 1_868_000, over: true } });
    act(() => vi.advanceTimersByTime(3000));
    expect(text()).toContain("Twitch");
    expect(screen.getByLabelText("Game length").textContent).toBe("31:08");
    close();
  }
});

test("a game that Varsel only saw the end of shows the PC instead", () => {
  const unseen = { champion: null, lane: null, mode: null, elapsedMs: null, over: false };
  show({ ...inPhase("inGame"), game: unseen });
  expect(text()).toContain("Desk PCIn a game");
  expect(screen.queryByRole("timer")).toBeNull();
  close();
  // Known since League came back, but not since when.
  show({ ...inPhase("inGame"), game: { ...unseen, mode: "Arena", elapsedMs: 60_000 } });
  expect(text()).toContain("ArenaDesk PC");
  expect(screen.getByRole("timer").textContent).toBe("1:00");
});

test("a phone that may only watch says so", () => {
  show({ ...inPhase("noLobby"), watchOnly: true });
  expect(text()).toContain("This phone can only watch");
  change({ state: inPhase("noLobby") });
  expect(text()).not.toContain("This phone can only watch");
});
