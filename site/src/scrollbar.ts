// The page's own scrollbar. The keyboard, the wheel and a touch screen work without it.

import { clamp } from "./math";

const SMALLEST = 44;
const EDGE = 6;
/** How long it stays bright after the last move, in milliseconds. */
const BRIGHT = 900;

/** `go` moves the page, either right away or smoothly. Gives back how to draw it again. */
export function addScrollbar(go: (y: number, smoothly: boolean) => void): () => void {
  const root = document.documentElement;
  const bar = document.createElement("div");
  const thumb = document.createElement("div");
  // It's only for the mouse. A screen reader has its own ways to move through a page.
  bar.setAttribute("aria-hidden", "true");
  bar.className = "scroll";
  thumb.className = "thumb";
  bar.append(thumb);
  document.body.append(bar);

  const sizes = () => {
    const whole = root.scrollHeight;
    const seen = innerHeight;
    const room = seen - 2 * EDGE;
    const tall = Math.max(SMALLEST, (room * seen) / whole);
    return { most: whole - seen, tall, way: room - tall };
  };
  let held: number | undefined;
  let dim = 0;
  let was = -1;

  function draw() {
    const { most, tall, way } = sizes();
    bar.classList.toggle("on", most > 1);
    thumb.style.height = `${tall.toFixed(1)}px`;
    const down = EDGE + way * clamp(scrollY / Math.max(1, most));
    thumb.style.transform = `translateY(${down.toFixed(2)}px)`;
    if (was >= 0 && scrollY !== was) {
      bar.classList.add("moving");
      clearTimeout(dim);
      dim = window.setTimeout(() => bar.classList.remove("moving"), BRIGHT);
    }
    was = scrollY;
  }

  const follow = (e: PointerEvent, smoothly: boolean) => {
    const { most, way } = sizes();
    go(clamp((e.clientY - (held ?? 0) - EDGE) / way) * most, smoothly);
  };
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // Otherwise the drag would select the page's text.
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const box = thumb.getBoundingClientRect();
    const onThumb = e.clientY >= box.top && e.clientY <= box.bottom;
    held = onThumb ? e.clientY - box.top : box.height / 2;
    bar.classList.add("held");
    root.classList.add("held");
    if (!onThumb) follow(e, true);
  });
  bar.addEventListener("pointermove", (e) => {
    if (held !== undefined) follow(e, false);
  });
  const release = () => {
    held = undefined;
    bar.classList.remove("held");
    root.classList.remove("held");
  };
  bar.addEventListener("pointerup", release);
  bar.addEventListener("pointercancel", release);
  bar.addEventListener("lostpointercapture", release);

  addEventListener("scroll", draw, { passive: true });
  addEventListener("resize", draw);
  new ResizeObserver(draw).observe(document.body);
  draw();
  return draw;
}
