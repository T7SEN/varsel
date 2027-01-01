import { expect, test } from "@playwright/test";
import { jump, open, still } from "./help";
import { contrast, faults } from "./measure";

test("has no accessibility problems", async ({ page }) => {
  await open(page);
  expect(await faults(page)).toEqual([]);
  for (let i = 1; i < 6; i++)
    await page.evaluate(
      (i) => ((document.querySelectorAll("details")[i] as HTMLDetailsElement).open = true),
      i,
    );
  await page.evaluate(() => document.getElementById("questions")!.scrollIntoView());
  await still(page);
  expect(await faults(page)).toEqual([]);
});

test("all text stands out from what's behind it, all the way down", async ({ page }) => {
  test.setTimeout(150_000);
  await open(page);
  await page.waitForSelector(".scene[data-live], .still.on", { state: "attached" });
  await page.waitForTimeout(1200);
  const bad: string[] = [],
    tall = await page.evaluate(
      () => [document.documentElement.scrollHeight - innerHeight, innerHeight] as const,
    );
  for (let y = 0; y <= tall[0]; y += tall[1] * 0.3) {
    await jump(page, y);
    await page.waitForTimeout(900);
    const { out } = await contrast(page);
    bad.push(...out.map((o) => `${(y / tall[1]).toFixed(1)} ${o}`));
  }
  if (process.env.SHOW) console.log(test.info().project.name, bad.length, bad.join("\n  "));
  expect(bad).toEqual([]);
});

test("with less motion it stays calm and complete", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await expect(page.locator(".scene canvas")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLElement>(".dive")!.offsetHeight - innerHeight,
    ),
  ).toBeLessThanOrEqual(0);
  const hull = () =>
    page.evaluate(() => getComputedStyle(document.querySelector(".hull")!).transform);
  expect(await hull()).toMatch(/none|matrix\(1, 0, 0, 1, 0, 0\)/);
  await page.evaluate(() => document.querySelector<HTMLElement>('a[href="#download"]')!.click());
  await page.waitForTimeout(80);
  const at = await page.evaluate(() => scrollY);
  expect(at).toBeGreaterThan(1500);
  expect(await still(page)).toBe(at);
  await expect(page.locator(".still.on")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Get Varsel" })).toBeInViewport();
  // It can change while the page is open.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForTimeout(300);
  await jump(page, 0);
  await page.waitForTimeout(500);
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLElement>(".dive")!.offsetHeight / innerHeight,
    ),
  ).toBeGreaterThan(1.7);
});

test("can be read in high contrast and on paper", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chrome can pretend");
  await page.emulateMedia({ forcedColors: "active" });
  await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => document.getElementById("download")!.scrollIntoView());
  await still(page);
  await expect(page.getByRole("link", { name: "Download for Windows" })).toBeVisible();
});
