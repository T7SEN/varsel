// Puts the live valley into a page: one canvas, and a worker that draws on it.

import { wantsCalm } from "../motion";
import type { ShaderCover } from "./covers";
import type { Where } from "./lean";
import type { Art } from "./looks";
import type { FromValley, ToValley } from "./worker";

/** The live valley doesn't need more than this. */
const SHARPEST = 2;
/** How many times it's started again after its graphics were taken away. */
const RESTARTS = 3;

export interface Shown {
  art: Art;
  cover: ShaderCover;
  /** Whether it stands still when nothing changes, to leave the graphics to a game. */
  still?: boolean;
}

interface Options {
  where: Where;
  /** What it shows now. */
  shown: () => Shown;
  /** Called when it's ready, to make it lean. It gives back how to stop that. */
  follow: (lean: (x: number, y: number) => void) => () => void;
  /** Getting ready takes about a second of a phone's time, and not every moment can spare that. */
  canWait?: () => boolean;
}

export interface LiveValley {
  /** Tells it about something new to show. Starts it if it isn't there yet. */
  update: () => void;
  remove: () => void;
}

let failed = false;

/** Whether this device can show the live valley. */
export const hasLive = () =>
  !failed && "transferControlToOffscreen" in HTMLCanvasElement.prototype;

const canBeLive = () => hasLive() && !wantsCalm();

/** Adds it to `host`, over the pictures. While it runs, `host` has `data-live`. */
export function addLiveValley(
  host: HTMLElement,
  { where, shown, follow, canWait = () => true }: Options,
): LiveValley {
  let running: { stop: () => void; tell: (message: ToValley) => void } | undefined;
  let starts = 0;

  function start() {
    if (!canWait()) return;
    if (document.visibilityState === "hidden" || starts > RESTARTS || !canBeLive()) return;
    starts += 1;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const size = () => {
      const sharp = Math.min(devicePixelRatio || 1, SHARPEST);
      return { width: canvas.clientWidth * sharp, height: canvas.clientHeight * sharp };
    };
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const tell = (message: ToValley, move: Transferable[] = []) =>
      worker.postMessage(message, move);
    const resize = () => tell({ type: "size", ...size() });
    addEventListener("resize", resize);
    const touch = () => tell({ type: "touch" });
    if (where === "phone") addEventListener("pointerdown", touch, { passive: true });
    let unfollow = () => {};
    running = {
      tell,
      stop: () => {
        worker.terminate();
        canvas.remove();
        removeEventListener("resize", resize);
        removeEventListener("pointerdown", touch);
        unfollow();
      },
    };
    worker.onmessage = ({ data }: MessageEvent<FromValley>) => {
      if (data === "ready") {
        host.dataset.live = "";
        unfollow = follow((x, y) => tell({ type: "lean", x, y }));
        return;
      }
      failed = data === "failed";
      stop();
    };
    worker.onerror = () => {
      failed = true;
      stop();
    };
    const drawn = canvas.transferControlToOffscreen();
    tell({ type: "start", canvas: drawn, where, ...shown(), ...size() }, [drawn]);
  }

  function stop() {
    running?.stop();
    running = undefined;
    delete host.dataset.live;
  }

  function onVisible() {
    const visible = document.visibilityState !== "hidden";
    if (running) running.tell({ type: "visible", visible });
    else if (visible) start();
  }
  document.addEventListener("visibilitychange", onVisible);

  return {
    update() {
      if (running && wantsCalm()) stop();
      if (running) running.tell({ type: "show", ...shown() });
      else start();
    },
    remove() {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
}
