import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

test("no rule means to reach ::before or ::after through :is(), which never does", () => {
  expect(styles).toContain("infinite");
  expect(styles).not.toMatch(/:is\([^)]*::/);
});
