import { useEffect, useState } from "react";
import { remaining } from "../connection/store";

/** Draws the component again four times a second, so its times stay right. */
export function useTicks() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((ticks) => ticks + 1), 250);
    return () => clearInterval(timer);
  }, []);
}

/** Draws the component again as soon as the next second of this time begins. */
export function useSeconds(passed: () => number) {
  const [, tick] = useState(0);
  // After every drawing, because the time can change in between.
  useEffect(() => {
    const timer = setTimeout(() => tick((ticks) => ticks + 1), 1000 - (passed() % 1000) + 1);
    return () => clearTimeout(timer);
  });
}

/** The milliseconds left, kept up to date. */
export function useLeft(ms: number, receivedAt: number): number {
  useTicks();
  return remaining(ms, receivedAt);
}

/** Such as 0:08, 12:04 or 1:02:05. */
function clock(seconds: number): string {
  const two = (number: number) => String(number).padStart(2, "0");
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  const end = two(seconds % 60);
  return hours > 0 ? `${hours}:${two(minutes)}:${end}` : `${minutes}:${end}`;
}

/** Zero only shows when the time is really up. */
export const timeLeft = (ms: number) => clock(Math.ceil(ms / 1000));
/** The way League counts a turn in champion select, where the last second is a zero. */
export const turnLeft = (ms: number) => clock(Math.floor(ms / 1000));
export const timePassed = (ms: number) => clock(Math.floor(ms / 1000));
