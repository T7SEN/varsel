import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stayAwake } from "./awake";
import { resetVarsel, setVarsel } from "./connection/store";
import { inPhase, lobby, look, match, queue } from "./testing/desk";

/** The locks the browser gave, and whether each is still held. */
let locks: Lock[];
let refuses: boolean;
let stop: () => void;

const held = () => locks.filter(({ held }) => held).length;
const settle = () => vi.advanceTimersByTimeAsync(0);
const show = async (state: typeof lobby) => {
  setVarsel({ status: "live", state });
  await settle();
};

class Lock extends EventTarget {
  held = true;
  release = async () => {
    this.held = false;
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  locks = [];
  refuses = false;
  const request = async () => {
    if (refuses) throw new DOMException("low battery", "NotAllowedError");
    const lock = new Lock();
    locks.push(lock);
    return lock;
  };
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  stop = stayAwake();
});
afterEach(() => {
  stop();
  look("visible");
  resetVarsel();
  vi.useRealTimers();
});

test("the screen stays awake in queue and match found, and is released afterward", async () => {
  await show(lobby);
  expect(held()).toBe(0);
  await show(queue);
  expect(held()).toBe(1);
  await show(match);
  expect(held()).toBe(1);
  expect(locks).toHaveLength(1);
  await show(inPhase("champSelect"));
  expect(held()).toBe(0);
});

test("the wake lock is taken again when the page becomes visible", async () => {
  await show(queue);
  look("hidden");
  // The browser takes it back by itself.
  for (const lock of locks) lock.held = false;
  await settle();
  expect(held()).toBe(0);
  look("visible");
  await settle();
  expect(held()).toBe(1);
});

test("a page that was hidden while it asked asks again", async () => {
  const { request } = navigator.wakeLock;
  let refuse = () => {};
  navigator.wakeLock.request = () =>
    new Promise((_, reject) => {
      refuse = () => reject(new DOMException("hidden", "NotAllowedError"));
    });
  await show(queue);
  navigator.wakeLock.request = request;
  look("hidden");
  look("visible");
  refuse();
  await settle();
  expect(held()).toBe(1);
});

test("a queue that ended while the lock was on its way lets go of it", async () => {
  setVarsel({ status: "live", state: queue });
  setVarsel({ status: "live", state: lobby });
  await settle();
  expect(held()).toBe(0);
});

test("a short loss of the connection doesn't let the screen turn off", async () => {
  await show(queue);
  setVarsel({ status: "lost", state: null });
  await vi.advanceTimersByTimeAsync(59_000);
  expect(held()).toBe(1);
  await show(queue);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(held()).toBe(1);
  setVarsel({ status: "lost", state: null });
  await vi.advanceTimersByTimeAsync(61_000);
  expect(held()).toBe(0);
});

test("a phone that refuses is asked again next time", async () => {
  refuses = true;
  await show(queue);
  expect(held()).toBe(0);
  refuses = false;
  look("visible");
  await settle();
  expect(held()).toBe(1);
});

test("a browser without wake locks still works", async () => {
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: undefined });
  await show(queue);
  expect(locks).toHaveLength(0);
});

test("a match that stays on screen without a connection doesn't keep it on forever", async () => {
  await show(match);
  setVarsel({ status: "lost" });
  await vi.advanceTimersByTimeAsync(59_000);
  setVarsel({ status: "pcOffline" });
  expect(held()).toBe(1);
  await vi.advanceTimersByTimeAsync(2000);
  setVarsel({ status: "lost" });
  await settle();
  expect(held()).toBe(0);
  await show(queue);
  expect(held()).toBe(1);
});

test("a lock the phone took back is asked for again", async () => {
  await show(queue);
  for (const lock of locks) {
    lock.held = false;
    lock.dispatchEvent(new Event("release"));
  }
  await show(match);
  expect(held()).toBe(1);
});
