import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PhoneMsg } from "../protocol/generated/PhoneMsg";
import { lineDown, lineUp } from "./commands";
import { askLog, logPiece } from "./pcLog";

const said: PhoneMsg[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  said.length = 0;
  lineUp((message) => void said.push(message));
});

afterEach(() => {
  lineDown();
  vi.useRealTimers();
});

const piece = (number: number, bytes: string) =>
  logPiece({ type: "log", piece: number, pieces: 2, bytes: btoa(bytes) });

test("the pieces become one file", async () => {
  const log = askLog(60_000);
  expect(said).toEqual([{ type: "log", backMs: 60_000 }]);
  piece(0, "abc");
  vi.advanceTimersByTime(3000);
  piece(1, "de");
  expect(new TextDecoder().decode((await log) ?? undefined)).toBe("abcde");
});

test("a PC that doesn't answer isn't waited for", async () => {
  const log = askLog(60_000);
  piece(0, "abc");
  vi.advanceTimersByTime(4000);
  expect(await log).toBeNull();
  lineDown();
  expect(await askLog(60_000)).toBeNull();
});

test("a new question forgets the one before", async () => {
  const first = askLog(1);
  piece(0, "old");
  const second = askLog(2);
  expect(await first).toBeNull();
  // Still on its way from the first one.
  piece(1, "er");
  piece(0, "new");
  piece(1, "er");
  expect(new TextDecoder().decode((await second) ?? undefined)).toBe("newer");
});
