// A list the player saved. It stays in this browser, so each phone has its own.

import { useSyncExternalStore } from "react";

export function savedList<One>(key: string, isOne: (one: never) => boolean) {
  /** Always the same empty list, or a screen without favorites would never settle. */
  const none: One[] = [];
  const listeners = new Set<() => void>();
  let last: { text: string | null; list: One[] } = { text: null, list: none };

  const parse = (text: string | null): One[] => {
    const saved: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(saved) ? (saved as never[]).filter(isOne) : [];
  };
  const read = () => {
    let text: string | null = null;
    try {
      text = localStorage.getItem(key);
      // The same list has to be the same object, or the screen would never settle.
      if (text !== last.text) last = { text, list: parse(text) };
    } catch {
      // Nothing can be read here, or it isn't a list Varsel wrote.
      last = { text, list: none };
    }
    return last.list;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return {
    use: () => useSyncExternalStore(subscribe, read),
    /** Saves it, or removes it when it's there already. False when this phone can't save. */
    toggle(one: One, same: (one: One, other: One) => boolean = Object.is): boolean {
      const list = read();
      const others = list.filter((other) => !same(other, one));
      const next = others.length < list.length ? others : [...list, one];
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        return false;
      }
      for (const listener of listeners) listener();
      return true;
    },
  };
}
