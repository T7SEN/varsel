// Draws the valley away from the app, so it never holds up a tap.

import { hasChip } from "./gl";
import type { Where } from "../../../phone/src/valley/lean";
import { Pace } from "../../../phone/src/valley/pace";
import { type Moment, type Valley, buildValley } from "./scene";
import { Sharpness } from "../../../phone/src/valley/sharpness";

interface Size {
  /** In pixels of the screen. */
  width: number;
  height: number;
}

export type ToValley =
  | ({ type: "start"; canvas: OffscreenCanvas; where: Where; moment: Moment } & Size)
  | ({ type: "size" } & Size)
  | { type: "moment"; moment: Moment }
  | { type: "visible"; visible: boolean };

/** `lost` can work again later. `failed` can't. */
export type FromValley = "ready" | "failed" | "lost";

/** The longest a frame counts for. After a break, everything goes on where it was. */
const LONGEST = 0.1;

const answer = (message: FromValley) => self.postMessage(message);

let moment: Moment;
let size: Size;
let visible = true;
let valley: Valley | undefined;
let run = () => {};
/** Goes on drawing if it had stopped. */
let wake = () => {};
let pace: Pace;

async function start(canvas: OffscreenCanvas, where: Where) {
  const g = canvas.getContext("webgl2", {
    alpha: false,
    antialias: true,
    powerPreference: "high-performance",
    failIfMajorPerformanceCaveat: true,
  });
  if (!g || !hasChip(g)) return answer("failed");
  canvas.addEventListener("webglcontextlost", () => answer("lost"));
  try {
    valley = await buildValley(g, where);
  } catch {
    return answer(g.isContextLost() ? "lost" : "failed");
  }
  const live = valley;
  const sharpness = new Sharpness();

  const frame = (seconds: number) => {
    const width = Math.max(1, Math.round(size.width * sharpness.scale));
    const height = Math.max(1, Math.round(size.height * sharpness.scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    live.draw(seconds, width, height);
  };
  const pixel = new Uint8Array(4);
  /** How many milliseconds a frame takes. Reading a pixel waits until it's really drawn. */
  const cost = (frames: number) => {
    const from = performance.now();
    for (let i = 0; i < frames; i++) frame(0);
    g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, pixel);
    return (performance.now() - from) / frames;
  };
  // A found match takes the most work. The first frames always take longer.
  live.set({ ...moment, from: "match", to: "match" });
  cost(4);
  if (!sharpness.fit(cost)) return answer("failed");
  live.set(moment);

  let last = 0;
  let next = 0;
  const loop = (now: number) => {
    next = 0;
    const isDue = pace.isDue(now);
    if (pace.stopped) return;
    next = requestAnimationFrame(loop);
    if (!isDue) return;
    const seconds = last ? (now - last) / 1000 : 0;
    last = now;
    if (!pace.rests && !sharpness.passed(seconds, cost)) {
      cancelAnimationFrame(next);
      return answer("failed");
    }
    frame(Math.min(seconds, LONGEST));
  };
  run = () => {
    cancelAnimationFrame(next);
    last = 0;
    next = visible ? requestAnimationFrame(loop) : 0;
  };
  wake = () => {
    if (!next && !pace.stopped) run();
  };
  frame(0);
  run();
  answer("ready");
}

self.onmessage = ({ data }: MessageEvent<ToValley>) => {
  if (data.type === "start" || data.type === "size") size = data;
  switch (data.type) {
    case "start":
      moment = data.moment;
      pace = new Pace(data.where);
      return void start(data.canvas, data.where);
    case "moment":
      moment = data.moment;
      pace.stir(performance.now());
      valley?.set(moment);
      return wake();
    case "size":
      pace.stir(performance.now());
      return wake();
    case "visible":
      visible = data.visible;
      return run();
  }
};
