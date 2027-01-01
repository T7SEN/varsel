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
