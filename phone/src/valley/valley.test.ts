import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { coverFor, forShader } from "./covers";
import type { FromValley, ToValley } from "./worker";

const canvas = HTMLCanvasElement.prototype as {
  transferControlToOffscreen?: () => OffscreenCanvas;
};
let workers: FakeWorker[];
let calm: boolean;
let show: typeof import("./valley").showValley;
let refresh: typeof import("./valley").refreshValley;

class FakeWorker {
  told: ToValley[] = [];
  stopped = false;
  onmessage: ((event: { data: FromValley }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor() {
    workers.push(this);
  }
  postMessage(message: ToValley) {
    this.told.push(message);
  }
  terminate() {
    this.stopped = true;
  }
}
const says = (message: FromValley) => workers.at(-1)?.onmessage?.({ data: message });
const valley = () => document.querySelector("[data-valley]") as HTMLElement;
const showing = () =>
  [...valley().querySelectorAll<HTMLElement>(".on")].map((layer) => layer.dataset.layer);

beforeEach(async () => {
  workers = [];
  calm = false;
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("matchMedia", () => ({ matches: calm }));
  canvas.transferControlToOffscreen = () => ({}) as OffscreenCanvas;
  vi.resetModules();
  ({ showValley: show, refreshValley: refresh } = await import("./valley"));
});
afterEach(() => {
  valley()?.remove();
  delete canvas.transferControlToOffscreen;
  vi.unstubAllGlobals();
});

test("the picture is there at once, and the live valley takes over when it's ready", () => {
  show("night");
  expect(showing()).toEqual(["night", "night cover"]);
  expect(workers[0]?.told[0]).toMatchObject({ type: "start", art: "night" });
  expect(valley().dataset.live).toBeUndefined();
  says("ready");
  expect(valley().dataset.live).toBe("");
});

test("a new screen changes the picture, the cover and the live valley together", () => {
  show("night");
  show("queue", true);
  expect(showing()).toEqual(["queue", "dense cover"]);
  expect(workers).toHaveLength(1);
  const cover = forShader(coverFor("queue", true, innerHeight));
  expect(workers[0]?.told.at(-1)).toEqual({ type: "show", art: "queue", cover });
});

test("a phone turned on its side gets another cover", () => {
  show("night");
  vi.stubGlobal("innerHeight", 360);
  dispatchEvent(new Event("resize"));
  const cover = forShader(coverFor("night", false, 360));
  expect(workers[0]?.told).toContainEqual({ type: "show", art: "night", cover });
  expect(showing()).toEqual(["night", "side cover"]);
});

test("without a way to draw it, the pictures stay", () => {
  delete canvas.transferControlToOffscreen;
  show("night");
  show("lost");
  expect(workers).toEqual([]);
  expect(showing()).toEqual(["lost", "lost cover"]);
});

test("a player who asked for less motion gets the pictures", () => {
  calm = true;
  show("night");
  expect(workers).toEqual([]);
});

test("it stands still while the animations are off in Varsel", () => {
  const page = document.documentElement;
  show("night");
  page.toggleAttribute("data-calm", true);
  refresh();
  expect(workers[0]?.stopped).toBe(true);
  expect(showing()).toEqual(["night", "night cover"]);
  page.toggleAttribute("data-calm", false);
  refresh();
  expect(workers).toHaveLength(2);
});

test("nothing is prepared while there are only seconds to accept", () => {
  show("match");
  expect(workers).toEqual([]);
  show("lost");
  expect(workers).toEqual([]);
  show("night");
  expect(workers).toHaveLength(1);
});

test("a phone that's too slow goes back to the pictures for good", () => {
  show("night");
  says("ready");
  says("failed");
  expect(workers[0]?.stopped).toBe(true);
  expect(valley().dataset.live).toBeUndefined();
  expect(valley().querySelector("canvas")).toBeNull();
  show("queue");
  expect(workers).toHaveLength(1);
  expect(showing()).toEqual(["queue", "queue cover"]);
});

test("when the phone takes its graphics away, it starts again, but not forever", () => {
  show("night");
  for (let time = 1; time <= 5; time++) {
    says("lost");
    show(time % 2 ? "queue" : "night");
  }
  expect(workers).toHaveLength(4);
  expect(workers.every(({ stopped }) => stopped)).toBe(true);
});

test("it rests while the app is hidden", () => {
  show("night");
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(workers[0]?.told.at(-1)).toEqual({ type: "visible", visible: false });
  hidden.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(workers[0]?.told.at(-1)).toEqual({ type: "visible", visible: true });
});

test("tilting the phone reaches the live valley", () => {
  show("night");
  says("ready");
  const hold = (gamma: number) =>
    dispatchEvent(Object.assign(new Event("deviceorientation"), { beta: 40, gamma }));
  hold(0);
  hold(11);
  expect(workers[0]?.told.at(-1)).toMatchObject({ type: "lean" });
});

test("a touch anywhere reaches the live valley, until it's gone", () => {
  show("night");
  const touch = () => dispatchEvent(new Event("pointerdown"));
  touch();
  expect(workers[0]?.told.at(-1)).toEqual({ type: "touch" });
  says("failed");
  const told = workers[0]?.told.length;
  touch();
  expect(workers[0]?.told).toHaveLength(told ?? 0);
});
