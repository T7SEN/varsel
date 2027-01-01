import type { LobbyView } from "../protocol/generated/LobbyView";
import type { ModeSection } from "../protocol/generated/ModeSection";
import type { ModeView } from "../protocol/generated/ModeView";
import type { ModeArt } from "./ModeIcon";

interface Mode {
  icon: ModeArt;
  name: string;
  /** What sets it apart from the others in its section. */
  text: string;
  /** How many a lobby holds, if it isn't five. */
  size?: number;
}

/** By League's number for the queue. */
const KNOWN: Record<number, Mode> = {
  400: { icon: "draft", name: "Draft Pick", text: "Normal" },
  420: { icon: "solo", name: "Ranked Solo/Duo", text: "Up to 2", size: 2 },
  440: { icon: "flex", name: "Ranked Flex", text: "Up to 5" },
  450: { icon: "aram", name: "ARAM", text: "All random" },
  480: { icon: "swift", name: "Swiftplay", text: "Pick early" },
  1750: { icon: "arena", name: "Arena", text: "Teams of 3", size: 3 },
  2400: { icon: "mayhem", name: "ARAM: Mayhem", text: "Augments" },
  4310: { icon: "classic", name: "Classic", text: "5v5" },
};

/** For modes that are newer than this version of Varsel. */
const ICONS: Record<ModeSection, ModeArt> = {
  summonersRift: "rift",
  aram: "bridge",
  other: "other",
};

export const SECTIONS: [ModeSection, string][] = [
  ["summonersRift", "Summoner's Rift"],
  ["aram", "ARAM"],
  ["other", "More modes"],
];

export function aboutMode({ queue, name, section }: ModeView): Mode {
  return KNOWN[queue] ?? { icon: ICONS[section], name, text: "" };
}

/** How many players fit into a lobby, or undefined for a mode Varsel doesn't know. */
export function lobbySize({ queue }: LobbyView): number | undefined {
  const known = KNOWN[queue ?? -1];
  return known && (known.size ?? 5);
}

export const lobbyIcon = ({ queue }: LobbyView): ModeArt => KNOWN[queue ?? -1]?.icon ?? "other";

export function lobbyTitle(lobby: LobbyView | null): string {
  return KNOWN[lobby?.queue ?? -1]?.name ?? lobby?.mode ?? "Lobby";
}
