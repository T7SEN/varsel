import { useLayoutEffect, useRef, useState } from "react";
import { leaves } from "../motion";
import { Tile, skinOf, skinPicture } from "../parts/loadout";
import { Lock } from "../parts/icons";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { SkinView } from "../protocol/generated/SkinView";

interface Props {
  skins: SkinView[];
  /** The skin or chroma the player has, or tapped just now. */
  now: number | null;
  off: boolean;
  champion: ChampionView | undefined;
  onWear: (skin: number) => void;
}

/** The skins of the player's champion, with the chromas of the picked one. */
export function Skins({ skins, now, off, champion, onWear }: Props) {
  const picked = skinOf(now, skins);
  const row = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    const on = row.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (!row.current || !on) return;
    const left = on.offsetLeft + on.offsetWidth / 2 - row.current.clientWidth / 2;
    row.current.scrollTo?.({ left, behavior: first.current ? "instant" : "auto" });
    first.current = false;
  }, [picked?.id, skins.length]);

  const wear = (id: number) => {
    if (id !== now) onWear(id);
  };
  const most = skins.reduce<SkinView | undefined>(
    (most, skin) => (skin.chromas.length > (most?.chromas.length ?? 0) ? skin : most),
    undefined,
  );
  const name = picked?.name ?? champion?.name;
  return (
    <>
      <h2 key={name} className="skin-name words">
        {name}
      </h2>
      <div ref={row} className="skins" role="group" aria-label="Skins">
        {skins.map(({ id, name, owned }) => (
          <button
            key={id}
            type="button"
            aria-label={owned ? name : `${name}, Not owned`}
            aria-pressed={id === picked?.id}
            disabled={!owned || off}
            data-missing={!owned || undefined}
            // A tap on the skin that's on already isn't one for its original colors.
            onClick={() => id !== picked?.id && wear(id)}
          >
            <Tile lazy url={champion && skinPicture("tiles", champion.alias, id)}>
              <b data-start={name.slice(0, 1)} />
            </Tile>
            {!owned && <Lock size={19} />}
          </button>
        ))}
      </div>
      {most && (
        <div className="chromas">
          {/* Takes the room of the skin with the most chromas, so the skins above never move. */}
          <Chromas skin={most} />
          {picked && picked.chromas.length > 0 && (
            <Chromas key={picked.id} skin={picked} now={now} off={off} onPick={wear} />
          )}
        </div>
      )}
    </>
  );
}

interface ChromasProps {
  skin: SkinView;
  now?: number | null;
  off?: boolean;
  /** Without it, they only take up room. */
  onPick?: (id: number) => void;
}

function Chromas({ skin, now, off, onPick }: ChromasProps) {
  const all = [{ id: skin.id, name: "Original colors", colors: ["#8b979c"] }, ...skin.chromas];
  if (!onPick) {
    return (
      <div aria-hidden="true">
        {all.map(({ id }) => (
          <span key={id} />
        ))}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Chromas">
      {all.map(({ id, name, colors: [one = "#8b979c", other = one] }) => (
        <button
          key={id}
          type="button"
          aria-label={name}
          aria-pressed={id === now}
          disabled={off}
          onClick={() => onPick(id)}
        >
          <i style={{ background: `linear-gradient(135deg, ${one} 50%, ${other} 50%)` }} />
        </button>
      ))}
    </div>
  );
}

/**
 * The skin behind the whole screen, or behind a part of it. The last one stays until the next one
 * is there.
 */
export function SkinArt({ url, className = "" }: { url: string; className?: string }) {
  // Each change has a picture of its own, so going back to an earlier one fades in as well.
  const [pictures, setPictures] = useState([{ id: 0, url, on: false }]);
  const last = pictures.at(-1);
  if (last && last.url !== url) setPictures([...pictures, { id: last.id + 1, url, on: false }]);
  const there = (id: number) =>
    setPictures((all) =>
      all
        .slice(Math.max(0, all.findIndex((one) => one.id === id) - 1))
        .map((one) => (one.id === id ? { ...one, on: true } : one)),
    );
  return (
    <div
      ref={leaves}
      className={`skin-art ${className}`}
      aria-hidden="true"
      data-on={pictures.some(({ on }) => on) || undefined}
    >
      {pictures.map(({ id, url, on }) => (
        <img
          key={id}
          src={url}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          data-on={on || undefined}
          onLoad={() => there(id)}
          // Data Dragon can be behind League, and then what's behind the picture is there.
          onError={() => setPictures((all) => all.map((one) => ({ ...one, on: false })))}
        />
      ))}
    </div>
  );
}
