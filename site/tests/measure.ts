// What can be measured on any page.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "@playwright/test";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** Accessibility problems, by rule and where they are. */
export async function faults(page: Page): Promise<string[]> {
  await page.evaluate(axe);
  return page.evaluate(async () => {
    const r = await (window as any).axe.run({
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
    });
    return r.violations.map(
      (v: any) =>
        `${v.id}: ${v.nodes
          .map((n: any) => n.target.join(" "))
          .slice(0, 4)
          .join(", ")}`,
    );
  });
}

/**
 * Waits for everything that's fading or moving, such as the menu's background after a scroll. It
 * looks again and again, because Safari's engine doesn't always say when an animation has ended.
 */
const settled = (page: Page) =>
  page.evaluate(async () => {
    // Without a screen, the browser can also stop drawing for a while.
    const frame = () =>
      new Promise((done) => {
        requestAnimationFrame(done);
        setTimeout(done, 500);
      });
    const moving = () =>
      document.getAnimations().filter((one) => {
        const ends = Number(one.effect?.getComputedTiming().endTime);
        return one.playState === "running" && Number.isFinite(ends);
      });
    const start = performance.now();
    // The first frame tells the page about the scroll, and the next ones start what it changes.
    for (let quiet = 0; quiet < 3; quiet += 1) {
      await frame();
      const left = moving();
      if (left.length > 0) quiet = -1;
      if (left.length > 0 && performance.now() - start > 15_000) {
        const names = left.map((one) => {
          const { target } = one.effect as KeyframeEffect;
          return `${target?.tagName}.${target?.className} at ${one.currentTime}`;
        });
        throw new Error(`still moving after 15 s: ${names.join(", ")}`);
      }
    }
  });

/** Measures the text against what's really behind it, which a checker can't see here. */
export async function contrast(page: Page) {
  await settled(page);
  const spots = await page.evaluate(() => {
    const out: { name: string; color: string; large: boolean; r: number[] }[] = [];
    // The wiki's bar stays at the top on a phone too.
    const bar = document.querySelector(".wiki") ? 67 : innerWidth > 900 ? 62 : 0;
    for (const e of document.querySelectorAll<HTMLElement>(
      ".page h1,.page h2,.page h3,.page p,.page summary,.page a,.bar a",
    )) {
      const c = getComputedStyle(e),
        b = e.getBoundingClientRect();
      if (!b.width || c.visibility === "hidden" || !e.checkVisibility({ opacityProperty: true }))
        continue;
      if (b.top < (e.closest(".bar") ? 0 : bar) || b.bottom > innerHeight || e.matches(".b.go"))
        continue;
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.textContent!.trim()) continue;
        const g = document.createRange();
        g.selectNodeContents(t);
        for (const q of g.getClientRects())
          if (q.width > 2)
            out.push({
              name: e.textContent!.trim().slice(0, 30),
              color: getComputedStyle(t.parentElement!).color,
              large:
                parseFloat(c.fontSize) >= 24 ||
                (parseFloat(c.fontSize) >= 18.66 && Number(c.fontWeight) >= 700),
              r: [q.left, q.top, q.width, q.height],
            });
      }
    }
    const s = new CSSStyleSheet();
    s.replaceSync(
      ".page *,.bar *{transition:none!important;color:transparent!important;text-decoration-color:transparent!important}.mark,.chev{visibility:hidden}",
    );
    document.adoptedStyleSheets = [s];
    return out;
  });
  const shot = (await page.screenshot({ scale: "css" })).toString("base64");
  const low = await page.evaluate(
    async ({ shot, spots }) => {
      document.adoptedStyleSheets = [];
      const bytes = Uint8Array.from(atob(shot), (c) => c.charCodeAt(0)),
        image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = document.createElement("canvas");
      c.width = image.width;
      c.height = image.height;
      const x = c.getContext("2d", { willReadFrequently: true })!;
      x.drawImage(image, 0, 0);
      const part = (v: number) => {
          v /= 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        },
        light = (r: number, g: number, b: number) =>
          0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
      const out: string[] = [];
      let least = 99;
      for (const s of spots) {
        const [l, t, w, h] = s.r.map(Math.round) as [number, number, number, number],
          d = x.getImageData(Math.max(0, l), Math.max(0, t), Math.max(1, w), Math.max(1, h)).data,
          all: number[] = [];
        for (let i = 0; i < d.length; i += 4) all.push(light(d[i]!, d[i + 1]!, d[i + 2]!));
        all.sort((a, b) => a - b);
        const text = light(
          ...(s.color
            .match(/[\d.]+/g)!
            .slice(0, 3)
            .map(Number) as [number, number, number]),
        );
        // The brightest spot behind it, without single sparks.
        const behind = all[Math.floor(all.length * 0.98)]!,
          ratio = (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
        least = Math.min(least, ratio / (s.large ? 3 : 4.5));
        if (ratio < (s.large ? 3 : 4.5)) out.push(`${s.name}: ${ratio.toFixed(2)}`);
      }
      return { out, least };
    },
    { shot, spots },
  );
  return low;
}
