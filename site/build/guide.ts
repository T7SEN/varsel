// Adds the wiki to the site, and what the searches and the search engines need.

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { readArticles } from "./articles.ts";
import { inHelp, inWiki } from "./find.ts";
import { wikiPages } from "./page.ts";

const SITE = "https://varsel.t7sen.com";
const ROOT = resolve(import.meta.dirname, "..");
const HELP = readdirSync(resolve(ROOT, "help")).map((file) => file.replace(/\.html$/, ""));
const ADDRESSES = ["/wiki", ...[...readArticles().keys()].map((slug) => `/wiki/${slug}`)];
/** The wiki's pages aren't files, but the build treats them as if they were here. */
const fileOf = (address: string) => resolve(ROOT, `${address.slice(1)}.html`);
const same = (path: string) => path.replaceAll("\\", "/");

/** All pages that this folder adds, for the build. */
export const GUIDE = [
  resolve(ROOT, "help.html"),
  ...HELP.map((name) => resolve(ROOT, `help/${name}.html`)),
  ...ADDRESSES.map(fileOf),
];

const helpSearch = () =>
  HELP.flatMap((name) => inHelp(name, readFileSync(resolve(ROOT, `help/${name}.html`), "utf8")));

const extras: Record<string, () => string> = {
  "wiki/search.json": () => JSON.stringify(inWiki(readArticles())),
  "help/search.json": () => JSON.stringify(helpSearch()),
  "robots.txt": () => `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`,
  "sitemap.xml": () => {
    const all = ["/", "/privacy", "/help", ...HELP.map((name) => `/help/${name}`), ...ADDRESSES];
    const list = all.map((path) => `  <url><loc>${SITE}${path}</loc></url>`).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${list}\n</urlset>\n`;
  },
};

export function guide(): Plugin {
  const files = new Map(ADDRESSES.map((address) => [same(fileOf(address)), address]));
  let pages = new Map<string, string>();
  return {
    name: "guide",
    enforce: "pre",
    buildStart() {
      pages = wikiPages(readArticles());
    },
    resolveId: (id) => (files.has(same(id)) ? same(id) : undefined),
    load(id) {
      const address = files.get(same(id));
      return address === undefined ? undefined : pages.get(address);
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(extras)) {
        this.emitFile({ type: "asset", fileName, source: source() });
      }
    },
    configureServer(server) {
      server.watcher.on("change", (file) => {
        if (file.endsWith(".md")) server.ws.send({ type: "full-reload" });
      });
      server.middlewares.use(async (request, answer, next) => {
        try {
          const path = (request.url ?? "").replace(/[?#].*$/, "");
          const extra = extras[path.slice(1)];
          if (extra) return void answer.end(extra());
          if (!ADDRESSES.includes(path)) return next();
          const html = wikiPages(readArticles()).get(path)!;
          answer.setHeader("Content-Type", "text/html; charset=utf-8");
          answer.end(await server.transformIndexHtml(path, html));
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
