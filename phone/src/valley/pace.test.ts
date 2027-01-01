import { expect, test } from "vitest";
import { Pace } from "./pace";

/** How many frames a second are drawn on a screen this fast, from one second to another. */
function drawn(rate: number, from = 0, to = 4, pace = new Pace(), each = (_now: number) => {}) {
  let count = 0;
  for (let frame = from * rate + 1; frame <= to * rate; frame++) {
    // No screen is perfectly even.
    const now = (frame * 1000) / rate + (frame % 3) * 0.3;
    each(now);
    if (pace.isDue(now)) count += 1;
  }
  return Math.round(count / (to - from));
}

test("every screen gets a steady pace of about 60, and never fewer", () => {
  expect(drawn(60)).toBeCloseTo(60, -1);
  expect(drawn(90)).toBeCloseTo(90, -1);
  expect(drawn(120)).toBeCloseTo(60, -1);
  expect(drawn(144)).toBeCloseTo(72, -1);
  expect(drawn(30)).toBeCloseTo(30, -1);
});

test("after a while without a change it takes half as many, to save power", () => {
  for (const rate of [60, 90, 120]) {
    const pace = new Pace();
    drawn(rate, 0, 6, pace);
    expect(pace.rests).toBe(true);
    expect(drawn(rate, 6, 10, pace)).toBeCloseTo(30, -1);
    pace.stir(10_000);
    expect(pace.rests).toBe(false);
    expect(drawn(rate, 10, 14, pace)).toBeGreaterThan(55);
  }
});

test("a PC gets every frame of its screen while something changes", () => {
  const pc = () => new Pace("pc");
  expect(drawn(60, 0, 4, pc())).toBeCloseTo(60, -1);
  expect(drawn(144, 0, 4, pc())).toBeCloseTo(144, -1);
  expect(drawn(240, 0, 4, pc())).toBeCloseTo(240, -1);
  const rested = pc();
  drawn(240, 0, 6, rested);
  expect(drawn(240, 6, 10, rested)).toBeLessThan(40);
});

test("during a game nothing is drawn, except for a moment after a change", () => {
  const pace = new Pace("pc");
  pace.stopsAtRest = true;
  expect(drawn(240, 0, 4, pace)).toBeGreaterThan(200);
  expect(pace.stopped).toBe(false);
  expect(drawn(240, 5, 9, pace)).toBe(0);
  expect(pace.stopped).toBe(true);
  pace.stir(9000);
  expect(pace.stopped).toBe(false);
  expect(drawn(240, 9, 12, pace)).toBeGreaterThan(200);
  drawn(240, 12, 14, pace);
  pace.stopsAtRest = false;
  expect(drawn(240, 14, 18, pace)).toBeGreaterThan(25);
});

test("a phone in the hand stays at full pace, and one on the table doesn't", () => {
  const hand = new Pace();
  const table = new Pace();
  const hold = (now: number) => hand.lean(Math.sin(now / 900) * 0.2, 0, now);
  const lie = (now: number) => table.lean(Math.sin(now) * 0.002, 0.1, now);
  expect(drawn(60, 0, 20, hand, hold)).toBeCloseTo(60, -1);
  drawn(60, 0, 10, table, lie);
  expect(drawn(60, 10, 20, table, lie)).toBeCloseTo(30, -1);
});

const sleepy = () => {
  const pace = new Pace();
  pace.sleeps = true;
  return pace;
};

test("on a phone it comes to rest after half a minute without a change", () => {
  const pace = sleepy();
  expect(drawn(60, 0, 4, pace)).toBeCloseTo(60, -1);
  expect(drawn(60, 4, 29, pace)).toBeCloseTo(30, -1);
  expect(pace.flow).toBe(1);
  // It slows down first, so nobody sees it stop.
  expect(drawn(60, 30, 32, pace)).toBeCloseTo(30, -1);
  expect(pace.flow).toBeGreaterThan(0);
  expect(pace.flow).toBeLessThan(1);
  drawn(60, 32, 36, pace);
  expect(pace.flow).toBe(0);
  expect(pace.stopped).toBe(true);
  expect(drawn(60, 36, 60, pace)).toBe(0);
});

test("it never speeds up on the way to its rest, and never slows down while it wakes", () => {
  const pace = sleepy();
  const flows = (from: number, to: number) => {
    const all: number[] = [];
    drawn(60, from, to, pace, () => all.push(pace.flow));
    return all;
  };
  const down = flows(0, 40);
  expect(down).toEqual([...down].sort((a, b) => b - a));
  pace.stir(40_000);
  const up = flows(40, 43);
  expect(up).toEqual([...up].sort((a, b) => a - b));
  expect(up[10]).toBeLessThan(0.3);
  expect(up.at(-1)).toBe(1);
});

test("a touch wakes it, and the half minute starts again", () => {
  const pace = sleepy();
  drawn(60, 0, 50, pace);
  expect(pace.stopped).toBe(true);
  pace.stir(50_000);
  expect(pace.stopped).toBe(false);
  expect(drawn(60, 50, 54, pace)).toBeCloseTo(60, -1);
  drawn(60, 54, 79, pace);
  expect(pace.flow).toBe(1);
  drawn(60, 79, 86, pace);
  expect(pace.stopped).toBe(true);
});

test("a touch while it slows down brings it back from there", () => {
  const pace = sleepy();
  drawn(60, 0, 32, pace);
  const slow = pace.flow;
  pace.stir(32_000);
  pace.isDue(32_016);
  expect(Math.abs(pace.flow - slow)).toBeLessThan(0.1);
  drawn(60, 32.1, 34, pace);
  expect(pace.flow).toBe(1);
});

test("a hand that isn't quite still doesn't keep it awake, but a clear tilt wakes it", () => {
  const pace = sleepy();
  const hold = (now: number) =>
    pace.lean(Math.sin(now / 700) * 0.06, Math.cos(now / 900) * 0.06, now);
  drawn(60, 0, 40, pace, hold);
  expect(pace.stopped).toBe(true);
  expect(drawn(60, 40, 60, pace, hold)).toBe(0);
  expect(pace.lean(0.4, 0, 60_000)).toBe(true);
  expect(pace.stopped).toBe(false);
  expect(drawn(60, 60, 64, pace)).toBeCloseTo(60, -1);
});

test("without being told to, it never comes to rest by itself", () => {
  for (const where of ["phone", "pc"] as const) {
    const pace = new Pace(where);
    drawn(60, 0, 100, pace);
    expect(pace.stopped).toBe(false);
    expect(pace.flow).toBe(1);
    expect(drawn(60, 100, 104, pace)).toBeCloseTo(30, -1);
  }
});

test("it stops where it is, so small tilts don't move it on the way to its rest", () => {
  const pace = sleepy();
  drawn(60, 0, 20, pace);
  expect(pace.lean(0.05, 0, 20_000)).toBe(true);
  drawn(60, 20, 31, pace);
  expect(pace.lean(0.1, 0, 31_000)).toBe(false);
  pace.stir(31_500);
  expect(pace.lean(0.05, 0, 31_600)).toBe(true);
});
