import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { BUILT } from "../playwright.config";

test.use({ baseURL: BUILT });

/** Paired with a PC that never answers. */
async function openPaired(page: Page) {
  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(async () => {
    localStorage.setItem("asked", "yes");
    const opening = indexedDB.open("varsel", 1);
    await new Promise((done) => opening.addEventListener("success", done));
    const saving = opening.result.transaction("pcs", "readwrite");
    saving.objectStore("pcs").put({ id: "pc", name: "Desk", noisePublic: new Uint8Array(32) });
    await new Promise((done) => saving.addEventListener("complete", done));
    opening.result.close();
    await navigator.serviceWorker.ready;
  });
}

test("the app opens without a connection and says it's offline", async ({ page, context }) => {
  await openPaired(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This phone is offline");
  // The fonts and pictures have to be there too.
  const missing = await page.evaluate(async () => {
    await document.fonts.ready;
    const pictures = [...document.images].filter((picture) => picture.naturalWidth === 0);
    const fonts = [...document.fonts].filter(({ status }) => status === "error");
    return pictures.length + fonts.length;
  });
  expect(missing).toBe(0);
});

test("the app can be installed", async ({ page, request }) => {
  await page.goto("/app");
  const link = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await request.get(link ?? "")).json();
  expect(manifest).toMatchObject({ name: "Varsel", display: "standalone", start_url: "/app" });
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  for (const path of [touch, ...manifest.icons.map(({ src }: { src: string }) => src)]) {
    const icon = await request.get(path);
    expect(icon.headers()["content-type"], path).toBe("image/png");
  }
});

/** Serves the finished app, and a release can come out in between. */
async function serveReleases() {
  let release = "";
  const kinds: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".wasm": "application/wasm",
  };
  const server = createServer(async ({ url = "/app" }, answer) => {
    const path = url.split("?")[0] === "/app" ? "/app.html" : (url.split("?")[0] ?? "");
    try {
      const file = await readFile(join("node_modules/.app", path));
      const next = file.toString().replace(/"version":"\w+"/, `"version":"${release}"`);
      answer.setHeader("Content-Type", kinds[extname(path)] ?? "application/octet-stream");
      answer.end(path === "/sw.js" && release ? next : file);
    } catch {
      answer.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bringOut: (version: string) => void (release = version),
    close: () => server.close(),
  };
}

test("a new version waits, and takes over from the old one", async ({ page }) => {
  const site = await serveReleases();
  await page.goto(`${site.url}/app`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  const [old] = await page.evaluate(() => caches.keys());
  site.bringOut("next");
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration?.update();
  });
  const waits = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration?.waiting);
    });
  await expect.poll(waits).toBe(true);
  // The phone isn't paired yet, and a restart in the middle of that would be in the way.
  await page.waitForTimeout(500);
  expect(await waits()).toBe(true);
  expect(await page.evaluate(() => caches.keys())).toEqual([old, "varsel-next"]);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    registration?.waiting?.postMessage("update");
  });
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["varsel-next"]);
  site.close();
});
