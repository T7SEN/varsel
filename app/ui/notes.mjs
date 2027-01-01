// Prints the text for a version's release page, from the lists that both apps show under
// "What's new". A version that isn't in both of them stops the release.

import { NEWS as PHONE } from "../../phone/src/news.ts";
import { NEWS as PC } from "./src/news.ts";

const [version] = process.argv.slice(2);
const pc = PC.find((news) => news.version === version)?.items;
const phone = PHONE.find((news) => news.version === version)?.items;
if (!pc || !phone) {
  console.error(
    `Add version ${version ?? "(none given)"} to app/ui/src/news.ts and phone/src/news.ts first.`,
  );
  process.exit(1);
}

const part = (title, items) =>
  items.length > 0 ? [`## ${title}\n\n${items.map((item) => `- ${item}\n`).join("")}`] : [];
// What both lists say is only on the page once.
const onlyPhone = phone.filter((item) => !pc.includes(item));
process.stdout.write([...part("On your PC", pc), ...part("On your phone", onlyPhone)].join("\n"));
