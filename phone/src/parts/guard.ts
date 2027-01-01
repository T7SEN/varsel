import { type MouseEvent, useLayoutEffect, useRef } from "react";

const WAIT = 500;

/** Lets a tap through, unless it was meant for what was there before. */
export type Guard = (act: () => void) => () => void;

/**
 * Ignores taps for a moment after `what` is on screen changed. An invite can take the place of a
 * button just as the player taps it. While something else covers it, `what` has to be empty.
 */
export function useGuard(what: string): Guard {
  const before = useRef("");
  const since = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    if (before.current === what) return;
    before.current = what;
    since.current = performance.now();
  }, [what]);
  return (act) => () => {
    if (performance.now() - since.current >= WAIT) act();
  };
}

/**
 * Goes on what comes up under the player's finger. It ignores touches for a moment, because the end
 * of a double tap, or a tap for the screen before, isn't meant for it. Keyboards and screen readers
 * don't have that problem, and their clicks have no `detail`.
 */
export function useStill(what = "") {
  const since = useRef(0);
  useLayoutEffect(() => {
    since.current = performance.now();
  }, [what]);
  return (tapped: MouseEvent) => {
    if (tapped.detail === 0 || performance.now() - since.current >= WAIT) return;
    tapped.preventDefault();
    tapped.stopPropagation();
  };
}

/** For what opens a sheet. Safari doesn't focus it by itself, and the sheet gives the focus back. */
export const opens = (open: () => void) => (tapped: MouseEvent<HTMLElement>) => {
  tapped.currentTarget.focus();
  open();
};
