import { expect, test } from "vitest";
import { type Cover, asGradient, coverFor, forShader } from "./covers";

/** What the shader makes of it: the color to add and how much of the valley it hides. */
function at(cover: Cover, place: number) {
  const { cover: colors, coverAt } = forShader(cover);
  let next = coverAt.findIndex((stop) => stop >= place);
  if (next < 0) next = 3;
  const before = Math.max(next - 1, 0);
  const [from = 0, to = 0] = [coverAt[before], coverAt[next]];
  const part = to > from ? Math.min(Math.max((place - from) / (to - from), 0), 1) : 1;
  return [0, 1, 2, 3].map((channel) => {
    const [a = 0, b = 0] = [colors[before * 4 + channel], colors[next * 4 + channel]];
    return a + (b - a) * part;
  });
}

test("the gradient for the pictures says what's in the list", () => {
  expect(asGradient([[[2, 10, 20], 0.64, 0], [[1, 9, 14], 0.8, 0.84]])).toBe(
    "linear-gradient(180deg, rgb(2 10 20 / 0.64) 0%, rgb(1 9 14 / 0.8) 84%)",
  );
});

test("the live valley gets the same cover, however many steps it has", () => {
  const cover: Cover = [[[2, 10, 20], 0.5, 0], [[1, 9, 14], 0.8, 0.5]];
  const { cover: colors, coverAt } = forShader(cover);
  expect(colors).toHaveLength(16);
  expect(coverAt).toHaveLength(4);
  expect(at(cover, 0)[3]).toBeCloseTo(0.5);
  expect(at(cover, 0.25)[3]).toBeCloseTo(0.65);
  // The last color goes on to the end.
  expect(at(cover, 0.5)[3]).toBeCloseTo(0.8);
  expect(at(cover, 0.9)[3]).toBeCloseTo(0.8);
  // The colors are already mixed with how strong they are, the way browsers do it.
  expect(at(cover, 0)[2]).toBeCloseTo((20 / 255) * 0.5);
});

test("a screen full of text is darker, and so is a phone on its side", () => {
  const middle = (cover: Cover) => at(cover, 0.5)[3] ?? 0;
  const plain = middle(coverFor("night", false, 800));
  expect(middle(coverFor("night", true, 800))).toBeGreaterThan(plain);
  expect(middle(coverFor("night", false, 360))).toBeGreaterThan(0.6);
  // A match keeps its warm color there.
  const [red = 0, , blue = 0] = at(coverFor("match", false, 360), 0.5);
  expect(red).toBeGreaterThan(blue);
});
