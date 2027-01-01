import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { GUIDE, guide } from "./build/guide.ts";

/** The page offers the version that the apps have. */
const version = /^version = "(.+)"/m.exec(
  readFileSync(new URL("../Cargo.toml", import.meta.url), "utf8"),
)?.[1];
if (!version) throw new Error("Cargo.toml has no version");

export default defineConfig({
  plugins: [
    guide(),
    { name: "version", transformIndexHtml: (html) => html.replaceAll("%VERSION%", version) },
    {
      name: "door",
      apply: "build",
      // Not a module, because those wait until the page is there and a phone would see it first.
      // All other pages are for reading, and people do that on a phone too.
      transformIndexHtml: (_, { path }) =>
        /^\/(index|code)\.html$/.test(path)
          ? [{ tag: "script", attrs: { src: "/door.js" }, injectTo: "head-prepend" }]
          : [],
      generateBundle(_, bundle) {
        const door = bundle["door.js"];
        if (door?.type !== "chunk" || /^\s*(import|export)\b/m.test(door.code)) {
          this.error("door.js can't run on its own");
        }
      },
    },
  ],
  server: { host: "127.0.0.1", port: 5177, strictPort: true },
  worker: { format: "es" },
  build: {
    // The security rules don't allow files inside the page.
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: ["index.html", "code.html", "privacy.html", ...GUIDE, "src/door.ts"],
      output: {
        entryFileNames: ({ name }) => (name === "door" ? "door.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
