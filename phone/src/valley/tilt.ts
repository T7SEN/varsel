// How the phone is held, for the valley to follow.

import { readSaved, save } from "../saved";
import { onIphone } from "../setup/platform";

/** The tilt that leans the valley all the way, in degrees. */
const FULL = 22;
/** How fast another way of holding the phone becomes the middle. */
const SETTLE = 0.004;

const limit = (value: number) => Math.max(-1, Math.min(1, value));

const KEY = "tilt";

interface Asks {
  requestPermission?: () => Promise<PermissionState>;
}
const asks = () => (globalThis as { DeviceOrientationEvent?: Asks }).DeviceOrientationEvent;

/** An iPhone doesn't say how it's held until the player allows it. Chrome only has the function. */
export const needsLeave = () => onIphone() && typeof asks()?.requestPermission === "function";

/** Whether the background follows the tilt. An iPhone needs a yes first, and others just do it. */
export const tiltIsOn = () => (needsLeave() ? readSaved(KEY) === "yes" : readSaved(KEY) !== "no");

/** Turns it on. An iPhone asks the player, and only right after a tap. */
export async function allowTilt(): Promise<boolean> {
  const answer = needsLeave()
    ? await asks()?.requestPermission?.().catch(() => "denied")
    : "granted";
  save(KEY, answer === "granted" ? "yes" : "no");
  return tiltIsOn();
}

export const turnOffTilt = () => save(KEY, "no");

/**
 * An iPhone can forget the answer when the app is closed. The first tap at a good moment asks
 * again, which shows nothing if it didn't forget.
 */
export function allowTiltAgain(isGoodMoment: () => boolean): () => void {
  const stop = () => removeEventListener("click", ask);
  const ask = () => {
    if (!tiltIsOn() || !isGoodMoment()) return;
    stop();
    void allowTilt();
  };
  if (needsLeave()) addEventListener("click", ask);
  return stop;
}

/** Tells how far the phone leans, from -1 to 1. Most computers never say anything. */
export function watchTilt(lean: (x: number, y: number) => void): () => void {
  let rest: { x: number; y: number } | undefined;
  const follow = ({ beta, gamma }: DeviceOrientationEvent) => {
    // Some browsers send one empty event when there's no sensor.
    if (beta == null || gamma == null) return;
    if (!tiltIsOn()) {
      if (rest) lean(0, 0);
      rest = undefined;
      return;
    }
    const turned = ((screen.orientation?.angle ?? 0) * Math.PI) / 180;
    const x = gamma * Math.cos(turned) + beta * Math.sin(turned);
    const y = beta * Math.cos(turned) - gamma * Math.sin(turned);
    // The numbers jump when the phone is turned over.
    if (!rest || Math.abs(x - rest.x) > 90 || Math.abs(y - rest.y) > 90) rest = { x, y };
    rest.x += (x - rest.x) * SETTLE;
    rest.y += (y - rest.y) * SETTLE;
    lean(limit((x - rest.x) / FULL), limit((rest.y - y) / FULL));
  };
  addEventListener("deviceorientation", follow);
  return () => removeEventListener("deviceorientation", follow);
}
