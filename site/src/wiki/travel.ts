// Changes only the article when someone follows a link inside the wiki. The valley and the menu
// stay as they are. Anything that doesn't work out becomes a normal page load.

import { all, one } from "../dom";
import { closeMenu, markPage } from "./menu";

const clean = (path: string) => path.replace(/\/$/, "");
const isWiki = (path: string) => /^\/wiki(\/[\w-]+)?$/.test(clean(path));

const loaded = new Map<string, Promise<Document>>();
let shown = clean(location.pathname);
/** The page that was asked for last. An older one that comes later isn't shown anymore. */
let wanted = shown;

function load(path: string): Promise<Document> {
  const known = loaded.get(path);
  if (known) return known;
  const coming = fetch(path).then(async (answer) => {
    if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
    return new DOMParser().parseFromString(await answer.text(), "text/html");
  });
  loaded.set(path, coming);
  coming.catch(() => loaded.delete(path));
  return coming;
}

/** A page from a newer version of the site needs that version's scripts and styles. */
const filesOf = (page: Document) =>
  all('script[type="module"][src]', page)
    .map((script) => script.getAttribute("src"))
    .join();

const linkOf = (e: Event) => (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
const leadsInside = (link: HTMLAnchorElement | null | undefined): link is HTMLAnchorElement =>
  !!link && link.origin === location.origin && isWiki(link.pathname) && !link.target;

/** `moveTo` moves the page right away. `ready` runs for each new page. */
export function startTravel(moveTo: (y: number) => void, ready: () => void) {
  const aim = (hash: string, y: number) => {
    const part = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!part) return moveTo(y);
    const room = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    moveTo(part.getBoundingClientRect().top + scrollY - room);
  };

  async function go(to: URL, y: number, isNew: boolean) {
    const path = clean(to.pathname);
    wanted = path;
    let page: Document;
    try {
      page = await load(path);
      if (filesOf(page) !== filesOf(document)) throw new Error("another version");
    } catch {
      if (wanted === path) location.href = to.href;
      return;
    }
    if (wanted !== path) return;
    if (isNew) {
      remember();
      history.pushState({ y: 0 }, "", to.href);
    }
    shown = path;
    document.title = page.title;
    document.body.className = page.body.className;

    const main = one("main");
    const next = document.importNode(one("main", page), true);
    main.replaceChildren(...next.childNodes);
    main.classList.remove("in");
    // Without reading something in between, the browser wouldn't play it again.
    void main.offsetWidth;
    main.classList.add("in");
    document.querySelector(".toc")?.remove();
    const contents = page.querySelector(".toc");
    if (contents) main.after(document.importNode(contents, true));

    closeMenu();
    markPage(path);
    ready();
    aim(to.hash, y);
    const title = one("h1", main);
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }

  addEventListener("click", (e) => {
    const link = linkOf(e);
    if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (!leadsInside(link)) return;
    if (clean(link.pathname) !== shown) {
      e.preventDefault();
      void go(new URL(link.href), 0, true);
    } else if (!link.hash) {
      e.preventDefault();
      closeMenu();
      moveTo(0);
    }
  });
  // The next page is there sooner when it's asked for before the click.
  for (const type of ["pointerover", "focusin", "touchstart"]) {
    addEventListener(
      type,
      (e) => {
        const link = linkOf(e);
        if (leadsInside(link) && clean(link.pathname) !== shown) {
          load(clean(link.pathname)).catch(() => {});
        }
      },
      { passive: true },
    );
  }

  history.scrollRestoration = "manual";
  const remember = () => history.replaceState({ y: scrollY }, "");
  let soon = 0;
  addEventListener(
    "scroll",
    () => {
      clearTimeout(soon);
      soon = window.setTimeout(remember, 120);
    },
    { passive: true },
  );
  addEventListener("popstate", ({ state }: PopStateEvent) => {
    clearTimeout(soon);
    const y: number | undefined = state?.y;
    if (clean(location.pathname) !== shown) void go(new URL(location.href), y ?? 0, false);
    else aim(y === undefined ? location.hash : "", y ?? 0);
  });
  const y: number | undefined = history.state?.y;
  if (y) aim("", y);
}
