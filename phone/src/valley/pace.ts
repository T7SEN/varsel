// Which of the screen's frames get a new picture of the valley. All times are in milliseconds.

import type { Where } from "./lean";

/** On a phone, a screen with 120 frames a second gets one for every other frame. */
const SOONEST = { phone: 10, pc: 0 };
const SOONEST_AT_REST = 28;
/** How long after the last change it rests. The changes themselves take about a second. */
const AWAKE = 4000;
/** A lean smaller than this can't be seen. All the way is 1. */
const STILL = 0.02;

/**
 * Some phones go from 60 frames to 120 while a finger is on them. The valley can't always keep up
 * with that, and a steady pace looks smoother than a fast one with gaps. While nothing happens
 * there's only the slow drift of the haze, and half as many are enough. That keeps the phone cool
 * in a long queue. A PC keeps up with any screen.
 */
export class Pace {
  rests = false;
  /** Whether it draws nothing at all while it rests. */
  stopsAtRest = false;
  #soonest: number;
  #last = -Infinity;
  #stirred: number | undefined;
  #x = 0;
  #y = 0;

  constructor(where: Where = "phone") {
    this.#soonest = SOONEST[where];
  }

  get stopped() {
    return this.rests && this.stopsAtRest;
  }

  /** Whether it's time for a new one. */
  isDue(now: number): boolean {
    this.#stirred ??= now;
    this.rests = now - this.#stirred > AWAKE;
    if (this.stopped) return false;
    if (now - this.#last < (this.rests ? SOONEST_AT_REST : this.#soonest)) return false;
    this.#last = now;
    return true;
  }

  /** Something changes, so it needs every frame. */
  stir(now: number) {
    this.#stirred = now;
    this.rests = false;
  }

  lean(x: number, y: number, now: number) {
    if (Math.abs(x - this.#x) + Math.abs(y - this.#y) < STILL) return;
    this.#x = x;
    this.#y = y;
    this.stir(now);
  }
}
