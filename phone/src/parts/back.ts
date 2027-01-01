// The phone's own back button, or a swipe from the edge, closes what's open and stays in the app.

import { useEffect, useRef } from "react";

/** Closes each thing that's open, the newest last. */
const closers: (() => void)[] = [];
/** On its way to an entry of the browser's history that fits what's open. */
let moving = false;
let waiting = false;

/** How many things were open when the browser's current entry was made. */
const entry = (): number => history.state?.open ?? 0;

/** Every open thing gets its own entry, and the entries of closed ones go away. */
function settle() {
  waiting = false;
  if (moving) return;
  for (let open = entry() + 1; open <= closers.length; open += 1) history.pushState({ open }, "");
  if (entry() === closers.length) return;
  moving = true;
  history.go(closers.length - entry());
}

/** Later, because one thing often takes the place of another. */
function settleSoon() {
  if (!waiting) queueMicrotask(settle);
  waiting = true;
}

addEventListener("popstate", () => {
  if (!moving) for (const close of closers.slice(entry()).reverse()) close();
  moving = false;
  settleSoon();
});

/** While `onBack` is there, going back calls it. */
export function useBack(onBack: (() => void) | undefined) {
  const latest = useRef(onBack);
  latest.current = onBack;
  const open = onBack !== undefined;
  useEffect(() => {
    if (!open) return;
    const close = () => latest.current?.();
    closers.push(close);
    settleSoon();
    return () => {
      closers.splice(closers.indexOf(close), 1);
      settleSoon();
    };
  }, [open]);
}
