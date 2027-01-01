import { expect, test } from "vitest";
import { Lean, type Where } from "./lean";

/** Leans all the way at once and gives back how far it is after each frame. */
function leaning(where: Where, seconds: number) {
  const lean = new Lean(where);
  lean.to(1, -1);
  return Array.from({ length: seconds * 240 }, () => {
    lean.pass(1 / 240);
    return lean.x;
  });
}

test("it gets where the phone or the mouse says", () => {
  for (const where of ["phone", "pc"] as const) {
    expect(leaning(where, 3).at(-1)).toBeCloseTo(1, 2);
  }
  const lean = new Lean("pc");
  lean.to(0.5, -0.25);
  lean.pass(5);
  expect(lean.x).toBeCloseTo(0.5);
  expect(lean.y).toBeCloseTo(-0.25);
});

test("on a PC it starts gently, because a mouse can jump", () => {
  const first = (where: Where) => leaning(where, 1)[0] ?? 0;
  expect(first("pc")).toBeLessThan(first("phone") / 10);
  const steps = leaning("pc", 1).map((at, frame, all) => at - (all[frame - 1] ?? 0));
  expect(Math.max(...steps)).toBeLessThan(0.006);
});
