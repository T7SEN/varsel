import { defineConfig, devices } from "@playwright/test";

const SITE = "http://127.0.0.1:5178";
/** With `VISIBLE=1`, the tests run in the real Chrome and every window can be seen. */
const visible = Boolean(process.env.VISIBLE);

// Without the graphics card, the page would show pictures instead of the live valley.
const chrome = {
  channel: visible ? "chrome" : "chromium",
  launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu"] },
};
const viewport = { width: 1440, height: 900 };

export default defineConfig({
  testDir: "tests",
  outputDir: "node_modules/.playwright",
  fullyParallel: true,
  // With more windows at once, smooth scrolling isn't smooth anymore. GitHub's computer has four
  // cores and no graphics card.
  workers: process.env.GITHUB_ACTIONS ? 2 : 4,
  timeout: 60_000,
  // GitHub also marks the line that failed, and keeps a page with the pictures and every step.
  reporter: process.env.GITHUB_ACTIONS
    ? [["list"], ["github"], ["html", { open: "never", outputFolder: "node_modules/.report" }]]
    : "list",
  use: { baseURL: SITE, headless: !visible, screenshot: "only-on-failure" },
  projects: [
    { name: "chrome", use: { ...devices["Desktop Chrome"], viewport, ...chrome } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport } },
    { name: "android", use: { ...devices["Pixel 7"], ...chrome } },
    { name: "iphone", use: { ...devices["iPhone 14"] } },
  ],
  webServer: {
    command:
      "pnpm exec vite build --outDir node_modules/.site --emptyOutDir && " +
      "node serve.mjs 5178 node_modules/.site ../phone/public",
    url: SITE,
  },
});
