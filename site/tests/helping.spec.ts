import { type Page, expect, test } from "@playwright/test";
import { jump, open as openPage, still, visit } from "./help";
import { contrast, faults } from "./measure";

const PAGES = ["", "/android", "/iphone", "/windows", "/alerts", "/questions"];

async function open(page: Page, path = "") {
  await openPage(page, `/help${path}`);
  await page.waitForSelector(".scene[data-live], .still.on", { state: "attached" });
}
const title = (page: Page) => page.getByRole("heading", { level: 1 });

test("opens on a PC and on a phone, and leads to every page", async ({ page }) => {
  for (const [name, heading] of [
    [/Android/, "Set up on Android"],
    [/iPhone/, "Set up on an iPhone"],
    [/No alerts\?/, "Fix your alerts"],
    [/Windows stops you\?/, "When Windows stops you"],
    [/All questions/, "Common questions"],
  ] as const) {
    await openPage(page, "/help");
    await expect(title(page)).toHaveText("Help with Varsel");
    expect(new URL(page.url()).pathname).toBe("/help");
    await page.getByRole("main").getByRole("link", { name }).first().click();
    await expect(title(page)).toHaveText(heading);
  }
});

test("its pages are complete, and every link leads somewhere", async ({ page, request }) => {
  const bad: string[] = [];
  page.on("pageerror", (error) => bad.push(error.message));
  page.on("console", (said) => {
    // Safari says this about every second page in a tab.
    if (said.text().includes("cross-origin isolated")) return;
    if (said.type() === "error" || said.type() === "warning") bad.push(said.text());
  });
  for (const path of PAGES) {
    await open(page, path);
    const say = (what: string) => bad.push(`/help${path}: ${what}`);
    const { links, images, ids, styles, about, address, text } = await page.evaluate(() => ({
      links: [...document.querySelectorAll("a")].map((a) => a.getAttribute("href")!),
      images: [...document.querySelectorAll<HTMLImageElement>("main img")].map((it) => it.src),
      ids: [...document.querySelectorAll("[id]")].map((it) => it.id),
      styles: document.querySelectorAll(".page [style], body style").length,
      about: document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
      address: document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
      text: document.documentElement.outerHTML,
    }));
    if (new Set(ids).size < ids.length) say("has an id twice");
    if (styles) say("has styles the security rules don't allow");
    if (about.length < 40 || about.length > 165) say(`its description has ${about.length} letters`);
    if (address !== `https://varsel.t7sen.com/help${path}`) say(`canonical ${address}`);
    if (/[\u2013\u2014\u2018\u2019\u201c\u201d]|%VERSION%/.test(text)) say("has odd characters");
    for (const to of new Set([...links.filter((to) => !/^(https:|#)/.test(to)), ...images])) {
      const answer = await request.get(to.split("#")[0]!);
      if (!answer.ok()) say(`${to} leads nowhere`);
      const part = to.split("#")[1];
      if (part && !(await answer.text()).includes(`id="${part}"`)) say(`${to} has no such part`);
    }
  }
  expect(bad).toEqual([]);
});

for (const path of PAGES) {
  test(`/help${path} fits and can be read in every window`, async ({ page, isMobile }) => {
    test.setTimeout(90_000);
    const own = page.viewportSize()!;
    const sizes = isMobile
      ? [own]
      : [
          { width: 1440, height: 900 },
          { width: 320, height: 640 },
        ];
    const bad: string[] = [];
    for (const size of sizes) {
      await page.setViewportSize(size);
      await open(page, path);
      await page.waitForTimeout(1000);
      const { wide, tall } = await page.evaluate(() => ({
        wide: document.documentElement.scrollWidth - innerWidth,
        tall: document.documentElement.scrollHeight,
      }));
      if (wide > 0) bad.push(`at ${size.width}: ${wide}px too wide`);
      for (let y = 0; y < tall; y += size.height * 0.85) {
        await jump(page, y);
        await page.waitForTimeout(400);
        const low = (await contrast(page)).out;
        bad.push(...low.map((text) => `${size.width} at ${Math.round(y)}: ${text}`));
      }
    }
    expect(bad).toEqual([]);
  });
}

test("the search finds answers and opens them", async ({ page }) => {
  await open(page);
  const box = page.getByRole("searchbox", { name: "Search the help" });
  await box.fill("same wifi");
  await expect(page.locator(".hits a").first()).toHaveText("Do they have to be on the same Wi-Fi?");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Common questions");
  const answer = page.locator("details[open]");
  await expect(answer).toHaveCount(1);
  await expect(answer).toContainText("same Wi-Fi");
  await expect(answer).toBeInViewport();

  await open(page);
  await box.fill("no sound");
  await page.locator(".hits a", { hasText: "There's no sound" }).click();
  await expect(page.getByRole("tab", { name: /There's no sound/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await open(page);
  await box.fill("zzz");
  await expect(page.locator(".hits")).toContainText("Nothing found");
  await page.keyboard.press("Escape");
  await expect(page.locator(".hits")).toBeHidden();
});

test("shows the fixes for what happened, and for the right phone", async ({ page }, info) => {
  await open(page, "/alerts");
  const iphone = info.project.name === "iphone";
  await expect(page.getByRole("button", { name: iphone ? "iPhone" : "Android" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const tabs = page.getByRole("tab");
  await tabs.nth(2).click();
  await expect(page.getByRole("tabpanel")).toHaveCount(1);
  await expect(page.getByRole("tabpanel")).toContainText("Let your phone cool down");
  await page.keyboard.press("ArrowLeft");
  await expect(tabs.nth(1)).toBeFocused();
  await page.getByRole("button", { name: "iPhone" }).click();
  await expect(page.getByText("Turn off Focus")).toBeVisible();
  await expect(page.getByText("Turn off Do Not Disturb")).toBeHidden();
  await page.getByRole("button", { name: "Android" }).click();
  await expect(page.getByText("Turn off Do Not Disturb")).toBeVisible();
});

test("the picture follows the steps", async ({ page, isMobile }) => {
  await open(page, "/android");
  if (isMobile) {
    await expect(page.locator(".show")).toBeHidden();
    return expect(page.locator(".guide .inline")).toHaveCount(5);
  }
  const shown = page.locator(".stack .now");
  await expect(shown).toHaveCount(1);
  const before = await shown.innerHTML();
  const step = page.locator(".guide li").nth(3);
  await step.evaluate((it) => it.scrollIntoView({ block: "center", behavior: "instant" }));
  await still(page);
  await expect(step).toHaveClass(/now/);
  await expect(shown).toHaveCount(1);
  expect(await shown.innerHTML()).not.toBe(before);
});

test("has no accessibility problems, and stays still with less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const path of PAGES) {
    await open(page, path);
    await expect(page.locator(".scene canvas")).toHaveCount(0);
    expect(await faults(page), path).toEqual([]);
  }
});

test("can be read without scripts", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL! });
  const page = await context.newPage();
  await visit(page, "/help/alerts");
  await expect(title(page)).toBeVisible();
  // Nothing can switch between them, so all fixes are there.
  for (const text of ["Allow notifications", "Turn off silent mode", "Look at the switches"]) {
    await expect(page.getByText(text)).toBeVisible();
  }
  await context.close();
});
