// The search over the whole wiki. It opens with Ctrl K or the slash key.

import { all, one } from "../dom";
import { type Entry, Finder, wordsIn } from "../find";

const MOST = 8;
const EXCERPT = 130;
/** What the search shows before anything is typed. */
const OFTEN = [
  "/wiki/install",
  "/wiki/pair",
  "/wiki/first-match",
  "/wiki/messages",
  "/help/alerts",
];

const box = one<HTMLDialogElement>(".spot");
const input = one<HTMLInputElement>("input", box);
const results = one("#results");
const heard = one(".heard");
const finder = new Finder("/wiki/search.json");
let chosen = 0;

const make = <K extends keyof HTMLElementTagNameMap>(name: K, text = "") =>
  Object.assign(document.createElement(name), { textContent: text });
const options = () => all<HTMLAnchorElement>("[role=option]", results);

/** The text, with the words that were looked for marked. */
function marked<T extends HTMLElement>(into: T, text: string, words: string[]): T {
  const safe = words.map((word) => word.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  if (!safe.length) return Object.assign(into, { textContent: text });
  const parts = text.split(new RegExp(`\\b(${safe.join("|")})`, "gi"));
  into.append(...parts.map((part, n) => (n % 2 ? make("mark", part) : part)));
  return into;
}

/** The part of a long text where the first word is. */
function excerpt(text: string, words: string[]): string {
  const at = words[0] ? text.toLowerCase().indexOf(words[0]) : 0;
  const from = at > 60 ? text.indexOf(" ", at - 45) + 1 : 0;
  const end = from + EXCERPT < text.length ? "..." : "";
  return `${from ? "..." : ""}${text.slice(from, from + EXCERPT).trim()}${end}`;
}

function choose(n: number, scroll = true) {
  const list = options();
  if (!list.length) return input.removeAttribute("aria-activedescendant");
  chosen = (n + list.length) % list.length;
  list.forEach((option, k) => option.setAttribute("aria-selected", String(k === chosen)));
  const now = list[chosen]!;
  input.setAttribute("aria-activedescendant", now.id);
  if (scroll) now.scrollIntoView({ block: "nearest" });
}

function option(entry: Entry, n: number, words: string[]): HTMLAnchorElement {
  const link = make("a");
  link.href = entry.address;
  link.id = `result-${n}`;
  link.role = "option";
  link.tabIndex = -1;
  link.append(
    marked(make("b"), entry.part || entry.page, words),
    make("span", entry.part && entry.page),
    marked(make("small"), excerpt(entry.text, words), words),
  );
  link.addEventListener("mousemove", () => choose(n, false));
  link.addEventListener("click", () => box.close());
  return link;
}

function nothing(asked: string): HTMLElement {
  const text = make("p", `Nothing found for "${asked}". Try another word, or look at `);
  const link = make("a", "Fix a problem");
  link.href = "/wiki/fix-a-problem";
  link.addEventListener("click", () => box.close());
  text.append(link, ".");
  return text;
}

async function show() {
  const asked = input.value;
  const words = wordsIn(asked);
  let found: Entry[];
  try {
    found = words.length
      ? (await finder.find(words)).slice(0, MOST)
      : (await finder.entries()).filter((it) => OFTEN.includes(it.address));
  } catch {
    return results.replaceChildren(
      make("p", "The search couldn't load. Check your internet and try again."),
    );
  }
  // Someone kept typing in the meantime.
  if (asked !== input.value) return;

  const groups = new Map<string, Entry[]>();
  for (const entry of found) {
    const name = words.length ? entry.group : "Often needed";
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  let n = 0;
  const lists = [...groups].map(([name, entries], k) => {
    const group = make("div");
    // Not a heading, because a list of results can't have one.
    const title = make("div", name);
    title.className = "kind";
    title.id = `results-${k}`;
    group.role = "group";
    group.setAttribute("aria-labelledby", title.id);
    group.append(title, ...entries.map((entry) => option(entry, n++, words)));
    return group;
  });
  // A list for a screen reader can't be empty.
  const list = make("div");
  list.role = "listbox";
  list.ariaLabel = "Results";
  list.append(...lists);
  results.replaceChildren(lists.length ? list : nothing(asked.trim()));
  results.scrollTop = 0;
  choose(0, false);
  heard.textContent = words.length ? `${found.length} results` : "";
}

export function openSearch() {
  if (document.querySelector("dialog[open]")) return;
  box.showModal();
  input.value = "";
  void show();
}

export function startSearch() {
  for (const button of all(".top .seek")) {
    button.addEventListener("click", openSearch);
    button.addEventListener("pointerenter", () => void finder.entries().catch(() => {}));
  }
  input.addEventListener("input", () => void show());
  input.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) choose(chosen + step);
    else if (e.key === "Enter") options()[chosen]?.click();
    // By itself, it would only empty the box the first time.
    else if (e.key === "Escape") box.close();
    else return;
    e.preventDefault();
  });
  box.addEventListener("click", (e) => {
    if (e.target === box) box.close();
  });
  addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "");
    const asks = e.key === "k" ? e.ctrlKey || e.metaKey : e.key === "/" && !typing;
    if (!asks) return;
    e.preventDefault();
    openSearch();
  });
}
