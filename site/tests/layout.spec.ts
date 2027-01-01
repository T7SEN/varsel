import { expect, test } from "@playwright/test";
import { home, open, still, visit } from "./help";

const SIZES = [
  [320, 568],
  [360, 640],
  [390, 844],
  [412, 915],
  [640, 900],
  [700, 900],
  [768, 1024],
  [820, 1180],
  [844, 390],
  [901, 700],
  [1024, 768],
  [1180, 820],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
  [2560, 1300],
] as const;

test("nothing sticks out, overlaps or gets cut off at any size", async ({ page }) => {
  test.setTimeout(120_000);
  const bad: string[] = [];
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await open(page);
    bad.push(
      ...(await page.evaluate(() => {
        const out: string[] = [],
          name = `${innerWidth}x${innerHeight}`;
        if (document.documentElement.scrollWidth > innerWidth)
          out.push(`${name} is ${document.documentElement.scrollWidth} wide`);
        for (const e of document.querySelectorAll<HTMLElement>(
          "h1,h2,h3,p,summary,.b,.page a,.bar a",
        )) {
          const r = e.getBoundingClientRect();
          if (!r.width) continue;
          if (r.left < 0 || r.right > innerWidth + 0.5)
            out.push(`${name} outside: ${e.textContent!.trim().slice(0, 30)}`);
          if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline")
            out.push(`${name} cut: ${e.textContent!.trim().slice(0, 30)}`);
        }
        const hull = document.querySelector(".hull")!.getBoundingClientRect(),
          stage = document.querySelector(".stage")!.getBoundingClientRect();
        for (const e of document.querySelectorAll(".say h1,.say p,.say .b")) {
          const r = e.getBoundingClientRect();
          if (!r.width) continue;
          if (
            r.right > hull.left &&
            r.left < hull.right &&
            r.bottom > hull.top &&
            r.top < hull.bottom
          )
            out.push(`${name} under the phone: ${e.textContent!.trim().slice(0, 30)}`);
          if (r.bottom > stage.bottom)
            out.push(`${name} below the first screen: ${e.textContent!.trim().slice(0, 30)}`);
        }
        const bar = document.querySelector(".nav")!.getBoundingClientRect(),
          h1 = document.querySelector("h1")!.getBoundingClientRect();
        if (h1.top < bar.bottom - 20 || (hull.top < bar.bottom - 20 && innerWidth > 760))
          out.push(`${name} behind the menu`);
        const links = [...document.querySelectorAll(".nav a")]
          .map((a) => a.getBoundingClientRect())
          .filter((r) => r.width);
        links.forEach((r, i) => {
          const n = links[i + 1];
          if (n && r.right > n.left) out.push(`${name} menu too full`);
          if (r.height > 46) out.push(`${name} menu wraps`);
        });
        return out;
      })),
    );
  }
  expect(bad).toEqual([]);
});

test("the space between all sections is the same", async ({ page }) => {
  await open(page);
  const gaps = await page.evaluate(() => {
    const s = [...document.querySelectorAll("section")];
    return s.slice(1).map((e, i) => {
      const a = s[i]!;
      return Math.round(
        e.getBoundingClientRect().top +
          parseFloat(getComputedStyle(e).paddingTop) -
          a.getBoundingClientRect().bottom +
          parseFloat(getComputedStyle(a).paddingBottom),
      );
    });
  });
  expect(new Set(gaps).size).toBe(1);
});

test("text still fits when it's spaced out or twice as large", async ({ page, isMobile }) => {
  await open(page);
  await page.evaluate(() => {
    const s = new CSSStyleSheet();
    s.replaceSync(
      "*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}",
    );
    document.adoptedStyleSheets = [s];
  });
  await page.waitForTimeout(200);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(0);
  if (isMobile) return;
  // The same as zooming a window 1280 pixels wide to 400 percent.
  await page.setViewportSize({ width: 320, height: 256 });
  await open(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(0);
});

test("everything to tap is large enough", async ({ page }) => {
  await open(page);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("a:not(.skip), summary")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width && getComputedStyle(e).display !== "inline" && r.height < 44;
      })
      .map((e) => `${e.textContent!.trim()} ${e.getBoundingClientRect().height}`),
  );
  expect(small).toEqual([]);
});

test("the valley and the phone's screen stay together all the way in", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  for (const size of isMobile
    ? [
        [390, 800],
        [360, 640],
      ]
    : [
        [1440, 900],
        [1024, 768],
        [2200, 1000],
      ]) {
    await page.setViewportSize({ width: size[0]!, height: size[1]! });
    await open(page);
    for (const p of [0, 0.15, 0.3, 0.45, 0.6]) {
      await page.evaluate((p) => {
        const d = document.querySelector<HTMLElement>(".dive")!;
        scrollTo({
          top: (d.offsetHeight - document.querySelector<HTMLElement>(".stage")!.offsetHeight) * p,
          behavior: "instant",
        });
      }, p);
      await page.waitForTimeout(900);
      const off = await page.evaluate(() => {
        const g = document.querySelector(".hull img")!.getBoundingClientRect(),
          s = document.querySelector<HTMLElement>(".scene")!,
          r = s.getBoundingClientRect();
        const cut = /inset\(([\d.]+)px(?: ([\d.]+)px)?/.exec(s.style.clipPath),
          k = r.width / s.clientWidth;
        const y = Number(cut?.[1] ?? 0) * k,
          x = Number(cut?.[2] ?? cut?.[1] ?? 0) * k;
        // Once it's larger than the window, only what can be seen counts.
        const seen = (v: number, most: number) => Math.min(Math.max(v, 0), most);
        return [
          seen(g.left, innerWidth) - seen(r.left + x, innerWidth),
          seen(g.right, innerWidth) - seen(r.right - x, innerWidth),
          seen(g.top, innerHeight) - seen(r.top + y, innerHeight),
          seen(g.bottom, innerHeight) - seen(r.bottom - y, innerHeight),
        ].map((v) => Math.round(v * 10) / 10);
      });
      for (const v of off) expect(Math.abs(v), `${size} at ${p}: ${off}`).toBeLessThan(1.5);
    }
  }
});

test("turning the phone or resizing the window keeps everything in place", async ({ page }) => {
  await open(page, "/#download");
  await still(page);
  const was = page.viewportSize()!;
  for (const size of [{ width: was.height, height: was.width }, { width: 700, height: 600 }, was]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(250);
  }
  const fresh = await page.context().newPage();
  await open(fresh);
  const at = (p: typeof page) =>
    p.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("section")].flatMap((s) => [
        s.getBoundingClientRect().top + scrollY,
        s.offsetHeight,
        parseFloat(s.style.scrollMarginTop),
      ]),
    );
  const right = await at(fresh);
  (await at(page)).forEach((v, i) => expect(Math.abs(v - right[i]!)).toBeLessThan(1));
});

test("nothing jumps while the page loads slowly", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chrome measures this");
  await page.route(/woff2|css|webp/, async (r) => {
    await new Promise((ok) => setTimeout(ok, r.request().url().includes("css") ? 100 : 900));
    await r.continue();
  });
  await page.addInitScript(() => {
    (window as any).moves = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as any)
        if (!e.hadRecentInput)
          (window as any).moves.push([
            e.value,
            e.sources?.map((s: any) => s.node?.className || s.node?.nodeName).join(),
          ]);
    }).observe({ type: "layout-shift", buffered: true });
  });
  await visit(page, home());
  await page.waitForTimeout(3000);
  const moves = await page.evaluate(() => (window as any).moves as [number, string][]);
  expect(
    moves.reduce((a, [v]) => a + v, 0),
    JSON.stringify(moves),
  ).toBeLessThan(0.02);
});
