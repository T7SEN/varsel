import { type Page, errors, test } from "@playwright/test";
export const SECTIONS = ["does", "works", "how", "download", "questions"] as const;
/** A phone goes on to the app, except with a link to a part of the page. */
export const home = () => (test.info().project.use.isMobile ? "/#top" : "/");

/**
 * Opens the page. About once in 150 times on a slow PC, WebKit for Windows gets a page with
 * `Cross-Origin-Opener-Policy` and never shows it, even an empty one. Only then it's tried again.
 */
export async function visit(page: Page, path: string) {
  const before = page.url();
  const webkit = page.context().browser()?.browserType().name() === "webkit";
  try {
    await page.goto(path, webkit ? { timeout: 15_000 } : {});
  } catch (error) {
    const stuck = error instanceof errors.TimeoutError && page.url() === before;
    if (!webkit || !stuck) throw error;
    console.warn(`WebKit never showed ${path}, so it's opened again.`);
    await page.goto(path);
  }
}

/** Opens the page and waits until it has settled. */
export async function open(page: Page, path = home()) {
  await visit(page, path);
  await page.evaluate(() => document.fonts.ready.then(() => 0));
  await page.waitForTimeout(250);
}
/** Waits until the page stands still. */
export const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((ok) => {
        // By the clock: on a fast screen, the last pixel of a smooth scroll takes many frames.
        let y = -1,
          since = 0,
          n = 0;
        const look = (now: number) => {
          if (scrollY !== y) {
            y = scrollY;
            since = now;
            n = 0;
          }
          if (++n > 12 && now - since > 400) ok(y);
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );
export const jump = (page: Page, y: number) =>
  page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
/** How much room a section has above and below it, in the space below the menu. */
export const room = (page: Page, id: string) =>
  page.evaluate((id) => {
    const e = document.getElementById(id)!,
      css = getComputedStyle(e),
      r = e.getBoundingClientRect();
    const bar = innerWidth > 900 ? 57 : 0;
    return {
      above: r.top + parseFloat(css.paddingTop) - bar,
      below: innerHeight - r.bottom + parseFloat(css.paddingBottom),
      most: document.documentElement.scrollHeight - innerHeight - scrollY,
    };
  }, id);
