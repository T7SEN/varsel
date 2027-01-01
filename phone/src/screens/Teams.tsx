// Both teams in champion select: as a strip above the champions, and in full.

import { Fragment, type ReactNode, useState } from "react";
import { ChampionPicture } from "../parts/ChampionPicture";
import { seatName } from "../parts/champions";
import { opens } from "../parts/guard";
import { Swap } from "../parts/icons";
import { LANES } from "../parts/lanes";
import { SpellPicture } from "../parts/loadout";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { Lane } from "../protocol/generated/Lane";
import type { SeatView } from "../protocol/generated/SeatView";
import { SwapSheet, callOf } from "./Swaps";

interface Props {
  select: ChampSelectView;
  champions: Map<number, ChampionView>;
}

const SIDES = ["mine", "theirs"] as const;
const DOING = { banning: "Banning...", picking: "Picking..." };

/** In place of a champion nobody has chosen yet. */
const LaneFace = ({ lane, className = "" }: { lane: Lane; className?: string }) => (
  <span className={`face ${className}`} aria-hidden="true">
    <i style={{ backgroundImage: `url("${LANES[lane].icon}")` }} />
  </span>
);

/** What a screen reader says for a row of pictures. */
function listOf(ids: (number | null)[], champions: Props["champions"]): string {
  const names = ids.flatMap((id) => (id === null ? [] : [champions.get(id)?.name ?? "someone"]));
  return names.length > 0 ? names.join(", ") : "none yet";
}

/** The picks, with the bans below. The player's own team is on the left. */
export function Strip({ select, champions }: Props) {
  const { mine, theirs, hasBans } = select;
  const locked = (seats: SeatView[]) => seats.map((one) => (one.locked ? one.champion : null));
  const words = [
    `Your team: ${listOf(locked(mine), champions)}`,
    theirs.length > 0 && `Enemy team: ${listOf(locked(theirs), champions)}`,
    hasBans && `Bans: ${listOf([...mine, ...theirs].map(({ ban }) => ban), champions)}`,
  ];
  return (
    <div className="strip" role="img" aria-label={words.filter(Boolean).join(". ")}>
      {SIDES.map((side) => (
        <span key={side}>
          <span>
            {select[side].map(({ champion, lane, locked, isMe }, place) =>
              champion === null && lane ? (
                <LaneFace key={place} lane={lane} className={isMe ? "mine" : ""} />
              ) : (
                <ChampionPicture
                  key={`${place} ${champion}`}
                  champion={champions.get(champion ?? 0)}
                  className={`${isMe ? "mine" : ""} ${champion !== null && !locked ? "wish" : ""}`}
                />
              ),
            )}
          </span>
          {hasBans && <Bans seats={select[side]} champions={champions} />}
        </span>
      ))}
    </div>
  );
}

const Bans = ({ seats, champions }: { seats: SeatView[]; champions: Props["champions"] }) => (
  <span className="bans">
    {seats.map(({ ban }, place) => (
      <ChampionPicture
        key={`${place} ${ban}`}
        champion={champions.get(ban ?? 0)}
        className={ban === null ? "" : "banned"}
      />
    ))}
  </span>
);

/** Everyone in a row of their own, while the player has nothing to decide. */
export function Teams({ select, champions, children }: Props & { children?: ReactNode }) {
  const { mine, theirs, hasBans } = select;
  const [asking, setAsking] = useState<number | null>(null);
  const other = asking === null ? undefined : mine[asking];
  return (
    <>
      <div className="columns">
        <div>
          {SIDES.filter((side) => select[side].length > 0).map((side) => (
            <ul key={side} aria-label={side === "mine" ? "Your team" : "Enemy team"}>
              {select[side].map((seat, place) => (
                <Seat
                  key={place}
                  seat={seat}
                  name={seatName(seat, place, side)}
                  champion={champions.get(seat.champion ?? 0)}
                  swap={
                    side === "mine" && !seat.isMe
                      ? {
                          with: callOf({ seat, place }, champions),
                          ready: seat.swaps.some(({ state }) => state === "ready"),
                          open: () => setAsking(place),
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
          ))}
        </div>
      </div>
      {hasBans && (
        <div
          className="both-bans"
          role="img"
          aria-label={`Bans: ${listOf([...mine, ...theirs].map(({ ban }) => ban), champions)}`}
        >
          <Bans seats={mine} champions={champions} />
          <small>Bans</small>
          <Bans seats={theirs} champions={champions} />
        </div>
      )}
      {children}
      {other && asking !== null && (
        <SwapSheet
          seat={other}
          place={asking}
          champions={champions}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}

interface SeatProps {
  seat: SeatView;
  name: string;
  champion: ChampionView | undefined;
  /** For a teammate. The whole row is the button. */
  swap: { with: string; ready: boolean; open: () => void } | undefined;
}

function Seat({ seat, name, champion, swap }: SeatProps) {
  const { lane, locked, doing, isMe, spells } = seat;
  const about = doing ? DOING[doing] : lane && LANES[lane].name;
  const words = (champion?.name ?? name).split(" ");
  const longest = Math.max(...words.map(({ length }) => length));
  // The player's own team has less room for it.
  const [long, very] = spells ? [8, 11] : [10, 13];
  const size = longest >= very ? "very" : longest >= long ? "true" : undefined;
  const inside = (
    <>
      {champion || !lane ? (
        <ChampionPicture
          key={seat.champion}
          champion={champion}
          className={champion && !locked ? "wish" : ""}
        />
      ) : (
        <LaneFace lane={lane} />
      )}
      {spells && (
        <span className="two">
          <SpellPicture spell={spells.first} />
          <SpellPicture spell={spells.second} />
        </span>
      )}
      <span className="who">
        <b dir="auto" data-long={size}>
          {words.map((word, place) => (
            // On its own, so a word that doesn't fit ends in "..." instead of on the next line.
            <Fragment key={place}>
              {place > 0 && " "}
              <span>{word}</span>
            </Fragment>
          ))}
        </b>
        {about && (
          <small key={about} className="words block">
            {about}
          </small>
        )}
      </span>
      {swap && <Swap size={16} className="text-teal" />}
    </>
  );
  const look = { "data-me": isMe || undefined, "data-now": doing ?? undefined };
  return (
    <li>
      {swap ? (
        <button
          type="button"
          className="seat"
          {...look}
          aria-label={`Swap with ${swap.with}`}
          aria-description={[champion?.name, about].filter(Boolean).join(", ")}
          aria-haspopup="dialog"
          disabled={!swap.ready}
          onClick={opens(swap.open)}
        >
          {inside}
        </button>
      ) : (
        <div className="seat" {...look}>
          {inside}
        </div>
      )}
    </li>
  );
}
