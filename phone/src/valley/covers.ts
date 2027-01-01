// The dark cover over the valley, so the text on it stays readable. The page puts it over the
// pictures. The live valley draws its own, because a phone has a hard time with see-through layers
// this large.

import type { Art } from "./looks";

/** From the top down: a color, how much it hides, and where it is, from 0 to 1. */
type Stop = [color: readonly [number, number, number], strength: number, place: number];
export type Cover = Stop[];

const NAVY = [2, 10, 20] as const;
const DEEP = [1, 9, 14] as const;
const SEA = [2, 14, 22] as const;
const BROWN = [38, 14, 12] as const;
const WINE = [24, 5, 10] as const;

const NIGHT: Cover = [[NAVY, 0.64, 0], [NAVY, 0.56, 0.31], [DEEP, 0, 0.5], [DEEP, 0.8, 0.84]];

const COVERS = {
  night: NIGHT,
  pairing: NIGHT,
  // The time waited is over the brightest part of the valley.
  queue: [[NAVY, 0.66, 0], [NAVY, 0.62, 0.31], [NAVY, 0.34, 0.48], [DEEP, 0.8, 0.84]],
  match: [[BROWN, 0.66, 0], [BROWN, 0.4, 0.4], [BROWN, 0.5, 0.56], [[24, 9, 6], 0.72, 0.9]],
  lost: [[WINE, 0.64, 0], [WINE, 0.54, 0.32], [[18, 4, 8], 0, 0.52], [[18, 4, 8], 0.84, 0.9]],
  closed: [[NAVY, 0.34, 0], [DEEP, 0, 0.4], [DEEP, 0.5, 0.92]],
  alert: [[SEA, 0.76, 0], [SEA, 0.62, 0.38], [DEEP, 0, 0.6], [DEEP, 0.84, 0.86]],
  // The valley is what a new player sees first, so only the text at the top is on a dark part.
  welcome: [[NAVY, 0.62, 0], [NAVY, 0.55, 0.27], [NAVY, 0.04, 0.44], [DEEP, 0.7, 0.9]],
  /** For a screen full of text. */
  "warm dense": [[[30, 12, 10], 0.74, 0], [[30, 12, 10], 0.64, 0.45], [[20, 8, 6], 0.86, 1]],
  dense: [[NAVY, 0.72, 0], [NAVY, 0.54, 0.4], [DEEP, 0.74, 0.88]],
  // On a phone on its side there's text everywhere.
  side: [[NAVY, 0.74, 0], [DEEP, 0.8, 1]],
  "warm side": [[BROWN, 0.7, 0], [[24, 9, 6], 0.76, 1]],
} satisfies Record<Art | "dense" | "warm dense" | "side" | "warm side", Cover>;

/** A phone on its side isn't taller than this. */
const LOW = 480;

export function coverName(art: Art, dense: boolean, height: number): keyof typeof COVERS {
  if (height <= LOW) return art === "match" || art === "lost" ? "warm side" : "side";
  if (dense) return art === "match" ? "warm dense" : "dense";
  return art;
}

export const coverFor = (art: Art, dense: boolean, height: number): Cover =>
  COVERS[coverName(art, dense, height)];

export const asGradient = (cover: Cover) =>
  `linear-gradient(180deg, ${cover
    .map(([color, strength, place]) => `rgb(${color.join(" ")} / ${strength}) ${place * 100}%`)
    .join(", ")})`;

/** Always as many steps, so one cover can change into another. */
const STEPS = 4;

export interface ShaderCover {
  /** Four colors with their strength, already mixed with it. */
  cover: number[];
  coverAt: number[];
}

export function forShader(cover: Cover): ShaderCover {
  const steps = Array.from({ length: STEPS }, (_, at) => cover[at] ?? cover.at(-1));
  return {
    cover: steps.flatMap((step) => {
      const [color, strength] = step ?? [NAVY, 0];
      return [...color.map((part) => (part / 255) * strength), strength];
    }),
    coverAt: steps.map((step) => step?.[2] ?? 1),
  };
}
