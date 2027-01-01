// "On this page": marks the part that's on screen.

import { all } from "../dom";

let links: HTMLAnchorElement[] = [];
let parts: HTMLElement[] = [];

function mark() {
  if (!parts.length) return;
  const line = innerHeight * 0.3;
  let now = 0;
  parts.forEach((part, n) => {
    if (part.getBoundingClientRect().top < line) now = n;
  });
  // The last parts can be too short to get that far up.
  const end = scrollY + innerHeight > document.documentElement.scrollHeight - 4;
  if (scrollY > 40 && end) now = parts.length - 1;
  links.forEach((link, n) => {
    const box = link.closest<HTMLElement>(".toc")!;
    if (n === now && !link.hasAttribute("data-on") && box.scrollHeight > box.clientHeight) {
      box.scrollTop = link.offsetTop - box.clientHeight / 2;
    }
    link.toggleAttribute("data-on", n === now);
  });
}

/** The address of this page, with the part that's on screen. */
export function linkToHere(): string {
  const part = links.find((link) => link.hasAttribute("data-on"))?.hash ?? "";
  return location.origin + location.pathname + (scrollY > 200 ? part : "");
}

/** Call it again for each new page. */
export function readContents() {
  links = all<HTMLAnchorElement>(".toc li a");
  parts = links.map((link) => document.getElementById(link.hash.slice(1))!);
  mark();
  for (const link of all(".contents a")) {
    link.addEventListener("click", () => link.closest("details")!.removeAttribute("open"));
  }
}

export function startContents() {
  addEventListener("scroll", mark, { passive: true });
  addEventListener("resize", mark);
}
