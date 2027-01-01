// Puts the live valley behind the page, or pictures of it when that isn't possible.

import code from "./stills/code.webp";
import dive from "./stills/dive.webp";
import does from "./stills/does.webp";
import download from "./stills/download.webp";
import how from "./stills/how.webp";
import questions from "./stills/questions.webp";
import works from "./stills/works.webp";
import type { Where } from "../../phone/src/valley/lean";
import type { Moment } from "./valley/scene";
import type { FromValley, ToValley } from "./valley/worker";

const WHERE: Where = "pc";
/** It doesn't need to be sharper than this. */
const SHARPEST = 2;
/** How many times it's started again after its graphics were taken away. */
const RESTARTS = 3;

export const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** The pictures, by the section they were taken at. `code` is the page for a pairing link. */
const STILLS = { code, dive, does, works, how, download, questions };
export type Still = keyof typeof STILLS;

const savesData = () =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

export class Valley {
  #host: HTMLElement;
  #moment: () => Moment;
  #worker: Worker | undefined;
  #canvas: HTMLCanvasElement | undefined;
  #size = "";
  #starts = 0;
  #failed = !("transferControlToOffscreen" in HTMLCanvasElement.prototype) || savesData();
  #stills = new Map<Still, HTMLImageElement>();
  #shown: Still;

  constructor(host: HTMLElement, moment: () => Moment, first: Still = "dive") {
    this.#shown = first;
    this.#host = host;
    this.#moment = moment;
    document.addEventListener("visibilitychange", () => {
      const visible = document.visibilityState !== "hidden";
      if (this.#worker) this.#tell({ type: "visible", visible });
      else if (visible) this.start();
    });
    calm.addEventListener("change", () => this.start());
    this.start();
  }

  /** Starts what fits now. */
  start() {
    if (this.#failed || calm.matches) {
      this.#stop();
      return this.still(this.#shown);
    }
    if (this.#worker || document.visibilityState === "hidden") return;
    this.#starts += 1;
    const canvas = document.createElement("canvas");
    this.#host.append(canvas);
    let worker: Worker;
    try {
      worker = new Worker(new URL("./valley/worker.ts", import.meta.url), { type: "module" });
    } catch {
      return this.#lost("failed");
    }
    this.#canvas = canvas;
    this.#worker = worker;
    worker.onmessage = ({ data }: MessageEvent<FromValley>) => {
      if (data === "ready") this.#host.dataset.live = "";
      else this.#lost(data);
    };
    worker.onerror = () => this.#lost("failed");
    const drawn = canvas.transferControlToOffscreen();
    const size = this.#measure();
    this.#size = JSON.stringify(size);
    this.#tell({ type: "start", canvas: drawn, where: WHERE, moment: this.#moment(), ...size }, [
      drawn,
    ]);
  }

  show(moment: Moment) {
    this.#tell({ type: "moment", moment });
  }

  resize() {
    if (!this.#canvas) return;
    const size = this.#measure();
    // A phone that hides its address bar changes the window, but not this.
    if (this.#size === JSON.stringify(size)) return;
    this.#size = JSON.stringify(size);
    this.#tell({ type: "size", ...size });
  }

  /** Shows the picture of a section, when there's nothing live. */
  still(which: Still) {
    this.#shown = which;
    if (this.#worker) return;
    if (this.#stills.get(which)?.classList.contains("on")) return;
    let picture = this.#stills.get(which);
    if (!picture) {
      picture = new Image();
      picture.className = "still";
      picture.alt = "";
      picture.src = STILLS[which];
      this.#stills.set(which, picture);
      this.#host.append(picture);
    }
    // The last one stays until this one is there.
    const show = () => {
      if (this.#shown !== which) return;
      for (const [name, one] of this.#stills) one.classList.toggle("on", name === which);
    };
    picture.decode().then(show, () => {});
  }

  #lost(why: FromValley) {
    this.#stop();
    this.#failed ||= why === "failed" || this.#starts > RESTARTS;
    if (this.#failed) this.still(this.#shown);
    else setTimeout(() => this.start(), 500);
  }

  #stop() {
    this.#worker?.terminate();
    this.#worker = undefined;
    for (const canvas of this.#host.querySelectorAll("canvas")) canvas.remove();
    this.#canvas = undefined;
    delete this.#host.dataset.live;
  }

  #measure() {
    const sharp = Math.min(devicePixelRatio || 1, SHARPEST);
    return { width: this.#host.clientWidth * sharp, height: this.#host.clientHeight * sharp };
  }

  #tell(message: ToValley, move: Transferable[] = []) {
    this.#worker?.postMessage(message, move);
  }
}
