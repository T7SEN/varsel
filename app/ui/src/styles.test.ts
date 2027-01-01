import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

test("no rule means to reach ::before or ::after through :is(), which never does", () => {
  expect(styles).toContain("infinite");
  expect(styles).not.toMatch(/:is\([^)]*::/);
});

// On a fast screen these two made the window draw 240 pictures a second in champion select.
test("the clock's digits and the time bar move in steps", () => {
  expect(styles).toMatch(/\n {2}\.tick \{\s*animation-timing-function: steps\(\d+\)/);
  expect(styles).toMatch(/\.meter \{[^}]*> i \{[^}]*transition: transform 0\.25s steps\(\d+\)/);
});

// It gets about one pixel shorter a second, so nobody would see the difference.
test("the time that's left for a pairing code doesn't slide", () => {
  const [bar] = styles.match(/\n {2}\.track \{[^}]*> span \{[^}]*\}/) ?? [];
  expect(bar).toContain("transition: background");
  expect(bar).not.toMatch(/width 0/);
});
