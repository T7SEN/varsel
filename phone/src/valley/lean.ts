// How far the valley leans to the sides and up, from -1 to 1. It never jumps there.

import { ease } from "./ease";

/** Where the valley is shown. */
export type Where = "phone" | "pc";

/** How fast it follows. */
const PHONE = 7;
const PC = 3.5;

export class Lean {
  x = 0;
  y = 0;
  #where: Where;
  #goal = { x: 0, y: 0 };
  #speed = { x: 0, y: 0 };

  constructor(where: Where) {
    this.#where = where;
  }

  to(x: number, y: number) {
    this.#goal = { x, y };
  }

  pass(seconds: number) {
    for (const side of ["x", "y"] as const) {
      if (this.#where === "phone") {
        this[side] += (this.#goal[side] - this[side]) * (1 - Math.exp(-seconds * PHONE));
        continue;
      }
      // A hand turns a phone slowly, but a mouse can jump. So it starts as gently as it stops.
      const [now, speed] = ease(this[side], this.#speed[side], this.#goal[side], PC, seconds);
      this[side] = now;
      this.#speed[side] = speed;
    }
  }
}
