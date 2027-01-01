// The two picks for Swiftplay: a button for each in the lobby, and the screen behind it.

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { sendCommand, tellPc } from "../connection/commands";
import { type PendingCommand, getVarsel, useVarsel } from "../connection/store";
import { useKept } from "../kept";
import { leaves } from "../motion";
import { Spinner } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { Problem, problem, useTap } from "../parts/Problem";
import { Scene, Space } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { byId } from "../parts/champions";
import { Add, Arrow, Down, Swap } from "../parts/icons";
import { LANES } from "../parts/lanes";
import { SpellPicture, Tile, skinOf, skinPicture } from "../parts/loadout";
import { PagePicture, RunePicture, runeOf } from "../parts/runes";
import { type Place, changePick, isWhole } from "../picks";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { Lane } from "../protocol/generated/Lane";
import type { LobbyPick } from "../protocol/generated/LobbyPick";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { fitted } from "../runes";
import { holdUpdate } from "../updates";
import { Pool } from "./Pool";
import type { Draft } from "./RunePage";
import { RuneSheet } from "./RuneSheet";
import { SkinArt, Skins } from "./Skins";
import { Spells } from "./Spells";

const PLACES: Place[] = [0, 1];
const ORDER = (Object.keys(LANES) as Lane[]).filter((lane) => lane !== "FILL");
const NOTHING: LobbyPick = { champion: null, lane: null, spells: null, runes: null, skin: null };
const title = (place: Place) => (place === 0 ? "First pick" : "Second pick");

/** What the button to queue says instead, until both picks are there. */
export function missingPick(picks: LobbyPick[]): string | undefined {
  const [first, second] = PLACES.map((place) => isWhole(picks[place]));
  if (first && second) return undefined;
  if (!first && !second) return "Add your picks";
  return first ? "Add a second pick" : "Add a first pick";
}

interface PicksProps {
  state: RemoteState;
  picks: LobbyPick[];
  /** The pick that was open last, which gets the focus. */
  cameBack: Place | undefined;
  onOpen: (place: Place) => void;
}

/** Both picks in the lobby. */
export function Picks({ state, picks, cameBack, onOpen }: PicksProps) {
  const champions = useMemo(() => byId(state.champions), [state.champions]);
  const rows = PLACES.map((place) => {
    const pick = picks[place] ?? NOTHING;
    const champion = champions.get(pick.champion ?? 0);
    const inside = <Inside place={place} pick={pick} champion={champion} state={state} />;
    if (state.actions.lobbyPicks !== "ready") {
      return (
        <div key={place} className="pick">
          {inside}
        </div>
      );
    }
    const about = isWhole(pick)
      ? `${champion?.name ?? "Champion"}, ${LANES[pick.lane].name}`
      : "not chosen";
    return (
      <button
        key={place}
        type="button"
        className="pick"
        aria-label={`${title(place)}: ${about}. Change`}
        autoFocus={cameBack === place}
        onClick={() => onOpen(place)}
      >
        {inside}
        <Arrow size={18} className="text-teal" />
      </button>
    );
  });
  return <div className="picks">{rows}</div>;
}

interface InsideProps {
  place: Place;
  pick: LobbyPick;
  champion: ChampionView | undefined;
  state: RemoteState;
}

function Inside({ place, pick, champion, state }: InsideProps) {
  const { spells, runes } = pick;
  if (!isWhole(pick)) {
    return (
      <>
        <span className="pick-empty">
          <Add size={21} />
        </span>
        <span className="pick-words">
          <b>{title(place)}</b>
          <small>Champion and lane</small>
        </span>
      </>
    );
  }
  const lane = LANES[pick.lane];
  return (
    <>
      <ChampionPicture key={pick.champion} champion={champion} />
      <span className="pick-words">
        <b key={champion?.name} className="words">
          {champion?.name ?? title(place)}
        </b>
        <small key={pick.lane} className="words">
          <span className="lane-word">
            <img src={lane.icon} alt="" />
            {lane.name}
            {!runes && ","}
          </span>
          {!runes && "no runes"}
        </small>
      </span>
      <span className="pick-set">
        <PagePicture book={state.runeBook} runes={runes} />
        <SpellPicture spell={spells?.first ?? 0} />
        <SpellPicture spell={spells?.second ?? 0} />
      </span>
    </>
  );
}

type View = "pick" | "runes" | "spells" | "skin";

/** Both picks, with what the player tapped just now. */
function picksNow(tap: PendingCommand | null, picks: LobbyPick[]): LobbyPick[] {
  if (tap?.action !== "lobbyPicks" || tap.phase !== "sending") return picks;
  return picks.map((pick, place) => tap.value[place] ?? pick);
}

interface PickProps {
  state: RemoteState;
  picks: LobbyPick[];
  place: Place;
  onBack: () => void;
}

/** One pick with everything that belongs to it. Only a tap on a button sends something. */
export function Pick({ state, picks, place, onBack }: PickProps) {
  const { runes, runeBook: book } = state;
  const tap = useTap();
  const { send, saving } = useSend();
  useEffect(holdUpdate, []);
  const saved = picks[place] ?? NOTHING;
  const of = `${state.moment} ${place}`;
  const [view, setView] = useKept<View>("pick view", "pick", of);
  const [cameBack, setCameBack] = useState(false);
  /** What the player chose here and hasn't sent. Where it's null, the pick stays as it is. */
  const [draft, setDraft] = useKept<Pick<LobbyPick, "champion" | "lane">>("pick draft", NOTHING, of);
  const latest = useRef(draft);
  useEffect(() => void (latest.current = draft), [draft]);
  const ofRunes = `${of} ${saved.champion}`;
  const [edited, setEdited] = useKept<Draft | null>("pick runes", null, ofRunes);
  const [seen, setSeen] = useState(saved.champion);
  if (seen !== saved.champion) {
    // They belong to the champion from before.
    setSeen(saved.champion);
    setEdited(null);
  }
  const champions = useMemo(() => byId(state.champions), [state.champions]);

  const other = picks[1 - place];
  const champion = draft.champion ?? saved.champion;
  const lane = draft.lane ?? saved.lane;
  useEffect(() => void tellPc({ type: "lookAt", champion, lane }), [champion, lane]);
  useEffect(() => () => void tellPc({ type: "lookAt", champion: null, lane: null }), []);

  const next = champion !== null && lane !== null && changePick(picks, place, { champion, lane });
  // The player can't go into a match without runes or spells, so what's missing counts as well.
  const whole = saved.runes !== null && saved.spells !== null;
  const changed = champion !== saved.champion || lane !== saved.lane || !whole;
  const now = picksNow(tap, picks)[place] ?? NOTHING;
  const same = champion === saved.champion;
  const spells = (changed && next && next[place]?.spells) || now.spells;
  // A new champion comes with League's usual ones.
  const nine = (same && now.runes) || (next ? runes.usual : null);
  const skin = (same && now.skin) || (champion ?? 0) * 1000;
  const about = champions.get(champion ?? 0);
  const trades = next && next[1 - place]?.lane;

  const go = (to: View, back = false) => {
    setCameBack(back);
    setView(to);
  };
  const save = (then: () => void) => {
    if (!changed) return then();
    if (!next) return;
    send(next, () => {
      // The player has chosen something else in the meantime.
      if (latest.current !== draft) return;
      setDraft(NOTHING);
      then();
    });
  };
  /** Changes a part of a pick that's in League already. */
  const wear = (part: Partial<LobbyPick>, then?: () => void) => {
    const pick = { ...saved, ...part };
    send(place === 0 ? [pick, null] : [null, pick], then);
  };
  const scene = { art: "queue", dense: true, full: true, gear: false } as const;
  const opened = cameBack ? "back" : true;
  const toPick = () => go("pick", true);

  if (view === "skin") {
    return (
      <Scene key="skin" {...scene} opened={opened} onBack={toPick}>
        {about && <SkinArt url={skinPicture("centered", about.alias, skinArt(skin, state))} />}
        <Name>Skin</Name>
        <Space />
        <Skins
          skins={state.skins}
          now={skin}
          off={saving}
          champion={about}
          onWear={(skin) => wear({ skin })}
        />
        <div className="act">
          <Problem tap={tap} />
          <button type="button" className="action action-main" onClick={toPick}>
            Done
          </button>
        </div>
      </Scene>
    );
  }
  const startRunes = (): Draft => {
    const from = nine ?? { tree: 0, second: 0, picks: [] };
    return { page: null, name: "Edit runes", runes: fitted(book, from) };
  };
  const saveRunes = () => {
    if (edited) wear({ runes: edited.runes }, () => setEdited(null));
  };

  const [one, two] = [spells?.first ?? 0, spells?.second ?? 0].map(
    (id) => state.spells.find((spell) => spell.id === id)?.name,
  );
  const keystone = nine ? runeOf(book, nine.picks[0] ?? 0) : undefined;
  const skinName = skinOf(skin, state.skins)?.name;
  const label = !about
    ? "Choose a champion"
    : !lane
      ? "Pick a lane"
      : changed
        ? `Use ${about.name}`
        : "Done";
  return (
    <Scene key="pick" {...scene} tall opened={opened} onBack={onBack}>
      <Name>{title(place)}</Name>
      <div className="select">
        <Pool
          champions={state.champions}
          select={null}
          kind="pick"
          picked={champion ?? undefined}
          onPick={(champion) => setDraft((draft) => ({ ...draft, champion }))}
        >
          <div className="five" role="group" aria-label="Lane">
            {ORDER.map((one) => (
              <button
                key={one}
                type="button"
                className="lane"
                aria-pressed={lane === one}
                // The two trade lanes, and there's nothing to give for this one.
                disabled={!saved.lane && isWhole(other) && other.lane === one}
                onClick={() => setDraft((draft) => ({ ...draft, lane: one }))}
              >
                <img src={LANES[one].icon} alt="" />
                {LANES[one].name}
              </button>
            ))}
          </div>
        </Pool>
        <div className="act">
          <div className="notices notices-over">
            {/* A sheet says its own. */}
            {view === "pick" && <Problem tap={tap} />}
            {trades && !(tap && problem(tap)) && (
              <p ref={leaves} role="status" className="hint">
                <Swap size={20} className="text-gold" />
                {`Your ${title(place === 0 ? 1 : 0).toLowerCase()} moves to ${LANES[trades].name}.`}
              </p>
            )}
          </div>
          <div className="loadout">
            <button
              type="button"
              className="chip"
              aria-label={keystone ? `Runes: ${keystone.name}` : "Runes"}
              disabled={!next || saving || book.trees.length === 0}
              onClick={() => save(() => go("runes"))}
            >
              <RunePicture key={keystone?.id} of={keystone} />
              <span key={keystone?.name} className="words chip-name">
                {keystone?.name ?? "Runes"}
              </span>
              <Down size={18} />
            </button>
            <button
              type="button"
              className="chip chip-spells"
              aria-label={one && two ? `Spells: ${one} and ${two}` : "Spells"}
              disabled={!next || saving}
              onClick={() => save(() => go("spells"))}
            >
              <SpellPicture spell={spells?.first ?? 0} />
              <SpellPicture spell={spells?.second ?? 0} />
            </button>
            <button
              type="button"
              className="chip chip-icon"
              aria-label={same && skinName ? `Skin: ${skinName}` : "Skin"}
              disabled={!next || saving}
              onClick={() => save(() => go("skin"))}
            >
              <Tile url={about && skinPicture("tiles", about.alias, skinArt(skin, state))}>
                {about && <b data-start={about.name.slice(0, 1)} />}
              </Tile>
            </button>
          </div>
          <button
            type="button"
            className="action action-main"
            disabled={!next || !about || saving}
            data-sending={saving || undefined}
            onClick={() => save(onBack)}
          >
            {saving && <Spinner />}
            <span key={label} className="words">
              {saving ? "Sending" : label}
            </span>
          </button>
        </div>
      </div>
      {view === "spells" && (
        <Sheet title="Spells" below onClose={() => setView("pick")}>
          {() => (
            <Spells
              spells={state.spells}
              now={now.spells}
              off={saving}
              onPut={(spells) => wear({ spells })}
            />
          )}
        </Sheet>
      )}
      {view === "runes" && (
        <RuneSheet
          state={state}
          champion={about}
          editing={{ draft: edited, setDraft: setEdited, save: saveRunes }}
          into={{ now: now.runes, off: saving, onUse: (runes) => wear({ runes }) }}
          start={startRunes}
          onClose={() => setView("pick")}
        />
      )}
    </Scene>
  );
}

/** Chromas have no picture of their own. */
const skinArt = (id: number, { skins }: RemoteState) => skinOf(id, skins)?.id ?? id;

const Name = ({ children }: { children: ReactNode }) => (
  <h1 tabIndex={-1} data-above className="title outline-none">
    {children}
  </h1>
);

/** Sends picks, and goes on only once League has them. */
function useSend() {
  const waiting = useRef<{ id: string | undefined; then: () => void }>(undefined);
  const pending = useVarsel((varsel) => varsel.pending);
  const saving = pending?.action === "lobbyPicks" && pending.phase === "sending";
  useEffect(() => {
    const { current } = waiting;
    if (!current || pending?.phase === "sending") return;
    waiting.current = undefined;
    if (pending?.phase === "confirmed" && pending.id === current.id) current.then();
  }, [pending]);
  const send = (value: (LobbyPick | null)[], then = () => {}) => {
    if (!sendCommand({ action: "lobbyPicks", value })) return;
    waiting.current = { id: getVarsel().pending?.id, then };
  };
  return { send, saving };
}
