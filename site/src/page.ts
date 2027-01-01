// Into the phone's screen, and then a slow flight behind a page that scrolls like any other.

import Lenis from "lenis";
import { LOOK, type Light, along, momentAt } from "./flight";
import { clamp, lerp, soft, step } from "./math";
import { addScrollbar } from "./scrollbar";
import { type Still, Valley, calm } from "./valley";
import { Lean } from "../../phone/src/valley/lean";

const one = (what: string) => document.querySelector(what) as HTMLElement;
const root = document.documentElement;
const dive = one("#dive");
const stage = one(".stage");
const hero = one(".hero");
const hull = one(".hull");
const screen = one(".hull img");
const scene = one(".scene");
const room = one(".room");
const mark = one(".mark");
const sections = [...document.querySelectorAll<HTMLElement>("section[id]")];
const tabs = sections.map((it) => one(`.nav [href="#${it.id}"]`));
const wide = matchMedia("(min-width: 901px)");

/** The slim menu's height, with a pixel to spare. */
const BAR = 57;
/** How soon the valley catches up with the page. */
const FOLLOWS = 10;

const topOf = (e: HTMLElement) => e.getBoundingClientRect().top + scrollY;

// Smooth scrolling for the wheel, the keys and the menu. A finger scrolls as it always does.
const lenis = new Lenis({
  autoRaf: true,
  lerp: 0.12,
  smoothKeyboard: true,
  stopInertiaOnNavigate: true,
});

/* The menu. */

let tops: number[] = [];
let marked = -2;

/** A section stands in the middle of the space below the menu, or at its top when it's too tall. */
function center() {
  const bar = wide.matches ? BAR : 0;
  const pad = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
  for (const it of sections) {
    const css = getComputedStyle(it);
    const above = Number.parseFloat(css.paddingTop);
    const tall = it.offsetHeight - above - Number.parseFloat(css.paddingBottom);
    const free = Math.max(24, (innerHeight - bar - tall) / 2);
    it.style.scrollMarginTop = `${(bar + free - above - pad).toFixed(1)}px`;
  }
  tops = sections.map(topOf);
  marked = -2;
  markTab();
}

/** Marks the section in the middle of the window. At the top of the page there's none. */
function markTab() {
  root.toggleAttribute("data-down", scrollY > 24);
  const at = tops.findLastIndex((y) => y < scrollY + innerHeight / 2);
  if (at === marked) return;
  const appears = marked < 0;
  marked = at;
  tabs.forEach((tab, n) => {
    if (n === at) tab.setAttribute("aria-current", "location");
    else tab.removeAttribute("aria-current");
  });
  const tab = tabs[at];
  mark.classList.toggle("on", !!tab);
  if (!tab) return;
  // It doesn't slide in from where it was last time.
  if (appears) mark.style.transition = "opacity 0.2s";
  mark.style.transform = `translateX(${tab.offsetLeft}px) scaleX(${tab.offsetWidth / 100})`;
  if (!appears) return;
  void mark.offsetWidth;
  mark.style.transition = "";
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
    return;
  const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  const to = link && document.getElementById(link.hash.slice(1));
  if (!to) return;
  e.preventDefault();
  const home = to.id === "top";
  const address = home ? location.pathname : link.hash;
  if (location.hash !== (home ? "" : link.hash)) history.pushState(null, "", address);
  lenis.scrollTo(home ? 0 : to, { duration: 1.1, easing: soft });
  // The Tab key goes on from there, too.
  if (!home) to.tabIndex = -1;
  (home ? one(".nav .br") : to).focus({ preventScroll: true });
});

/* The way into the phone, and the flight behind the page. */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const lean = new Lean("pc");
let box: Box = { x: 0, y: 0, w: 1, h: 1 };
/** The phone's screen inside it. */
let glass: Box = box;
let window_: { w: number; h: number } = { w: 1, h: 1 };
let lights: Light[] = [];
let start = 0;
let way = 1;
let end = 1;
let y = scrollY;
let running = false;
let last = 0;

const flown = () => along((y - start - way) / Math.max(1, end - start - way));
const shown = () => momentAt(lights, y, flown(), [lean.x, lean.y]);

function measure() {
  center();
  window_ = { w: scene.clientWidth, h: scene.clientHeight };
  const passed = hull.classList.contains("passed");
  hull.classList.remove("passed");
  const moved = hull.style.transform;
  hull.style.transform = "none";
  const from = stage.getBoundingClientRect();
  const boxOf = (e: HTMLElement): Box => {
    const r = e.getBoundingClientRect();
    return { x: r.left - from.left, y: r.top - from.top, w: r.width, h: r.height };
  };
  box = boxOf(hull);
  glass = boxOf(screen);
  hull.style.transform = moved;
  hull.classList.toggle("passed", passed);
  start = topOf(dive);
  way = dive.offsetHeight - stage.offsetHeight;
  const h = innerHeight;
  const light = (id: keyof typeof LOOK): Light => {
    const it = one(`#${id}`);
    const from = topOf(it) - h * 0.3;
    return { ...LOOK[id], from, to: Math.max(from + 1, from + it.offsetHeight - h * 0.5) };
  };
  end = topOf(one("#questions")) - h * 0.3;
  lights = [
    { ...LOOK.dive, from: 0, to: start + way * 0.84 },
    light("does"),
    light("works"),
    light("how"),
    light("download"),
    light("questions"),
  ];
}

/** Shows the valley `s` times its size, and only the part of it that's in the phone's screen. */
function frameValley(x: number, top: number, w: number, h: number, round: number) {
  const { w: W, h: H } = window_;
  const s = Math.min(1, Math.max(w / W, h / H));
  const cutX = Math.max(0, (W - w / s) / 2);
  const cutY = Math.max(0, (H - h / s) / 2);
  const dx = x + w / 2 - W / 2;
  const dy = top + h / 2 - H / 2;
  const whole = s > 0.999 && cutX <= 0.01 && cutY <= 0.01;
  scene.style.transform = whole
    ? "none"
    : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${s.toFixed(5)})`;
  const corner = s < 0.999 ? round / s : 0;
  scene.style.clipPath = whole
    ? "none"
    : `inset(${cutY.toFixed(2)}px ${cutX.toFixed(2)}px round ${corner.toFixed(2)}px)`;
}

function moveHome() {
  if (way < 1) return fadeHome();
  const H = stage.offsetHeight;
  const W = window_.w;
  const p = clamp((y - start) / way);
  const seen = 1 - step(0.04, 0.24, p);
  hero.style.opacity = String(seen);
  hero.style.visibility = seen < 0.005 ? "hidden" : "visible";
  // The phone comes to the middle while it grows as tall as the window. Then its sides open.
  const most = Math.log(Math.max(W / glass.w, window_.h / glass.h) * 1.12);
  const full = clamp(Math.log(H / glass.h) / most, 0.05, 1);
  const t = soft((p - 0.03) / 0.9);
  const k = Math.exp(most * t);
  const here = soft(t / full);
  const cx = lerp(glass.x + glass.w / 2, W / 2, here);
  const cy = lerp(glass.y + glass.h / 2, H / 2, here);
  const w = glass.w * k;
  const h = glass.h * k;
  frameValley(cx - w / 2, cy - h / 2, w, h, glass.w * 0.115 * k);
  const x = cx - (glass.x + glass.w / 2 - box.x) * k - box.x;
  const top = cy - (glass.y + glass.h / 2 - box.y) * k - box.y;
  // Once it's passed, the browser doesn't have to keep a giant phone around.
  const passed = t > 0.999;
  hull.classList.toggle("passed", passed);
  hull.style.transform = passed
    ? "none"
    : `translate3d(${x.toFixed(2)}px, ${top.toFixed(2)}px, 0) scale(${k.toFixed(5)})`;
  room.style.visibility = passed ? "hidden" : "visible";
  room.style.setProperty("--x", `${cx.toFixed(0)}px`);
  room.style.setProperty("--y", `${cy.toFixed(0)}px`);
  screen.style.opacity = String(1 - step(0.08, 0.26, t));
}

/** With less motion, the phone stays where it is and the valley fades in below it. */
function fadeHome() {
  hull.classList.remove("passed");
  for (const it of [hero, hull, screen, room]) it.style.cssText = "";
  scene.style.transform = "none";
  scene.style.clipPath = "none";
  scene.style.opacity = String(step(0.05, 0.6, y / innerHeight));
}

function frame(now: number) {
  const pass = Math.min(0.05, (now - last) / 1000);
  last = now;
  const gap = scrollY - y;
  y = calm.matches || Math.abs(gap) < 0.4 ? scrollY : y + gap * (1 - Math.exp(-pass * FOLLOWS));
  const before = lean.x + lean.y;
  lean.pass(pass);
  draw();
  running = y !== scrollY || Math.abs(before - lean.x - lean.y) > 1e-5;
  if (running) requestAnimationFrame(frame);
}

function draw() {
  if (!calm.matches) scene.style.opacity = "";
  moveHome();
  valley.show(shown());
  // The picture changes before the section's text comes up, because that's drawn for its light.
  const at = sections[tops.findLastIndex((top) => top < y + innerHeight * 0.95)];
  valley.still((at?.id ?? (calm.matches ? "does" : "dive")) as Still);
}

function wake() {
  if (running) return;
  running = true;
  last = performance.now() - 16;
  requestAnimationFrame(frame);
}

function settle() {
  measure();
  valley.resize();
  land();
  wake();
}

/* A link to a section opens there, in the middle of the window. */

const visit = performance.getEntriesByType("navigation")[0] as
  PerformanceNavigationTiming | undefined;
let first =
  visit?.type === "navigate" ? sections.find((it) => `#${it.id}` === location.hash) : undefined;
const landed = () => (first = undefined);
for (const e of ["wheel", "touchstart", "keydown", "pointerdown", "popstate"]) {
  addEventListener(e, landed, { once: true, passive: true });
}
// Until then, sizes can still change, and it goes there again.
addEventListener("load", () => setTimeout(landed, 2000));

function land() {
  if (!first) return;
  // It has to know how tall the page is now. This also ends a scroll that's under way.
  lenis.resize();
  lenis.scrollTo(first, { immediate: true, force: true });
}

measure();
const valley = new Valley(scene, shown);
draw();
scene.classList.add("on");
addScrollbar((to, smoothly) => lenis.scrollTo(to, { immediate: !smoothly, force: true }));

addEventListener(
  "scroll",
  () => {
    markTab();
    wake();
  },
  { passive: true },
);
addEventListener(
  "pointermove",
  (e) => {
    if (calm.matches || e.pointerType === "touch") return;
    lean.to((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2);
    wake();
  },
  { passive: true },
);
root.addEventListener("pointerleave", () => {
  lean.to(0, 0);
  wake();
});
addEventListener("resize", settle);
calm.addEventListener("change", settle);
const grown = new ResizeObserver(settle);
for (const it of sections) grown.observe(it);
void document.fonts.ready.then(settle);
addEventListener("load", settle);
land();
