import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Desk, Line, lines, lobby, look, match, newest, queue } from "../testing/desk";
import { BOOK, withRunes } from "../testing/runes";
import { inSelect } from "../testing/select";
import { Identity } from "../wasm/varsel_wasm";
import { sendCommand } from "./commands";
import { startLink, stopLink } from "./link";
import { getVarsel } from "./store";

let desk: Desk;
let me: Identity;

beforeEach(() => {
  vi.useFakeTimers();
  // No random delay, so the waits are exact.
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal("WebSocket", Line);
  lines.length = 0;
  look("visible");
  desk = new Desk();
  me = Identity.generate();
  startLink({ site: "https://varsel.test", me, pc: desk.pc });
});

afterEach(() => {
  stopLink();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("connecting", () => {
  test("signs in at the relay with this phone's key", () => {
    expect(newest().url).toBe("wss://varsel.test/ws");
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
    const signed = new TextEncoder().encode(`varsel-relay-v1bm9uY2U${desk.pc.id}`);
    expect(newest().toRelay).toEqual([
      { t: "phone", pc: desk.pc.id, signKey: text(me.signPublic()), sig: text(me.sign(signed)) },
    ]);
  });

  test("is live once the PC's snapshot is there", () => {
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    const line = desk.meet();
    expect(line.toPc).toEqual([{ type: "hello", protocol: 1 }]);
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    desk.open(lobby);
    expect(getVarsel()).toMatchObject({ status: "live", state: lobby });
  });

  test("long lists that come before a snapshot are part of it", () => {
    const whole = withRunes(inSelect({ turn: "pick" }));
    const line = desk.meet();
    line.say({ type: "part", change: { type: "champions", value: whole.champions } });
    line.say({ type: "part", change: { type: "runeBook", value: BOOK } });
    expect(getVarsel().status).toBe("connecting");
    const rest = { ...whole, champions: [], runeBook: { runes: [], trees: [] } };
    line.say({ type: "snapshot", seq: 3, state: rest });
    expect(getVarsel()).toMatchObject({ status: "live", state: whole });
    // They belong to that snapshot only.
    line.say({ type: "snapshot", seq: 4, state: rest });
    expect(getVarsel().state?.champions).toEqual([]);
  });

  test("speaks the same protocol version as the PC and the relay's config", () => {
    const rust = readFileSync(resolve("../crates/varsel-protocol/src/lib.rs"), "utf8");
    const config = JSON.parse(readFileSync(resolve("../relay/public/config.json"), "utf8"));
    const version = Number(/PROTOCOL_VERSION: u16 = (\d+);/.exec(rust)?.[1]);
    expect(desk.meet().toPc).toEqual([{ type: "hello", protocol: version }]);
    expect(config.protocol).toBe(version);
  });

  test("another PC can't pretend to be this one", () => {
    const line = newest();
    const other = new Desk();
    expect(() => other.meet(line)).toThrow();
    expect(line.sealed).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(getVarsel()).toMatchObject({ status: "lost", state: null });
  });

  test("waits while the PC is offline, and starts over when it comes back", () => {
    const line = newest();
    line.relay({ t: "challenge", nonce: "bm9uY2U" });
    line.relay({ t: "pcOffline" });
    expect(getVarsel().status).toBe("pcOffline");
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);
    desk.open(lobby);
    expect(getVarsel()).toMatchObject({ status: "live", state: lobby });
    line.relay({ t: "pcOffline" });
    expect(getVarsel()).toMatchObject({ status: "pcOffline", state: null });
  });

  test("tries again when the PC doesn't finish connecting", () => {
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    newest().relay({ t: "ready" });
    vi.advanceTimersByTime(5000);
    expect(getVarsel().status).toBe("lost");
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.closed).toBe(true);
  });

  test("tries again when the relay can't be reached, or stops halfway", () => {
    vi.advanceTimersByTime(8000);
    expect(getVarsel().status).toBe("lost");
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(2);
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    vi.advanceTimersByTime(5000 + 1000);
    expect(lines).toHaveLength(3);
  });

  test("each step of connecting gets its own 5 seconds", () => {
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    vi.advanceTimersByTime(4000);
    newest().relay({ t: "ready" });
    vi.advanceTimersByTime(4999);
    expect(getVarsel().status).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(getVarsel().status).toBe("lost");
  });

  test("pings once every 5 seconds, however often the PC comes and goes", () => {
    const line = desk.open(lobby);
    line.relay({ t: "pcOffline" });
    desk.open(lobby);
    line.relay({ t: "pcOffline" });
    desk.open(lobby);
    vi.advanceTimersByTime(20_000);
    expect(line.pings).toBe(4);
  });

  test("says which side needs an update", () => {
    const line = desk.meet();
    line.say({ type: "updateNeeded", side: "phone" });
    expect(getVarsel()).toMatchObject({ status: "updateNeeded", update: "phone", state: null });
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);
  });

  test("switching to another PC leaves the first one", () => {
    const first = desk.open(lobby);
    const second = new Desk();
    startLink({ site: "http://127.0.0.1:8787", me, pc: second.pc });
    expect(first.closed).toBe(true);
    expect(newest().url).toBe("ws://127.0.0.1:8787/ws");
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    first.say({ type: "snapshot", seq: 9, state: match });
    expect(getVarsel().state).toBeNull();
    second.open(queue);
    expect(getVarsel().state).toEqual(queue);
  });
});

describe("when the relay says no", () => {
  const refuse = (why: string) => {
    newest().relay({ t: "refused", why });
    newest().drop(1008);
  };

  test("a removed phone is told so, and doesn't keep asking", () => {
    refuse("auth");
    expect(getVarsel()).toMatchObject({ status: "unpaired", state: null });
    vi.advanceTimersByTime(3_600_000);
    expect(lines).toHaveLength(1);
  });

  test("a full relay is left alone for 15 minutes, even when the phone wakes", () => {
    refuse("full");
    expect(getVarsel().status).toBe("relayFull");
    expect(getVarsel().retryAt).toBe(performance.now() + 15 * 60_000);
    look("visible");
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(lines).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(lines).toHaveLength(2);
    expect(getVarsel().status).toBe("relayFull");
    desk.open(lobby);
    expect(getVarsel().status).toBe("live");
  });

  test("a phone that slept through the wait connects right away", () => {
    refuse("full");
    look("hidden");
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    look("visible");
    expect(lines).toHaveLength(2);
  });

  test("a phone that slept through part of the wait only waits for the rest", () => {
    refuse("full");
    look("hidden");
    vi.setSystemTime(Date.now() + 14 * 60_000);
    look("visible");
    vi.advanceTimersByTime(59_999);
    expect(lines).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(lines).toHaveLength(2);
  });

  test("too many connections means a minute's wait", () => {
    refuse("rate");
    look("visible");
    expect(getVarsel().status).toBe("lost");
    vi.advanceTimersByTime(59_999);
    expect(lines).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(lines).toHaveLength(2);
  });

  test("another open page keeps the connection it took", () => {
    desk.open(lobby).drop(4001);
    expect(getVarsel().status).toBe("replaced");
    vi.advanceTimersByTime(3_600_000);
    expect(lines).toHaveLength(1);
    look("visible");
    expect(lines).toHaveLength(2);
  });
});

describe("following the PC", () => {
  test("hides the old state until the new snapshot arrives", () => {
    desk.open(lobby);
    look("hidden");
    look("visible");
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    const line = desk.meet();
    line.say({ type: "hello", protocol: 1, pcName: "Desk" });
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    line.say({ type: "snapshot", seq: 40, state: queue });
    expect(getVarsel()).toMatchObject({ status: "live", state: queue });
  });

  test("counts from when the snapshot came", () => {
    vi.advanceTimersByTime(1234);
    desk.open(match);
    expect(getVarsel().receivedAt).toBe(performance.now());
  });

  test("applies each change", () => {
    const line = desk.open(lobby, 7);
    const phase = { phase: "inQueue", moment: "queue-1" };
    line.say({ type: "update", seq: 8, change: { type: "phase", value: phase } });
    line.say({ type: "update", seq: 9, change: { type: "lobby", value: null } });
    line.say({ type: "update", seq: 10, change: { type: "queue", value: queue.queue } });
    line.say({ type: "update", seq: 11, change: { type: "actions", value: queue.actions } });
    expect(getVarsel().state).toEqual(queue);
    const readyCheck = match.readyCheck;
    line.say({ type: "update", seq: 12, change: { type: "readyCheck", value: readyCheck } });
    expect(getVarsel().state).toEqual({ ...queue, readyCheck });
    expect(line.toPc).toHaveLength(1);
  });

  test("asks for a snapshot when a number is skipped", () => {
    const line = desk.open(lobby, 7);
    line.say({ type: "update", seq: 9, change: { type: "lobby", value: null } });
    line.say({ type: "update", seq: 10, change: { type: "queue", value: queue.queue } });
    expect(getVarsel().state).toEqual(lobby);
    expect(line.toPc.slice(1)).toEqual([{ type: "snapshotRequest" }]);
    line.say({ type: "snapshot", seq: 10, state: queue });
    line.say({ type: "update", seq: 11, change: { type: "queue", value: null } });
    expect(getVarsel().state).toEqual({ ...queue, queue: null });
    expect(line.toPc).toHaveLength(2);
  });

  test("a change to one thing keeps the other times right", () => {
    const line = desk.open(queue, 1);
    vi.advanceTimersByTime(30_000);
    line.say({ type: "update", seq: 2, change: { type: "lobby", value: null } });
    const { state, receivedAt } = getVarsel();
    expect(receivedAt).toBe(performance.now());
    expect(state?.queue?.elapsedMs).toBe(40_000);
  });

  test("ignores what only a newer Varsel understands", () => {
    const line = desk.open(lobby, 1);
    line.say({ type: "somethingNew", value: 1 });
    line.say({ type: "update", seq: 2, change: { type: "somethingNew", value: 1 } });
    line.relay({ t: "somethingNew" });
    expect(getVarsel()).toMatchObject({ status: "live", state: lobby });
    line.say({ type: "update", seq: 3, change: { type: "lobby", value: null } });
    expect(getVarsel().state?.lobby).toBeNull();
    expect(line.toPc).toHaveLength(1);
  });
});

describe("losing the connection", () => {
  test("is lost after two missed checks during match found", () => {
    const line = desk.open(match);
    const checks = () => line.toPc.filter((message) => message.type === "check").length;
    vi.advanceTimersByTime(2999);
    expect(checks()).toBe(0);
    vi.advanceTimersByTime(3001);
    expect(checks()).toBe(2);
    expect(getVarsel().status).toBe("live");

    line.answers = false;
    vi.advanceTimersByTime(5999);
    expect(getVarsel().status).toBe("live");
    vi.advanceTimersByTime(1);
    expect(getVarsel().status).toBe("lost");
    expect(line.closed).toBe(true);
  });

  test("one missed check isn't a lost connection", () => {
    const line = desk.open(match);
    line.answers = false;
    vi.advanceTimersByTime(4000);
    line.answers = true;
    vi.advanceTimersByTime(20_000);
    expect(getVarsel().status).toBe("live");
  });

  test("checks the PC more often while a match is waiting", () => {
    const line = desk.open(lobby);
    const checks = () => line.toPc.filter((message) => message.type === "check").length;
    vi.advanceTimersByTime(14_999);
    expect(checks()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(checks()).toBe(1);
    const found = { phase: "matchFound", moment: "match-1" };
    line.say({ type: "update", seq: 1, change: { type: "phase", value: found } });
    vi.advanceTimersByTime(9000);
    expect(checks()).toBe(4);
    const over = { phase: "champSelect", moment: "select-1" };
    line.say({ type: "update", seq: 2, change: { type: "phase", value: over } });
    vi.advanceTimersByTime(14_999);
    expect(checks()).toBe(4);
  });

  test("notices a dead PC in the queue, even if the relay doesn't", () => {
    const line = desk.open(queue);
    vi.advanceTimersByTime(60_000);
    expect(getVarsel().status).toBe("live");
    line.pcAnswers = false;
    vi.advanceTimersByTime(21_000);
    expect(getVarsel()).toMatchObject({ status: "lost", state: null });
  });

  test.each([
    ["in the lobby", lobby, 12_000],
    // A match can be found at any time, and then there are 12 seconds to accept it.
    ["in queue", queue, 6000],
  ])("notices in time that the relay is gone, %s", (_, state, time) => {
    const line = desk.open(state);
    vi.advanceTimersByTime(60_000);
    expect(getVarsel().status).toBe("live");
    line.answers = false;
    vi.advanceTimersByTime(time);
    expect(getVarsel().status).toBe("lost");
    expect(line.closed).toBe(true);
  });

  test("keeps a found match for the countdown, and nothing else", () => {
    desk.open(match).drop();
    expect(getVarsel()).toMatchObject({ status: "lost", state: match });
    vi.advanceTimersByTime(500);
    expect(getVarsel()).toMatchObject({ status: "lost", state: match });
    desk.open(lobby).drop();
    expect(getVarsel()).toMatchObject({ status: "lost", state: null });
  });

  test("keeps a found match while the PC is offline", () => {
    desk.open(match).relay({ t: "pcOffline" });
    expect(getVarsel()).toMatchObject({ status: "pcOffline", state: match });
  });

  test("champion select is checked as often as a match, and stays while it's lost", () => {
    const line = desk.open(inSelect({ turn: "pick" }));
    const checks = () => line.toPc.filter(({ type }) => type === "check").length;
    vi.advanceTimersByTime(3000);
    expect(checks()).toBe(1);
    line.answers = false;
    vi.advanceTimersByTime(6000);
    expect(getVarsel().status).toBe("lost");
    expect(getVarsel().state?.champSelect?.turn).toBe("pick");
    // The seconds are running, so it doesn't wait longer and longer.
    const before = lines.length;
    vi.advanceTimersByTime(12_000);
    expect(lines.length - before).toBeGreaterThanOrEqual(3);
  });

  test("tries again after 0.5, 1, 2 and then every 5 seconds", () => {
    for (const wait of [500, 1000, 2000, 5000, 5000]) {
      const before = lines.length;
      newest().drop();
      expect(getVarsel().status).toBe("lost");
      vi.advanceTimersByTime(wait - 1);
      expect(lines).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(lines).toHaveLength(before + 1);
    }
  });

  test("a connection that held for a while starts the waits over", () => {
    newest().drop();
    vi.advanceTimersByTime(500);
    newest().drop();
    vi.advanceTimersByTime(1000);
    desk.open(lobby);
    vi.advanceTimersByTime(5000);
    newest().drop();
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(4);
  });

  test("tries every second while a match can still be accepted", () => {
    desk.open(match).drop();
    vi.advanceTimersByTime(500);
    for (const at of [1, 2, 3, 4]) {
      newest().drop();
      vi.advanceTimersByTime(1000);
      expect(lines).toHaveLength(2 + at);
    }
    // The countdown is over by now, and this try began after it.
    vi.advanceTimersByTime(8500);
    newest().drop();
    const before = lines.length;
    vi.advanceTimersByTime(4999);
    expect(lines).toHaveLength(before);
  });

  test("reconnects at once when the page becomes visible", () => {
    const old = desk.open(lobby);
    look("hidden");
    expect(lines).toHaveLength(1);
    look("visible");
    expect(lines).toHaveLength(2);
    expect(old.closed).toBe(true);
    desk.open(queue);
    old.drop();
    expect(getVarsel()).toMatchObject({ status: "live", state: queue });
  });

  test("a page that lost its connection in the background doesn't open with a warning", () => {
    const line = desk.open(match);
    look("hidden");
    line.drop();
    expect(getVarsel()).toMatchObject({ status: "connecting", state: null });
    look("visible");
    expect(lines).toHaveLength(2);
    // The next try fails too, so there really is something wrong.
    newest().drop();
    expect(getVarsel().status).toBe("lost");
  });

  test("a new network doesn't take the countdown away", () => {
    desk.open(match);
    window.dispatchEvent(new Event("online"));
    expect(lines).toHaveLength(2);
    expect(getVarsel()).toMatchObject({ status: "lost", state: match });
  });

  test("a try that hangs doesn't use up the match", () => {
    desk.open(match).drop();
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(2);
    vi.advanceTimersByTime(3000 + 1000);
    expect(lines).toHaveLength(3);
    // One that gets further isn't given longer either.
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    newest().relay({ t: "ready" });
    vi.advanceTimersByTime(3000 + 1000);
    expect(lines).toHaveLength(4);
  });

  test("a snapshot that comes slowly gets there as long as parts of it arrive", () => {
    desk.open(match).drop();
    vi.advanceTimersByTime(500);
    const line = desk.meet();
    line.say({ type: "hello", protocol: 1, pcName: "Desk" });
    for (const value of [[], BOOK]) {
      vi.advanceTimersByTime(2500);
      const type = value === BOOK ? "runeBook" : "champions";
      line.say({ type: "part", change: { type, value } });
    }
    vi.advanceTimersByTime(2500);
    line.say({ type: "snapshot", seq: 0, state: match });
    expect(getVarsel().status).toBe("live");
  });

  test("a snapshot that didn't get there in time gets longer the next time", () => {
    desk.open(match).drop();
    vi.advanceTimersByTime(500);
    desk.meet();
    vi.advanceTimersByTime(3000 + 1000);
    expect(lines).toHaveLength(3);
    const line = desk.meet();
    vi.advanceTimersByTime(5000);
    expect(line.closed).toBe(false);
    line.say({ type: "snapshot", seq: 0, state: match });
    expect(getVarsel().status).toBe("live");
  });

  test("too many connections means a shorter wait while a match can still be accepted", () => {
    desk.open(match).drop();
    vi.advanceTimersByTime(500);
    newest().relay({ t: "refused", why: "rate" });
    vi.advanceTimersByTime(9999);
    expect(lines).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(lines).toHaveLength(3);
  });

  test("a connection that keeps breaking right away is tried less and less", () => {
    for (const wait of [500, 1000, 2000]) {
      const before = lines.length;
      desk.open(lobby);
      vi.advanceTimersByTime(4000);
      newest().drop();
      vi.advanceTimersByTime(wait - 1);
      expect(lines).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(lines).toHaveLength(before + 1);
    }
  });

  test("waiting for the PC counts as a connection that held", () => {
    for (const wait of [500, 1000, 2000]) {
      newest().drop();
      vi.advanceTimersByTime(wait);
    }
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    newest().relay({ t: "pcOffline" });
    vi.advanceTimersByTime(3_600_000);
    newest().drop();
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(5);
  });

  test("waking starts the waits over", () => {
    for (const wait of [500, 1000, 2000]) {
      newest().drop();
      vi.advanceTimersByTime(wait);
    }
    look("visible");
    newest().drop();
    vi.advanceTimersByTime(500);
    expect(lines).toHaveLength(6);
  });

  test("a message that can't be read ends the session", () => {
    const line = desk.open(lobby);
    line.receive(new Uint8Array(40).buffer);
    expect(getVarsel()).toMatchObject({ status: "lost", state: null });
    expect(line.closed).toBe(true);
  });

  test("reconnects at once when the network is back", () => {
    newest().drop();
    window.dispatchEvent(new Event("online"));
    expect(lines).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(lines).toHaveLength(2);
  });

  test("a hidden page doesn't keep trying", () => {
    look("hidden");
    newest().drop();
    vi.advanceTimersByTime(3_600_000);
    expect(lines).toHaveLength(1);
    look("visible");
    expect(lines).toHaveLength(2);
  });

  test("nothing goes on after it was stopped", () => {
    const line = desk.open(match);
    stopLink();
    expect(line.closed).toBe(true);
    look("visible");
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("tapping a button", () => {
  test("sends the moment on screen, and is done only when the PC says so", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyAccept" });
    const pending = getVarsel().pending;
    const tap = { id: expect.any(String), moment: "match-1", action: "readyAccept" };
    expect(pending).toEqual({ ...tap, phase: "sending" });
    const command = { ...tap, type: "command", id: pending?.id };
    expect(line.commands()).toEqual([command]);
    line.say({ type: "result", id: pending?.id, outcome: { type: "confirmed" } });
    expect(getVarsel().pending).toEqual({ ...pending, phase: "confirmed" });
    vi.advanceTimersByTime(2000);
    expect(getVarsel().pending?.phase).toBe("confirmed");
  });

  test("shows why it was refused", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyAccept" });
    const id = getVarsel().pending?.id;
    line.say({ type: "result", id, outcome: { type: "refused", reason: "alreadyAnswered" } });
    expect(getVarsel().pending).toMatchObject({ phase: "refused", reason: "alreadyAnswered" });
  });

  test("shows notConfirmed after 2 seconds", () => {
    desk.open(match);
    sendCommand({ action: "readyAccept" });
    vi.advanceTimersByTime(1999);
    expect(getVarsel().pending?.phase).toBe("sending");
    vi.advanceTimersByTime(1);
    expect(getVarsel().pending?.phase).toBe("notConfirmed");
  });

  test("waits longer for a lobby to open", () => {
    desk.open(lobby);
    sendCommand({ action: "lobbyMode", value: 450 });
    vi.advanceTimersByTime(9999);
    expect(getVarsel().pending?.phase).toBe("sending");
    vi.advanceTimersByTime(1);
    expect(getVarsel().pending?.phase).toBe("notConfirmed");
  });

  test("a late answer still counts", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyAccept" });
    vi.advanceTimersByTime(2100);
    const id = getVarsel().pending?.id;
    line.say({ type: "result", id, outcome: { type: "confirmed" } });
    expect(getVarsel().pending?.phase).toBe("confirmed");
  });

  test("a second tap while sending does nothing", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyAccept" });
    const pending = getVarsel().pending;
    sendCommand({ action: "readyDecline" });
    sendCommand({ action: "readyAccept" });
    expect(line.commands()).toHaveLength(1);
    expect(getVarsel().pending).toBe(pending);
  });

  test("Accept works while a tap from before the match is still on its way", () => {
    const line = desk.open(queue);
    sendCommand({ action: "queueCancel" });
    const found = { phase: "matchFound", moment: "match-1" };
    line.say({ type: "update", seq: 1, change: { type: "phase", value: found } });
    vi.advanceTimersByTime(1500);
    sendCommand({ action: "readyAccept" });
    expect(line.commands().at(-1)).toMatchObject({ action: "readyAccept", moment: "match-1" });
    vi.advanceTimersByTime(1999);
    expect(getVarsel().pending).toMatchObject({ action: "readyAccept", phase: "sending" });
  });

  test("the answer to an earlier tap says nothing about this one", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyDecline" });
    const first = getVarsel().pending?.id;
    vi.advanceTimersByTime(2000);
    sendCommand({ action: "readyAccept" });
    expect(getVarsel().pending?.id).not.toBe(first);
    line.say({ type: "result", id: first, outcome: { type: "confirmed" } });
    expect(getVarsel().pending).toMatchObject({ action: "readyAccept", phase: "sending" });
    vi.advanceTimersByTime(1999);
    expect(getVarsel().pending?.phase).toBe("sending");
  });

  test("does nothing without a connection", () => {
    sendCommand({ action: "readyAccept" });
    expect(getVarsel().pending).toBeNull();
    desk.open(match).drop();
    sendCommand({ action: "readyAccept" });
    expect(getVarsel().pending).toBeNull();
  });

  test("a resend after reconnecting keeps the same command id", () => {
    const first = desk.open(match);
    sendCommand({ action: "readyAccept" });
    first.drop();
    vi.advanceTimersByTime(500);
    const second = desk.open(match);
    expect(second.commands()).toEqual(first.commands());
    expect(second.commands()).toHaveLength(1);
    const id = getVarsel().pending?.id;
    second.say({ type: "result", id, outcome: { type: "confirmed" } });
    expect(getVarsel().pending?.phase).toBe("confirmed");
  });

  test("what the player chose goes along, even when it's sent again", () => {
    const first = desk.open(lobby);
    const lanes = { first: "TOP", second: "FILL" } as const;
    sendCommand({ action: "lobbyLanes", value: lanes });
    expect(first.commands()).toMatchObject([{ action: "lobbyLanes", value: lanes }]);
    first.drop();
    vi.advanceTimersByTime(500);
    const second = desk.open(lobby);
    expect(second.commands()).toEqual(first.commands());
    vi.advanceTimersByTime(2000);
    expect(getVarsel().pending).toMatchObject({ value: lanes, phase: "notConfirmed" });
  });

  test("does not resend when the moment has changed", () => {
    const first = desk.open(match);
    sendCommand({ action: "readyAccept" });
    first.drop();
    vi.advanceTimersByTime(500);
    const second = desk.open({ ...match, moment: "match-2" });
    expect(second.commands()).toEqual([]);
    // What the tap was for is over, and the new screen shows how it ended.
    expect(getVarsel().pending).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(getVarsel().pending).toBeNull();
  });

  test("does not resend what was already shown as not confirmed", () => {
    const first = desk.open(match);
    sendCommand({ action: "readyAccept" });
    first.drop();
    vi.advanceTimersByTime(2000);
    expect(getVarsel().pending?.phase).toBe("notConfirmed");
    expect(desk.open(match).commands()).toEqual([]);
  });

  test("a snapshot on the same connection doesn't send it twice", () => {
    const line = desk.open(match, 1);
    sendCommand({ action: "readyAccept" });
    line.say({ type: "snapshot", seq: 5, state: match });
    expect(line.commands()).toHaveLength(1);
  });

  test("a finished tap is gone when the next moment starts", () => {
    const line = desk.open(match);
    sendCommand({ action: "readyAccept" });
    const id = getVarsel().pending?.id;
    line.say({ type: "result", id, outcome: { type: "confirmed" } });
    const next = { phase: "inQueue", moment: "queue-2" };
    line.say({ type: "update", seq: 1, change: { type: "phase", value: next } });
    expect(getVarsel().pending).toBeNull();
  });

  test("a tap still on its way outlives the change it made", () => {
    const line = desk.open(lobby);
    sendCommand({ action: "queueStart" });
    const id = getVarsel().pending?.id;
    const next = { phase: "inQueue", moment: "queue-1" };
    line.say({ type: "update", seq: 1, change: { type: "phase", value: next } });
    expect(getVarsel().pending?.phase).toBe("sending");
    line.say({ type: "result", id, outcome: { type: "confirmed" } });
    expect(getVarsel().pending?.phase).toBe("confirmed");
  });

  test("another PC doesn't get the last one's tap", () => {
    desk.open(match);
    sendCommand({ action: "readyAccept" });
    const other = new Desk();
    startLink({ site: "https://varsel.test", me, pc: other.pc });
    expect(getVarsel().pending).toBeNull();
    expect(other.open(match).commands()).toEqual([]);
  });
});
