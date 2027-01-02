import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { jump, open, still } from "./help";

test("opens without errors, and only talks to its own server", async ({ page }) => {
  const bad: string[] = [],
    hosts = new Set<string>();
  page.on("pageerror", (e) => bad.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") bad.push(m.text());
  });
  page.on("request", (r) => hosts.add(new URL(r.url()).host));
  page.on("response", (r) => {
    if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
  });
  await open(page);
  const most = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < most; y += 400) {
    await jump(page, y);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(500);
  expect(bad).toEqual([]);
  expect([...hosts]).toEqual([new URL(page.url()).host]);
  expect(
    await page.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length]),
  ).toEqual(["", 0, 0]);
});

test("every picture loads and is sharp enough", async ({ page }) => {
  await open(page);
  const soft = await page.evaluate(async () => {
    const out: string[] = [];
    for (const i of document.querySelectorAll<HTMLImageElement>(".page img")) {
      // They only load once they come near.
      i.scrollIntoView({ behavior: "instant", block: "center" });
      await i.decode().catch(() => out.push(`broken ${i.src}`));
      if (i.currentSrc.endsWith(".svg")) continue;
      // `naturalWidth` already counts the size it was chosen for, so the file's own size is needed.
      const own = new Image();
      own.src = i.currentSrc;
      await own.decode();
      const want = i.offsetWidth * Math.min(devicePixelRatio, 2);
      if (own.naturalWidth < want * 0.95)
        out.push(`${i.currentSrc} ${own.naturalWidth} of ${want}`);
      const shape = own.naturalWidth / own.naturalHeight,
        shown = i.offsetWidth / i.offsetHeight;
      if (Math.abs(shape / shown - 1) > 0.02) out.push(`stretched ${i.currentSrc}`);
      if (!i.hasAttribute("alt")) out.push(`no alt ${i.src}`);
    }
    return out;
  });
  expect(soft).toEqual([]);
});

test("says what it is to search engines and link previews", async ({ page, request }) => {
  await open(page);
  const meta = (n: string) =>
    page.locator(`meta[name="${n}"], meta[property="${n}"]`).getAttribute("content");
  expect(await page.title()).toMatch(/Varsel/);
  expect((await page.title()).length).toBeLessThan(61);
  const text = (await meta("description"))!;
  expect(text.length).toBeGreaterThan(60);
  expect(text.length).toBeLessThan(161);
  expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe(
    "https://varsel.t7sen.com/",
  );
  expect(await meta("og:image")).toBe("https://varsel.t7sen.com/share.jpg");
  const share = await request.get("/share.jpg");
  expect(share.headers()["content-type"]).toBe("image/jpeg");
  expect((await share.body()).length).toBeLessThan(300_000);
  for (const file of ["/favicon.svg", "/apple-touch-icon.png"])
    expect((await request.get(file)).status()).toBe(200);
});

test("has a sound structure", async ({ page }) => {
  await open(page);
  expect(
    await page.evaluate(() => ({
      lang: document.documentElement.lang,
      h1: document.querySelectorAll("h1").length,
      marks: ["header", "main", "footer", "nav"].map((t) => document.querySelectorAll(t).length),
      twice: [...document.querySelectorAll("[id]")]
        .map((e) => e.id)
        .filter((id, i, all) => all.indexOf(id) !== i),
      unnamed: [...document.querySelectorAll("section")].filter(
        (s) => !document.getElementById(s.getAttribute("aria-labelledby") ?? "")?.textContent,
      ).length,
      inline: document.querySelectorAll(".page [style], style").length,
    })),
  ).toMatchObject({ lang: "en", h1: 1, marks: [1, 1, 1, 2], twice: [], unnamed: 0 });
  const levels = await page.evaluate(() =>
    [...document.querySelectorAll("h1,h2,h3")].map((h) => Number(h.tagName[1])),
  );
  levels.forEach((l, i) => expect(l - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1));
});

test("every link goes to the right place", async ({ page }) => {
  await open(page);
  const links = await page.evaluate(() =>
    [...document.querySelectorAll("a")].map(
      (a) => [a.textContent!.trim().replace(/\s+/g, " "), a.getAttribute("href")!] as const,
    ),
  );
  const version = /^version = "(.+)"/m.exec(
    readFileSync(new URL("../../Cargo.toml", import.meta.url), "utf8"),
  )![1];
  const repo = "https://github.com/T7SEN/varsel";
  expect(Object.fromEntries(links)).toMatchObject({
    "Download for Windows": `${repo}/releases/download/v${version}/Varsel_${version}_x64-setup.exe`,
    "the checksum on GitHub": `${repo}/releases/latest`,
    Wiki: "/wiki",
    "Read the wiki": "/wiki",
    Help: "/help",
    GitHub: repo,
    "Source code": repo,
    Privacy: "/privacy",
    "What's new": `${repo}/releases`,
    "Report a problem": `${repo}/issues/new/choose`,
    Security: `${repo}/security/policy`,
    License: `${repo}/blob/main/LICENSE`,
  });
  for (const [text, to] of links) {
    expect(text).not.toBe("");
    if (to.startsWith("#")) expect(await page.locator(to).count(), to).toBe(1);
  }
  await expect(page.getByText(`Version ${version}`)).toHaveCount(1);
  await expect(page.locator("footer")).toContainText("isn't endorsed by Riot Games");
});

test("has no placeholder text or odd characters", async ({ page }) => {
  await open(page);
  const text = await page.evaluate(() => document.documentElement.outerHTML);
  expect(text).not.toMatch(/[\u2014\u2013\u201c\u201d\u2018\u2019]/);
  expect(text).not.toMatch(/%VERSION%|lorem|todo|localhost|127\.0\.0\.1/i);
});

test("the questions open one at a time, with the mouse and the keyboard", async ({ page }) => {
  await open(page, "/#questions");
  await still(page);
  const opened = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("details")]
        .map((d, i) => (d.open ? i : -1))
        .filter((i) => i >= 0),
    );
  expect(await opened()).toEqual([0]);
  // The exact height. Rounded, a sixteenth of a pixel could already look like a whole one.
  const height = () => page.evaluate(() => document.documentElement.getBoundingClientRect().height);
  const tall = await height();
  const all = page.locator("summary");
  await expect(all).toHaveCount(7);
  for (let i = 1; i < 7; i++) {
    await all.nth(i).click();
    await page.waitForTimeout(350);
    expect(await opened()).toEqual([i]);
    await expect(page.locator("details p").nth(i)).toBeVisible();
    expect(Math.abs((await height()) - tall)).toBeLessThan(0.5);
  }
  await all.nth(2).focus();
  const y = await still(page);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(350);
  expect(await opened()).toEqual([2]);
  // The space bar belongs to the question here, not to the page.
  await page.keyboard.press("Space");
  await page.waitForTimeout(350);
  expect(await opened()).toEqual([]);
  expect(Math.abs((await still(page)) - y)).toBeLessThan(3);
});
