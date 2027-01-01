// Where the valley is seen from. Leaning moves the camera, and it turns to keep the middle of the
// valley where it was. That's what makes near and far move apart.

import type { Where } from "../../../phone/src/valley/lean";

const HOME = [0.25, 1.75, -1.5] as const;
/** How far it moves to the side and up when the phone is tilted all the way. */
const ASIDE = 0.25;
const UP = 0.156;
/** How much of that each one uses. A mouse goes all the way much more often than a phone does. */
const MOVES = { phone: 1, pc: 0.4 };
/** How far away the point is that it keeps looking at. */
const STEADY = 7.5;
const DOWN = 0.03;
const ZOOM = 1.18;
/** The horizon is a bit below the middle, so there's more sky. */
const RISE = 0.1;
/** The pictures have this shape, and the live valley shows just as much. */
const SHAPE = 780 / 1688;
/** How much of its width a window uses for that. The rest shows more to the sides. */
const WIDE = { phone: 1, pc: 0.72 };

/** Where the camera has flown to. */
export interface Fly {
  x: number;
  y: number;
  z: number;
  turn: number;
  nod: number;
}
export const REST: Fly = { x: HOME[0], y: HOME[1], z: HOME[2], turn: 0, nod: 0 };
export interface Camera {
  eye: readonly [x: number, y: number, z: number];
  /** Right, up and forward, one after the other. */
  look: readonly number[];
  scale: readonly [across: number, up: number];
  zoom: number;
  rise: number;
}

/** `x` and `y` are how far it leans, from -1 to 1. */
export function cameraAt(
  x: number,
  y: number,
  width: number,
  height: number,
  where: Where = "phone",
  fly: Fly = REST,
): Camera {
  const aside = x * ASIDE * MOVES[where];
  const up = y * UP * MOVES[where];
  const turn = fly.turn - Math.atan(aside / STEADY);
  const nod = fly.nod + DOWN - Math.atan(up / STEADY);
  const [cy, sy, cp, sp] = [Math.cos(turn), Math.sin(turn), Math.cos(nod), Math.sin(nod)];
  const unit = Math.max(width * WIDE[where], height * SHAPE);
  return {
    eye: [fly.x + aside * Math.cos(fly.turn), fly.y + up, fly.z],
    look: [cy, 0, -sy, -sy * sp, cp, -cy * sp, sy * cp, sp, cy * cp],
    scale: [(2 * unit) / width, (2 * unit) / height],
    zoom: ZOOM,
    rise: RISE,
  };
}
