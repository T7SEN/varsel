import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { look } from "./testing/desk";

class Worker extends EventTarget {
  state = "installing";
  postMessage = vi.fn();
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class Registration extends EventTarget {
  installing: Worker | null = null;
  waiting: Worker | null = null;
  /** What the next look for a new version finds. */
  next: Worker | null = null;
  update = vi.fn(async () => {
    if (this.next) this.found(this.next);
    this.next = null;
  });
  found(worker: Worker) {
    this.installing = worker;
    this.dispatchEvent(new Event("updatefound"));
  }
  downloaded(worker: Worker) {
    this.installing = null;
    this.waiting = worker;
    worker.become("installed");
  }
}

let registration: Registration;
let workers: EventTarget & { controller: object | null; register: () => Promise<Registration> };
let updates: typeof import("./updates");
const reload = vi.fn();

const takesOver = () => {
  workers.controller = {};
  workers.dispatchEvent(new Event("controllerchange"));
};

beforeEach(async () => {
  vi.useFakeTimers();
  registration = new Registration();
  workers = Object.assign(new EventTarget(), {
    controller: {} as object | null,
    register: async () => registration,
    getRegistration: async () => registration,
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: workers });
  vi.resetModules();
  updates = await import("./updates");
});
afterEach(() => {
  reload.mockClear();
  vi.useRealTimers();
});

test("a new version waits until the app says it's a good moment", async () => {
  await updates.watchUpdates(reload);
  const next = new Worker();
  registration.found(next);
  registration.downloaded(next);
  expect(next.postMessage).not.toHaveBeenCalled();
  updates.allowUpdate(true);
  expect(next.postMessage).toHaveBeenCalledExactlyOnceWith("update");
  expect(reload).not.toHaveBeenCalled();
  takesOver();
  expect(reload).toHaveBeenCalledOnce();
});

test("a version that was ready before the app opened waits too", async () => {
  registration.waiting = new Worker();
  await updates.watchUpdates(reload);
  expect(registration.waiting.postMessage).not.toHaveBeenCalled();
  updates.allowUpdate(true);
  expect(registration.waiting.postMessage).toHaveBeenCalledOnce();
});

test("one that finishes downloading at a good moment is used right away", async () => {
  await updates.watchUpdates(reload);
  updates.allowUpdate(true);
  const next = new Worker();
  registration.found(next);
  registration.downloaded(next);
  expect(next.postMessage).toHaveBeenCalledOnce();
});

test("another page's update doesn't reload this one during a match", async () => {
  await updates.watchUpdates(reload);
  updates.allowUpdate(false);
  takesOver();
  expect(reload).not.toHaveBeenCalled();
  updates.allowUpdate(true);
  expect(reload).toHaveBeenCalledOnce();
});

test("the first version ever doesn't reload the app", async () => {
  workers.controller = null;
  await updates.watchUpdates(reload);
  updates.allowUpdate(true);
  takesOver();
  expect(reload).not.toHaveBeenCalled();
});

test("an app that stays open looks for a new version once an hour at most", async () => {
  await updates.watchUpdates(reload);
  look("visible");
  expect(registration.update).not.toHaveBeenCalled();
  vi.advanceTimersByTime(61 * 60_000);
  look("visible");
  look("visible");
  expect(registration.update).toHaveBeenCalledOnce();
});

test("Update now looks for the new version first", async () => {
  await updates.watchUpdates(reload);
  const next = new Worker();
  registration.next = next;
  const updating = updates.updateNow(reload);
  await vi.advanceTimersByTimeAsync(0);
  expect(reload).not.toHaveBeenCalled();
  registration.downloaded(next);
  expect(await updating).toBe(true);
  expect(next.postMessage).toHaveBeenCalledOnce();
  takesOver();
  expect(reload).toHaveBeenCalledOnce();
});

test("Update now reloads when there's nothing to wait for", async () => {
  await updates.watchUpdates(reload);
  expect(await updates.updateNow(reload)).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

test("Update now works without a worker", async () => {
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: undefined });
  await updates.watchUpdates(reload);
  expect(await updates.updateNow(reload)).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

test("Update now says when the new version can't be downloaded", async () => {
  await updates.watchUpdates(reload);
  registration.update.mockRejectedValueOnce(new TypeError("offline"));
  expect(await updates.updateNow(reload)).toBe(false);
  // The connection can also break off in the middle.
  const next = new Worker();
  registration.next = next;
  const updating = updates.updateNow(reload);
  await vi.advanceTimersByTimeAsync(0);
  registration.installing = null;
  next.become("redundant");
  expect(await updating).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

test("a version that was on its way when the app opened is used too", async () => {
  const next = new Worker();
  registration.installing = next;
  await updates.watchUpdates(reload);
  updates.allowUpdate(true);
  registration.downloaded(next);
  expect(next.postMessage).toHaveBeenCalledOnce();
});

test("a new version waits while something is open", async () => {
  await updates.watchUpdates(reload);
  updates.allowUpdate(true);
  const closed = [updates.holdUpdate(), updates.holdUpdate()];
  const next = new Worker();
  registration.found(next);
  registration.downloaded(next);
  closed[0]?.();
  expect(next.postMessage).not.toHaveBeenCalled();
  closed[1]?.();
  expect(next.postMessage).toHaveBeenCalledOnce();
});
