import { type ReactNode, useCallback, useMemo, useState } from "react";
import { sendCommand } from "../connection/commands";
import { type PendingCommand, getVarsel, useVarsel } from "../connection/store";
import { useKept } from "../kept";
import { leaves } from "../motion";
import { Card, Reconnecting, Spinner } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { LostBar } from "../parts/LostBar";
import { OFF, Problem, problem, useTap } from "../parts/Problem";
import { Scene, Space } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { Unsaved } from "../parts/Unsaved";
import { type Kind, byId, toggleSaved, useSaved, whyNot } from "../parts/champions";
import { useStill } from "../parts/guard";
import { FullStar, People, Star, Warning } from "../parts/icons";
import { skinNow, skinOf, skinPicture, spellsNow } from "../parts/loadout";
import { useLeft } from "../parts/time";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { Dealt, Team } from "./Dealt";
import { Pool } from "./Pool";
import { useDraft } from "./RunePage";
import { RuneSheet } from "./RuneSheet";
import { SkinArt, Skins } from "./Skins";
import { Spells } from "./Spells";
import { Asked, Request, swapIn } from "./Swaps";
import { Strip, Teams } from "./Teams";
import { Clock, LAST_SECONDS, Loadout, OnPc } from "./Turn";
import { NoPc } from "./Waiting";

interface Props {
  state: RemoteState;
  select: ChampSelectView;
  pc: string;
}

/** Ban, pick and lock in, or what ARAM has instead. */
export function ChampSelect(props: Props) {
  const connected = useVarsel(({ status }) => status === "live");
  // It outlives a lost connection.
  const editing = useDraft(props.state);
  if (!connected) return <Lost {...props} />;
  const Kind = props.select.dealt ? Dealt : Live;
  return <Kind {...props} editing={editing} />;
}

const ownPick = ({ mine }: ChampSelectView) => mine.find(({ isMe }) => isMe);

type View = "list" | "teams" | "skins";
type Part = "spells" | "runes";

function Live({ state, select, editing }: Props & { editing: ReturnType<typeof useDraft> }) {
  const { turn } = select;
  const tap = useTap();
  const champions = useMemo(() => byId(state.champions), [state.champions]);
  const decides = turn === "ban" || turn === "pick";
  const me = ownPick(select);
  const locked = turn === "finish" || me?.locked === true;
  const home: View =
    decides || turn === "plan"
      ? "list"
      : locked && state.actions.champSelectSkin !== "offThisPatch"
        ? "skins"
        : "teams";
  // What the player opened. A turn of their own closes it, so nobody misses that.
  const now = decides ? state.moment : "";
  const [opened, setOpened] = useKept<"list" | "teams" | null>("select view", null, now);
  const [loadout, setLoadout] = useKept<Part | null>("select loadout", null, now);
  const stage = decides ? state.moment : turn;
  const [seen, setSeen] = useState(stage);
  if (seen !== stage) {
    setSeen(stage);
    setOpened(null);
    if (decides) setLoadout(null);
  }
  const offer = swapIn(select, "offered");
  const asked = swapIn(select, "asked");
  const view = opened ?? home;
  // A tap for the turn before isn't meant for this one. While others choose, nothing here is new.
  const still = useStill(stage);
  const pick = useCallback((id: number) => {
    const { state, pending } = getVarsel();
    const again = pending?.phase === "sending" && pending.action === "champSelectSelect";
    const now = again ? pending.value : state?.champSelect?.chosen;
    if (now !== id) sendCommand({ action: "champSelectSelect", value: id });
  }, []);

  const kind: Kind = turn === "ban" ? "ban" : "pick";
  const wanted = champions.get(wantedNow(tap, select) ?? 0);
  // Someone else can take it or ban it at any time.
  const picked = wanted && !whyNot(wanted, kind, select) ? wanted : undefined;
  const request = offer && (
    <Request key={`${offer.swap.kind} ${offer.swap.id}`} offer={offer} champions={champions} />
  );
  const champion = champions.get(me?.champion ?? 0);
  const skin = skinOf(skinNow(tap, select), state.skins);
  const swap = request || (asked && <Asked offer={asked} champions={champions} />);
  return (
    <Scene
      key="select"
      art={decides ? "match" : "queue"}
      dense
      full
      tall={view === "list"}
      gear={false}
    >
      {view === "skins" && champion && (
        <SkinArt url={skinPicture("centered", champion.alias, skin?.id ?? 0)} />
      )}
      <Clock select={select} />
      <div
        // Bans have a list of their own. The one for picks keeps its search when the turn begins.
        key={view === "list" ? `${kind} list` : view}
        ref={leaves}
        className="select"
        onClickCapture={still}
      >
        {view === "list" && (
          <Pool
            champions={state.champions}
            select={select}
            kind={kind}
            picked={picked?.id}
            onPick={pick}
          >
            <Strip select={select} champions={champions} />
          </Pool>
        )}
        {view === "teams" && (
          <Teams select={select} champions={champions}>
            <Space />
          </Teams>
        )}
        {view === "skins" && (
          <>
            <Strip select={select} champions={champions} />
            <Space />
            <Skins
              skins={state.skins}
              now={skinNow(tap, select)}
              off={state.actions.champSelectSkin !== "ready"}
              champion={champion}
              onWear={(value) => sendCommand({ action: "champSelectSkin", value })}
            />
          </>
        )}
        <Act
          state={state}
          select={select}
          kind={kind}
          picked={picked}
          over={view === "list"}
          quiet={loadout !== null}
          swap={swap}
        >
          <Loadout
            state={state}
            select={select}
            onRunes={() => setLoadout("runes")}
            onSpells={() => setLoadout("spells")}
            teams={
              home === "teams"
                ? undefined
                : {
                    open: view === "teams",
                    toggle: () => setOpened(view === "teams" ? null : "teams"),
                  }
            }
          />
          {/* From the lock-in on, so nothing moves when the last phase begins. */}
          {locked && <OnPc state={state} select={select} />}
          {turn === "wait" && !locked && (
            <button
              type="button"
              className="action action-quiet"
              onClick={() => setOpened(opened === "list" ? null : "list")}
            >
              {opened === "list"
                ? "Back to the teams"
                : `Choose ${picked ? "another" : "a"} champion`}
            </button>
          )}
        </Act>
      </div>
      {loadout === "spells" && (
        <Sheet title="Spells" below onClose={() => setLoadout(null)}>
          {() => (
            <>
              <Spells
                spells={state.spells}
                now={spellsNow(tap, select)}
                off={state.actions.champSelectSpells !== "ready"}
                onPut={(value) => sendCommand({ action: "champSelectSpells", value })}
              />
              {request}
            </>
          )}
        </Sheet>
      )}
      {loadout === "runes" && (
        <RuneSheet
          state={state}
          champion={champions.get(me?.champion ?? select.chosen ?? 0)}
          editing={editing}
          onClose={() => setLoadout(null)}
        >
          {request}
        </RuneSheet>
      )}
    </Scene>
  );
}

interface ActProps extends DecideProps {
  /** What's new floats over the list, so nothing in it moves. */
  over: boolean;
  /** An open sheet says itself what went wrong. */
  quiet: boolean;
  swap: ReactNode;
  children: ReactNode;
}

/** Everything below the list, with what the player has to know right now above it. */
function Act({ state, select, kind, picked, over, quiet, swap, children }: ActProps) {
  const tap = useTap();
  const [unsaved, setUnsaved] = useState(false);
  const { turn } = select;
  const decides = turn === "ban" || turn === "pick";
  const off = decides && state.actions[WORDS[kind].action] === "offThisPatch";
  // The button names the champion, so a ban doesn't need League to show it as selected.
  const unseen =
    turn === "ban" && tap?.action === "champSelectSelect" && tap.phase === "notConfirmed";
  const why = tap && !quiet && !unseen && !off && problem(tap);
  const save = (
    <Save kind={kind} champion={picked} onSave={(done) => setUnsaved(!done)} />
  );
  return (
    <div className="act">
      <div className={over ? "notices notices-over" : "notices"}>
        {why ? <Problem tap={tap} /> : decides && !off && <Hint select={select} picked={picked} />}
        {unsaved && <Unsaved />}
        {swap}
      </div>
      {children}
      {decides && (
        <Decide state={state} kind={kind} picked={picked}>
          {save}
        </Decide>
      )}
      {turn === "plan" && (
        <Plan select={select} picked={picked} tap={tap}>
          {save}
        </Plan>
      )}
    </div>
  );
}

/** The champion the player tapped last, or the one League has. */
function wantedNow(tap: PendingCommand | null, { chosen }: ChampSelectView): number | null {
  switch (tap?.action) {
    case "champSelectSelect":
    case "champSelectBan":
    case "champSelectLock":
      return tap.phase === "refused" ? chosen : tap.value;
    default:
      return chosen;
  }
}

interface DecideProps {
  state: RemoteState;
  select: ChampSelectView;
  kind: Kind;
  picked: ChampionView | undefined;
}

const WORDS = {
  ban: { action: "champSelectBan", does: "Ban", doing: "Banning", look: "ban" },
  pick: { action: "champSelectLock", does: "Lock in", doing: "Locking in", look: "lock" },
} as const;

/** The only thing here that can't be taken back. It says which champion it's for. */
function Decide({
  state,
  kind,
  picked,
  children,
}: Omit<DecideProps, "select"> & { children: ReactNode }) {
  const { action, does, doing, look } = WORDS[kind];
  const tap = useTap();
  if (state.actions[action] === "offThisPatch") {
    return <Card look="warning" icon={<Warning />} title={OFF} />;
  }
  const sent = tap?.action === action && (tap.phase === "sending" || tap.phase === "confirmed");
  return (
    <div className="decide">
      <button
        type="button"
        className={`action action-main action-${look}`}
        disabled={!picked || sent || state.actions[action] !== "ready"}
        data-sending={sent || undefined}
        onClick={() => picked && sendCommand({ action, value: picked.id })}
      >
        {sent && <Spinner />}
        <span key={picked?.id ?? "none"} className="words">
          {picked ? `${sent ? doing : does} ${picked.name}` : "Choose a champion"}
        </span>
      </button>
      {children}
    </div>
  );
}

/** What happens if the player does nothing. */
function Hint({ select, picked }: Pick<DecideProps, "select" | "picked">) {
  const { turn, late, remainingMs } = select;
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const left = useLeft(remainingMs ?? 0, receivedAt);
  if (remainingMs === null || left === 0 || left >= LAST_SECONDS) return null;
  const words = () => {
    if (turn === "ban") return "Ban now, time is almost up.";
    if (late === "lobbyEnds") return "Lock in now or the lobby ends.";
    if (late === "locksIn" && picked) return `${picked.name} will be locked in`;
    return "Lock in now.";
  };
  return (
    <p ref={leaves} role="alert" className="hint hint-last">
      <Warning size={20} />
      {words()}
    </p>
  );
}

interface SaveProps {
  kind: Kind;
  champion: ChampionView | undefined;
  /** False when this phone can't keep anything. */
  onSave: (done: boolean) => void;
}

/** Keeps the champion at the top of the list from now on. */
function Save({ kind, champion, onSave }: SaveProps) {
  const on = useSaved(kind).includes(champion?.id ?? 0);
  const name = champion?.name;
  const label = on ? `Remove ${name} from favorites` : `Add ${name} to favorites`;
  return (
    <button
      type="button"
      className="save"
      aria-label={champion ? label : "Add to favorites"}
      disabled={!champion}
      onClick={() => champion && onSave(toggleSaved(kind, champion.id))}
    >
      {on ? <FullStar size={22} /> : <Star size={22} />}
    </button>
  );
}

interface PlanProps {
  select: ChampSelectView;
  picked: ChampionView | undefined;
  tap: PendingCommand | null;
  /** On the right side. */
  children: ReactNode;
}

/** Before the bans. There's nothing to lock in yet, but the team can see what the player wants. */
function Plan({ select, picked, tap, children }: PlanProps) {
  const seen = picked && picked.id === select.chosen;
  const card = (title: string, text: string, icon: ReactNode) => (
    <div className="says" role="status">
      {icon}
      <span key={title} className="words">
        <b>{title}</b>
        <small>{text}</small>
      </span>
      {children}
    </div>
  );
  const people = <People size={21} className="text-teal" />;
  const change = "Tap another champion to change it";
  return (
    <>
      {!picked && card("Choose a champion", "Your team sees it before the bans", people)}
      {seen && card(`Your team sees ${picked.name}`, change, people)}
      {picked && !seen && tap?.phase === "sending" &&
        card(`Selecting ${picked.name}`, change, <Spinner />)}
      {picked && !seen && tap?.phase !== "sending" &&
        card(picked.name, "Tap it again to try once more", people)}
    </>
  );
}

/** The teams and the clock are still right. Only League on the PC can go on from here. */
function Lost({ state, select, pc }: Props) {
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const left = useLeft(select.remainingMs ?? 0, receivedAt);
  const tap = useTap();
  const champions = useMemo(() => byId(state.champions), [state.champions]);
  if (left === 0) return <NoPc pc={pc} />;
  const me = ownPick(select);
  const kind = select.turn === "ban" ? "ban" : "pick";
  const locked = kind === "pick" && me?.locked;
  // In ARAM, the player can have another one by now than the one they chose.
  const has = select.dealt && locked ? (me?.champion ?? null) : wantedNow(tap, select);
  const chosen = champions.get(has ?? 0);
  const [done, notYet, there] =
    kind === "ban"
      ? ["banned", "Not banned yet.", "Ban there if you can."]
      : select.dealt
        ? ["locked in", "Not locked in yet.", "Choose a card there if you can."]
        : ["locked in", "Not locked in yet.", "Pick there if you can."];
  const sent = tap?.action === WORDS[kind].action;
  return (
    <Scene art="lost" full gear={false}>
      <Clock select={select} />
      {select.dealt ? (
        <Team select={select} champions={champions} />
      ) : (
        <Strip select={select} champions={champions} />
      )}
      <Space />
      <div className="grid gap-2.5 lost-turn">
        {chosen && (
          <Card
            title={`${chosen.name} ${locked ? "is locked in" : "was selected"}`}
            icon={<ChampionPicture champion={chosen} className="picked" />}
          >
            {!locked && (sent ? `Check your PC to see if it's ${done}.` : notYet)}
          </Card>
        )}
        <LostBar advice={locked ? "Go on there." : there} />
        <div className="grid min-h-13 items-center">
          <Reconnecting />
        </div>
      </div>
    </Scene>
  );
}
