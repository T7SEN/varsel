// What every kind of champion select has: the clock, and the way to the runes and the spells.

import type { ReactNode } from "react";
import { useVarsel } from "../connection/store";
import { useTap } from "../parts/Problem";
import { Ticking } from "../parts/Ticking";
import { seatName } from "../parts/champions";
import { opens } from "../parts/guard";
import { Down, Swap } from "../parts/icons";
import { SpellPicture, spellsNow } from "../parts/loadout";
import { RunePicture, pageNow, runeOf, runesNow } from "../parts/runes";
import { turnLeft, useLeft } from "../parts/time";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { SeatView } from "../protocol/generated/SeatView";

/** From 0:05 on, the clock is red and the screen says what happens next. */
export const LAST_SECONDS = 6000;

/** Who or what, and then the rest. A long name gives way to it. */
type Title = [first: string, rest: string];

function titleOf(select: ChampSelectView): Title {
  if (select.dealt && select.turn === "pick") return ["Choose", "a card!"];
  if (select.dealt && select.turn !== "finish") return ["Waiting", "for your team"];
  switch (select.turn) {
    case "ban":
      return ["Ban", "a champion!"];
    case "finish":
      return ["Prepare", "your loadout!"];
    case "wait":
      return waitTitle(select);
    default:
      return ["Pick", "your champion!"];
  }
}

function waitTitle({ mine, theirs }: ChampSelectView): Title {
  const busy = (seats: SeatView[], side: "mine" | "theirs") =>
    seats.flatMap((seat, place) =>
      seat.doing ? [{ name: seatName(seat, place, side), doing: seat.doing }] : [],
    );
  const [ours, others] = [busy(mine, "mine"), busy(theirs, "theirs")];
  const all = [...ours, ...others];
  const [one] = all;
  if (!one || (ours.length > 0 && others.length > 0)) return ["Waiting", "for others"];
  if (all.length === 1) return [one.name, `is ${one.doing}`];
  return [ours.length > 0 ? "Your team" : "Enemy team", `is ${one.doing}`];
}

/** Whose turn it is and how long it takes, with a bar that empties. */
export function Clock({ select }: { select: ChampSelectView }) {
  const { turn, remainingMs, totalMs } = select;
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const left = useLeft(remainingMs ?? 0, receivedAt);
  const late = (turn === "ban" || turn === "pick") && left < LAST_SECONDS;
  const full = remainingMs === null ? 1 : Math.min(1, left / Math.max(totalMs, 1));
  const [first, rest] = titleOf(select);
  return (
    <div className="turn" data-above data-late={(late && remainingMs !== null) || undefined}>
      <div className="turn-line">
        <h1 tabIndex={-1} aria-live="assertive" className="title outline-none">
          <span key={`${first} ${rest}`} className="words">
            <span dir="auto">{first}</span>
            <span>{` ${rest}`}</span>
          </span>
        </h1>
        {remainingMs !== null && (
          <span role="timer" className="numbers">
            <Ticking text={turnLeft(left)} />
          </span>
        )}
      </div>
      <div className="bar">
        <div style={{ transform: `scaleX(${full})` }} />
      </div>
    </div>
  );
}

interface LoadoutProps {
  state: RemoteState;
  select: ChampSelectView;
  onRunes: () => void;
  onSpells: () => void;
  /** Nothing on a screen that shows them anyway. */
  teams?: { open: boolean; toggle: () => void } | undefined;
  /** For a screen that has no room for the skins. */
  skin?: { picture: ReactNode; open: () => void } | undefined;
}

/** The way to the runes, the spells and the teams or the skins, from every screen. */
export function Loadout({ state, select, onRunes, onSpells, teams, skin }: LoadoutProps) {
  const tap = useTap();
  const { runes, runeBook: book, actions } = state;
  const spells = spellsNow(tap, select);
  const hasRunes = select.hasRunes && actions.runesPick !== "offThisPatch";
  if (!spells && !teams && !skin && !hasRunes) return null;
  const now = runesNow(tap, state);
  const page = runes.pages.find(({ id }) => id === pageNow(tap, state));
  const keystone = runeOf(book, now?.picks[0] ?? 0);
  const pageName = page?.name ?? (now && keystone?.name);
  const nameOf = (id: number) => state.spells.find((one) => one.id === id)?.name;
  const [first, second] = [nameOf(spells?.first ?? 0), nameOf(spells?.second ?? 0)];
  // The PC reads the names once champion select has begun.
  const names = first && second && `${first} and ${second}`;
  // Whatever comes first is the wide one.
  const wideSkin = skin && !hasRunes;
  const alone = !hasRunes && !skin;
  const skinChip = skin && (
    <button
      type="button"
      className={`chip ${wideSkin ? "chip-wide" : "chip-icon"}`}
      aria-label="Skin"
      aria-haspopup="dialog"
      disabled={actions.champSelectSkin !== "ready"}
      onClick={opens(skin.open)}
    >
      {skin.picture}
      {wideSkin && <span>Skin</span>}
    </button>
  );
  return (
    <div className="loadout">
      {wideSkin && skinChip}
      {hasRunes && (
        <button
          type="button"
          className="chip"
          aria-label={pageName ? `Rune page: ${pageName}` : "Rune page"}
          aria-haspopup="dialog"
          // The PC reads what the runes are once champion select has begun.
          disabled={book.trees.length === 0}
          onClick={opens(onRunes)}
        >
          <RunePicture key={keystone?.id} of={keystone} />
          <span key={pageName} className="words chip-name">
            {pageName ?? "Runes"}
          </span>
          <Down size={18} />
        </button>
      )}
      {spells && (
        <button
          type="button"
          className={`chip ${alone ? "" : "chip-spells"}`}
          aria-label={names ? `Spells: ${names}` : "Spells"}
          aria-haspopup="dialog"
          disabled={state.actions.champSelectSpells !== "ready"}
          onClick={opens(onSpells)}
        >
          <SpellPicture spell={spells.first} />
          <SpellPicture spell={spells.second} />
          {alone && (
            <>
              <span key={names} className="words">
                {names ?? "Spells"}
              </span>
              <Down size={18} />
            </>
          )}
        </button>
      )}
      {!wideSkin && skinChip}
      {teams && (
        <button
          type="button"
          className="chip chip-icon"
          aria-label="Teams and swaps"
          aria-pressed={teams.open}
          onClick={teams.toggle}
        >
          <Swap size={21} />
        </button>
      )}
    </div>
  );
}

/** What this phone can't change on this patch. */
export function OnPc({ state: { actions }, select }: Pick<LoadoutProps, "state" | "select">) {
  const rest = [
    ...(select.hasRunes && actions.runesPick === "offThisPatch" ? ["runes"] : []),
    ...(actions.champSelectSpells === "offThisPatch" ? ["spells"] : []),
    ...(actions.champSelectSkin === "offThisPatch" ? ["skin"] : []),
  ];
  const last = rest.pop();
  if (!last) return null;
  const words = rest.length > 0 ? `${rest.join(", ")} and ${last}` : last;
  return <p className="text-center text-[0.8125rem] text-soft">Change your {words} on your PC.</p>;
}
