// The dark cover over the valley, so the text on it stays readable. The light shines through where
// there isn't any text.

import type { Cover } from "../../../phone/src/valley/covers";
import type { Page } from "./App";
import type { PcArt } from "./Scene";

const NAVY = [2, 12, 20] as const;
const DEEP = [1, 9, 14] as const;
const BROWN = [34, 13, 12] as const;
const WINE = [24, 5, 10] as const;

/** The title is on the light, and everything below it has a box of its own. */
const HOME: Record<Exclude<PcArt, "pairing">, Cover> = {
  night: [[NAVY, 0.62, 0], [NAVY, 0.46, 0.45], [NAVY, 0.2, 0.8], [DEEP, 0.6, 1]],
  queue: [[NAVY, 0.64, 0], [NAVY, 0.5, 0.45], [NAVY, 0.2, 0.8], [DEEP, 0.6, 1]],
  match: [[BROWN, 0.68, 0], [BROWN, 0.58, 0.45], [BROWN, 0.24, 0.8], [DEEP, 0.6, 1]],
  lost: [[WINE, 0.62, 0], [WINE, 0.5, 0.45], [WINE, 0.2, 0.8], [DEEP, 0.6, 1]],
  closed: [[NAVY, 0.5, 0], [NAVY, 0.4, 0.45], [NAVY, 0.2, 0.8], [DEEP, 0.6, 1]],
};

const PAIR: Cover = [[NAVY, 0.6, 0], [NAVY, 0.5, 0.5], [DEEP, 0.5, 0.8], [DEEP, 0.7, 1]];

const QUIET: Cover = [[NAVY, 0.74, 0], [NAVY, 0.7, 1]];

export function coverFor(page: Page, art: PcArt): Cover {
  if (page === "pair") return PAIR;
  return page === "home" && art !== "pairing" ? HOME[art] : QUIET;
}
