// Where the camera is in the valley, and what light it has, for every place on the page.

import { clamp, lerp, soft } from "./math";
import type { Fly } from "./valley/camera";
import { type Cover, type ShaderCover, forShader } from "./valley/covers";
import type { Art } from "./valley/looks";
import type { Moment } from "./valley/scene";

const NAVY = [2, 10, 20] as const;
const DEEP = [1, 9, 14] as const;
const BROWN = [26, 11, 6] as const;
/** The page's own color. */
const NIGHT = [5, 11, 20] as const;

const even = (strength: number): Cover => [0, 0.33, 0.66, 1].map((at) => [NAVY, strength, at]);

/** One light, from one place on the page to another. */
export interface Light {
  art: Art;
  cover: ShaderCover;
  /** From 0 to 1: how much the brightest light is held back, for the text in front of it. */
  calm: number;
  from: number;
  to: number;
}

/** What each section looks like. */
export const LOOK = {
  dive: { art: "match", cover: forShader(even(0)), calm: 0 },
  does: { art: "night", cover: forShader(even(0.5)), calm: 1 },
  works: {
    art: "match",
    cover: forShader([
      [BROWN, 0.46, 0],
      [BROWN, 0.4, 0.5],
      [BROWN, 0.5, 0.8],
      [BROWN, 0.5, 1],
    ]),
    calm: 1,
  },
  how: { art: "queue", cover: forShader(even(0.58)), calm: 1 },
  download: {
    art: "queue",
    cover: forShader([
      [NAVY, 0.46, 0],
      [NAVY, 0.34, 0.5],
      [DEEP, 0.42, 0.8],
      [DEEP, 0.5, 1],
    ]),
    calm: 1,
  },
  code: {
    art: "queue",
    cover: forShader([
      [NAVY, 0.7, 0],
      [NAVY, 0, 0.25],
      [NIGHT, 0, 0.72],
      [NIGHT, 1, 1],
    ]),
    calm: 0,
  },
  questions: { art: "closed", cover: forShader(even(0.74)), calm: 1 },
} satisfies Record<string, { art: Art; cover: ShaderCover; calm: number }>;

const bend = (z: number) => Math.sin(z * 0.33 + 0.6) * 0.85 * soft(z / 5) + 0.25;

/** Down the river, `t` of the way. */
export function fly(t: number): Fly {
  const z = lerp(-1.5, 4.6, t);
  const turn = Math.atan(bend(z + 1.6) - bend(z)) * 0.5;
  return {
    x: bend(z),
    y: lerp(1.75, 1.05, soft(t * 1.6)),
    z,
    turn,
    nod: 0.02 * soft((z + 1.5) / 3),
  };
}

/** Starts and stops gently, and is never faster than the page. */
export function along(go: number): number {
  const at = clamp(go);
  if (at < 0.1) return (at * at) / 0.19;
  if (at > 0.95) return 1 - ((1 - at) * (1 - at)) / 0.095;
  return lerp(0.01 / 0.19, 1 - 0.0025 / 0.095, (at - 0.1) / 0.85);
}

/** What the valley looks like with `y` pixels scrolled. */
export function momentAt(lights: Light[], y: number, t: number, lean: [number, number]): Moment {
  const at = Math.max(
    0,
    lights.findLastIndex((light) => light.from <= y),
  );
  const a = lights[at] as Light;
  const b = lights[at + 1] ?? a;
  const mix = b !== a && y > a.to ? soft((y - a.to) / Math.max(1, b.from - a.to)) : 0;
  const both = (x: number[], z: number[]) => x.map((v, i) => lerp(v, z[i] ?? 0, mix));
  const cover = both(a.cover.cover, b.cover.cover);
  const coverAt = both(a.cover.coverAt, b.cover.coverAt);
  const rest = { lean, fly: fly(t), cover, coverAt, calm: lerp(a.calm, b.calm, mix) };
  if ((a.art === "match") === (b.art === "match")) return { from: a.art, to: b.art, mix, ...rest };
  // Gold and teal meet in a violet dusk.
  return mix < 0.5
    ? { from: a.art, to: "dusk", mix: mix * 2, ...rest }
    : { from: "dusk", to: b.art, mix: mix * 2 - 1, ...rest };
}
