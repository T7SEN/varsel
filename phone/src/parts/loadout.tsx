// What the player takes into the match besides the champion, with Riot's pictures.

import { type ReactNode, useState } from "react";
import type { PendingCommand } from "../connection/store";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { SkinView } from "../protocol/generated/SkinView";
import type { Spells } from "../protocol/generated/Spells";
import { useDataDragon } from "./Picture";

/** What Data Dragon calls the picture of each spell. */
const FILES: Record<number, string> = {
  1: "SummonerBoost",
  3: "SummonerExhaust",
  4: "SummonerFlash",
  6: "SummonerHaste",
  7: "SummonerHeal",
  11: "SummonerSmite",
  12: "SummonerTeleport",
  13: "SummonerMana",
  14: "SummonerDot",
  21: "SummonerBarrier",
  32: "SummonerSnowball",
};

const SKINS = "https://ddragon.leagueoflegends.com/cdn/img/champion";

/** The address of a skin's picture. The champion's name stays the way League writes it. */
export const skinPicture = (kind: "centered" | "tiles" | "loading", alias: string, skin: number) =>
  `${SKINS}/${kind}/${encodeURIComponent(alias)}_${skin % 1000}.jpg`;

interface PictureProps {
  url: string | undefined | "";
  /** What shows without the picture. */
  children?: ReactNode;
  className?: string;
  /** For long rows, where most of them are out of sight. */
  lazy?: boolean;
}

/** A square picture that nobody has to wait for. */
export function Tile({ url, children, className = "", lazy }: PictureProps) {
  const [missing, setMissing] = useState<string>();
  return (
    <span className={`face ${className}`} aria-hidden="true">
      {url && url !== missing ? (
        <img
          key={url}
          loading={lazy ? "lazy" : "eager"}
          src={url}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setMissing(url)}
        />
      ) : (
        children
      )}
    </span>
  );
}

export function SpellPicture({ spell, className }: { spell: number; className?: string }) {
  const dragon = useDataDragon();
  const file = FILES[spell];
  return (
    <Tile
      key={spell}
      url={dragon && file && `${dragon}/spell/${file}.png`}
      className={`spell ${className ?? ""}`}
    />
  );
}

/** The spells the player tapped, or the ones League has. */
export function spellsNow(tap: PendingCommand | null, { mine }: ChampSelectView): Spells | null {
  if (tap?.action === "champSelectSpells" && tap.phase === "sending") return tap.value;
  return mine.find(({ isMe }) => isMe)?.spells ?? null;
}

/** The skin or chroma the player tapped, or the one League has. */
export const skinNow = (tap: PendingCommand | null, { skin }: ChampSelectView) =>
  tap?.action === "champSelectSkin" && tap.phase === "sending" ? tap.value : skin;

/** A chroma belongs to its skin. */
export const skinOf = (id: number | null, skins: SkinView[]) =>
  skins.find((skin) => skin.id === id || skin.chromas.some((chroma) => chroma.id === id));
