// What a page without a flight has: smooth scrolling, the scrollbar, a slim menu and the valley.

import Lenis from "lenis";
import { behind } from "./behind";
import { addScrollbar } from "./scrollbar";
import type { Still } from "./valley";

/** Gives back what moves the page right away. */
export function plain(look: Still, t: number): (to: number) => void {
  const lenis = new Lenis({
    autoRaf: true,
    lerp: 0.12,
    smoothKeyboard: true,
    // A menu that's too long scrolls on its own.
    allowNestedScroll: true,
  });
  addScrollbar((to, smoothly) => lenis.scrollTo(to, { immediate: !smoothly, force: true }));

  /** The menu gets slim once the page has moved. */
  const slim = () => document.documentElement.toggleAttribute("data-down", scrollY > 24);
  addEventListener("scroll", slim, { passive: true });
  slim();

  behind(look, t);
  return (to) => {
    lenis.resize();
    lenis.scrollTo(to, { immediate: true, force: true });
  };
}
