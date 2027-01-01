import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FromValley, ToValley } from "../../../phone/src/valley/worker";
import { Scene, artFor } from "./Scene";
import type { View } from "./pc";

const status: View["status"] = {
  phase: "lobby",
  relay: "connected",
  phonesConnected: 1,
  awake: false,
  playing: false,
  summary: "",
};
const canvas = HTMLCanvasElement.prototype as { transferControlToOffscreen?: () => unknown };
let told: ToValley[];
let stopped: boolean;
let says: (message: FromValley) => void;

beforeEach(() => {
  told = [];
  stopped = false;
  canvas.transferControlToOffscreen = () => ({});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: { data: FromValley }) => void;
      constructor() {
        says = (data) => this.onmessage?.({ data });
      }
      postMessage = (message: ToValley) => void told.push(message);
      terminate = () => void (stopped = true);
    },
  );
});
afterEach(() => {
  cleanup();
  delete canvas.transferControlToOffscreen;
  vi.unstubAllGlobals();
});

const scene = () => document.querySelector(".scene") as HTMLElement;
const move = (clientX: number, clientY: number) =>
  dispatchEvent(new MouseEvent("pointermove", { clientX, clientY }));

test.each([
  ["home", "lobby", "connected", "night"],
  ["phones", "inQueue", "connected", "queue"],
  ["home", "champSelect", "connected", "queue"],
  ["settings", "matchFound", "connected", "match"],
  ["home", "matchFound", "connecting", "lost"],
  ["home", "lobby", "full", "lost"],
  // Without League there's nothing to lose, just like for the logo.
  ["home", "leagueClosed", "connecting", "closed"],
  ["home", "inGame", "connected", "night"],
  ["pair", "matchFound", "connected", "pairing"],
] as const)("the scene for %s, %s, %s is %s", (page, phase, relay, art) => {
  expect(artFor(page, { ...status, phase, relay })).toBe(art);
});

test("the two lights become one once the phone is paired", () => {
  expect(artFor("pair", status, true)).toBe("night");
  expect(artFor("pair", { ...status, phase: "matchFound" }, true)).toBe("match");
});

test("the live valley follows the state and the page", () => {
  const { rerender } = render(<Scene page="home" status={status} />);
  expect(told[0]).toMatchObject({ type: "start", where: "pc", art: "night" });
  says("ready");
  expect(scene().dataset.live).toBe("");
  told = [];
  rerender(<Scene page="home" status={{ ...status, phase: "matchFound" }} />);
  expect(told).toMatchObject([{ type: "show", art: "match" }]);
  const [home] = told;
  rerender(<Scene page="settings" status={{ ...status, phase: "matchFound" }} />);
  expect(told[1]).toMatchObject({ type: "show", art: "match" });
  expect(told[1]).not.toEqual(home);
});

test("news that changes nothing about the scene doesn't wake it", () => {
  const { rerender } = render(<Scene page="home" status={status} />);
  told = [];
  rerender(<Scene page="home" status={{ ...status, phonesConnected: 2 }} />);
  expect(told).toEqual([]);
});

test("it stands still when it's told to", () => {
  const { rerender } = render(<Scene page="home" status={status} />);
  expect(told[0]).toMatchObject({ still: false });
  rerender(<Scene page="home" status={status} still />);
  expect(told.at(-1)).toMatchObject({ type: "show", still: true });
  rerender(<Scene page="home" status={status} />);
  expect(told.at(-1)).toMatchObject({ type: "show", still: false });
});

test("the live valley can go away and come back while the window is open", () => {
  const { rerender } = render(<Scene page="home" status={status} />);
  says("ready");
  rerender(<Scene page="home" status={status} live={false} />);
  expect(stopped).toBe(true);
  expect(scene().dataset.live).toBeUndefined();
  told = [];
  move(5, 5);
  expect(told).toEqual([]);
  rerender(<Scene page="home" status={status} live />);
  expect(told[0]).toMatchObject({ type: "start", art: "night" });
});

test("it leans with the mouse, and back when the mouse leaves", () => {
  render(<Scene page="home" status={status} />);
  says("ready");
  move(0, 0);
  expect(told.at(-1)).toEqual({ type: "lean", x: -1, y: 1 });
  move(innerWidth, innerHeight);
  expect(told.at(-1)).toEqual({ type: "lean", x: 1, y: -1 });
  document.documentElement.dispatchEvent(new Event("pointerleave"));
  expect(told.at(-1)).toEqual({ type: "lean", x: 0, y: 0 });
});

test("nothing is left behind when it goes", () => {
  const { unmount } = render(<Scene page="home" status={status} />);
  says("ready");
  unmount();
  told = [];
  move(5, 5);
  expect(told).toEqual([]);
  expect(stopped).toBe(true);
});

test("without the live valley there's a picture with the same cover", () => {
  delete canvas.transferControlToOffscreen;
  const { rerender } = render(<Scene page="home" status={status} />);
  const cover = () => (scene().firstElementChild as HTMLElement).style.backgroundImage;
  const home = cover();
  expect(told).toEqual([]);
  expect(scene().dataset.art).toBe("night");
  expect(home).toContain("linear-gradient");
  rerender(<Scene page="settings" status={{ ...status, relay: "connecting" }} />);
  expect(scene().dataset.art).toBe("lost");
  expect(cover()).not.toBe(home);
});
