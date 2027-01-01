import { defineConfig, devices } from "@playwright/test";

const TIMING = "timing.spec.ts";
const BROWSERS = [
  { name: "chromium", use: { ...devices["Pixel 7"] } },
  // An iPhone wants the app installed first, and a test can't do that. So this one says it's an
  // Android phone, and the browser is the same.
  {
    name: "webkit",
    use: {
      ...devices["Desktop Safari"],
      userAgent: devices["Pixel 7"].userAgent,
      viewport: { width: 390, height: 844 },
    },
  },
];

export default defineConfig({
  testDir: "tests",
  outputDir: "node_modules/.playwright",
  globalSetup: "./src/setup.ts",
  fullyParallel: true,
  // Each test runs a browser, Varsel and a stand-in League client. With more at once, the PC
  // would be what's slow. GitHub's has four cores and no graphics card.
  workers: process.env.GITHUB_ACTIONS ? 2 : 5,
  timeout: 60_000,
  // GitHub also marks the line that failed, and keeps a page with the pictures and every step.
  reporter: process.env.GITHUB_ACTIONS
    ? [["list"], ["github"], ["html", { open: "never", outputFolder: "node_modules/.report" }]]
    : "list",
  use: { screenshot: "only-on-failure" },
  projects: BROWSERS.flatMap(({ name, use }) => [
    { name, use, testIgnore: TIMING },
    { name: `${name} timing`, use, testMatch: TIMING, dependencies: BROWSERS.map((it) => it.name) },
  ]),
});
