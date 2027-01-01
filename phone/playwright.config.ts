import { defineConfig, devices } from "@playwright/test";

const PORT = 5175;
/** The finished app, because only that has a worker. */
export const BUILT = "http://127.0.0.1:5176";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  // A picture of the page tells more than the error, but only when something is wrong.
  use: { baseURL: `http://127.0.0.1:${PORT}`, screenshot: "only-on-failure" },
  outputDir: "node_modules/.playwright",
  // GitHub also marks the line that failed, and keeps a page with the pictures and every step.
  reporter: process.env.GITHUB_ACTIONS
    ? [["list"], ["github"], ["html", { open: "never", outputFolder: "node_modules/.report" }]]
    : "list",
  projects: [
    {
      name: "iphone",
      use: { ...devices["iPhone 14"], viewport: { width: 390, height: 844 } },
    },
    {
      name: "android",
      use: { ...devices["Pixel 7"], viewport: { width: 360, height: 800 } },
    },
  ],
  // They start one after the other, so the second can use the first one's encryption.
  webServer: [
    {
      command: "pnpm run wasm && pnpm exec vite",
      url: `http://127.0.0.1:${PORT}/e2e/stage.html`,
      reuseExistingServer: true,
    },
    {
      command:
        "pnpm exec vite build --outDir node_modules/.app --emptyOutDir && " +
        "pnpm exec vite preview --outDir node_modules/.app --port 5176",
      url: `${BUILT}/app`,
    },
  ],
});
