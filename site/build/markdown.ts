// Turns an article into HTML. It knows the Markdown that the articles use, and this on top:
//
//   > [info] Title        a note, or a warning with [warn]
//   +++ Title … +++       a part that folds away
//   ![pc: What it shows](name)
//   ![phones: name|What it shows, name|What it shows]()
//   ![diagram]()          how the three parts of Varsel talk to each other
//   [[cards]]             all articles of the group

import { icon } from "./icons.ts";

export interface Heading {
  id: string;
  /** As HTML. */
  text: string;
  level: number;
}
interface Around {
  /** Where an article is. Throws if there is none, so no link can break without notice. */
  link(slug: string): string;
  cards: string;
}

export const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export const quote = (text: string) => escape(text).replaceAll('"', "&quot;");
export const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[`*']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Bold, code and links. */
export function inline(text: string, link: Around["link"]): string {
  const code: string[] = [];
  return escape(text)
    .replace(/`([^`]+)`/g, (_, inside: string) => `\0${code.push(inside) - 1}\0`)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, words: string, to: string) => {
      const [slug = "", part] = to.split("#");
      const address = /^(https:|\/)/.test(to) ? to : link(slug) + (part ? `#${part}` : "");
      return `<a href="${address}">${words}</a>`;
    })
    .replace(/\0(\d+)\0/g, (_, n: string) => `<code>${code[Number(n)]}</code>`);
}

const picture = (name: string, alt: string, width: number, height: number) =>
  `<img src="/wiki/${name}.webp" width="${width}" height="${height}" loading="lazy" alt="${quote(alt)}">`;
const bigger = (name: string, kind: string) => `<a${kind} href="/wiki/${name}.webp" data-big>`;

const onPc = (name: string, says: string) =>
  `<figure class="shot">${bigger(name, "")}${picture(name, says, 1440, 896)}</a>` +
  `<figcaption>${escape(says)}</figcaption></figure>`;
const onPhone = (name: string, says: string) =>
  `<figure>${bigger(name, ' class="ph"')}${picture(name, says, 585, 1266)}</a>` +
  `<figcaption>${escape(says)}</figcaption></figure>`;

const DIAGRAM = `<div class="map" role="img" aria-label="League talks to Varsel on your PC. Varsel's server passes encrypted messages on to your phone.">
<span class="node"><i>${icon("pc", 30)}</i><b>Your PC</b><small>League and Varsel</small></span>
<span class="wire"><em>Encrypted</em></span>
<span class="node mid"><i>${icon("lock", 30)}</i><b>Varsel's server</b><small>Passes it on, can't read it</small></span>
<span class="wire"><em>Encrypted</em></span>
<span class="node"><i>${icon("phone", 30)}</i><b>Your phone</b><small>Anywhere with internet</small></span>
</div>`;

function pictures(what: string, name: string): string {
  if (what === "diagram") return DIAGRAM;
  const [kind, ...rest] = what.split(": ");
  const says = rest.join(": ");
  if (kind === "pc") return onPc(name, says);
  const phones = says.split(", ").map((one) => one.split("|") as [string, string]);
  return `<div class="phones n${phones.length}">${phones.map((one) => onPhone(...one)).join("")}</div>`;
}

function table(rows: string[][], say: (text: string) => string): string {
  const [head = [], , ...body] = rows;
  const named = head.some(Boolean);
  const top = head.map((it) => (it ? `<th scope="col">${say(it)}</th>` : "<td></td>")).join("");
  const line = (row: string[]) =>
    row
      .map((it, n) =>
        n === 0
          ? `<th scope="row">${say(it)}</th>`
          : `<td data-h="${quote(head[n] ?? "")}">${say(it)}</td>`,
      )
      .join("");
  return (
    `<div class="tab c${head.length}"><table>${named ? `<thead><tr>${top}</tr></thead>` : ""}` +
    `<tbody>${body.map((row) => `<tr>${line(row)}</tr>`).join("")}</tbody></table></div>`
  );
}

const LIST = /^(- |\d+\. )/;

export function toHtml(source: string, around: Around): { html: string; headings: Heading[] } {
  const say = (text: string) => inline(text, around.link);
  const lines = source.split("\n");
  const headings: Heading[] = [];
  const out: string[] = [];
  let at = 0;
  /** Takes the next lines as long as they fit. */
  const take = (fits: (line: string) => boolean) => {
    const from = at;
    while (at < lines.length && fits(lines[at]!)) at += 1;
    return lines.slice(from, at);
  };
  /** Takes everything up to the line that ends it. */
  const until = (end: string) => {
    const inside = take((line) => line !== end);
    if (at === lines.length) throw new Error(`${end} is missing`);
    at += 1;
    return inside;
  };

  while (at < lines.length) {
    const line = lines[at]!;
    const heading = /^(##+) (.+)$/.exec(line);
    const image = /^!\[(.+)\]\((.*)\)$/.exec(line);
    const note = /^> \[(info|warn)\] (.+)$/.exec(line);
    if (!line) {
      at += 1;
    } else if (heading) {
      at += 1;
      const [, marks = "", title = ""] = heading;
      const it = { id: slugOf(title), text: say(title), level: marks.length };
      if (headings.some(({ id }) => id === it.id)) throw new Error(`"${title}" is there twice`);
      headings.push(it);
      out.push(`<h${it.level} id="${it.id}"><a href="#${it.id}">${it.text}</a></h${it.level}>`);
    } else if (line === "[[cards]]") {
      at += 1;
      out.push(around.cards);
    } else if (line.startsWith("+++ ")) {
      at += 1;
      const inside = toHtml(until("+++").join("\n"), around).html;
      const title = `<summary>${say(line.slice(4))}${icon("down", 18)}</summary>`;
      out.push(`<details class="fold">${title}<div>${inside}</div></details>`);
    } else if (line.startsWith("```")) {
      at += 1;
      const copy = `<button type="button" data-copy aria-label="Copy the command">${icon("copy", 18)}<span>Copy</span></button>`;
      out.push(`<div class="code"><code>${escape(until("```").join("\n"))}</code>${copy}</div>`);
    } else if (note) {
      at += 1;
      const text = take((it) => it.startsWith("> ")).map((it) => it.slice(2));
      const sign = icon(note[1] === "warn" ? "warning" : "info", 22);
      const inside = `<b>${say(note[2]!)}</b><p>${say(text.join(" "))}</p>`;
      out.push(`<aside class="call ${note[1]}">${sign}<div>${inside}</div></aside>`);
    } else if (image) {
      at += 1;
      out.push(pictures(image[1]!, image[2]!));
    } else if (line.startsWith("|")) {
      const rows = take((it) => it.startsWith("|"));
      out.push(
        table(
          rows.map((row) =>
            row
              .slice(1, -1)
              .split("|")
              .map((cell) => cell.trim()),
          ),
          say,
        ),
      );
    } else if (LIST.test(line)) {
      const kind = line.startsWith("- ") ? "ul" : "ol";
      const items = take((it) => LIST.test(it)).map(
        (it) => `<li>${say(it.replace(LIST, ""))}</li>`,
      );
      out.push(`<${kind}>${items.join("")}</${kind}>`);
    } else {
      at += 1;
      out.push(`<p>${say(line)}</p>`);
    }
  }
  return { html: out.join("\n"), headings };
}
