export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** From 0 to 1, slowly at both ends. */
export const soft = (v: number) => {
  const t = clamp(v);
  return t * t * (3 - 2 * t);
};
/** How far `v` is on the way from `a` to `b`, from 0 to 1. */
export const step = (a: number, b: number, v: number) => soft((v - a) / (b - a));
