// The modes the player saved. They stay in this browser, so each phone has its own.

import { sameLanes } from "../connection/commands";
import type { Lane } from "../protocol/generated/Lane";
import type { Lanes } from "../protocol/generated/Lanes";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { ModeView } from "../protocol/generated/ModeView";
import { LANES } from "./lanes";
import { SECTIONS } from "./modes";
import { savedList } from "./savedList";

/** Without lanes, League uses the ones it remembers. */
export type Favorite = ModeView & { lanes: Lanes | null };

const saved = savedList<Favorite>("favorites", isFavorite);

export const useFavorites = saved.use;

function isFavorite(one: Partial<Favorite> | null): one is Favorite {
  const lane = (lane: unknown): lane is Lane => typeof lane === "string" && lane in LANES;
  const lanes = one?.lanes;
  return (
    typeof one?.queue === "number" &&
    typeof one.name === "string" &&
    SECTIONS.some(([section]) => section === one.section) &&
    (lanes === null ||
      (lane(lanes?.first) && (lanes.second === null || lane(lanes.second))))
  );
}

export const sameFavorite = (one: Favorite, other: Favorite) =>
  one.queue === other.queue &&
  (one.lanes && other.lanes ? sameLanes(one.lanes, other.lanes) : one.lanes === other.lanes);

/** Saves it, or removes it when it's there already. False when this phone can't save anything. */
export const toggleFavorite = (favorite: Favorite) => saved.toggle(favorite, sameFavorite);

/** This lobby as a favorite. Undefined for one that Varsel couldn't open again. */
export function asFavorite(lobby: LobbyView | null, modes: ModeView[]): Favorite | undefined {
  const mode = modes.find(({ queue }) => queue === lobby?.queue);
  const { first, second } = lobby?.lanes ?? { first: null, second: null };
  if (!mode) return undefined;
  if (first === "FILL") return { ...mode, lanes: { first, second: null } };
  return { ...mode, lanes: first && second && { first, second } };
}

/** Such as "Mid and Top". */
export function lanesText({ lanes }: Favorite, between: string): string {
  const picked = lanes ? [lanes.first, lanes.second] : [];
  return picked.flatMap((lane) => (lane ? [LANES[lane].name] : [])).join(between);
}
