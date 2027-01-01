import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lobby, match, modes, queue } from "../testing/desk";
import { inSelect } from "../testing/select";
import { applyChange, getVarsel, remaining, resetVarsel, setVarsel, useVarsel } from "./store";

beforeEach(() => {
  vi.useFakeTimers();
  resetVarsel();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("countdown is right when the phone clock is 3 hours off", () => {
  const receivedAt = performance.now();
  vi.setSystemTime(Date.now() + 3 * 3_600_000);
  vi.advanceTimersByTime(4000);
  expect(remaining(12_000, receivedAt)).toBe(8000);
  vi.setSystemTime(Date.now() - 6 * 3_600_000);
  expect(remaining(12_000, receivedAt)).toBe(8000);
});

test("a countdown stops at zero", () => {
  const receivedAt = performance.now();
  vi.advanceTimersByTime(13_000);
  expect(remaining(12_000, receivedAt)).toBe(0);
});

test("a change moves every other time along", () => {
  const penalty = { type: "penalty" as const, remainingMs: 60_000 };
  const other = { type: "other" as const, text: "No." };
  const blocked = { ...lobby.lobby!, blocks: [penalty, other] };
  const state = { ...match, queue: queue.queue, lobby: blocked };
  setVarsel({ state, receivedAt: performance.now() });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "actions", value: {} });
  const now = getVarsel();
  expect(now.receivedAt).toBe(performance.now());
  expect(now.state?.queue).toEqual({ elapsedMs: 15_000, estimateMs: 90_000 });
  expect(now.state?.readyCheck).toEqual({ remainingMs: 7000, answer: "none" });
  expect(now.state?.lobby?.blocks).toEqual([{ type: "penalty", remainingMs: 55_000 }, other]);
  applyChange({ type: "readyCheck", value: { remainingMs: 6500, answer: "accepted" } });
  expect(getVarsel().state?.readyCheck).toEqual({ remainingMs: 6500, answer: "accepted" });
});

test("champion select counts down only when League does", () => {
  setVarsel({ state: inSelect({ remainingMs: 20_000 }), receivedAt: performance.now() });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "champions", value: [] });
  expect(getVarsel().state?.champSelect?.remainingMs).toBe(15_000);
  expect(getVarsel().state?.champions).toEqual([]);
  const { champSelect } = inSelect({ turn: "finish", remainingMs: null });
  applyChange({ type: "champSelect", value: champSelect });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "picking", value: { champSelectOnPhone: true, early: true } });
  expect(getVarsel().state?.champSelect?.remainingMs).toBeNull();
  expect(getVarsel().state).toMatchObject({ champSelectOnPhone: true, early: true });
});

test("the game goes on by itself, unless Varsel missed its start", () => {
  setVarsel({ state: { ...lobby, game: null }, receivedAt: performance.now() });
  const game = { champion: null, lane: null, mode: "Ranked Flex", elapsedMs: 60_000, over: false };
  applyChange({ type: "game", value: game });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "actions", value: {} });
  expect(getVarsel().state?.game).toEqual({ ...game, elapsedMs: 65_000 });
  applyChange({ type: "game", value: { ...game, elapsedMs: null } });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "actions", value: {} });
  expect(getVarsel().state?.game?.elapsedMs).toBeNull();
  // Its time stands still once it's over.
  applyChange({ type: "game", value: { ...game, over: true } });
  vi.advanceTimersByTime(5000);
  applyChange({ type: "actions", value: {} });
  expect(getVarsel().state?.game?.elapsedMs).toBe(60_000);
});

test("the PC says when phones can only watch", () => {
  setVarsel({ state: lobby, receivedAt: performance.now() });
  applyChange({ type: "watchOnly", value: true });
  expect(getVarsel().state?.watchOnly).toBe(true);
});

test("a screen draws again only when its own part changes", () => {
  let draws = 0;
  const { result } = renderHook(() => {
    draws += 1;
    return useVarsel((varsel) => varsel.status);
  });
  expect(result.current).toBe("connecting");
  act(() => setVarsel({ receivedAt: 5 }));
  expect(draws).toBe(1);
  act(() => setVarsel({ status: "live" }));
  expect(result.current).toBe("live");
  expect(draws).toBe(2);
});

test("a closed screen stops listening", () => {
  let looks = 0;
  const { unmount } = renderHook(() =>
    useVarsel(() => {
      looks += 1;
      return null;
    }),
  );
  unmount();
  const before = looks;
  setVarsel({ status: "live" });
  expect(looks).toBe(before);
});

test("a change to League's modes keeps the rest", () => {
  setVarsel({ state: lobby });
  const league = { version: "16.24.848.5056", modes };
  applyChange({ type: "league", value: league });
  expect(getVarsel().state).toEqual({ ...lobby, league });
});
