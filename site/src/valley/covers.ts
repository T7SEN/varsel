// The dark cover over the valley, so the text on it stays readable. The page puts it over the
// pictures. The live valley draws its own, because a phone has a hard time with see-through layers
// this large.

/** From the top down: a color, how much it hides, and where it is, from 0 to 1. */
type Stop = [color: readonly [number, number, number], strength: number, place: number];
export type Cover = Stop[];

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
      const [color, strength] = step ?? [[0, 0, 0], 0];
      return [...color.map((part) => (part / 255) * strength), strength];
    }),
    coverAt: steps.map((step) => step?.[2] ?? 1),
  };
}
