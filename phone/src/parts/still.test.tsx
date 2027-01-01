import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby, match, modes, queue } from "../testing/desk";
import { change, close, said, show, titles } from "../testing/show";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  close();
  vi.useRealTimers();
});

/** A finger, unlike `click`, which a keyboard or a screen reader can also cause. */
const touch = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }), { detail: 1 });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const league = { version: "16.24.1", modes };
const noLobby: RemoteState = {
  ...inPhase("noLobby"),
  league,
  actions: { lobbyMode: "ready", queueStart: "ready" },
};
const player = { icon: null, lanes: [], canInvite: true };
const group = {
  ...lobby,
  lobby: {
    ...(lobby.lobby as NonNullable<RemoteState["lobby"]>),
    members: [
      { ...player, player: "1", name: "T7SEN", isLeader: true, isMe: true },
      { ...player, player: "2", name: "Kestrel", isLeader: false, isMe: false },
    ],
  },
  actions: { queueStart: "ready", lobbyKick: "ready" },
} satisfies RemoteState;

test("a double tap doesn't kick anyone", () => {
  show(group);
  touch(/Kestrel/);
  touch("Kick from lobby");
  expect(screen.queryByText("Kick Kestrel from the lobby?")).toBeNull();
  wait(500);
  touch("Kick from lobby");
  touch("Kick");
  expect(said).toEqual([]);
  wait(500);
  touch("Kick");
  expect(said).toMatchObject([{ action: "lobbyKick", value: "2" }]);
});

test("a double tap doesn't choose a mode or remove a favorite", () => {
  const favorites = modes.slice(0, 2).map((mode) => ({ ...mode, lanes: null }));
  localStorage.setItem("favorites", JSON.stringify(favorites));
  show(noLobby);
  touch("Choose a mode");
  // The one in the sheet, and not the favorite behind it.
  const sheet = screen.getByRole("dialog");
  fireEvent.click(within(sheet).getByRole("button", { name: /^Swiftplay/ }), { detail: 1 });
  expect(said).toEqual([]);
  wait(500);
  touch("Close");
  touch("Edit favorites");
  touch("Remove ARAM");
  expect(localStorage.getItem("favorites")).toContain("ARAM");
  wait(500);
  touch("Remove ARAM");
  expect(localStorage.getItem("favorites")).not.toContain("ARAM");
  // The next one is under the finger now.
  touch("Remove Swiftplay");
  expect(localStorage.getItem("favorites")).toContain("Swiftplay");
  wait(500);
  touch("Remove Swiftplay");
  expect(localStorage.getItem("favorites")).toBe("[]");
});

test("a tap that was meant for the screen before does nothing", () => {
  show(queue);
  touch("Cancel queue");
  expect(said).toEqual([]);
  wait(500);
  // The match is found just as the player taps Cancel queue.
  change({ state: match });
  touch("Decline");
  expect(said).toEqual([]);
  change({ state: lobby });
  touch("Find match");
  expect(said).toEqual([]);
  wait(500);
  touch("Find match");
  expect(said).toMatchObject([{ action: "queueStart" }]);
});

test("Accept never waits", () => {
  show(queue);
  change({ state: match });
  touch("Accept");
  expect(said).toMatchObject([{ action: "readyAccept" }]);
  expect(titles()).toEqual(["Match found"]);
});
