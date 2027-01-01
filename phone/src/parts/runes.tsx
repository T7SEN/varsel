// Runes with Riot's pictures and the colors of their trees.

import { type CSSProperties, type ReactNode, useState } from "react";
import type { PendingCommand } from "../connection/store";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RuneBook } from "../protocol/generated/RuneBook";
import type { RuneView } from "../protocol/generated/RuneView";
import type { Runes } from "../protocol/generated/Runes";
import type { TreeView } from "../protocol/generated/TreeView";
import { sameRunes, treeOf } from "../runes";
import { useDataDragon } from "./Picture";

const PICTURES = "https://ddragon.leagueoflegends.com/cdn/img/perk-images";
const COLORS: Record<number, string> = {
  8000: "#e2c27c",
  8100: "#ff7d74",
  8200: "#aab4ff",
  8300: "#6fd0de",
  8400: "#a8de8c",
};

/** The color of a tree, for `var(--tree)`. A stat rune belongs to none. */
export const treeColor = (tree?: number) =>
  ({ "--tree": COLORS[tree ?? 0] ?? "#e9f3f5" }) as CSSProperties;

export const runeOf = ({ runes }: RuneBook, id: number) => runes.find((rune) => rune.id === id);

interface PictureProps {
  of: Pick<RuneView, "name" | "icon"> | undefined;
  className?: string;
}

/** A rune or a tree. Without its picture, it shows the first letter. */
export function RunePicture({ of, className = "" }: PictureProps) {
  const dragon = useDataDragon();
  const [missing, setMissing] = useState<string>();
  const url = dragon && of?.icon && `${PICTURES}/${of.icon}`;
  let inside: ReactNode = of && <b data-start={of.name.slice(0, 1)} />;
  if (url && url !== missing) {
    inside = (
      <img
        key={url}
        src={url}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setMissing(url)}
      />
    );
  }
  return (
    <span className={`rune ${className}`} aria-hidden="true">
      {inside}
    </span>
  );
}

/** The keystone and the second tree, which is how players tell their pages apart. */
export function PagePicture({ book, runes }: { book: RuneBook; runes: Runes | null }) {
  return (
    <span className="page-picture">
      <RunePicture of={runeOf(book, runes?.picks[0] ?? 0)} className="keystone" />
      <RunePicture of={treeOf(book, runes?.second ?? 0)} className="second" />
    </span>
  );
}

/** The trees that can go in this place, in League's order. */
export const treesFor = (book: RuneBook, runes: Runes, place: "tree" | "second"): TreeView[] =>
  place === "tree"
    ? book.trees
    : book.trees.filter(({ id }) => treeOf(book, runes.tree)?.seconds.includes(id));

/** The page the player tapped, or the one League has. */
export function pageNow(tap: PendingCommand | null, { runes }: RemoteState): number | null {
  if (tap?.action === "runesPick" && tap.phase === "sending") return tap.value;
  if (tap?.action !== "runesUse" || tap.phase !== "sending") return runes.current;
  // League makes a page for these. Until then, none of them is the right one.
  const page = runes.pages.find(({ id }) => id === runes.current);
  return page && sameRunes(page.runes, tap.value) ? page.id : null;
}

/** The same for the runes on it. */
export function runesNow(tap: PendingCommand | null, state: RemoteState): Runes | undefined {
  if (tap?.action === "runesUse" && tap.phase === "sending") return tap.value;
  const id = pageNow(tap, state);
  return state.runes.pages.find((page) => page.id === id)?.runes;
}

export const isAmong = (runes: Runes, others: Runes[]) =>
  others.some((other) => sameRunes(runes, other));
