import { expect, test } from "vitest";
import { cameraAt } from "./camera";
import type { Where } from "./lean";

test("a phone sees as much of the valley as its pictures show", () => {
  const { scale } = cameraAt(0, 0, 390, 844);
  expect(scale[0]).toBeCloseTo(2);
  expect(scale[1]).toBeCloseTo((2 * 390) / 844);
});

test("a wide window sees more to the sides, so the mountains stay in it", () => {
  const phone = cameraAt(0, 0, 900, 560, "phone").scale;
  const pc = cameraAt(0, 0, 900, 560, "pc").scale;
  expect(pc[0]).toBeCloseTo(phone[0] * 0.72);
  // Nothing gets stretched.
  expect(pc[0] / pc[1]).toBeCloseTo(560 / 900);
});

test("the view moves less in a window, because a mouse is always on the move", () => {
  const moved = (where: Where) => {
    const [from, to] = [cameraAt(0, 0, 900, 560, where), cameraAt(1, 1, 900, 560, where)];
    return [to.eye[0] - from.eye[0], to.eye[1] - from.eye[1]] as const;
  };
  const [phone, pc] = [moved("phone"), moved("pc")];
  expect(phone[0]).toBeCloseTo(0.25);
  expect(phone[1]).toBeCloseTo(0.156);
  expect(pc[0]).toBeCloseTo(phone[0] * 0.4);
  expect(pc[1]).toBeCloseTo(phone[1] * 0.4);
});
