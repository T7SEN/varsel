import { useState } from "react";
import { Problem, useTap } from "../parts/Problem";
import { SpellPicture } from "../parts/loadout";
import type { SpellView } from "../protocol/generated/SpellView";
import type { Spells as Two } from "../protocol/generated/Spells";

const KEYS = [
  { key: "first", name: "D key" },
  { key: "second", name: "F key" },
] as const;

interface Props {
  spells: SpellView[];
  /** What the player has, or tapped just now. */
  now: Two | null;
  off: boolean;
  onPut: (spells: Two) => void;
}

/** The two spells, and what else there is for the key that was chosen. */
export function Spells({ spells, now, off, onPut }: Props) {
  const [slot, setSlot] = useState<keyof Two>("first");
  const tap = useTap();
  if (!now) return null;
  const nameOf = (id: number) => spells.find((one) => one.id === id)?.name ?? "Unknown";
  const chosen = spells.find(({ id }) => id === now[slot]);

  const put = (id: number) => {
    if (now[slot] === id) return;
    const other = slot === "first" ? "second" : "first";
    // The same spell can't be on both keys, so the two trade places.
    const rest = now[other] === id ? now[slot] : now[other];
    onPut(slot === "first" ? { first: id, second: rest } : { first: rest, second: id });
  };

  return (
    <>
      <div className="keys">
        {KEYS.map(({ key, name }) => (
          <button
            key={key}
            type="button"
            aria-label={`${name}, ${nameOf(now[key])}`}
            aria-pressed={slot === key}
            onClick={() => setSlot(key)}
          >
            <SpellPicture spell={now[key]} />
            <span className="min-w-0">
              <small>{name}</small>
              <b key={now[key]} className="words block">
                {nameOf(now[key])}
              </b>
            </span>
          </button>
        ))}
      </div>
      <div className="spells">
        {spells.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === now[slot]}
            disabled={off}
            onClick={() => put(id)}
          >
            <SpellPicture spell={id} />
            {name}
          </button>
        ))}
      </div>
      <Problem tap={tap} />
      {chosen && (
        <div className="tells" role="status">
          <p key={chosen.id} className="words">
            <b>{chosen.name}</b>
            {`${chosen.text.trim()} Base cooldown: ${chosen.cooldown} seconds.`}
          </p>
        </div>
      )}
    </>
  );
}
