// The menu at the side. On a small screen it slides in.

import { all, one } from "../dom";

const side = one(".side");
const pages = one("nav", side);
const button = one(".ham");
const shade = one(".shade");

export function closeMenu(goBack = false) {
  side.classList.remove("open");
  shade.hidden = true;
  button.setAttribute("aria-expanded", "false");
  if (goBack) button.focus();
}

function openMenu() {
  side.classList.add("open");
  shade.hidden = false;
  button.setAttribute("aria-expanded", "true");
  one("a", side).focus({ preventScroll: true });
}

function unfold(group: HTMLElement, open: boolean) {
  group.toggleAttribute("data-open", open);
  one("button", group).setAttribute("aria-expanded", String(open));
}

/** Scrolls the menu until the current page is in it. */
function reveal() {
  const now = pages.querySelector("[aria-current]");
  if (!now) return;
  const at = now.getBoundingClientRect();
  const seen = pages.getBoundingClientRect();
  if (at.top > seen.top + 8 && at.bottom < seen.bottom - 8) return;
  pages.scrollTop += at.top - seen.top - seen.height / 3;
}

/** Marks the page that's open now. */
export function markPage(path: string) {
  for (const link of all<HTMLAnchorElement>("a", pages)) {
    if (link.pathname !== path) link.removeAttribute("aria-current");
    else {
      link.setAttribute("aria-current", "page");
      const group = link.closest<HTMLElement>(".grp");
      if (group) unfold(group, true);
    }
  }
  reveal();
}

export function startMenu() {
  button.addEventListener("click", () =>
    side.classList.contains("open") ? closeMenu(true) : openMenu(),
  );
  shade.addEventListener("click", () => closeMenu(true));
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && side.classList.contains("open")) closeMenu(true);
  });
  for (const group of all(".grp", pages)) {
    one("button", group).addEventListener("click", () =>
      unfold(group, !group.hasAttribute("data-open")),
    );
  }
  reveal();
}
