import type { LobbyPick } from "../src/protocol/generated/LobbyPick";
import type { LobbyView } from "../src/protocol/generated/LobbyView";
import type { RemoteState } from "../src/protocol/generated/RemoteState";
import { champions, skins, spells } from "./champions";
import { withRunes } from "./runes";

/** The longest champion name in League, in the lane with the longest name. */
const LONGEST = 136;

/** A Swiftplay lobby with this many of the two picks. */
export function swiftplay(state: RemoteState, count: 0 | 1 | 2, long = false): RemoteState {
  const dressed = withRunes(state);
  const { pages } = dressed.runes;
  const all: LobbyPick[] = [
    {
      champion: long ? LONGEST : 29,
      lane: long ? "UTILITY" : "BOTTOM",
      spells: { first: 4, second: 7 },
      runes: pages[0]?.runes ?? null,
      skin: 29_055,
    },
    {
      champion: 103,
      lane: "MIDDLE",
      spells: { first: 4, second: 14 },
      runes: pages[1]?.runes ?? null,
      skin: 103_000,
    },
  ];
  const none: LobbyPick = { champion: null, lane: null, spells: null, runes: null, skin: null };
  const lobby: LobbyView = {
    ...(state.lobby as LobbyView),
    queue: 480,
    mode: "Swiftplay",
    lanes: null,
    picks: all.map((pick, place) => (place < count ? pick : none)),
  };
  return {
    ...dressed,
    lobby,
    champions,
    spells,
    skins,
    actions: {
      ...state.actions,
      queueStart: count === 2 ? "ready" : "notNow",
      lobbyLanes: "notNow",
      lobbyPicks: "ready",
    },
  };
}
