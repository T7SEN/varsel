import { expect, test } from "vitest";
import { ease } from "./ease";

/** Every value on the way from 0 to 1, at this many frames a second. */
function way(rate: number, seconds: number) {
  let value = 0;
  let speed = 0;
  const all = [value];
  for (let frame = 0; frame < rate * seconds; frame++) {
    [value, speed] = ease(value, speed, 1, 5, 1 / rate);
    all.push(value);
  }
  return all;
}

test("it starts gently, never goes back, and stops at the goal", () => {
  const all = way(60, 3);
  const steps = all.slice(1).map((value, at) => value - (all[at] ?? 0));
  expect(steps[0]).toBeLessThan(Math.max(...steps) / 3);
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...all)).toBeLessThanOrEqual(1);
  expect(all.at(-1)).toBeCloseTo(1, 4);
});

test("it takes just as long on a fast screen as on a slow one", () => {
  expect(way(120, 0.5).at(-1)).toBeCloseTo(way(30, 0.5).at(-1) ?? 0, 6);
});

test("a new goal halfway doesn't make it jump", () => {
  let [value, speed] = ease(0, 0, 1, 5, 0.2);
  const before = speed;
  [value, speed] = ease(value, speed, -1, 5, 0.0001);
  expect(speed).toBeCloseTo(before, 1);
});
