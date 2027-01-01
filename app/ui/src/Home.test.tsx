import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LobbyView } from "../../../phone/src/protocol/generated/LobbyView";
import type { SeatView } from "../../../phone/src/protocol/generated/SeatView";
import type { LeagueNow } from "./App";
import { Home } from "./Home";
import type { View } from "./pc";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));

const ALERTS = { matchFound: true, invites: true, turns: true };
const view: View = {
  status: {
    phase: "lobby",
    relay: "connected",
    phonesConnected: 1,
    awake: false,
    playing: false,
    summary: "",
  },
  phones: [{ id: "id-1", name: "My phone", connected: true, alerts: ALERTS, lastSeen: null }],
  pairing: null,
};
const member = (name: string, change = {}) => ({
  player: name,
  name,
  icon: 29,
  lanes: ["MIDDLE", "TOP"],
  isLeader: false,
  isMe: false,
  ...change,
});
const lobby = {
  queue: 420,
  members: [member("Kestrel", { isLeader: true, isMe: true })],
} as unknown as LobbyView;
const seat = (change: Partial<SeatView>) =>
  ({ name: "", champion: null, lane: null, locked: false, isMe: false, doing: null, ...change }) as SeatView;

let league: LeagueNow;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["performance", "setTimeout", "setInterval"] });
  league = {
    version: "16.25.848",
    lobby: null,
    queue: null,
    readyCheck: null,
    champSelect: null,
    champions: [
      { id: 103, name: "Ahri", alias: "Ahri" },
      { id: 9, name: "Fiddlesticks", alias: "FiddleSticks" },
    ],
    game: null,
    activity: [],
    receivedAt: performance.now(),
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const done = {
  opener: { opening: false, error: undefined, open: vi.fn() },
  onCrash: vi.fn(),
  onSurvey: vi.fn(),
  onPhones: vi.fn(),
  onPair: vi.fn(),
};
const show = (phase: string, change: Partial<LeagueNow> = {}, more = {}) => {
  league = { ...league, ...change };
  const status = { ...view.status, phase };
  return render(
    <Home view={{ ...view, status }} league={league} crash={null} survey={false} {...done} {...more} />,
  );
};
const text = () => document.body.textContent;
const pictures = () => [...document.querySelectorAll("img:not(.lane)")].map((one) => one.getAttribute("src"));
const clock = () => {
  const timer = screen.getByRole("timer");
  // Plain text, so its digits don't move.
  expect(timer.querySelectorAll("i")).toHaveLength(0);
  return timer.textContent;
};

test("a lobby shows who's in it, their lanes and the open spots", () => {
  show("lobby", { lobby });
  expect(text()).toContain("1 of 2 players");
  expect(text()).toContain("Kestrel");
  expect(text()).toContain("Party leader");
  expect(screen.getAllByText("Open spot")).toHaveLength(1);
  expect(pictures()).toEqual([
    "https://ddragon.leagueoflegends.com/cdn/16.25.1/img/profileicon/29.png",
  ]);
});

test("a mode that Varsel doesn't know has no made-up number of spots", () => {
  show("lobby", { lobby: { ...lobby, queue: 99_999 } });
  expect(text()).toContain("1 player");
  expect(screen.queryByText("Open spot")).toBeNull();
});

test("the queue's clock goes on by itself", () => {
  show("inQueue", { lobby, queue: { elapsedMs: 65_000, estimateMs: 130_000 } as LeagueNow["queue"] });
  expect(clock()).toBe("1:05");
  expect(text()).toContain("Estimated: 2:10");
  act(() => void vi.advanceTimersByTime(2000));
  expect(clock()).toBe("1:07");
});

test("a found match shows the time left to answer", () => {
  const readyCheck = { answer: "none", remainingMs: 8000 } as LeagueNow["readyCheck"];
  show("matchFound", { lobby, readyCheck });
  expect(clock()).toBe("0:08");
  expect(text()).toContain("left to accept");
  cleanup();
  show("matchFound", { readyCheck: { ...readyCheck, answer: "accepted" } as LeagueNow["readyCheck"] });
  expect(text()).toContain("until it starts");
});

test("champion select shows the team and whose turn it is", () => {
  const mine = [
    seat({ champion: 103, lane: "MIDDLE", locked: true, isMe: true }),
    seat({ champion: 9, lane: "JUNGLE" }),
    seat({ name: "Juniper", lane: "TOP", doing: "picking" }),
  ];
  const champSelect = { turn: "pick", mine, theirs: [], remainingMs: 20_000, totalMs: 30_000 };
  show("champSelect", { champSelect: champSelect as unknown as LeagueNow["champSelect"] });
  expect(text()).toContain("Juniper is picking");
  expect(text()).toContain("Picking...");
  expect(text()).toContain("Ahri");
  expect(pictures().map((one) => one?.split("/").at(-1))).toEqual(["Ahri.png", "Fiddlesticks.png"]);
});

test("a game shows the champion and how long it's been", () => {
  const champion = { id: 103, name: "Ahri", alias: "Ahri" };
  show("inGame", {
    game: { champion, lane: "MIDDLE", mode: "Draft Pick", elapsedMs: 754_000 } as LeagueNow["game"],
  });
  expect(clock()).toBe("12:34");
  expect(text()).toContain("AhriMid, Draft Pick");
});

test("a game that Varsel only saw the end of has no card with holes in it", () => {
  show("inGame", { game: null });
  expect(screen.queryByRole("timer")).toBeNull();
  expect(text()).toContain("Recent activity");
});

test("what happened is there with the time and who did it", () => {
  const at = new Date(2026, 0, 5, 9, 7).getTime();
  const activity = [
    { id: 2, at, text: "Match accepted", fromPhone: true },
    { id: 1, at, text: "Match found", fromPhone: false },
  ];
  show("noLobby", { activity });
  const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["09:07Match acceptedFrom your phone", "09:07Match found"]);
});

test("there are only as many rows as there's room for", () => {
  const activity = Array.from({ length: 20 }, (_, id) => ({ id, at: 0, text: "x", fromPhone: false }));
  const rows = () => screen.getAllByText("x").length;
  show("noLobby", { activity });
  expect(rows()).toBe(9);
  cleanup();
  show("lobby", { activity, lobby });
  expect(rows()).toBe(3);
  cleanup();
  show("leagueClosed", { activity });
  expect(rows()).toBe(7);
});

test("a new player sees what the list is for", () => {
  show("noLobby");
  expect(text()).toContain("What you do in League shows up here.");
});

test("a question only comes up while nothing else is going on", async () => {
  show("inQueue", {}, { survey: true });
  expect(text()).not.toContain("How is Varsel working for you?");
  cleanup();
  show("noLobby", {}, { survey: true });
  await userEvent.click(screen.getByRole("button", { name: "Answer" }));
  expect(done.onSurvey).toHaveBeenLastCalledWith(true);
  await userEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(done.onSurvey).toHaveBeenLastCalledWith(false);
});

test("a crash comes before a question", () => {
  show("noLobby", {}, { survey: true, crash: Date.now() });
  expect(text()).toContain("Varsel had to restart");
  expect(text()).not.toContain("How is Varsel working for you?");
});
