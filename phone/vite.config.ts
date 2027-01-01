import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** Tells the worker which files the app needs without a connection. */
function offline(): Plugin {
  let folder = "";
  return {
    name: "offline",
    apply: "build",
    configResolved: ({ root, build }) => void (folder = resolve(root, build.outDir)),
    writeBundle(_, bundle) {
      // This doesn't look in the folder, because files from an older build can still be there.
      const built = Object.keys(bundle).filter((path) => path.startsWith("assets/"));
      const files = [...built.map((path) => `/${path}`), "/match.mp3"].sort();
      const hash = createHash("sha256");
      // The worker itself counts too, so a change in it alone also makes a new version.
      for (const path of [...files, "/app.html", "/sw.js", "/_headers"]) {
        hash.update(path).update(readFileSync(join(folder, path)));
      }
      const build = { version: hash.digest("hex").slice(0, 12), files: ["/app", ...files] };
      const worker = join(folder, "sw.js");
      writeFileSync(worker, `self.build=${JSON.stringify(build)};${readFileSync(worker, "utf8")}`);
    },
  };
}

/** Nothing works without the encryption, so the browser starts on it before it has read any code. */
const early: Plugin = {
  name: "early",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(_, { bundle = {} }) {
      const file = Object.keys(bundle).find((path) => /varsel_wasm_bg.*\.wasm$/.test(path));
      if (!file) throw new Error("the encryption isn't in the build");
      const attrs = { rel: "preload", as: "fetch", href: `/${file}`, crossorigin: "" };
      return [{ tag: "link", attrs, injectTo: "head" }];
    },
  },
};

/** The PC app and the phone app come out together, so they share one version. */
const version = /^version = "(.+)"/m.exec(
  readFileSync(resolve(import.meta.dirname, "../Cargo.toml"), "utf8"),
)?.[1];

export default defineConfig({
  define: { __VERSION__: JSON.stringify(version) },
  plugins: [react(), tailwindcss(), early, offline()],
  server: {
    host: "127.0.0.1",
    port: 5175,
    strictPort: true,
    // The relay from `pnpm --filter varsel-relay dev`. Online, both have the same address.
    proxy: {
      "/ws": { target: "http://127.0.0.1:8787", ws: true },
      "/config.json": "http://127.0.0.1:8787",
    },
  },
  worker: { format: "es" },
  build: {
    rolldownOptions: {
      input: ["app.html", "src/sw.ts"],
      output: {
        // The browser looks for a new version under the same name.
        entryFileNames: ({ name }) => (name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
      },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: "src/testing/setup.ts",
  },
});
