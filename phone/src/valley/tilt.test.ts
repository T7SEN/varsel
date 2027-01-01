import { afterEach, expect, test, vi } from "vitest";
import { bePhone } from "../testing/phone";
import { allowTilt, allowTiltAgain, needsLeave, tiltIsOn, turnOffTilt, watchTilt } from "./tilt";

const lean = vi.fn((_x: number, _y: number) => {});
let stop = () => {};
afterEach(() => {
  stop();
  lean.mockClear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hold = (beta: number | null, gamma: number | null) =>
  dispatchEvent(Object.assign(new Event("deviceorientation"), { beta, gamma }));
const last = () => lean.mock.lastCall ?? [];

test("the way the phone is held at first is the middle", () => {
  stop = watchTilt(lean);
  hold(50, 10);
  expect(last()).toEqual([0, 0]);
  hold(50, 21);
  expect(last()[0]).toBeCloseTo(0.5, 1);
  hold(39, 10);
  expect(last()[1]).toBeCloseTo(0.5, 1);
});

test("it never leans further than all the way", () => {
  stop = watchTilt(lean);
  hold(0, 0);
  hold(-60, 60);
  expect(last()).toEqual([1, 1]);
});

test("another way of holding it slowly becomes the middle", () => {
  stop = watchTilt(lean);
  hold(40, 0);
  for (let event = 0; event < 1500; event++) hold(40, 15);
  expect(Math.abs(last()[0] ?? 1)).toBeLessThan(0.05);
});

test("a phone on its side leans the right way", () => {
  vi.stubGlobal("screen", { orientation: { angle: 90 } });
  stop = watchTilt(lean);
  hold(0, -40);
  hold(11, -40);
  expect(last()[0]).toBeCloseTo(0.5, 1);
  expect(last()[1]).toBeCloseTo(0, 1);
});

test("a computer without a sensor doesn't lean", () => {
  stop = watchTilt(lean);
  hold(null, null);
  expect(lean).not.toHaveBeenCalled();
});

test("it stops when asked to", () => {
  watchTilt(lean)();
  hold(50, 10);
  expect(lean).not.toHaveBeenCalled();
});

/** An iPhone, and what the player says when it asks. */
function beIphone(answer: "granted" | "denied") {
  bePhone("iphone", { installed: true });
  const requestPermission = vi.fn(async () => answer);
  vi.stubGlobal("DeviceOrientationEvent", { requestPermission });
  return requestPermission;
}

test("only an iPhone has to ask", () => {
  bePhone("android");
  vi.stubGlobal("DeviceOrientationEvent", { requestPermission: async () => "granted" });
  expect(needsLeave()).toBe(false);
  beIphone("granted");
  expect(needsLeave()).toBe(true);
  // One from before iOS 13 can't ask.
  vi.stubGlobal("DeviceOrientationEvent", {});
  expect(needsLeave()).toBe(false);
});

test("an iPhone follows its tilt only while the player wants that", async () => {
  beIphone("granted");
  stop = watchTilt(lean);
  hold(50, 10);
  expect(lean).not.toHaveBeenCalled();
  expect(await allowTilt()).toBe(true);
  hold(50, 10);
  hold(50, 21);
  expect(last()[0]).toBeCloseTo(0.5, 1);
  turnOffTilt();
  hold(50, 32);
  expect(last()).toEqual([0, 0]);
  expect(tiltIsOn()).toBe(false);
});

test("another phone follows its tilt until the player turns that off", async () => {
  bePhone("android");
  expect(tiltIsOn()).toBe(true);
  stop = watchTilt(lean);
  hold(50, 10);
  hold(50, 21);
  expect(last()[0]).toBeCloseTo(0.5, 1);
  turnOffTilt();
  hold(50, 32);
  expect(last()).toEqual([0, 0]);
  expect(await allowTilt()).toBe(true);
});

test("an iPhone that said no stays off", async () => {
  beIphone("denied");
  expect(await allowTilt()).toBe(false);
  expect(tiltIsOn()).toBe(false);
});

test("after a restart the first tap turns it on again, but never during a match", async () => {
  const ask = beIphone("granted");
  let match = true;
  await allowTilt();
  ask.mockClear();
  const forget = allowTiltAgain(() => !match);
  document.body.click();
  expect(ask).not.toHaveBeenCalled();
  match = false;
  document.body.click();
  document.body.click();
  expect(ask).toHaveBeenCalledTimes(1);
  forget();
});

test("without a yes from before, a tap doesn't ask for anything", () => {
  const ask = beIphone("granted");
  const forget = allowTiltAgain(() => true);
  document.body.click();
  expect(ask).not.toHaveBeenCalled();
  forget();
});
