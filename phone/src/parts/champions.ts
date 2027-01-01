import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { SeatView } from "../protocol/generated/SeatView";
import { savedList } from "./savedList";

export type Kind = "ban" | "pick";

const isId = (one: unknown) => typeof one === "number";
/** The champions the player saved. The ones to ban aren't the ones to play. */
const SAVED = {
  ban: savedList<number>("champions-ban", isId),
  pick: savedList<number>("champions-pick", isId),
};

export const useSaved = (kind: Kind) => SAVED[kind].use();
export const toggleSaved = (kind: Kind, id: number) => SAVED[kind].toggle(id);

/** The champions by their number. */
export const byId = (champions: ChampionView[]) => new Map(champions.map((one) => [one.id, one]));

const seats = ({ mine, theirs }: ChampSelectView) => [...mine, ...theirs];

/** Why nobody can choose this champion now, in a word that fits on its picture. */
export function whyNot(
  { id, disabled }: ChampionView,
  kind: Kind,
  /** Null outside champion select, where nobody else is in the way. */
  select: ChampSelectView | null,
): string | undefined {
  if (!select) return disabled ? "Disabled" : undefined;
  if (seats(select).some(({ ban }) => ban === id)) return "Banned";
  const others = ({ isMe, champion }: SeatView) => !isMe && champion === id;
  if (kind === "ban") {
    if (select.allyPicksSafe && select.mine.some(others)) return "Ally pick";
  } else if (seats(select).some((seat) => seat.locked && others(seat))) {
    return "Selected";
  }
  return disabled ? "Disabled" : undefined;
}

/** One the player doesn't have, which would only be in the way. */
export const isMissing = (champion: ChampionView, kind: Kind, why: string | undefined) =>
  kind === "pick" && !champion.canPick && !why;

/** Without accents, spaces and signs, so "kaisa" finds Kai'Sa. */
export const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLocaleLowerCase();

/** What the player is called when League hides the name. */
export const seatName = (seat: SeatView, place: number, side: "mine" | "theirs") =>
  seat.name || `${side === "mine" ? "Summoner" : "Enemy"} ${place + 1}`;
