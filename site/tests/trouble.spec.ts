import { expect, test } from "@playwright/test";
import { home, SECTIONS, jump, open, visit } from "./help";

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("everything is there and the links work", async ({ page }) => {
    await visit(page, home());
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(".hull img")).toBeVisible();
    for (const id of SECTIONS) await expect(page.locator(`#${id} h2`)).toBeVisible();
    const hero = (await page.locator(".dive").boundingBox())!;
    expect(hero.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
    await page.getByRole("link", { name: "Get Varsel" }).click();
    await page.waitForTimeout(900);
    await expect(page.getByRole("link", { name: "Download for Windows" })).toBeInViewport();
    await page.locator("summary").nth(1).click();
    await expect(page.locator("details p").nth(1)).toBeVisible();
  });
});

const ways: [string, (page: import("@playwright/test").Page) => Promise<unknown>][] = [
  [
    "the browser can't draw it",
    (p) =>
      p.addInitScript(() => {
        delete (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
      }),
  ],
  ["its pictures don't load", (p) => p.route(/ground.*webp/, (r) => r.abort())],
  ["its script doesn't load", (p) => p.route(/worker.*js/, (r) => r.abort())],
  [
    "the visitor saves data",
    (p) =>
      p.addInitScript(() =>
        Object.defineProperty(navigator, "connection", { value: { saveData: true } }),
      ),
  ],
];
for (const [name, prepare] of ways) {
  test(`shows pictures of the valley when ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await prepare(page);
    await open(page);
    await expect(page.locator(".still.on")).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator(".scene canvas")).toHaveCount(0);
    for (const id of SECTIONS) {
      await page.evaluate((id) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        scrollTo({ top: r.top + scrollY, behavior: "instant" });
      }, id);
      await expect(page.locator(".still.on")).toHaveAttribute("src", new RegExp(`/${id}-`));
    }
    expect(errors).toEqual([]);
  });
}

test("gets over lost graphics, but doesn't try forever", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.made = 0;
    w.told = [];
    HTMLCanvasElement.prototype.transferControlToOffscreen ??= function () {
      return {} as never;
    };
    w.Worker = class {
      onmessage: any;
      constructor() {
        w.made++;
        setTimeout(() => this.onmessage({ data: "ready" }), 60);
        w.last = this;
      }
      postMessage(m: any) {
        w.told.push(m.type + (m.type === "visible" ? m.visible : ""));
      }
      terminate() {}
    };
  });
  await open(page);
  const lose = () => page.evaluate(() => (window as any).last.onmessage({ data: "lost" }));
  await expect(page.locator(".scene[data-live] canvas")).toHaveCount(1);
  // A hidden tab draws nothing.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(await page.evaluate(() => (window as any).told.at(-1))).toBe("visiblefalse");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  for (let i = 2; i <= 4; i++) {
    await lose();
    await expect.poll(() => page.evaluate(() => (window as any).made)).toBe(i);
    await expect(page.locator(".scene[data-live] canvas")).toHaveCount(1);
  }
  await lose();
  await expect(page.locator(".still.on")).toHaveCount(1);
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => (window as any).made)).toBe(4);
});

test("works when its own script, its font or a picture is missing", async ({ page }) => {
  await page.route(/woff2|index.*js|found\.webp/, (r) => r.abort());
  await visit(page, home());
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  for (const id of SECTIONS) await expect(page.locator(`#${id} h2`)).toBeVisible();
  await page.getByRole("link", { name: "Get Varsel" }).click();
  await page.waitForTimeout(600);
  await expect(page.getByRole("link", { name: "Download for Windows" })).toBeInViewport();
});

test("keeps its memory and stays alive when someone scrolls a lot", async ({
  page,
  browserName,
}) => {
  // WebKit for Windows draws without the graphics card, so this takes it most of a minute.
  test.slow(browserName === "webkit");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
  await jump(page, 99999);
  await page.waitForTimeout(600);
  const before = await nodes();
  await page.evaluate(async () => {
    const most = document.documentElement.scrollHeight - innerHeight;
    for (let i = 0; i < 240; i++) {
      scrollTo({ top: most * Math.abs(((i * 7) % 200) / 100 - 1), behavior: "instant" });
      await new Promise(requestAnimationFrame);
    }
  });
  await page.waitForTimeout(500);
  expect(Math.abs((await nodes()) - before)).toBeLessThan(8);
  expect(errors).toEqual([]);
  await jump(page, 0);
  await page.waitForTimeout(800);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});
