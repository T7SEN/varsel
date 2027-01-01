import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const PICTURES = new URL("../src/valley/pictures/", import.meta.url);
const PC_PICTURES = new URL("../../app/ui/src/pictures/", import.meta.url);

/** How bright each part of a picture is, from 0 to 255. */
async function parts(url: string): Promise<number[]> {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  const [width, height, part] = [192, 416, 32];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.drawImage(picture, 0, 0, width, height);
  const found: number[] = [];
  for (let y = 0; y < height; y += part) {
    for (let x = 0; x < width; x += part) {
      const { data } = context.getImageData(x, y, part, part);
      const colors = data.filter((_, at) => at % 4 !== 3);
      found.push([...colors].reduce((sum, one) => sum + one, 0) / colors.length);
    }
  }
  return found;
}

/** The biggest difference between two pictures. */
async function difference(page: Page, one: string, other: string) {
  const [a, b] = await Promise.all([page.evaluate(parts, one), page.evaluate(parts, other)]);
  return Math.max(...a.map((part, at) => Math.abs(part - (b[at] ?? 0))));
}

test("the live valley starts out just like the pictures", async ({ page }) => {
  await page.goto("/e2e/stage.html");
  const far: Record<string, number> = {};
  for (const art of await page.evaluate(() => window.looks)) {
    const live = await page.evaluate((art) => window.drawValley(art), art);
    // A new phone sees the same night as everyone else, with less in front of it.
    const picture = art === "welcome" ? "night" : art;
    const file = readFileSync(new URL(`${picture}.webp`, PICTURES)).toString("base64");
    const most = await difference(page, live, `data:image/webp;base64,${file}`);
    if (most > 6) far[art] = Math.round(most);
  }
  expect(far).toEqual({});
});

test("the pictures of the PC window show what its live valley does", async ({ page }) => {
  await page.goto("/e2e/stage.html");
  const far: Record<string, number> = {};
  // The window has no test alert and no welcome.
  const phoneOnly = ["alert", "welcome"];
  const looks = (await page.evaluate(() => window.looks)).filter((art) => !phoneOnly.includes(art));
  for (const art of looks) {
    const live = await page.evaluate((art) => window.drawValley(art, undefined, "pc"), art);
    const file = readFileSync(new URL(`${art}.webp`, PC_PICTURES)).toString("base64");
    const most = await difference(page, live, `data:image/webp;base64,${file}`);
    if (most > 6) far[art] = Math.round(most);
  }
  expect(far).toEqual({});
});

test("the live valley is as dark behind the text as the pictures", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/stage.html");
  await page.addStyleTag({ content: "#root { display: none }" });
  const far: Record<string, number> = {};
  for (const art of await page.evaluate(() => window.looks)) {
    for (const cover of ["plain", "dense"] as const) {
      const live = await page.evaluate(([art, cover]) => window.drawValley(art, cover), [
        art,
        cover,
      ] as const);
      await page.evaluate(([art, dense]) => window.showValley(art, dense), [
        art,
        cover === "dense",
      ] as const);
      const shown = (await page.screenshot({ scale: "css" })).toString("base64");
      const most = await difference(page, live, `data:image/png;base64,${shown}`);
      if (most > 6) far[`${art}, ${cover}`] = Math.round(most);
    }
  }
  expect(far).toEqual({});
});
