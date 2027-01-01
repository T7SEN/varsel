// Trading the place in the pick order, the lane or the champion with a teammate.

import { type ReactNode, useEffect } from "react";
import { type Ask, sendCommand } from "../connection/commands";
import { leaves } from "../motion";
import { Spinner } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { useTap } from "../parts/Problem";
import { Sheet } from "../parts/Sheet";
import { seatName } from "../parts/champions";
import { useStill } from "../parts/guard";
import { Arrow, Check, Cross, Swap } from "../parts/icons";
import { LANES } from "../parts/lanes";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { SeatView } from "../protocol/generated/SeatView";
import type { SwapKind } from "../protocol/generated/SwapKind";
import type { SwapState } from "../protocol/generated/SwapState";
import type { SwapView } from "../protocol/generated/SwapView";

type Champions = Map<number, ChampionView>;

/** One swap, with everything there is to say about it. */
export interface Offer {
  swap: SwapView;
  seat: SeatView;
  place: number;
}

const WORDS: Record<SwapKind, { all: string; one: string; ask: string }> = {
  pickOrder: { all: "Pick order", one: "pick order swap", ask: "Swap pick order?" },
  lane: { all: "Lanes", one: "lane swap", ask: "Swap lanes?" },
  champion: { all: "Champions", one: "champion swap", ask: "Swap champions?" },
};
const PLACES = ["1st", "2nd", "3rd", "4th", "5th"];

/** The first swap in this state, if there is one. */
export function swapIn({ mine }: ChampSelectView, state: SwapState): Offer | undefined {
  for (const [place, seat] of mine.entries()) {
    const swap = seat.swaps.find((one) => one.state === state);
    if (swap) return { swap, seat, place };
  }
  return undefined;
}

const nameIn = ({ seat }: Offer, champions: Champions) =>
  champions.get(seat.champion ?? 0)?.name ?? "their champion";

/** What the player is after the swap. */
function gain({ swap, seat, place }: Offer, champions: Champions): string {
  switch (swap.kind) {
    case "pickOrder":
      return `You would pick ${PLACES[place] ?? `${place + 1}th`}`;
    case "lane":
      return seat.lane ? `You would play ${LANES[seat.lane].name}` : "You would trade lanes";
    case "champion":
      return `You would get ${nameIn({ swap, seat, place }, champions)}`;
  }
}

/** What stands for the swap: the lane, the champion, or the place. */
function Sign({ swap, seat, place, champions }: Offer & { champions: Champions }): ReactNode {
  if (swap.kind === "champion") {
    return <ChampionPicture champion={champions.get(seat.champion ?? 0)} className="sign" />;
  }
  return (
    <span className="face sign" aria-hidden="true">
      {swap.kind === "lane" && seat.lane ? (
        <i style={{ backgroundImage: `url("${LANES[seat.lane].icon}")` }} />
      ) : (
        <b data-start={place + 1} />
      )}
    </span>
  );
}

/** Someone who may be hidden, by whatever the player can tell them apart with. */
export const callOf = ({ seat, place }: Pick<Offer, "seat" | "place">, champions: Champions) =>
  seat.name || champions.get(seat.champion ?? 0)?.name || seatName(seat, place, "mine");

type Answer = "swapAccept" | "swapDecline" | "swapCancel";

/** Sends an answer to this swap, and says whether one is on its way. */
function useAnswer({ swap }: Offer) {
  const tap = useTap();
  const mine =
    tap?.action === "swapAccept" || tap?.action === "swapDecline" || tap?.action === "swapCancel"
      ? tap
      : null;
  const same = mine?.value.id === swap.id && mine.value.kind === swap.kind;
  const sending = same && mine.phase === "sending" ? mine.action : null;
  const send = (action: Answer) => () => {
    const ask: Ask = { action, value: { kind: swap.kind, id: swap.id } };
    sendCommand(ask);
  };
  return { sending, send };
}

interface Props {
  offer: Offer;
  champions: Champions;
  /** The player's own champion, in a mode where champions are the only thing to trade. */
  mine?: ChampionView | undefined;
}

/** What a teammate asked for. A tap that was on its way when it came up doesn't answer it. */
export function Request({ offer, champions, mine }: Props) {
  const still = useStill();
  const { sending, send } = useAnswer(offer);
  const button = (action: Answer, label: string, icon: ReactNode, look = "") => (
    <button
      type="button"
      className={`round ${look}`}
      aria-label={label}
      disabled={sending !== null}
      data-sending={sending === action || undefined}
      onClick={send(action)}
    >
      {sending === action ? <Spinner /> : icon}
    </button>
  );
  return (
    <div
      ref={leaves}
      className={`swap-card ${mine ? "swap-trade" : ""}`}
      role="alert"
      onClickCapture={still}
    >
      <Sign {...offer} champions={champions} />
      <span className="swap-words">
        <b>{mine ? `Trade for ${nameIn(offer, champions)}?` : WORDS[offer.swap.kind].ask}</b>
        <small>
          {mine ? `${callOf(offer, champions)} gets your ${mine.name}` : gain(offer, champions)}
        </small>
      </span>
      <span className="flex flex-none">
        {button("swapDecline", "Decline", <Cross size={20} />)}
        {button("swapAccept", "Accept", <Check size={20} />, "round-yes")}
      </span>
    </div>
  );
}

/** What the player asked for. */
export function Asked({ offer, champions, mine }: Props) {
  const { sending, send } = useAnswer(offer);
  const who = callOf(offer, champions);
  return (
    <div
      ref={leaves}
      className={`swap-card swap-asked ${mine ? "swap-trade" : ""}`}
      role="status"
    >
      <Sign {...offer} champions={champions} />
      <span className="swap-words">
        <b>
          {mine
            ? `You asked for ${nameIn(offer, champions)}`
            : `You asked for a ${WORDS[offer.swap.kind].one}`}
        </b>
        <small>{mine ? `Waiting for ${who}` : `${who} hasn't answered yet`}</small>
      </span>
      {mine && !sending && <Spinner />}
      <button
        type="button"
        className="round"
        aria-label="Take it back"
        disabled={sending !== null}
        data-sending={sending !== null || undefined}
        onClick={send("swapCancel")}
      >
        {sending ? <Spinner /> : <Cross size={20} />}
      </button>
    </div>
  );
}

interface SheetProps {
  seat: SeatView;
  place: number;
  champions: Champions;
  onClose: () => void;
}

/** The kinds of swap there are with this teammate now. */
export function SwapSheet({ seat, place, champions, onClose }: SheetProps) {
  const ready = seat.swaps.filter(({ state }) => state === "ready");
  return (
    <Sheet title={`Swap with ${callOf({ seat, place }, champions)}`} below onClose={onClose}>
      {(close) => (
        <>
          <CloseWhen gone={ready.length === 0} close={close} />
          <div className="list">
            {ready.map((swap) => (
              <button
                key={swap.kind}
                type="button"
                className="row"
                onClick={() => {
                  sendCommand({ action: "swapAsk", value: { kind: swap.kind, id: swap.id } });
                  close();
                }}
              >
                <Sign swap={swap} seat={seat} place={place} champions={champions} />
                <span className="row-words">
                  <b>{WORDS[swap.kind].all}</b>
                  <small className="whole">{gain({ swap, seat, place }, champions)}</small>
                </span>
                <Arrow size={19} className="text-teal" />
              </button>
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}

interface TradeProps extends SheetProps {
  mine: ChampionView | undefined;
}

/** Both champions of a trade, before the player asks for it. */
export function TradeSheet({ seat, place, champions, mine, onClose }: TradeProps) {
  const swap = seat.swaps.find(({ kind, state }) => kind === "champion" && state === "ready");
  const theirs = champions.get(seat.champion ?? 0);
  // Either of them can have another champion now, and the button would ask for that one.
  const still = useStill(`${mine?.id} ${theirs?.id}`);
  const side = (words: string, champion: ChampionView | undefined) => (
    <span>
      <small>{words}</small>
      <ChampionPicture key={champion?.id} champion={champion} />
      <b key={champion?.name} className="words block">
        {champion?.name}
      </b>
    </span>
  );
  return (
    <Sheet title={`Trade with ${seatName(seat, place, "mine")}`} below onClose={onClose}>
      {(close) => (
        <div onClickCapture={still}>
          <CloseWhen gone={!swap} close={close} />
          <div className="trade">
            {side("You give", mine)}
            <Swap size={28} />
            {side("You get", theirs)}
          </div>
          <button
            type="button"
            className="action action-main"
            disabled={!swap}
            onClick={() => {
              if (swap) sendCommand({ action: "swapAsk", value: { kind: swap.kind, id: swap.id } });
              close();
            }}
          >
            {`Ask for ${theirs?.name ?? "their champion"}`}
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** They can be busy with someone else by now. */
function CloseWhen({ gone, close }: { gone: boolean; close: () => void }) {
  useEffect(() => {
    if (gone) close();
  }, [gone]);
  return null;
}
