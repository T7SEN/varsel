import { readFileSync, readdirSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { home, jump, open as openPage, still, visit } from "./help";
import { contrast, faults } from "./measure";

const ARTICLES = readdirSync(new URL("../wiki", import.meta.url)).map((file) => file.slice(0, -3));

async function open(page: Page, path = "") {
  await openPage(page, `/wiki${path}`);
  await page.waitForSelector(".scene[data-live], .still.on", { state: "attached" });
}
const title = (page: Page) => page.getByRole("heading", { level: 1 });
const menu = (page: Page) => page.getByRole("navigation", { name: "Wiki pages" });
/** Something a reload would lose. */
const leaveMark = (page: Page) => page.evaluate(() => void ((window as any).here = true));
const stayed = (page: Page) => page.evaluate(() => (window as any).here === true);

async function search(page: Page, words: string) {
  const box = page.getByRole("dialog", { name: "Search the wiki" });
  if (!(await box.isVisible())) await page.keyboard.press("/");
  await box.getByRole("searchbox").fill(words);
  return box;
}

test("opens on a PC and on a phone, and stays there", async ({ page }) => {
  await open(page);
  await expect(title(page)).toHaveText("Varsel wiki");
  await expect(page).toHaveTitle("Varsel wiki");
  expect(new URL(page.url()).pathname).toBe("/wiki");
  await page.getByRole("link", { name: "Install Varsel" }).last().click();
  await expect(title(page)).toHaveText("Install Varsel");
});

test("the page about Varsel leads here", async ({ page }) => {
  await openPage(page, home());
  await page.getByRole("contentinfo").getByRole("link", { name: "Wiki" }).click();
  await expect(title(page)).toHaveText("Varsel wiki");
});

test("opens without errors, asks nobody else and saves nothing", async ({ page, baseURL }) => {
  const bad: string[] = [];
  page.on("pageerror", (error) => bad.push(error.message));
  page.on("console", (said) => {
    if (said.type() === "error" || said.type() === "warning") bad.push(said.text());
  });
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(data|blob):/.test(url) && new URL(url).origin !== baseURL) bad.push(url);
  });
  page.on("response", (it) => void (it.status() >= 400 && bad.push(`${it.status()} ${it.url()}`)));
  await open(page, "/ban-pick");
  for (let y = 0; y < 4000; y += 500) {
    await jump(page, y);
    await page.waitForTimeout(40);
  }
  await (await search(page, "runes")).getByRole("option").first().click();
  await expect(title(page)).toHaveText("Runes and spells");
  expect(bad).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});

test("every article is complete, and every link in it leads somewhere", async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(browserName !== "chromium" || !!isMobile, "The same files for everyone");
  await openPage(page, "/wiki");
  const bad = await page.evaluate(async (articles) => {
    const bad: string[] = [];
    const seen = new Map<string, Document | null>();
    const load = async (path: string) => {
      if (!seen.has(path)) {
        const answer = await fetch(path);
        const text = answer.ok ? await answer.text() : "";
        seen.set(path, answer.ok ? new DOMParser().parseFromString(text, "text/html") : null);
      }
      return seen.get(path)!;
    };
    const told = new Map<string, string>();
    for (const path of ["/wiki", ...articles.map((slug) => `/wiki/${slug}`)]) {
      const doc = await load(path);
      if (!doc) {
        bad.push(`${path} is missing`);
        continue;
      }
      const say = (what: string) => bad.push(`${path}: ${what}`);
      const meta = (name: string) =>
        doc
          .querySelector(`meta[name="${name}"], meta[property="${name}"]`)
          ?.getAttribute("content") ?? "";
      if (doc.title.length > 60) say("its title is too long");
      if (doc.querySelectorAll("h1").length !== 1) say("needs one h1");
      const about = meta("description");
      if (about.length < 40 || about.length > 165)
        say(`its description has ${about.length} letters`);
      for (const text of [doc.title, about]) {
        if (told.has(text)) say(`says the same as ${told.get(text)}`);
        told.set(text, path);
      }
      const address = `https://varsel.t7sen.com${path}`;
      if (doc.querySelector('link[rel="canonical"]')?.getAttribute("href") !== address)
        say("canonical");
      if (meta("og:url") !== address || !meta("og:image")) say("its link preview");
      const ids = [...doc.querySelectorAll("[id]")].map((it) => it.id);
      if (new Set(ids).size < ids.length) say("has an id twice");
      if (doc.querySelector("[style], style")) say("has styles the security rules don't allow");
      if (
        /[\u2013\u2014\u2018\u2019\u201c\u201d]|\]\(|\*\*|%VERSION%/.test(doc.body.textContent!)
      ) {
        say("has odd characters");
      }
      for (const image of doc.querySelectorAll("main img")) {
        const src = image.getAttribute("src")!;
        if (!image.getAttribute("alt")) say(`${src} has no alt`);
        if (!(await fetch(src, { method: "GET" })).ok) say(`${src} is missing`);
      }
      for (const a of doc.querySelectorAll("a")) {
        const to = a.getAttribute("href")!;
        if (!a.textContent!.trim() && !a.getAttribute("aria-label") && !a.querySelector("[alt]")) {
          say(`${to} has no name`);
        }
        if (/^https:/.test(to) || /\.webp$/.test(to)) continue;
        const [file, hash] = to.split("#") as [string, string?];
        const there = file ? await load(file) : doc;
        if (!there) say(`${to} leads nowhere`);
        else if (hash && !there.getElementById(hash)) say(`${to} has no such part`);
      }
    }
    return bad;
  }, ARTICLES);
  expect(ARTICLES.length).toBeGreaterThan(30);
  expect(bad).toEqual([]);
});

test("every article fits", async ({ page, browserName, isMobile }) => {
  test.setTimeout(150_000);
  const own = page.viewportSize()!;
  const sizes = isMobile
    ? [own, { width: own.height, height: own.width }]
    : browserName === "chromium"
      ? [1440, 1100, 820, 320].map((width) => ({ width, height: 900 }))
      : [{ width: 1000, height: 800 }];
  await page.emulateMedia({ reducedMotion: "reduce" });
  const bad: string[] = [];
  for (const path of ["", ...ARTICLES.map((slug) => `/${slug}`)]) {
    await visit(page, `/wiki${path}`);
    for (const size of sizes) {
      await page.setViewportSize(size);
      const wide = await page.evaluate(() => {
        const out = document.documentElement.scrollWidth - innerWidth;
        // The pictures of phones can be moved sideways on a small screen.
        const all = [...document.querySelectorAll<HTMLElement>("main *:not(.phones *)")];
        const over = all.find((it) => it.getBoundingClientRect().right > innerWidth + 1);
        return out > 0 || over ? `${out} ${over?.tagName ?? ""}.${over?.className ?? ""}` : "";
      });
      if (wide) bad.push(`${path} at ${size.width}: ${wide}`);
    }
  }
  expect(bad).toEqual([]);
});

test("changes pages in place, and goes back to where you were", async ({ page }) => {
  await open(page, "/ban-pick");
  await leaveMark(page);
  await jump(page, 900);
  await still(page);
  await page.locator(".pn .r").click();
  await expect(title(page)).toHaveText("Runes and spells");
  await expect(title(page)).toBeFocused();
  await expect(page).toHaveTitle("Runes and spells | Varsel wiki");
  expect(new URL(page.url()).pathname).toBe("/wiki/runes-spells");
  await expect(page.locator(".side nav [aria-current=page]")).toHaveText("Runes and spells");
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const left = await page.evaluate(() => history.state);
  expect(left).toMatchObject({ y: 0 });

  await page.goBack();
  await expect(title(page)).toHaveText("Ban and pick");
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(880);
  await page.goForward();
  await expect(title(page)).toHaveText("Runes and spells");
  expect(await stayed(page)).toBe(true);
});

test("a link to a part of another article shows that part", async ({ page }) => {
  await open(page, "/fix-a-problem");
  await leaveMark(page);
  await page.getByRole("link", { name: "Pairing problems" }).click();
  await expect(title(page)).toHaveText("Pair your phone");
  const part = page.getByRole("heading", { name: "If it doesn't work" });
  await expect(part).toBeInViewport();
  const top = await part.evaluate((it) => it.getBoundingClientRect().top);
  expect(top).toBeGreaterThan(66);
  expect(await stayed(page)).toBe(true);
});

test("loads the whole page when the website has a new version", async ({ page }) => {
  await open(page, "/lobby");
  await leaveMark(page);
  await page.route("**/wiki/friends", async (route) => {
    const answer = await route.fetch();
    const body = (await answer.text()).replace(/(assets\/wiki-)[\w-]+(\.js)/, "$1newer$2");
    await route.fulfill({ response: answer, body });
  });
  await page.locator(".pn .r").click();
  await expect(title(page)).toHaveText("Friends and invites");
  expect(await stayed(page)).toBe(false);
});

test("the search finds things, with the keyboard alone", async ({ page }) => {
  await open(page);
  await leaveMark(page);
  const box = await search(page, "");
  await expect(box.getByText("Often needed")).toBeVisible();
  const first = box.getByRole("option").first();
  for (const [words, part, link] of [
    ["banned", "Can I get banned?", "/wiki/riot#can-i-get-banned"],
    ["no sound", "No sound or no alert", "/help/alerts"],
    ["virus", "Windows blocks Varsel", "/help/windows"],
    ["wifi", "Wi-Fi", "/wiki/get-started"],
    ["flicker", "The window flickers", "/wiki/pc-settings#the-window-flickers"],
    ["uninstall", "Uninstall it", "/wiki/remove#"],
  ] as const) {
    await search(page, words);
    await expect(first).toContainText(part);
    expect(await first.getAttribute("href")).toContain(link);
  }
  await search(page, "zzz");
  await expect(box.getByText('Nothing found for "zzz"')).toBeVisible();
  await expect(box.getByRole("option")).toHaveCount(0);

  await search(page, "chroma");
  await expect(first).toContainText("Skins");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Skins");
  await expect(box).toBeHidden();
  expect(await stayed(page)).toBe(true);
  await search(page, "x");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
});

test("the menu opens its groups, and scrolls on its own", async ({ page, isMobile }) => {
  await open(page);
  if (isMobile) {
    await expect(menu(page)).toBeHidden();
    await page.getByRole("button", { name: "Menu" }).click();
  }
  const license = menu(page).getByRole("link", { name: "License and streaming" });
  await expect(license).toBeHidden();
  for (const name of ["Get started", "Lobby and queue", "Champion select", "About Varsel"]) {
    const button = menu(page).getByRole("button", { name: `${name} pages` });
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }
  await expect(license).toBeVisible();
  if (!isMobile) {
    await page.setViewportSize({ width: 1440, height: 600 });
    await menu(page).hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => menu(page).evaluate((it) => it.scrollTop)).toBeGreaterThan(50);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }
  await license.click();
  await expect(title(page)).toHaveText("License and streaming");
  if (isMobile) await expect(menu(page)).toBeHidden();
});

test("the page stands still behind the search", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "Only for a mouse wheel");
  await open(page, "/messages");
  await jump(page, 300);
  const y = await still(page);
  await search(page, "phone");
  for (const x of [720, 60]) {
    await page.mouse.move(x, 500);
    await page.mouse.wheel(0, 400);
  }
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => scrollY)).toBe(y);
});

test("marks the part that's on screen, and copies a link to it", async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(!!isMobile || browserName !== "chromium", "Only a wide window shows it");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/queue");
  const list = page.getByRole("navigation", { name: "On this page" });
  await list.getByRole("link", { name: "A match is found" }).click();
  await still(page);
  await expect(list.locator("[data-on]")).toHaveText("A match is found");
  await list.getByRole("button", { name: "Copy link" }).click();
  await expect(list.getByText("Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /\/wiki\/queue#a-match-is-found$/,
  );
});

test("shows a picture bigger", async ({ page }) => {
  await open(page, "/pc-settings");
  await page.locator("[data-big]").first().click();
  const picture = page.getByRole("dialog", { name: "Picture" });
  await expect(picture).toBeVisible();
  await expect(picture.getByRole("img")).toHaveAttribute("src", /settings\.webp$/);
  await picture.getByRole("button", { name: "Close" }).click();
  await expect(picture).toBeHidden();
});

test("has no accessibility problems, and stays still with less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const path of ["", "/champion-select", "/how-it-works", "/pair"]) {
    await open(page, path);
    await expect(page.locator(".scene canvas")).toHaveCount(0);
    expect(await faults(page), path).toEqual([]);
  }
  await search(page, "runes");
  await expect(page.getByRole("option").first()).toBeVisible();
  expect(await faults(page)).toEqual([]);
});

test("can be read in front of the valley", async ({ page }) => {
  test.setTimeout(120_000);
  const bad: string[] = [];
  for (const path of ["", "/get-started", "/swaps"]) {
    await open(page, path);
    await page.waitForTimeout(1200);
    const { tall, step } = await page.evaluate(() => ({
      tall: document.documentElement.scrollHeight,
      step: innerHeight * 0.8,
    }));
    for (let y = 0; y < tall; y += step) {
      await jump(page, y);
      await page.waitForTimeout(400);
      const low = (await contrast(page)).out;
      bad.push(...low.map((text) => `${path} at ${Math.round(y)}: ${text}`));
    }
  }
  expect(bad).toEqual([]);
});

test("can be read without scripts", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL! });
  const page = await context.newPage();
  await visit(page, "/wiki/install");
  await expect(title(page)).toHaveText("Install Varsel");
  await expect(page.getByText("isn't endorsed by Riot Games")).toBeVisible();
  await context.close();
});

test("search engines can find every page", async ({ request }) => {
  const map = await (await request.get("/sitemap.xml")).text();
  const pages = [...map.matchAll(/<loc>https:\/\/varsel\.t7sen\.com(.*?)<\/loc>/g)].map(
    (it) => it[1],
  );
  expect(pages).toEqual(
    expect.arrayContaining(["/", "/privacy", "/help", "/help/alerts", "/wiki"]),
  );
  expect(pages.filter((path) => path!.startsWith("/wiki/"))).toHaveLength(ARTICLES.length);
  for (const hidden of ["/code", "/app"]) expect(pages).not.toContain(hidden);
  for (const path of pages) expect((await request.get(path!)).status(), path).toBe(200);
  expect(await (await request.get("/robots.txt")).text()).toContain(
    "https://varsel.t7sen.com/sitemap.xml",
  );
});

test("has the same news as the phone app", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const news = read("../wiki/whats-new.md");
  for (const [, version] of read("../../phone/src/news.ts").matchAll(/version: "(.+)"/g)) {
    expect(news).toContain(`## Version ${version}`);
  }
  for (const [, item] of read("../../phone/src/news.ts").matchAll(/^ {6}"(.+)",$/gm)) {
    expect(news).toContain(item);
  }
});
