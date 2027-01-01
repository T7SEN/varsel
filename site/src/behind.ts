// The valley behind a page without a flight. It only leans with the mouse.

import { LOOK, momentAt } from "./flight";
import { type Still, Valley, calm } from "./valley";
import { Lean } from "../../phone/src/valley/lean";

/** Puts the valley behind the page in this light, `t` of the way down the river. */
export function behind(look: Still, t = 0) {
  const scene = document.querySelector(".scene") as HTMLElement;
  const lean = new Lean("pc");
  const lights = [{ ...LOOK[look], from: 0, to: 1 }];
  const moment = () => momentAt(lights, 0, t, [lean.x, lean.y]);
  const valley = new Valley(scene, moment, look);
  scene.classList.add("on");

  let running = false;
  let last = 0;

  function frame(now: number) {
    const before = lean.x + lean.y;
    lean.pass(Math.min(0.05, (now - last) / 1000));
    last = now;
    valley.show(moment());
    running = Math.abs(before - lean.x - lean.y) > 1e-5;
    if (running) requestAnimationFrame(frame);
  }

  function lookTo(x: number, y: number) {
    lean.to(x, y);
    if (running) return;
    running = true;
    last = performance.now() - 16;
    requestAnimationFrame(frame);
  }

  addEventListener(
    "pointermove",
    (e) => {
      if (calm.matches || e.pointerType === "touch") return;
      lookTo((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2);
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", () => lookTo(0, 0));
  addEventListener("resize", () => valley.resize());
}
