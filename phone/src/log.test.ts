import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered, lineDown, lineUp, sendCommand } from "./connection/commands";
import { resetVarsel, setVarsel } from "./connection/store";
import { forgetLog, note, noteError, passLog, phoneLog, startLog } from "./log";
import type { PhoneMsg } from "./protocol/generated/PhoneMsg";
import { readSaved } from "./saved";
import { lobby, match } from "./testing/desk";

const said: PhoneMsg[] = [];
let stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetVarsel();
  forgetLog();
  said.length = 0;
  stops = [];
});

afterEach(() => {
  for (const stop of stops) stop();
  lineDown();
  vi.useRealTimers();
});

const texts = () => phoneLog().flatMap(({ text }) => text ?? []);

const connect = (state = lobby) => {
  setVarsel({ status: "live", state });
  lineUp((message) => void said.push(message));
};

test("the connection and every tap are written down", () => {
  stops.push(startLog());
  connect(match);
  sendCommand({ action: "readyAccept" });
  vi.advanceTimersByTime(2000);
  setVarsel({ status: "lost" });
  expect(texts()).toEqual([
    "Varsel opened on the phone",
    "Phone connected to the PC",
    "Accept tapped on the phone",
    "Accept got no answer on the phone",
    "Phone lost its connection",
  ]);
  expect(phoneLog().filter(({ bad }) => bad)).toHaveLength(2);
});

test("pairing again doesn't look like a problem, and being removed does", () => {
  stops.push(startLog());
  connect();
  setVarsel({ status: "unpaired" });
  vi.advanceTimersByTime(200);
  connect();
  vi.advanceTimersByTime(5000);
  expect(texts()).not.toContain("This phone isn't paired");
  // It's still there for anyone who reads all of it.
  const details = phoneLog().filter(({ kind }) => kind === "connection");
  expect(details.map(({ data }) => data)).toContainEqual({ status: "unpaired" });
  setVarsel({ status: "unpaired" });
  vi.advanceTimersByTime(5000);
  expect(texts().at(-1)).toBe("This phone isn't paired");
});

test("a tap that worked only leaves a detail", () => {
  stops.push(startLog());
  connect(match);
  sendCommand({ action: "readyAccept" });
  const tap = said.at(-1);
  if (tap?.type === "command") answered(tap.id, { type: "confirmed" });
  expect(texts().at(-1)).toBe("Accept tapped on the phone");
  expect(phoneLog().at(-1)).toMatchObject({ kind: "tap", data: { phase: "confirmed" } });
});

test("a tap about a person doesn't say who", () => {
  stops.push(startLog());
  connect({ ...lobby, actions: { lobbyInviteName: "ready", lobbyKick: "ready" } });
  sendCommand({ action: "lobbyInviteName", value: { name: "Fern", tag: "EUW" } });
  setVarsel({ pending: null });
  sendCommand({ action: "lobbyKick", value: "8675309" });
  expect(texts()).toContain("Kick tapped on the phone");
  expect(JSON.stringify(phoneLog())).not.toMatch(/Fern|EUW|8675309/);
});

test("an error says where it happened and not what it said", () => {
  const error = new TypeError("no player called Fern");
  const place = "https://varsel.test/assets/index-Ab_1.js:3:1204";
  error.stack = `TypeError: no player called Fern\n at a (${place})`;
  noteError(error);
  expect(phoneLog().at(-1)).toMatchObject({
    text: "The phone app had an error",
    data: { name: "TypeError", at: ["index-Ab_1.js:3:1204"] },
  });
  expect(readSaved("log")).toContain("TypeError");
  expect(readSaved("log")).not.toContain("Fern");
  noteError("a text");
  expect(phoneLog().at(-1)?.data).toEqual({ name: "string", at: [] });
});

test("nothing older than a week stays", () => {
  note("app", { text: "old" });
  vi.advanceTimersByTime(7 * 24 * 60 * 60 * 1000 + 1);
  note("app", { text: "new" });
  expect(texts()).toEqual(["new"]);
});

const notes = () => said.flatMap((message) => (message.type === "notes" ? message.notes : []));

test("each PC gets every entry once, and hears what this phone is", async () => {
  note("app", { text: "before" });
  stops.push(passLog("pc-1"));
  connect();
  await vi.advanceTimersByTimeAsync(1000);
  expect(notes().find(({ kind }) => kind === "about")?.data).toMatchObject({ varsel: "0.1.0" });
  const passed = () => notes().filter(({ kind }) => kind === "app");
  expect(passed()).toMatchObject([{ text: "before", agoMs: 1000, bad: false }]);

  note("app", { text: "later" });
  note("app", { text: "last" });
  await vi.advanceTimersByTimeAsync(9000);
  expect(passed()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(passed().map(({ text }) => text)).toEqual(["before", "later", "last"]);

  stops.pop()?.();
  said.length = 0;
  stops.push(passLog("pc-2"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(passed().map(({ text }) => text)).toEqual(["before", "later", "last"]);
});

test("without a connection, the entries wait", async () => {
  stops.push(passLog("pc-1"));
  note("app", { text: "alone" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(said).toEqual([]);
  connect();
  await vi.advanceTimersByTimeAsync(1000);
  expect(notes().map(({ text }) => text)).toContain("alone");
});
