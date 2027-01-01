// Reads the wiki's articles. Each one starts with what the menu and the cards say about it.

import { readFileSync, readdirSync } from "node:fs";
import { ORDER } from "./menu.ts";

export interface Article {
  slug: string;
  title: string;
  /** One line, for the cards and the links to it. */
  about: string;
  related: string[];
  /** The first sentence or two, under the title. */
  lead: string;
  body: string;
}
export type Articles = Map<string, Article>;

const FOLDER = new URL("../wiki/", import.meta.url);

function parse(slug: string, text: string): Article {
  const found = /^---\n([\s\S]+?)\n---\n\n# (.+)\n\n(.+)\n([\s\S]*)$/.exec(text);
  if (!found) throw new Error(`${slug}.md needs its first lines, a title and a first sentence`);
  const [, top = "", title = "", lead = "", body = ""] = found;
  const say = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(top)?.[1] ?? "";
  const about = say("about");
  if (!about) throw new Error(`${slug}.md doesn't say what it's about`);
  return { slug, title, about, related: say("related").split(" ").filter(Boolean), lead, body };
}

export function readArticles(): Articles {
  const files = readdirSync(FOLDER).map((file) => file.replace(/\.md$/, ""));
  const lost = files.filter((slug) => !ORDER.includes(slug));
  if (lost.length) throw new Error(`Not in the menu: ${lost.join(", ")}`);
  return new Map(
    ORDER.map((slug) => {
      const text = readFileSync(new URL(`${slug}.md`, FOLDER), "utf8").replaceAll("\r\n", "\n");
      return [slug, parse(slug, text)];
    }),
  );
}
