import { expect, test, vi } from "vitest";
import { Sharpness } from "./sharpness";

/** A phone that needs `full` milliseconds at full sharpness, of which `fixed` never goes away. */
function phone(full: number, fixed = 2) {
  const sharpness = new Sharpness();
  const cost = vi.fn(() => fixed + (full - fixed) * sharpness.scale ** 2);
  /** False once it gave up. */
  const run = (seconds: number, rate: number) => {
    for (let frame = 0; frame < seconds * rate; frame++) {
      if (!sharpness.passed(1 / rate, cost)) return false;
    }
    return true;
  };
  return { sharpness, cost, run };
}

test("a fast phone gets every pixel", () => {
  const { sharpness, cost } = phone(9);
  expect(sharpness.fit(cost)).toBe(true);
  expect(sharpness.scale).toBe(1);
});

test("a slower phone gets fewer pixels, so it stays smooth", () => {
  const { sharpness, cost } = phone(20);
  expect(sharpness.fit(cost)).toBe(true);
  expect(sharpness.scale).toBeLessThan(1);
  expect(sharpness.scale).toBeGreaterThanOrEqual(0.5);
  expect(cost()).toBeLessThan(12);
});

test("a phone that's far too slow doesn't get it at all", () => {
  const { sharpness, cost } = phone(200);
  expect(sharpness.fit(cost)).toBe(false);
});

test("a phone that slows down later gets fewer pixels", () => {
  const { sharpness, cost, run } = phone(9);
  sharpness.fit(cost);
  cost.mockImplementation(() => 26 * sharpness.scale ** 2);
  expect(run(20, 38)).toBe(true);
  expect(sharpness.scale).toBeLessThan(0.8);
});

test("a phone that saves power with fewer frames keeps its pixels", () => {
  const { sharpness, cost, run } = phone(9);
  sharpness.fit(cost);
  cost.mockClear();
  expect(run(120, 30)).toBe(true);
  expect(sharpness.scale).toBe(1);
  // Measuring takes a moment, so it isn't done over and over.
  expect(cost.mock.calls.length).toBeLessThan(6);
});

test("a phone that gets far too slow later gives up", () => {
  const { sharpness, cost, run } = phone(9);
  sharpness.fit(cost);
  cost.mockImplementation(() => 90);
  expect(run(60, 10)).toBe(false);
});
