// What CSS can't do alone: things that leave, and things that make room. Both apps use it.
// Nothing here makes anyone wait. The new screen is there at once and works from the start.

const LEAVES_IN = 170;
const SHEET_LEAVES_IN = 240;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** Whether the player turned the animations off in Varsel. The styles look for it too. */
export const setCalm = (calm: boolean) =>
  document.documentElement.toggleAttribute("data-calm", calm);

/** Whether the device shows less motion in every app. */
export const lessMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether nothing may move, for either of the two reasons. */
export const wantsCalm = () => document.documentElement.hasAttribute("data-calm") || lessMotion();

const isCalm = () => typeof Element.prototype.animate !== "function" || wantsCalm();

/** A copy that only looks like it, at the same place on the screen. */
function copyOf(element: HTMLElement) {
  const { left, top, width, height } = element.getBoundingClientRect();
  const { scrollTop } = element;
  const copy = element.cloneNode(true) as HTMLElement;
  for (const sheet of copy.querySelectorAll("dialog")) sheet.remove();
  ghostly(copy);
  Object.assign(copy.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
  return {
    copy,
    /** Something blurred or moving around it makes `fixed` start somewhere else. */
    settle() {
      copy.scrollTop = scrollTop;
      const now = copy.getBoundingClientRect();
      copy.style.left = `${2 * left - now.left}px`;
      copy.style.top = `${2 * top - now.top}px`;
    },
  };
}

function ghostly(copy: HTMLElement) {
  copy.dataset.ghost = "";
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("inert", "");
}

function play(copy: HTMLElement, to: Keyframe, duration: number) {
  copy.animate([{}, to], { duration, easing: EASE, fill: "forwards" });
  setTimeout(() => copy.remove(), duration);
}

/** As a `ref`: when React takes the element away, a copy of it fades out. Things that leave
    together need one around them, or the second is measured after the first is gone. */
export function leaves(element: HTMLElement | null) {
  if (!element) return;
  return () => {
    const parent = element.parentElement;
    if (!parent || isCalm()) return;
    const { copy, settle } = copyOf(element);
    queueMicrotask(() => {
      // It's back already, or the screen around it is gone too and has its own copy.
      if (element.isConnected || !parent.isConnected) return;
      const next = parent.querySelector<HTMLElement>(":scope > [data-from]");
      const side = {
        right: "calc(-1 * var(--slide, 24px)) 0",
        left: "var(--slide, 24px) 0",
      }[next?.dataset.from ?? ""];
      // First in line, because the last one often has a style of its own.
      parent.prepend(copy);
      settle();
      play(copy, { opacity: 0, translate: side ?? "0 -10px" }, LEAVES_IN);
    });
  };
}

/** The title of the screen that is there now. The one before can still be on its way out. */
export const currentTitle = () =>
  [...document.querySelectorAll("h1")].find((title) => !title.closest("[data-ghost]"));

/** For just before a sheet closes. The browser hides a closed one at once. */
export function sheetLeaves(sheet: HTMLElement) {
  if (isCalm()) return;
  const { left, top, width, height } = sheet.getBoundingClientRect();
  const lists = (of: HTMLElement) => [of, ...of.querySelectorAll<HTMLElement>(".roll")];
  const scrolled = lists(sheet).map(({ scrollTop }) => scrollTop);
  const [shade, copy] = [document.createElement("div"), document.createElement("div")];
  ghostly(shade);
  const above = sheet.style.getPropertyValue("--above");
  shade.className = `shade ${sheet.classList.contains("sheet-below") ? "shade-below" : ""}`;
  shade.style.setProperty("--above", above);
  // An open dialog would lock the screen behind it.
  ghostly(copy);
  copy.className = sheet.className;
  copy.append(...[...sheet.childNodes].map((child) => child.cloneNode(true)));
  Object.assign(copy.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    margin: "0",
  });
  document.body.append(shade, copy);
  for (const [place, list] of lists(copy).entries()) list.scrollTop = scrolled[place] ?? 0;
  play(shade, { opacity: 0 }, SHEET_LEAVES_IN);
  play(copy, { translate: "0 100%" }, SHEET_LEAVES_IN);
}

interface Around {
  /** Something next to the list changed, which can move all of it. */
  changed?: boolean;
  /** How far the page scrolled up by itself, because it got shorter. */
  scrolled?: number;
}

/** Moves the rest of a list to its new place after something joined or left it. */
export function glide(
  list: HTMLElement,
  seen: Map<Element, [x: number, y: number]>,
  around: Around = {},
) {
  // What sticks to the edge of the screen stays there.
  const items = [...list.children].filter(
    (item): item is HTMLElement =>
      item instanceof HTMLElement &&
      !("ghost" in item.dataset) &&
      getComputedStyle(item).position !== "sticky",
  );
  const { changed: moved = false, scrolled = 0 } = around;
  const changed = moved || items.length !== seen.size || items.some((item) => !seen.has(item));
  const moves = changed && !isCalm();
  for (const item of items) {
    const before = seen.get(item);
    const [x, y] = before
      ? [before[0] - item.offsetLeft, before[1] - item.offsetTop - scrolled]
      : [0, 0];
    if (moves && (x || y)) {
      item.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
        duration: 280,
        easing: EASE,
      });
    }
  }
  seen.clear();
  for (const item of items) seen.set(item, [item.offsetLeft, item.offsetTop]);
}
