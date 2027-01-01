// What the two searches look through: the page, the part of it, the text, the address and the group.

import type { Article, Articles } from "./articles.ts";
import { slugOf } from "./markdown.ts";
import { groupOf } from "./menu.ts";

export type Found = [page: string, part: string, text: string, address: string, group: string];

/** The words of an article, without the signs that make it Markdown. */
const words = (markdown: string) =>
  markdown
    .replace(/!\[[^\]]*\]\([^)]*\)|\[\[cards\]\]|^\+\+\+|^```|^> (\[\w+\] )?|^\| ?-.*$/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`|\|/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,?!])/g, "$1")
    .trim();

function inArticle({ slug, title, lead, body }: Article, group: string): Found[] {
  const [first = "", ...parts] = body.split(/^##+ /m);
  return [
    [title, "", words(`${lead}\n${first}`), `/wiki/${slug}`, group],
    ...parts.map((part): Found => {
      const [name = "", ...text] = part.split("\n");
      return [title, words(name), words(text.join("\n")), `/wiki/${slug}#${slugOf(name)}`, group];
    }),
  ];
}

/** People look for these in the wiki, but the answers are in the help. */
const IN_HELP: Found[] = [
  [
    "Fix your alerts",
    "No sound or no alert",
    "No sound, no alert, nothing arrives, late, silent, locked phone, notifications, mute, Do Not Disturb, Focus, battery. Choose what happened and see the steps.",
    "/help/alerts",
    "Quick help",
  ],
  [
    "The Windows warning",
    "Windows blocks Varsel",
    "Windows protected your PC, virus, SmartScreen, unsigned, blocked download, Run anyway, Smart App Control.",
    "/help/windows",
    "Quick help",
  ],
];

export const inWiki = (articles: Articles): Found[] => [
  ...[...articles.values()].flatMap((it) =>
    inArticle(it, articles.get(groupOf(it.slug).page)!.title),
  ),
  ...IN_HELP,
];

const textOf = (html: string) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>|<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,?!])/g, "$1")
    .trim();

/** The questions on a help page, and whatever has words to be found by in `data-find`. */
export function inHelp(page: string, source: string): Found[] {
  const html = source.replace(/\s+>/g, ">");
  const title = textOf(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "");
  const questions = html.matchAll(
    /<details[^>]*\bid="([^"]+)"[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g,
  );
  const marked = html.matchAll(/<(\w+)\b([^>]*)\bdata-find="([^"]*)"([^>]*)>([\s\S]*?)<\/\1>/g);
  return [
    ...[...questions].map(([, id, question = "", answer = ""]): Found => [
      title,
      textOf(question),
      textOf(answer),
      `/help/${page}#${id}`,
      "",
    ]),
    ...[...marked].map(([, , before = "", finds = "", after = "", inside = ""]): Found => {
      const id = /\bid="([^"]+)"/.exec(before + after)?.[1];
      const name = /<b>([\s\S]*?)<\/b>/.exec(inside)?.[1] ?? inside;
      return [
        title,
        textOf(name),
        finds.replace(/\s+/g, " "),
        `/help/${page}${id ? `#${id}` : ""}`,
        "",
      ];
    }),
  ];
}
