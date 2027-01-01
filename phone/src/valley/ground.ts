// The ground as triangles. It's cut into tiles, so whatever is off the screen is never drawn.
// The numbers here have to match `shaders/ground.glsl`.

import type { Camera } from "./camera";

export const COLUMNS = 193;
export const ROWS = 289;
/** How many cells a tile has on each side. */
const TILE = 16;
const WATER = -0.12;
/** Half as wide as the part of the riverbed that `bank` in `light.glsl` knows. */
const BANK = 1.2;
const STRIP = 96;

type Spot = [x: number, y: number, z: number];

export interface Tile {
  /** Where its corners are in `index`. */
  first: number;
  count: number;
  low: Spot;
  high: Spot;
}

export interface Ground {
  /** For each point its place, and where that is on the map of the ground. */
  points: Float32Array;
  index: Uint32Array;
  land: Tile[];
  /** The tiles by the river. Their edge is worked out for every pixel. */
  shore: Tile[];
  river: { first: number; count: number };
}

const away = (row: number) => 0.45 * 80 ** row;

/** Where a point of the grid is. Far away they're further apart, but not on the screen. */
export function spot(at: number, height: number): Spot {
  const far = away(Math.floor(at / COLUMNS) / (ROWS - 1));
  const across = ((at % COLUMNS) / (COLUMNS - 1)) * 2 - 1;
  return [0.25 + across * 0.66 * (far + 0.9), height, -1.5 + far];
}

/** How far a place is from the middle of the river. */
function fromRiver(x: number, z: number) {
  const begun = Math.min(Math.max(z / 5, 0), 1);
  return x - Math.sin(z * 0.33 + 0.6) * 0.85 * begun * begun * (3 - 2 * begun) - 0.25;
}

/** `heights` has one for each point of the grid. */
export function buildGround(heights: Float32Array): Ground {
  const points: number[] = [];
  const index: number[] = [];
  const land: Tile[] = [];
  const shore: Tile[] = [];

  /** Its cells that are, or aren't, by the river. */
  const addTile = (left: number, top: number, byRiver: boolean) => {
    const first = index.length;
    // Each tile has its own points. A phone works through all of them between the first and the
    // last one a tile uses, and with shared points that would be most of the ground.
    const own = new Map<number, number>();
    const low: Spot = [Infinity, Infinity, Infinity];
    const high: Spot = [-Infinity, -Infinity, -Infinity];
    const add = (at: number) => {
      let known = own.get(at);
      if (known === undefined) {
        const place = spot(at, heights[at] ?? 0);
        known = points.length / 5;
        own.set(at, known);
        const row = Math.floor(at / COLUMNS) / (ROWS - 1);
        points.push(...place, (at % COLUMNS) / (COLUMNS - 1), row);
        for (const axis of [0, 1, 2] as const) {
          low[axis] = Math.min(low[axis], place[axis]);
          high[axis] = Math.max(high[axis], place[axis]);
        }
      }
      index.push(known);
    };
    for (let y = top; y < top + TILE; y++) {
      for (let x = left; x < left + TILE; x++) {
        const at = y * COLUMNS + x;
        const corners = [at, at + 1, at + COLUMNS, at + COLUMNS + 1] as const;
        const near = corners.some((corner) => {
          const [side, , z] = spot(corner, 0);
          return Math.abs(fromRiver(side, z)) < BANK;
        });
        const flat = corners.some((corner) => (heights[corner] ?? 0) < 0.25);
        if ((near && flat) !== byRiver) continue;
        const [a, b, c, d] = corners;
        // Every other cell is cut the other way, so the cuts don't show as lines.
        for (const corner of (x + y) % 2 ? [a, b, c, b, d, c] : [a, b, d, a, d, c]) add(corner);
      }
    }
    if (index.length === first) return;
    (byRiver ? shore : land).push({ first, count: index.length - first, low, high });
  };
  for (const byRiver of [false, true]) {
    for (let top = 0; top < ROWS - 1; top += TILE) {
      for (let left = 0; left < COLUMNS - 1; left += TILE) addTile(left, top, byRiver);
    }
  }

  // The river is flat, so one strip that follows its bends is enough.
  const first = index.length;
  for (let row = 0; row <= STRIP; row++) {
    const z = -1.5 + away(row / STRIP);
    const at = points.length / 5;
    for (const side of [-1.15, 1.15]) points.push(side - fromRiver(0, z), WATER, z, 0, 0);
    if (row > 0) index.push(at - 2, at - 1, at, at - 1, at + 1, at);
  }
  return {
    points: new Float32Array(points),
    index: new Uint32Array(index),
    land,
    shore,
    river: { first, count: index.length - first },
  };
}

/** False when a tile is surely off the screen. */
function sees({ eye, look, scale, zoom, rise }: Camera, { low, high }: Tile) {
  // How many of its corners are past each edge of the screen, and behind the camera.
  const past = [0, 0, 0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const x = (corner & 1 ? high : low)[0] - eye[0];
    const y = (corner & 2 ? high : low)[1] - eye[1];
    const z = (corner & 4 ? high : low)[2] - eye[2];
    const along = (row: number) =>
      x * (look[row] ?? 0) + y * (look[row + 1] ?? 0) + z * (look[row + 2] ?? 0);
    const far = along(6);
    const across = along(0) * zoom * scale[0];
    const up = (along(3) * zoom - rise * far) * scale[1];
    [across < -far, across > far, up < -far, up > far, far < 0.05].forEach((out, edge) => {
      if (out) past[edge] = (past[edge] ?? 0) + 1;
    });
  }
  return !past.includes(8);
}

/** What to draw, as parts of `index`. Tiles that follow each other are drawn in one go. */
export function inView(tiles: Tile[], camera: Camera): [first: number, count: number][] {
  const runs: [number, number][] = [];
  for (const tile of tiles) {
    if (!sees(camera, tile)) continue;
    const last = runs.at(-1);
    if (last && last[0] + last[1] === tile.first) last[1] += tile.count;
    else runs.push([tile.first, tile.count]);
  }
  return runs;
}
