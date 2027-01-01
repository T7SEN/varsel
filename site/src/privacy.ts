// The page about privacy. Everything on it can be read without this.

import Lenis from "lenis";
import { behind } from "./behind";
import { addScrollbar } from "./scrollbar";

const lenis = new Lenis({ autoRaf: true, lerp: 0.12, smoothKeyboard: true });
addScrollbar((to, smoothly) => lenis.scrollTo(to, { immediate: !smoothly, force: true }));

/** The menu gets slim once the page has moved. */
const slim = () => document.documentElement.toggleAttribute("data-down", scrollY > 24);
addEventListener("scroll", slim, { passive: true });
slim();

behind("questions", 1);
