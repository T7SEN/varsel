import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Phase } from "./protocol/generated/Phase";
import { ring } from "./sound";
import { Desk, inPhase, lobby, match, modes, newest, queue } from "./testing/desk";
import { open, shut, tap } from "./testing/open";
import { bePhone } from "./testing/phone";
import { allowUpdate, holdUpdate } from "./updates";

vi.mock("./updates");
vi.mock("./sound");

let desk: Desk;
const stop = vi.fn();
const allowed = () => vi.mocked(allowUpdate).mock.lastCall?.[0];

beforeEach(async () => {
  desk = new Desk();
  bePhone("android");
  vi.mocked(ring).mockReturnValue(stop);
  await open({ pcs: [desk.pc], asked: true });
});
afterEach(() => {
  shut();
  vi.clearAllMocks();
});

const connect = (state = lobby) => act(async () => void desk.open(state));
const say = (message: object) => act(async () => newest().say(message));

test.each<[Phase, boolean]>([
  ["leagueClosed", true],
  ["noLobby", true],
  ["lobby", true],
  ["honor", true],
  ["afterGame", true],
  ["inQueue", false],
  ["matchFound", false],
  ["champSelect", false],
  ["inGame", false],
  ["unsupported", false],
])("in %s, a new version may take over: %s", async (phase, may) => {
  expect(allowed()).toBe(false);
  await connect(inPhase(phase));
  expect(allowed()).toBe(may);
});

test("a new version waits for a tap that is still on its way", async () => {
  await connect();
  await tap("Find match");
  expect(allowed()).toBe(false);
});

test("a new version waits until a favorite has its lanes", async () => {
  const lanes = { first: "TOP", second: "MIDDLE" };
  const favorite = { queue: 420, name: "Ranked Solo/Duo", section: "summonersRift", lanes };
  localStorage.setItem("favorites", JSON.stringify([favorite]));
  const league = { version: "16.24.1", modes };
  await connect({ ...inPhase("noLobby"), league, actions: { lobbyMode: "ready" } });
  fireEvent.click(screen.getByRole("button", { name: /Ranked Solo/ }));
  const [command] = newest().commands();
  await say({ type: "result", id: command?.id, outcome: { type: "confirmed" } });
  expect(allowed()).toBe(false);
  const opened = { ...lobby, lobby: { ...lobby.lobby, lanes }, actions: { lobbyLanes: "ready" } };
  await say({ type: "snapshot", seq: 1, state: opened });
  await say({ type: "snapshot", seq: 2, state: opened });
  expect(allowed()).toBe(true);
});

test("a new version waits while the modes are open", async () => {
  const closed = vi.fn();
  vi.mocked(holdUpdate).mockReturnValue(closed);
  const league = { version: "16.24.1", modes };
  await connect({ ...lobby, league, actions: { lobbyMode: "ready" } });
  expect(holdUpdate).not.toHaveBeenCalled();
  await tap("Ranked Solo/Duo, change mode");
  expect(holdUpdate).toHaveBeenCalledOnce();
  await tap("Close");
  expect(closed).toHaveBeenCalledOnce();
});

test("a new version waits while someone is picked or invited", async () => {
  const pick = { champion: null, lane: null, spells: null, runes: null, skin: null };
  const picks = { ...lobby, lobby: { ...lobby.lobby, picks: [pick, pick] } };
  const actions = { lobbyPicks: "ready", lobbyInvite: "ready" };
  await connect({ ...picks, actions } as typeof lobby);
  const open = { "First pick: not chosen. Change": "Back", "Invite friends": "Close" };
  for (const [name, leave] of Object.entries(open)) {
    const closed = vi.fn();
    vi.mocked(holdUpdate).mockReset().mockReturnValue(closed);
    await tap(name);
    expect(holdUpdate, name).toHaveBeenCalledOnce();
    await tap(leave);
    expect(closed, name).toHaveBeenCalledOnce();
  }
});

test("a new version waits while the settings are open or the connection is gone", async () => {
  await connect();
  await tap("Settings");
  expect(allowed()).toBe(false);
  await tap("Back");
  expect(allowed()).toBe(true);
  await act(async () => newest().drop());
  expect(allowed()).toBe(false);
});

test("a phone that is too old for its PC takes the new version right away", async () => {
  await act(async () => void desk.meet());
  await say({ type: "updateNeeded", side: "pc" });
  expect(allowed()).toBe(false);
  await say({ type: "updateNeeded", side: "phone" });
  expect(allowed()).toBe(true);
});

test("a found match rings until it's answered", async () => {
  await connect(queue);
  expect(ring).not.toHaveBeenCalled();
  await say({ type: "snapshot", seq: 1, state: match });
  expect(ring).toHaveBeenCalledExactlyOnceWith("match-1");
  expect(stop).not.toHaveBeenCalled();
  const answered = { ...match, readyCheck: { remainingMs: 9000, answer: "accepted" } };
  await say({ type: "snapshot", seq: 2, state: answered });
  expect(stop).toHaveBeenCalledOnce();
  expect(ring).toHaveBeenCalledOnce();
});
