// The finished page on this PC only, with the real server's rules and compression. Files that come
// with the phone app are taken from there.
//
//   node serve.mjs <port> <folder> [more folders, for what the first one doesn't have]

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const [port, ...given] = process.argv.slice(2);
const folders = given.map((folder) => resolve(folder));

const KINDS = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

async function read(path) {
  for (const folder of folders) {
    const file = resolve(join(folder, path));
    if (!file.startsWith(folder + sep)) continue;
    const body = await readFile(file).catch(() => null);
    if (body) return body;
  }
  return null;
}

const rules = String(await read("/_headers"))
  .split(/\r?\n/)
  .filter((line) => /^ {2}\S/.test(line))
  .map((line) => [line.slice(2, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]);

createServer(async ({ url = "/", headers }, answer) => {
  const asked = decodeURIComponent(new URL(url, "http://site").pathname);
  // Cloudflare leaves out `.html` in the same way.
  const path = asked === "/" ? "/index.html" : extname(asked) ? asked : `${asked}.html`;
  for (const [name, value] of rules) answer.setHeader(name, value);
  let body = asked === "/_headers" ? null : await read(path);
  if (!body) return answer.writeHead(404).end();
  const kind = KINDS[extname(path)] ?? "application/octet-stream";
  answer.setHeader("Content-Type", kind);
  answer.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  if (/^text|svg/.test(kind) && /\bbr\b/.test(headers["accept-encoding"] ?? "")) {
    body = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
    answer.setHeader("Content-Encoding", "br");
  }
  answer.writeHead(200).end(body);
}).listen(Number(port), "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/`));
