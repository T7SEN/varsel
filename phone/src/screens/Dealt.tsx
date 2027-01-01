// Champion select in ARAM. League deals each player a few champions, and the ones nobody chose are
// there for the whole team.

import { useEffect, useMemo, useState } from "react";
import { sendCommand } from "../connection/commands";
import type { PendingCommand } from "../connection/store";
import { useKept } from "../kept";
import { leaves } from "../motion";
import { Card, Spinner } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { OFF, Problem, useTap } from "../parts/Problem";
import { Scene } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { byId, seatName } from "../parts/champions";
import { opens, useStill } from "../parts/guard";
import { Computer, Swap, Warning } from "../parts/icons";
import { Tile, skinNow, skinOf, skinPicture, spellsNow } from "../parts/loadout";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { SeatView } from "../protocol/generated/SeatView";
import type { useDraft } from "./RunePage";
import { RuneSheet } from "./RuneSheet";
import { SkinArt, Skins } from "./Skins";
import { Spells } from "./Spells";
import { Asked, Request, TradeSheet, swapIn } from "./Swaps";
import { Clock, Loadout, OnPc } from "./Turn";

type Champions = Map<number, ChampionView>;

interface Props {
  state: RemoteState;
  select: ChampSelectView;
}

/** Five players with two cards each that someone else can have, which is the most there can be. */
const ROOM = 10;
/** The cards usually come a moment after champion select does. */
const CARDS_IN = 1000;
/** How long the phone says that someone else was faster. */
const SAID = 5000;

const NOBODY = "this champion";

interface DealtProps extends Props {
  editing: ReturnType<typeof useDraft>;
}

export function Dealt({ state, select, editing }: DealtProps) {
  const champions = useMemo(() => byId(state.champions), [state.champions]);
  const me = select.mine.find(({ isMe }) => isMe);
  const choosing = !me?.locked;
  return (
    <Scene key="select" art={choosing ? "match" : "queue"} dense full gear={false}>
      {!choosing && <div ref={leaves} className="dark" aria-hidden="true" />}
      <Clock select={select} />
      {choosing ? (
        <Cards key="cards" state={state} select={select} champions={champions} />
      ) : (
        <Own
          key="own"
          state={state}
          select={select}
          champions={champions}
          champion={champions.get(me.champion ?? 0)}
          editing={editing}
        />
      )}
    </Scene>
  );
}

/** A tap on a card only marks it. The button chooses it, because that can't be taken back. */
function Cards({ state, select, champions }: Props & { champions: Champions }) {
  const tap = useTap();
  const still = useStill();
  const [marked, setMarked] = useKept<number | null>("card", null, state.moment);
  const { cards = [], bench = [] } = select.dealt ?? {};
  const status = state.actions.champSelectLock;
  const off = status === "offThisPatch";
  const lock = tap?.action === "champSelectLock" ? tap : null;
  const sent = lock?.phase === "sending" || lock?.phase === "confirmed";
  const card = cards.find((id) => id === (sent ? lock.value : marked));
  const name = card === undefined ? undefined : (champions.get(card)?.name ?? NOBODY);
  return (
    <div ref={leaves} className="select select-cards" onClickCapture={still}>
      <h2 className="part">Available champions</h2>
      <Left bench={bench} champions={champions} />
      {cards.length > 0 ? (
        <div
          className="cards"
          role="group"
          aria-label="Your cards"
          data-many={cards.length > 2 || undefined}
        >
          {cards.map((id) => {
            const champion = champions.get(id);
            return (
              <button
                key={id}
                type="button"
                className="deal"
                aria-pressed={id === card}
                aria-label={champion?.name ?? NOBODY}
                disabled={off || sent}
                onClick={() => setMarked(id)}
              >
                <Tile url={champion && skinPicture("loading", champion.alias, 0)}>
                  {champion && <b data-start={champion.name.slice(0, 1)} />}
                </Tile>
                <span data-long={isLong(champion) || undefined}>{champion?.name}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="cards">
          <NoCards />
        </div>
      )}
      <p className="deal-note">If the time runs out, League picks one for you.</p>
      <Team select={select} champions={champions} />
      <div className="act act-last">
        <div className="notices notices-over">
          <Problem tap={tap} />
        </div>
        {off ? (
          <Card look="warning" icon={<Warning />} title={OFF} />
        ) : (
          <button
            type="button"
            className="action action-main action-lock"
            disabled={card === undefined || sent || status !== "ready"}
            data-sending={sent || undefined}
            onClick={() => {
              if (card !== undefined) sendCommand({ action: "champSelectLock", value: card });
            }}
          >
            {sent && <Spinner />}
            <span key={card ?? "none"} className="words">
              {name ? `${sent ? "Choosing" : "Choose"} ${name}` : "Choose a card"}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

/** Whether a word of it needs a smaller size on a narrow card. */
const isLong = (champion: ChampionView | undefined) =>
  champion?.name.split(" ").some(({ length }) => length > 8);

function NoCards() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), CARDS_IN);
    return () => clearTimeout(timer);
  }, []);
  if (!late) return null;
  return (
    <Card icon={<Computer />} title="Choose your card on your PC">
      League hasn't said which ones you have.
    </Card>
  );
}

/** What is left for the team, while the cards need the room. */
function Left({ bench, champions }: { bench: number[]; champions: Champions }) {
  const names = bench.map((id) => champions.get(id)?.name ?? NOBODY);
  return (
    <div
      className="left left-small"
      role="img"
      aria-label={`Available champions: ${names.join(", ") || "none yet"}`}
    >
      {bench.map((id) => (
        <ChampionPicture key={id} champion={champions.get(id)} />
      ))}
      {Array.from({ length: ROOM - bench.length }, (_, place) => (
        <span key={`free ${place}`} className="free" />
      ))}
    </div>
  );
}

type Part = "runes" | "spells" | "skins";

interface OwnProps extends DealtProps {
  champions: Champions;
  champion: ChampionView | undefined;
}

/** The player's champion, what they could have instead, and what they take along. */
function Own({ state, select, champions, champion, editing }: OwnProps) {
  const tap = useTap();
  const still = useStill();
  const [open, setOpen] = useKept<Part | null>("select loadout", null);
  const [trading, setTrading] = useState<number | null>(null);
  // A new number for every tap, so the words come back when they were gone already.
  const [blocked, setBlocked] = useState({ place: -1, taps: 0 });
  const { actions } = state;
  const finish = select.turn === "finish";
  const shut = () => setOpen(null);
  const offer = swapIn(select, "offered");
  const asked = swapIn(select, "asked");
  const request = offer && (
    <Request key={`trade ${offer.swap.id}`} offer={offer} champions={champions} mine={champion} />
  );
  // League can still have the skin of the champion from before.
  const skin = skinOf(skinNow(tap, select), state.skins);
  const worn = skin && Math.floor(skin.id / 1000) === champion?.id ? skin.id : 0;
  const other = trading === null ? undefined : select.mine[trading];
  const canTrade = finish && actions.swapAsk !== "offThisPatch";
  const shutOut = select.mine[blocked.place];
  const refused = canTrade && !offer && !asked && shutOut && swapless(shutOut);
  // It's only about the tap. The same teammate can be shut out again later.
  useEffect(() => {
    if (!refused) setBlocked(({ taps }) => ({ place: -1, taps }));
  }, [refused, blocked.taps]);
  return (
    <div ref={leaves} className="select select-own" onClickCapture={still}>
      <h2 className="part">
        Available champions
        {finish && !state.watchOnly && <Tip>{TAKE[actions.champSelectTake ?? "notNow"] ?? "Tap to take"}</Tip>}
      </h2>
      <Bench state={state} select={select} champions={champions} tap={tap} />
      <div className="own">
        {champion && (
          <SkinArt className="own-art" url={skinPicture("centered", champion.alias, worn)} />
        )}
      </div>
      {/* On its own, so it stays in view when the page is taller than the screen. */}
      <div className="own-notices">
        <div className="notices">
          <Late key={`take ${tap?.id}`} tap={tap} champions={champions} />
          {refused && (
            <Said key={`trade ${blocked.taps}`}>
              {`League doesn't allow a trade for ${nameOf(champions, shutOut.champion)} now.`}
            </Said>
          )}
          {!open && <Problem tap={tap} />}
          {request || (asked && <Asked offer={asked} champions={champions} mine={champion} />)}
        </div>
      </div>
      <h2 key={champion?.id} className="own-name words">
        {champion?.name}
      </h2>
      <h2 className="part">
        Your team
        {canTrade && !state.watchOnly && <Tip>Tap to trade</Tip>}
      </h2>
      <Team
        select={select}
        champions={champions}
        trades={
          canTrade
            ? {
                on: actions.swapAsk === "ready",
                busy: Boolean(offer || asked),
                open: setTrading,
                refuse: (place) => setBlocked(({ taps }) => ({ place, taps: taps + 1 })),
              }
            : undefined
        }
      />
      <div className="act">
        <Loadout
          state={state}
          select={select}
          onRunes={() => setOpen("runes")}
          onSpells={() => setOpen("spells")}
          skin={
            actions.champSelectSkin === "offThisPatch"
              ? undefined
              : {
                  picture: (
                    <Tile
                      key={`${champion?.id} ${worn}`}
                      url={champion && skinPicture("tiles", champion.alias, worn)}
                    >
                      <b data-start={champion?.name.slice(0, 1)} />
                    </Tile>
                  ),
                  open: () => setOpen("skins"),
                }
          }
        />
        <OnPc state={state} select={select} />
      </div>
      {other && trading !== null && (
        <TradeSheet
          seat={other}
          place={trading}
          champions={champions}
          mine={champion}
          onClose={() => setTrading(null)}
        />
      )}
      {open === "spells" && (
        <Sheet title="Spells" below onClose={shut}>
          {() => (
            <>
              <Spells
                spells={state.spells}
                now={spellsNow(tap, select)}
                off={actions.champSelectSpells !== "ready"}
                onPut={(value) => sendCommand({ action: "champSelectSpells", value })}
              />
              {request}
            </>
          )}
        </Sheet>
      )}
      {open === "skins" && (
        <Sheet title="Skin" below onClose={shut}>
          {() => (
            <>
              <Skins
                skins={state.skins}
                now={skinNow(tap, select)}
                off={actions.champSelectSkin !== "ready"}
                champion={champion}
                onWear={(value) => sendCommand({ action: "champSelectSkin", value })}
              />
              <Problem tap={tap} />
              {request}
            </>
          )}
        </Sheet>
      )}
      {open === "runes" && select.hasRunes && (
        <RuneSheet state={state} champion={champion} editing={editing} onClose={shut}>
          {request}
        </RuneSheet>
      )}
    </div>
  );
}

/** What the player can do with the pictures below. */
const Tip = ({ children }: { children: string }) => (
  <small key={children} className="words">
    {children}
  </small>
);
const TAKE: Partial<Record<string, string>> = { offThisPatch: "Take one on your PC" };

/** League allows no trade with them, for example because one of the two can't play the other's. */
const swapless = ({ swaps }: SeatView) =>
  !swaps.some(({ state }) => state === "ready" || state === "declined");

const nameOf = (champions: Champions, id: number | null) => champions.get(id ?? 0)?.name ?? NOBODY;

/** A line that goes away by itself. */
function Said({ children }: { children: string }) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOver(true), SAID);
    return () => clearTimeout(timer);
  }, []);
  if (over) return null;
  return (
    <p ref={leaves} role="alert" className="hint">
      <Warning size={19} />
      {children}
    </p>
  );
}

/** The tap that was too late last. The screen can come back while it's still the last one. */
let heard: string | undefined;

/** Someone on the team can be faster. */
function Late({ tap, champions }: { tap: PendingCommand | null; champions: Champions }) {
  const [old] = useState(tap?.id === heard);
  const late = !old && tap?.action === "champSelectTake" && tap.reason === "championTaken";
  useEffect(() => {
    if (late) heard = tap.id;
  }, [late, tap?.id]);
  if (!late) return null;
  return <Said>{`Someone else took ${nameOf(champions, tap.value)} first.`}</Said>;
}

interface BenchProps extends Props {
  champions: Champions;
  tap: PendingCommand | null;
}

/** One tap takes a champion, because seconds count and it can be put back. */
function Bench({ state, select, champions, tap }: BenchProps) {
  const bench = select.dealt?.bench ?? [];
  const taking = tap?.action === "champSelectTake" && tap.phase === "sending" ? tap.value : null;
  return (
    <div className="left" role="group" aria-label="Available champions">
      {bench.map((id, place) => (
        <Take
          key={place}
          id={id}
          champion={champions.get(id)}
          off={state.actions.champSelectTake !== "ready"}
          taking={id === taking}
        />
      ))}
      {Array.from({ length: Math.max(0, ROOM - bench.length) }, (_, place) => (
        <span key={`free ${place}`} className="who-has" aria-hidden="true">
          <span className="free" />
          <b />
        </span>
      ))}
    </div>
  );
}

interface TakeProps {
  id: number;
  champion: ChampionView | undefined;
  off: boolean;
  taking: boolean;
}

function Take({ id, champion, off, taking }: TakeProps) {
  // The player's old champion comes to the same place, right under their finger.
  const still = useStill(`${id}`);
  const name = champion?.name ?? NOBODY;
  return (
    <button
      type="button"
      className="who-has"
      aria-label={`Take ${name}`}
      disabled={off}
      data-sending={taking || undefined}
      onClickCapture={still}
      onClick={() => !taking && sendCommand({ action: "champSelectTake", value: id })}
    >
      <span>
        <ChampionPicture key={id} champion={champion} />
        {taking && <Spinner />}
      </span>
      <Name of={champion} />
    </button>
  );
}

/** A long name is a little narrower, so it stays whole. */
const Name = ({ of }: { of: ChampionView | undefined }) => (
  <b key={of?.id} data-long={(of && of.name.length > 9) || undefined}>
    {of?.name}
  </b>
);

interface TeamProps {
  select: ChampSelectView;
  champions: Champions;
  /** Without it, nothing can be traded now. */
  trades?: Trades | undefined;
}

interface Trades {
  on: boolean;
  /** A request is open, and League takes only one at a time. */
  busy: boolean;
  open: (place: number) => void;
  refuse: (place: number) => void;
}

/** The player's team, with what everyone has. League doesn't say anything about the other one. */
export function Team({ select, champions, trades }: TeamProps) {
  return (
    <div className="left team" role="group" aria-label="Your team">
      {select.mine.map((seat, place) => (
        <Mate
          key={place}
          seat={seat}
          name={seatName(seat, place, "mine")}
          champion={seat.locked ? champions.get(seat.champion ?? 0) : undefined}
          trades={trades}
          place={place}
        />
      ))}
    </div>
  );
}

interface MateProps {
  seat: SeatView;
  name: string;
  champion: ChampionView | undefined;
  trades: Trades | undefined;
  place: number;
}

function Mate({ seat, name, champion, trades, place }: MateProps) {
  const { isMe, swaps } = seat;
  const no = swaps.some(({ state }) => state === "declined");
  const ready = swaps.some(({ state }) => state === "ready");
  const waits = isMe && !champion;
  const without = !trades?.busy && swapless(seat);
  const inside = (
    <>
      <span>
        <ChampionPicture key={champion?.id} champion={champion} />
        {trades && champion && !isMe && !no && !without && (
          <i>
            <Swap size={15} />
          </i>
        )}
      </span>
      {waits ? <b>You</b> : <Name of={champion} />}
      <small key={no ? "no" : "name"} dir="auto" className="words block">
        {waits ? "Choosing" : no ? "Said no" : name}
      </small>
    </>
  );
  if (!trades || !champion || isMe) {
    return (
      <div className="who-has" data-me={isMe || undefined}>
        {inside}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="who-has"
      aria-label={no ? `${name} said no` : `Trade with ${name}, who has ${champion.name}`}
      aria-haspopup={without ? undefined : "dialog"}
      disabled={!without && (!ready || !trades.on || trades.busy)}
      data-no={no || undefined}
      onClick={without ? () => trades.refuse(place) : opens(() => trades.open(place))}
    >
      {inside}
    </button>
  );
}
