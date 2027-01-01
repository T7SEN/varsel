import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

test("no rule means to reach ::before or ::after through :is(), which never does", () => {
  expect(styles).toContain("infinite");
  expect(styles).not.toMatch(/:is\([^)]*::/);
});

/** Anything that moves makes a phone draw the whole screen 60 times a second, and warms it up. */
test("nothing moves forever, except for a moment that needs it", () => {
  const forever = [...styles.matchAll(/^ *([^\n]*\binfinite\b[^\n]*)/gm)].map(([, rule]) => rule);
  expect(forever).toEqual([
    "animation: caret 1.1s steps(1) infinite;",
    "animation: call 0.8s 0.3s ease-in-out infinite alternate;",
    "spin 0.8s steps(8) infinite;",
    "animation: breathe 1.1s ease-in-out infinite alternate;",
  ]);
});
