// Which of the screen's frames get a new picture of the valley. All times are in milliseconds.

import type { Where } from "./lean";

/** On a phone, a screen with 120 frames a second gets one for every other frame. */
const SOONEST = { phone: 10, pc: 0 };
const SOONEST_AT_REST = 28;
/** How long after the last change it rests. The changes themselves take about a second. */
const AWAKE = 4000;
/** How long after the last change the haze slows down, and how long that takes. */
const SLEEPS = 30_000;
const SLOWS = 4000;
const WAKES = 1500;
/** The longest one frame counts for, so nothing jumps after a break. */
const LONGEST = 100;
/** A lean smaller than this can't be seen. All the way is 1. */
const STILL = 0.02;
/** A hand is never quite still. Only a lean bigger than this means the player is looking. */
const CLEAR = 0.3;
/** How fast another way of holding the phone becomes the usual one. */
const SETTLE = 0.01;

/**
 * Some phones go from 60 frames to 120 while a finger is on them. The valley can't always keep up
 * with that, and a steady pace looks smoother than a fast one with gaps. While nothing happens
 * there's only the slow drift of the haze, and half as many are enough. That keeps the phone cool
 * in a long queue. A PC keeps up with any screen.
 *
 * Anything that moves makes a phone draw its whole screen again and again. That warms it up, and a
 * warm Android phone holds alerts back. So after a while on a phone it comes to rest.
 */
export class Pace {
  rests = false;
  /** Whether it draws nothing at all while it rests. */
  stopsAtRest = false;
  /** Whether it comes to rest when nothing changes for a while. */
  sleeps = false;
  #soonest: number;
  #last = -Infinity;
  #stirred: number | undefined;
  /** The last change that counts for its sleep. */
  #woken = 0;
  #seen = 0;
  #awake = 1;
  #x = 0;
  #y = 0;
  #usual = { x: 0, y: 0 };

  constructor(where: Where = "phone") {
    this.#soonest = SOONEST[where];
  }

  get stopped() {
    return this.rests && (this.stopsAtRest || this.#awake === 0);
  }

  /** How fast the haze drifts, from 0 to 1. Changes and leans always go at their own speed. */
  get flow() {
    return this.#awake * this.#awake * (3 - 2 * this.#awake);
  }

  #isSleepy(now: number) {
    return this.sleeps && now - this.#woken > SLEEPS;
  }

  /** Whether it's time for a new one. */
  isDue(now: number): boolean {
    if (this.#stirred === undefined) this.stir(now);
    const isSleepy = this.#isSleepy(now);
    this.rests = isSleepy || now - (this.#stirred ?? now) > AWAKE;
    const passed = Math.min(now - this.#seen, LONGEST);
    this.#seen = now;
    this.#awake = isSleepy
      ? Math.max(0, this.#awake - passed / SLOWS)
      : Math.min(1, this.#awake + passed / WAKES);
    if (this.stopped) return false;
    if (now - this.#last < (this.rests ? SOONEST_AT_REST : this.#soonest)) return false;
    this.#last = now;
    return true;
  }

  /** Something changes, so it needs every frame. */
  stir(now: number) {
    this.#stirred = now;
    this.#woken = now;
    this.rests = false;
  }

  /** Whether the valley follows this lean. */
  lean(x: number, y: number, now: number): boolean {
    const usual = this.#usual;
    if (Math.abs(x - usual.x) + Math.abs(y - usual.y) > CLEAR) {
      this.#usual = { x, y };
      this.stir(now);
    } else {
      usual.x += (x - usual.x) * SETTLE;
      usual.y += (y - usual.y) * SETTLE;
      if (this.#isSleepy(now)) return false;
    }
    if (Math.abs(x - this.#x) + Math.abs(y - this.#y) < STILL) return true;
    this.#x = x;
    this.#y = y;
    this.#stirred = now;
    this.rests = false;
    return true;
  }
}
