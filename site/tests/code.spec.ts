import { type Page, expect, test } from "@playwright/test";
import { visit } from "./help";
import { contrast, faults } from "./measure";

const CODE = "#2.0123456789";

/** Only where it goes matters here, and the app has its own tests. */
test.beforeEach(({ page }) =>
  page.route("**/app*", (route) => route.fulfill({ contentType: "text/html", body: "the app" })),
);

async function open(page: Page, path = `/code${CODE}`) {
  await visit(page, path);
  await page.evaluate(() => document.fonts.ready.then(() => 0));
  await page.waitForSelector(".scene[data-live], .still.on", { state: "attached" });
}

const pcOnly = () => test.skip(!!test.info().project.use.isMobile, "A phone goes on to the app");

test("a phone goes on to the app with its code", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Only for phones");
  await visit(page, `/code${CODE}`);
  await expect(page.getByText("the app")).toBeVisible();
  expect(page.url()).toMatch(/\/app#2\.0123456789$/);
});

test("says what to do with a pairing link, and doesn't keep the code", async ({ page }) => {
  pcOnly();
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This link is for your phone");
  await expect(page.getByText("Opening it here didn't use it up.")).toBeVisible();
  await expect(page.getByText("make a new one in Varsel under Phones")).toBeVisible();
  // The code isn't in the address anymore, and it wasn't sent anywhere.
  expect(new URL(page.url()).hash).toBe("");
  expect(asked.filter((url) => url.includes("0123456789"))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, history.state]))).toBe(
    "[{},null]",
  );
});

test("a phone that was taken for a PC can still pair with the code", async ({ page }) => {
  pcOnly();
  await open(page);
  await page.getByRole("link", { name: "Pair it" }).click();
  await expect(page.getByText("the app")).toBeVisible();
  expect(page.url()).toMatch(/\/app\?pair#2\.0123456789$/);
});

test("leads to the page about Varsel", async ({ page }) => {
  pcOnly();
  await open(page);
  await page.getByRole("link", { name: "Download" }).click();
  await expect(page.getByRole("link", { name: "Download for Windows" })).toBeInViewport();
  await open(page);
  await page.getByRole("link", { name: "What is Varsel?" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Accept your League match");
});

test("fits and can be read in every window", async ({ page }) => {
  pcOnly();
  const bad: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
    [1280, 640],
    [901, 700],
    [760, 900],
    [360, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    await open(page);
    await page.waitForTimeout(1200);
    const at = `${width}x${height}`;
    const found = await page.evaluate(() => {
      const box = (what: string) => document.querySelector(what)!.getBoundingClientRect();
      const [say, phone] = [box(".say"), box(".ph")];
      const apart = say.right <= phone.left || say.bottom <= phone.top;
      const root = document.documentElement;
      return {
        apart,
        wide: root.scrollWidth - innerWidth,
        tall: root.scrollHeight - innerHeight,
      };
    });
    if (!found.apart) bad.push(`${at}: the phone covers the text`);
    if (found.wide > 0) bad.push(`${at}: ${found.wide}px too wide`);
    if (width > 900 && found.tall > 0) bad.push(`${at}: ${found.tall}px too tall`);
    bad.push(...(await contrast(page)).out.map((text) => `${at}: ${text}`));
  }
  expect(bad).toEqual([]);
});

test("has no accessibility problems, and stays still with less motion", async ({ page }) => {
  pcOnly();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await expect(page.locator(".scene canvas")).toHaveCount(0);
  expect(await faults(page)).toEqual([]);
});
