// What the player has open or has chosen, and hasn't sent. The screens go away while there's no
// connection, for example after the phone was locked, and would forget it.

import { useEffect, useState } from "react";
import { getVarsel, onVarsel } from "./connection/store";

const kept = new Map<string, { of: string; value: unknown }>();
let phase: string | undefined;
/** Everyone on the player's team in champion select. */
let team: string[] = [];
let seen = 0;
/** Champion select, a game and the next champion select take longer than this. */
const LONG = 10 * 60_000;

// Nothing is left for the next lobby or the next champion select. A phone that slept can miss
// everything in between.
onVarsel(() => {
  const { state } = getVarsel();
  if (!state) return;
  const names = (state.champSelect?.mine ?? []).map(({ name }) => name).filter(Boolean);
  const others = names.length > 0 && team.some((name) => !names.includes(name));
  if (state.phase !== phase || others || Date.now() - seen > LONG) kept.clear();
  phase = state.phase;
  team = names;
  seen = Date.now();
});

export const forgetKept = () => kept.clear();

/** `useState` that outlives a lost connection. It starts over if `of` has changed by then. */
export function useKept<T>(name: string, start: T, of = "") {
  const state = useState<T>(() => {
    const before = kept.get(name);
    return before?.of === of ? (before.value as T) : start;
  });
  const [value] = state;
  useEffect(() => void kept.set(name, { of, value }), [name, of, value]);
  useEffect(
    () => () => {
      // With a connection, it was the player who closed it.
      if (getVarsel().status === "live") kept.delete(name);
    },
    [name],
  );
  return state;
}
