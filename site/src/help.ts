// The help pages. All answers can be read without this.

import { all, copy, one } from "./dom";
import { Finder, wordsIn } from "./find";
import { plain } from "./plain";
import type { Still } from "./valley";

const root = document.documentElement;
const { look, at } = root.dataset;
plain((look ?? "questions") as Still, Number(at ?? 1));

const MOST = 5;

/** The search on the first page. */
function startSearch(box: HTMLElement) {
  const input = one<HTMLInputElement>("input", box);
  const hits = one(".hits", box);
  const finder = new Finder("/help/search.json");

  async function show() {
    const asked = input.value;
    const words = wordsIn(asked);
    let list: HTMLElement[] = [];
    if (words.length) {
      try {
        list = (await finder.find(words)).slice(0, MOST).map(({ page, part, address }) => {
          const link = document.createElement("a");
          link.href = address;
          link.textContent = part || page;
          return link;
        });
        if (!list.length) list = [say("Nothing found. Try another word, or ask on GitHub.")];
      } catch {
        list = [say("The search couldn't load. Check your internet and try again.")];
      }
    }
    // Someone kept typing in the meantime.
    if (asked !== input.value) return;
    hits.replaceChildren(...list);
    hits.hidden = !list.length;
  }
  const say = (text: string) => Object.assign(document.createElement("p"), { textContent: text });

  input.addEventListener("input", () => void show());
  input.addEventListener("focus", () => void show());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") hits.querySelector("a")?.click();
    if (e.key === "Escape") {
      input.value = "";
      void show();
    }
  });
  addEventListener("pointerdown", (e) => {
    if (!box.contains(e.target as Node)) hits.hidden = true;
  });
}

/** The picture next to the steps follows the step in the middle of the screen. */
function followSteps(stack: HTMLElement) {
  const steps = all(".guide li");
  const pictures = all("figure", stack);
  let now = -1;
  const follow = () => {
    const middle = innerHeight / 2;
    const away = steps.map((step) => {
      const { top, height } = step.getBoundingClientRect();
      return Math.abs(top + Math.min(height, 200) / 2 - middle);
    });
    const nearest = away.indexOf(Math.min(...away));
    if (nearest === now) return;
    now = nearest;
    steps.forEach((step, n) => step.classList.toggle("now", n === now));
    pictures.forEach((picture, n) => {
      picture.classList.toggle("now", n === now);
      picture.classList.toggle("before", n < now);
    });
  };
  addEventListener("scroll", follow, { passive: true });
  addEventListener("resize", follow);
  follow();
  root.toggleAttribute("data-guide", true);
}

/** "What happened" shows only the steps for it. */
function startTabs(tabs: HTMLElement[]) {
  const choose = (chosen: HTMLElement) => {
    for (const tab of tabs) {
      const on = tab === chosen;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      one(`#${tab.getAttribute("aria-controls")}`).classList.toggle("now", on);
    }
  };
  tabs.forEach((tab, n) => {
    tab.addEventListener("click", () => choose(tab));
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(n + step + tabs.length) % tabs.length]!;
      choose(next);
      next.focus();
    });
  });
  choose(tabs[0]!);
}

/** Some steps are different on Android and on an iPhone. */
function startPhones(buttons: HTMLElement[]) {
  const steps = one("[data-show]");
  const choose = (phone: string) => {
    steps.dataset.show = phone;
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.phone === phone));
    }
  };
  for (const button of buttons) {
    button.addEventListener("click", () => choose(button.dataset.phone!));
  }
  if (/iPhone|iPad/.test(navigator.userAgent)) choose("iphone");
}

/** A link to an answer opens it. */
function openLinked() {
  const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target?.role === "tab") target.click();
  if (!(target instanceof HTMLDetailsElement)) return;
  target.open = true;
  requestAnimationFrame(() => target.scrollIntoView({ block: "center" }));
}

const find = document.querySelector<HTMLElement>(".find");
if (find) startSearch(find);
const stack = document.querySelector<HTMLElement>(".stack");
if (stack) followSteps(stack);
const tabs = all("[role=tab]");
if (tabs.length) startTabs(tabs);
const phones = all("[data-phone]");
if (phones.length) startPhones(phones);
for (const button of all("[data-copy]")) {
  const code = one("code", button.parentElement!);
  button.addEventListener("click", () => void copy(button, code.textContent!));
}
addEventListener("hashchange", openLinked);
openLinked();
