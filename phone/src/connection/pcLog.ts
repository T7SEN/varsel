// Gets the PC's log for a report. It comes in pieces, because it's too long for one message.

import type { PcMsg } from "../protocol/generated/PcMsg";
import { tellPc } from "./commands";

/** For the first piece, and for each one after it. */
const PATIENCE = 4000;

type Piece = Extract<PcMsg, { type: "log" }>;

let pieces: string[] = [];
let done: ((packed: Uint8Array | null) => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function finish(packed: Uint8Array | null) {
  clearTimeout(timer);
  done?.(packed);
  done = null;
  pieces = [];
}

function wait() {
  clearTimeout(timer);
  timer = setTimeout(() => finish(null), PATIENCE);
}

/** Null when the PC isn't there, or its Varsel is too old to answer this. */
export function askLog(backMs: number): Promise<Uint8Array | null> {
  finish(null);
  if (!tellPc({ type: "log", backMs })) return Promise.resolve(null);
  return new Promise((resolve) => {
    done = resolve;
    wait();
  });
}

export function logPiece({ piece, pieces: all, bytes }: Piece) {
  if (!done) return;
  // An answer to an earlier question can still be on its way.
  if (piece === 0) pieces = [];
  if (piece !== pieces.length) return;
  pieces.push(bytes);
  if (pieces.length < all) return wait();
  finish(Uint8Array.from(atob(pieces.join("")), (letter) => letter.charCodeAt(0)));
}
