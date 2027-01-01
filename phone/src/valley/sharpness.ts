// A slower phone draws fewer pixels instead of fewer frames.

/** How many milliseconds a frame may take, with some left over for the rest of the phone. */
const GOAL = 11;
/** Above this, a phone that already runs gets fewer pixels. */
const SLOW = 14;
/** Above this, even with the fewest pixels, it's better to have the pictures. */
const TOO_SLOW = 25;
const LEAST = 0.5;
/** A frame that took longer than this came late, in seconds. */
const LATE = 0.02;

/** Draws some frames and gives back how many milliseconds one took. */
type Cost = (frames: number) => number;

export class Sharpness {
  /** How many of the screen's pixels are drawn, in each direction. */
  scale = 1;
  #late = 0;
  #patience = 40;

  /** Picks it once, before anyone's watching. False means the phone is too slow for any of it. */
  fit(cost: Cost): boolean {
    const full = cost(6);
    if (full <= GOAL) return true;
    this.scale = 0.6;
    const less = cost(5);
    // Part of the work stays the same however few pixels there are.
    const pixels = Math.max((full - less) / (1 - this.scale ** 2), 0.01);
    const rest = full - pixels;
    this.scale = Math.min(1, Math.max(LEAST, Math.sqrt(Math.max(0, GOAL - rest) / pixels)));
    return this.scale > LEAST || cost(3) <= TOO_SLOW;
  }

  /** Call it for every frame. False means the phone got too slow for any of it. */
  passed(seconds: number, cost: Cost): boolean {
    this.#late = seconds > LATE ? this.#late + 1 : Math.max(0, this.#late - 0.5);
    if (this.#late <= this.#patience) return true;
    this.#late = 0;
    const now = cost(3);
    if (now <= SLOW) {
      // It's the phone that wants fewer frames, for example to save power.
      this.#patience *= 4;
      return true;
    }
    if (this.scale === LEAST) return now <= TOO_SLOW;
    this.scale = Math.max(LEAST, this.scale * 0.86);
    return true;
  }
}
