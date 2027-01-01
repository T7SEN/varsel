import { useLayoutEffect, useRef } from "react";
import { glide } from "../motion";

/** The `ref` for a list whose items make room for each other. They also glide when one of
    `around` changes, for things above the list that push it down. */
export function useGlide<List extends HTMLElement = HTMLUListElement>(...around: unknown[]) {
  const list = useRef<List>(null);
  const seen = useRef(new Map());
  const last = useRef(around);
  // Right before the page changes. A shorter page can scroll up by itself.
  const before = scrollY;
  useLayoutEffect(() => {
    const changed = around.some((one, place) => one !== last.current[place]);
    last.current = around;
    if (!list.current) return;
    // The browser only corrects it once it has to measure the page again.
    void list.current.offsetTop;
    glide(list.current, seen.current, { changed, scrolled: before - scrollY });
  });
  return list;
}
