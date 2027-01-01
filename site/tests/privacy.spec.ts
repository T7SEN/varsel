import { type Page, expect, test } from "@playwright/test";
import { home, jump, open as openPage, visit } from "./help";
import { contrast, faults } from "./measure";

async function open(page: Page) {
  await openPage(page, "/privacy");
  await page.waitForSelector(".scene[data-live], .still.on", { state: "attached" });
}

const title = (page: Page) => page.getByRole("heading", { level: 1 });

test("opens on a PC and on a phone, and stays there", async ({ page }) => {
  await open(page);
  await expect(title(page)).toHaveText("Privacy");
  await expect(page).toHaveTitle("Privacy | Varsel");
  expect(new URL(page.url()).pathname).toBe("/privacy");
});

test("the page about Varsel leads here, and back", async ({ page }) => {
  await openPage(page, home());
  await page.getByRole("link", { name: "Privacy" }).click();
  await expect(title(page)).toHaveText("Privacy");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Varsel" })
    .click();
  await expect(title(page)).toContainText("Accept your League match");
});

test("its menu leads to the parts of the other page", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "A phone's menu is shorter");
  await open(page);
  await page.getByRole("link", { name: "Download" }).click();
  await expect(page.getByRole("link", { name: "Download for Windows" })).toBeInViewport();
});

test("names everyone who can see something, and what", async ({ page }) => {
  await open(page);
  const part = (name: string) =>
    page.locator("section", { has: page.getByRole("heading", { level: 2, name, exact: true }) });
  await expect(part("Between your PC and your phone")).toContainText("encrypted");
  await expect(part("What the server remembers")).toContainText("public key");
  await expect(part("What the server remembers")).toContainText("IP address");
  for (const name of ["Google", "Apple", "Mozilla", "Microsoft"]) {
    await expect(part("Alerts")).toContainText(name);
  }
  await expect(part("Riot Games")).toContainText("IP address");
  await expect(part("Cloudflare")).toContainText("31 days");
  await expect(part("Cloudflare")).toContainText("no cookies");
  await expect(part("GitHub")).toContainText("IP address");
  await expect(part("What stays on your PC and phone")).toContainText("7 days");
  await expect(part("When you report a problem")).toContainText("never sends a report by itself");
  await expect(part("How to delete it all")).toContainText("Delete the application data");
  await expect(page.getByText(/^Last changed/)).toHaveText(/[A-Z][a-z]+ \d{1,2}, 20\d\d$/);
  await expect(page.getByText("isn't endorsed by Riot Games")).toBeVisible();
});

test("does what it says: no cookies, nothing saved, and nobody else is asked", async ({
  page,
  baseURL,
}) => {
  const others: string[] = [];
  page.on("request", (request) => {
    if (!/^(data|blob):/.test(request.url()) && new URL(request.url()).origin !== baseURL) {
      others.push(request.url());
    }
  });
  await open(page);
  expect(others).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});

test("fits and can be read from top to bottom in every window", async ({ page, isMobile }) => {
  test.setTimeout(150_000);
  const own = page.viewportSize()!;
  const sizes = isMobile
    ? [own, { width: own.height, height: own.width }]
    : [
        { width: 1920, height: 1080 },
        { width: 1280, height: 640 },
        { width: 901, height: 700 },
        { width: 320, height: 640 },
      ];
  const bad: string[] = [];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await open(page);
    await page.waitForTimeout(1200);
    const { wide, tall } = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - innerWidth,
      tall: document.documentElement.scrollHeight,
    }));
    if (wide > 0) bad.push(`${size.width}: ${wide}px too wide`);
    for (let y = 0; y < tall; y += size.height * 0.8) {
      await jump(page, y);
      await page.waitForTimeout(450);
      const low = (await contrast(page)).out;
      bad.push(...low.map((text) => `${size.width} at ${Math.round(y)}: ${text}`));
    }
  }
  expect(bad).toEqual([]);
});

test("keeps its parts close together", async ({ page }) => {
  await open(page);
  const gaps = await page.evaluate(() => {
    const all = [...document.querySelectorAll(".plain section")];
    const ends = all.map((it) => it.querySelector("p:last-child")!.getBoundingClientRect().bottom);
    return all.slice(1).map((it, n) => {
      return it.querySelector("h2")!.getBoundingClientRect().top - ends[n]!;
    });
  });
  expect(Math.min(...gaps)).toBeGreaterThan(36);
  expect(Math.max(...gaps)).toBeLessThan(90);
});

test("has no accessibility problems, and stays still with less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await expect(page.locator(".scene canvas")).toHaveCount(0);
  expect(await faults(page)).toEqual([]);
});

test("can be read without scripts", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL! });
  const page = await context.newPage();
  await visit(page, "/privacy");
  await expect(title(page)).toHaveText("Privacy");
  await expect(page.getByText("31 days")).toBeVisible();
  await context.close();
});
