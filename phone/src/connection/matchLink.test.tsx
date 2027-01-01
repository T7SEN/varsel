import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { Desk, lines, lobby, match, newest, queue } from "../testing/desk";
import { heading, open, shut, tap } from "../testing/open";
import { bePhone } from "../testing/phone";
import { text } from "../testing/show";
import { listenForAlerts } from "./matchLink";
import { setVarsel } from "./store";

let desk: Desk;
const link = (moment = "match-1", more = "&do=accept") =>
  `#/match?moment=${moment}&pc=${desk.pc.id}${more}`;

beforeEach(() => {
  desk = new Desk();
  bePhone("android");
});
afterEach(() => {
  shut();
  vi.useRealTimers();
});

const start = (hash: string) => open({ hash, pcs: [desk.pc], asked: true });
const connect = (state: RemoteState) => act(async () => void desk.open(state));
const shows = (state: RemoteState, seq: number) =>
  act(async () => newest().say({ type: "snapshot", seq, state }));
const sent = () => newest().commands();
const change = (seq: number, type: string, value: unknown) =>
  act(async () => newest().say({ type: "update", seq, change: { type, value } }));
const LATE = "Too late, that match is gone.";

/** The open app hears about an alert from its worker. */
function listen() {
  const worker = new EventTarget();
  Object.assign(navigator.serviceWorker, {
    addEventListener: worker.addEventListener.bind(worker),
    removeEventListener: worker.removeEventListener.bind(worker),
    startMessages: vi.fn(),
  });
  return (hash: string) =>
    act(async () => void worker.dispatchEvent(new MessageEvent("message", { data: hash })));
}

test("Android's Accept button sends accept once, only for that moment", async () => {
  await start(link());
  expect(location.hash).toBe("");
  await connect(match);
  expect(sent()).toEqual([
    { type: "command", id: expect.any(String), action: "readyAccept", moment: "match-1" },
  ]);
  expect(heading()).toBe("Match found");
  await shows(queue, 1);
  await shows({ ...match, moment: "match-2" }, 2);
  await shows(match, 3);
  expect(sent()).toHaveLength(1);
});

test("Decline works the same way", async () => {
  await start(link("match-1", "&do=decline"));
  await connect(match);
  expect(sent()).toMatchObject([{ action: "readyDecline", moment: "match-1" }]);
});

test("tapping the alert itself only shows the match", async () => {
  await start(link("match-1", ""));
  await connect(match);
  expect(heading()).toBe("Match found");
  expect(sent()).toEqual([]);
});

test.each([
  ["old", "moment=match-0&"],
  ["missing", ""],
  ["empty", "moment=&"],
])("a link with an %s moment sends nothing", async (_, moment) => {
  await start(`#/match?${moment}pc=${desk.pc.id}&do=accept`);
  await connect(match);
  expect(heading()).toBe("Match found");
  expect(sent()).toEqual([]);
});

test("a link that asks for something else sends nothing", async () => {
  await start(link("match-1", "&do=queueStart"));
  await connect(match);
  expect(sent()).toEqual([]);
});

test("nothing is sent when the match was already answered", async () => {
  await start(link());
  await connect({ ...match, readyCheck: { remainingMs: 9000, answer: "declined" } });
  expect(sent()).toEqual([]);
});

test("nothing is sent once the match must be over", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  await start(link());
  vi.advanceTimersByTime(16_000);
  await connect(match);
  expect(sent()).toEqual([]);
});

test("an open app gets the button's answer from the alert", async () => {
  const hear = listen();
  await start("");
  await connect(queue);
  // The alert can be faster than the connection.
  await hear(link());
  expect(sent()).toEqual([]);
  await shows(match, 1);
  expect(sent()).toMatchObject([{ action: "readyAccept" }]);
});

test("a link that comes while the match is on screen answers it", async () => {
  await start("");
  await connect(match);
  await act(async () => {
    location.hash = link();
    dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(sent()).toMatchObject([{ action: "readyAccept" }]);
  expect(location.hash).toBe("");
});

test("an alert from another PC switches to that PC", async () => {
  const other = new Desk("Laptop");
  localStorage.clear();
  await open({ hash: link(), pcs: [other.pc, desk.pc], asked: true });
  await connect(match);
  expect(lines).toHaveLength(1);
  expect(newest().toRelay[0]).toMatchObject({ pc: desk.pc.id });
  expect(sent()).toHaveLength(1);
});

test("an alert that isn't about a match opens its PC, even from the settings", async () => {
  const other = new Desk("Laptop");
  const hear = listen();
  localStorage.clear();
  await open({ pcs: [desk.pc, other.pc], asked: true });
  await connect(lobby);
  await tap("Settings");
  await hear(`#/pc?pc=${other.pc.id}`);
  expect(lines).toHaveLength(2);
  newest().relay({ t: "challenge", nonce: "bm9uY2U" });
  expect(newest().toRelay[0]).toMatchObject({ pc: other.pc.id });
  await act(async () => void other.open(lobby));
  expect(heading()).toBe("Ranked Solo/Duo");
  expect(sent()).toEqual([]);
  expect(text()).not.toContain(LATE);
});

test("an alert from a PC this phone forgot sends nothing", async () => {
  await start("#/match?moment=match-1&pc=someone&do=accept");
  await connect(match);
  expect(sent()).toEqual([]);
});

test("a phone without internet says so", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await start("");
  expect(heading()).toBe("This phone is offline");
  expect(text()).toContain("If you're in queue, stay near your PC and accept there.");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await act(async () => void dispatchEvent(new Event("online")));
  expect(heading()).toBe("Lost connection to your PC");
  await connect(lobby);
  expect(heading()).toBe("Ranked Solo/Duo");
});

test("the answer waits for the whole match, which comes in pieces", async () => {
  const hear = listen();
  await start("");
  await connect(queue);
  await hear(link());
  await change(1, "phase", { phase: "matchFound", moment: "match-1" });
  expect(sent()).toEqual([]);
  await change(2, "readyCheck", match.readyCheck);
  await change(3, "actions", match.actions);
  expect(sent()).toMatchObject([{ action: "readyAccept", moment: "match-1" }]);
});

test("an answer from an alert that came too late says so", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  await start(link());
  await connect(queue);
  expect(text()).not.toContain(LATE);
  await act(async () => void vi.advanceTimersByTime(3000));
  expect(text()).toContain(LATE);
  expect(text()).toContain("You're back in the queue.");
  // The next match has nothing to do with it.
  await shows({ ...match, moment: "match-2" }, 1);
  await shows({ ...queue, moment: "queue-2" }, 2);
  expect(text()).not.toContain(LATE);
  expect(sent()).toEqual([]);
});

test("it's said once, and not again after the player went on", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  await start(link());
  await connect(lobby);
  await act(async () => void vi.advanceTimersByTime(3000));
  expect(text()).toContain(LATE);
  await act(async () => void setVarsel({ missed: false }));
  await act(async () => void vi.advanceTimersByTime(15_000));
  await shows({ ...queue, moment: "queue-2" }, 1);
  expect(text()).not.toContain(LATE);
});

test("tapping the alert itself also says that it was too late", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  await start(link("match-1", ""));
  await connect(queue);
  await act(async () => void vi.advanceTimersByTime(3000));
  expect(text()).toContain(LATE);
});

test("a tap on an alert isn't lost while the app is still loading", async () => {
  const hear = listen();
  listenForAlerts();
  await hear(link());
  await start("");
  await connect(match);
  expect(sent()).toMatchObject([{ action: "readyAccept", moment: "match-1" }]);
});

test("an answer that was still on time never says it's late", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  await start(link());
  await connect(queue);
  await act(async () => void vi.advanceTimersByTime(1000));
  await shows(match, 1);
  await act(async () => void vi.advanceTimersByTime(5000));
  await shows(queue, 2);
  expect(text()).not.toContain(LATE);
  expect(sent()).toHaveLength(1);
});

test("an accepted alert isn't mixed up with an older tap", async () => {
  await start("");
  await connect(queue);
  await tap("Cancel queue");
  await act(async () => newest().drop());
  await act(async () => {
    location.hash = link();
    dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await act(async () => void dispatchEvent(new Event("online")));
  await connect(match);
  expect(sent()).toMatchObject([{ action: "readyAccept" }]);
  expect(text()).toContain("Accepting");
});

test("a page that another one had replaced can take over again", async () => {
  await start("");
  await connect(lobby);
  await act(async () => newest().drop(4001));
  await tap("Use it here");
  expect(lines).toHaveLength(2);
  await connect(lobby);
  expect(heading()).toBe("Ranked Solo/Duo");
});

test("an alert brings back a page that another one had replaced", async () => {
  const hear = listen();
  await start("");
  await connect(queue);
  await act(async () => newest().drop(4001));
  expect(lines).toHaveLength(1);
  expect(heading()).toBe("Varsel is open somewhere else");
  await hear(link());
  expect(lines).toHaveLength(2);
  await connect(match);
  expect(sent()).toMatchObject([{ action: "readyAccept" }]);
});
