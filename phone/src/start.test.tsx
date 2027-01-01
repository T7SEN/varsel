import { act, cleanup, render, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stopLink } from "./connection/link";
import { savePc } from "./connection/keys";
import { start } from "./start";
import { heading } from "./testing/open";
import { bePhone, workers } from "./testing/phone";
import { button, text } from "./testing/show";

vi.mock("./setup/camera", () => ({ watchCamera: async () => {} }));

const load = vi.hoisted(() => ({ fails: false }));
vi.mock("./connection/keys", async (original) => {
  const keys = await original<typeof import("./connection/keys")>();
  const loadCode = () => (load.fails ? Promise.reject(new TypeError("offline")) : keys.loadCode());
  return { ...keys, loadCode };
});

const blocked = () => {
  throw new DOMException("blocked", "SecurityError");
};

beforeEach(() => {
  bePhone("android");
  vi.stubGlobal("indexedDB", new IDBFactory());
  history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  leave.mockClear();
  stay.mockClear();
  stopLink();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const leave = vi.fn();
const stay = vi.fn();
const opens = async () => {
  const app = await start({ leave, stay });
  await act(async () => void render(app));
};

test("a phone that keeps nothing says so instead of staying blank", async () => {
  vi.stubGlobal("indexedDB", { open: blocked });
  await opens();
  expect(heading()).toBe("Varsel couldn't start");
  expect(text()).toContain("private browsing");
  expect(button("Try again")).not.toBeNull();
});

test("says it's the connection when a part of the app didn't load", async () => {
  load.fails = true;
  await opens();
  load.fails = false;
  expect(heading()).toBe("Varsel couldn't start");
  expect(text()).toContain("Check your connection");
  expect(text()).not.toContain("private browsing");
});

test("a phone without animations starts without them", async () => {
  localStorage.setItem("animations", "off");
  await opens();
  expect(document.documentElement.hasAttribute("data-calm")).toBe(true);
  localStorage.clear();
  await opens();
  expect(document.documentElement.hasAttribute("data-calm")).toBe(false);
});

test("a phone that only refuses the small things still works", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  await opens();
  expect(heading()).toBe("Accept your League match from your phone");
});

/** A pairing link that nobody made. It's only looked at once the phone pairs. */
const LINK = `#1.${"a".repeat(20)}`;

test("a phone keeps the app, with or without a link", async () => {
  await opens();
  expect(leave).not.toHaveBeenCalled();
  expect(stay).toHaveBeenCalledOnce();
});

test("a PC goes to the page about Varsel, and keeps nothing of the app", async () => {
  bePhone("pc");
  await opens();
  expect(leave).toHaveBeenCalledExactlyOnceWith("/");
  expect(stay).not.toHaveBeenCalled();
  expect(text()).toBe("");
});

test("a pairing link opened on a PC goes to its own page, and the code isn't used", async () => {
  bePhone("pc");
  workers.length = 0;
  history.replaceState(null, "", `/app${LINK}`);
  await opens();
  expect(leave).toHaveBeenCalledExactlyOnceWith(`/code${LINK}`);
  expect(stay).not.toHaveBeenCalled();
  expect(text()).toBe("");
  expect(workers).toEqual([]);
});

test("a device that was taken for a PC can still pair", async () => {
  bePhone("pc");
  history.replaceState(null, "", `/app?pair${LINK}`);
  await opens();
  expect(leave).not.toHaveBeenCalled();
  expect(stay).toHaveBeenCalledOnce();
  expect(location.hash).toBe("");
  // It goes on with the link, which is made up here.
  await waitFor(() => expect(heading()).toBe("That code ran out"));
});

test("a device that's paired already opens the app, whatever it is", async () => {
  bePhone("pc");
  await savePc({ id: "desk", name: "Desk PC", noisePublic: new Uint8Array(32) });
  await opens();
  expect(leave).not.toHaveBeenCalled();
  expect(stay).toHaveBeenCalledOnce();
});
