import { expect, test } from "vitest";
import { type Camera, cameraAt } from "./camera";
import { COLUMNS, ROWS, buildGround, inView, spot } from "./ground";

/** Steep walls on both sides of a river, much like the real ones. */
const heights = Float32Array.from({ length: COLUMNS * ROWS }, (_, at) => {
  const [x] = spot(at, 0);
  return Math.min(Math.abs(x) * 0.8 - 0.4, 6);
});
const ground = buildGround(heights);
const tall = [780, 1688] as const;

const point = (at: number) => ground.points.subarray(at * 5, at * 5 + 3);

/** Where a point is on the screen, from -1 to 1, or null when it's behind the camera. */
function onScreen({ eye, look, scale, zoom, rise }: Camera, [x = 0, y = 0, z = 0]: Float32Array) {
  const [a, b, c] = [x - eye[0], y - eye[1], z - eye[2]];
  const along = (row: number) =>
    a * (look[row] ?? 0) + b * (look[row + 1] ?? 0) + c * (look[row + 2] ?? 0);
  const far = along(6);
  if (far < 0.1) return null;
  return [(along(0) * zoom * scale[0]) / far, ((along(3) * zoom) / far - rise) * scale[1]];
}

test("the tiles cover the ground once, without holes", () => {
  const cells = (COLUMNS - 1) * (ROWS - 1);
  const drawn = [...ground.land, ...ground.shore].reduce((sum, { count }) => sum + count, 0);
  expect(drawn).toBe(cells * 6);
  expect(Math.max(...ground.index.slice(-100))).toBeLessThan(ground.points.length / 5);
});

test("only the riverbank needs the careful edge", () => {
  expect(ground.shore.length).toBeGreaterThan(0);
  expect(ground.shore.length).toBeLessThan(ground.land.length);
});

test("nothing that's on the screen is left out, however the phone is held", () => {
  for (const [x, y] of [[0, 0], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) {
    for (const [width, height] of [tall, [1688, 780] as const]) {
      const camera = cameraAt(x, y, width, height);
      for (const tiles of [ground.land, ground.shore]) {
        const runs = inView(tiles, camera);
        const missed = tiles.filter(({ first, count }) => {
          if (runs.some(([from, many]) => first >= from && first < from + many)) return false;
          const corners = [...ground.index.subarray(first, first + count)];
          return corners.some((at) => {
            const [across = 9, up = 9] = onScreen(camera, point(at)) ?? [];
            return Math.abs(across) < 1 && Math.abs(up) < 1;
          });
        });
        expect(missed).toEqual([]);
      }
    }
  }
});

test("a phone held upright skips much of the ground", () => {
  const runs = inView(ground.land, cameraAt(0, 0, ...tall));
  const drawn = runs.reduce((sum, [, count]) => sum + count, 0);
  const all = ground.land.reduce((sum, { count }) => sum + count, 0);
  expect(drawn).toBeLessThan(all * 0.75);
});
