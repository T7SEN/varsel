// Every champion the player can choose from.

import {
  type ReactNode,
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { leaves } from "../motion";
import { ChampionPicture } from "../parts/ChampionPicture";
import { type Kind, isMissing, plain, useSaved, whyNot } from "../parts/champions";
import { Cross, Search, Sort } from "../parts/icons";
import { LANES } from "../parts/lanes";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { Lane } from "../protocol/generated/Lane";

interface Props {
  champions: ChampionView[];
  /** Null for a pick in the lobby. */
  select: ChampSelectView | null;
  kind: Kind;
  /** The champion the button is for. */
  picked: number | undefined;
  onPick: (id: number) => void;
  /** Above the list. It makes room for the results of a search. */
  children: ReactNode;
}

type Tile = ChampionView & { why: string | undefined };

export const Pool = memo(function Pool(props: Props) {
  const { champions, select, kind, picked, onPick, children } = props;
  const saved = useSaved(kind);
  const [lane, setLane] = useState<Lane | null>(null);
  const [byMastery, setByMastery] = useState(false);
  const [wanted, setWanted] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const searching = wanted !== null;
  const words = plain(wanted ?? "");
  useRoom(searching);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [lane, byMastery, words]);

  const tiles = useMemo(() => {
    const all = champions
      .map((one): Tile => ({ ...one, why: whyNot(one, kind, select) }))
      .filter((one) => !isMissing(one, kind, one.why))
      .sort((one, other) => one.name.localeCompare(other.name));
    return byMastery ? all.sort((one, other) => other.mastery - one.mastery) : all;
  }, [champions, select, kind, byMastery]);

  const grid = (some: Tile[]) => <Grid tiles={some} picked={picked} onPick={onPick} />;
  const section = (title: string, some: Tile[], end?: ReactNode) =>
    some.length > 0 && (
      <section aria-label={title}>
        <div className="pool-title">
          <h2>{title}</h2>
          {end}
        </div>
        {grid(some)}
      </section>
    );

  const found = () => {
    const found = tiles.filter(({ name, alias }) => plain(`${name} ${alias}`).includes(words));
    // "ka" is more likely Katarina than Akali.
    const first = ({ name }: Tile) => Number(!plain(name).startsWith(words));
    found.sort((one, other) => first(one) - first(other));
    if (found.length > 0) return grid(found);
    return (
      <p role="status" className="text-soft">
        No champion with that name
      </p>
    );
  };
  if (searching) {
    return (
      <>
        <Finder
          key="search"
          wanted={wanted}
          onChange={setWanted}
          onClose={() => setWanted(null)}
        />
        <div key="found" ref={list} className="pool pt-4">
          {found()}
        </div>
      </>
    );
  }

  const lanes = (Object.keys(LANES) as Lane[]).filter((one) =>
    champions.some((champion) => champion.lanes.includes(one)),
  );
  const shown = lane ? tiles.filter((one) => one.lanes.includes(lane)) : tiles;
  const favorites = byMastery
    ? shown.filter(({ id }) => saved.includes(id))
    : saved.flatMap((id) => shown.filter((one) => one.id === id));
  const tools = (
    <>
      {champions.some(({ mastery }) => mastery > 0) && (
        <button
          type="button"
          aria-label="Most mastery first"
          aria-pressed={byMastery}
          onClick={() => setByMastery(!byMastery)}
        >
          <Sort size={20} />
        </button>
      )}
      <button type="button" aria-label="Search" onClick={() => setWanted("")}>
        <Search size={20} />
      </button>
    </>
  );
  // In the lobby, the lanes above are for the pick. A second row of them would be confusing.
  const end = !select && <span className="pool-tools">{tools}</span>;
  const all = lane ? `${LANES[lane].name} champions` : "All champions";
  return (
    <>
      <div key="above" ref={leaves}>
        {children}
      </div>
      {select && (
        <div key="tools" className="tools">
          {lanes.map((one) => (
            <button
              key={one}
              type="button"
              aria-label={LANES[one].name}
              aria-pressed={lane === one}
              onClick={() => setLane(lane === one ? null : one)}
            >
              <img src={LANES[one].icon} alt="" />
            </button>
          ))}
          <i />
          {tools}
        </div>
      )}
      <div key="list" ref={list} className="pool">
        {section("Favorites", favorites, end)}
        {section(all, shown, favorites.length === 0 && end)}
      </div>
    </>
  );
});

interface FinderProps {
  wanted: string;
  onChange: (wanted: string) => void;
  onClose: () => void;
}

function Finder({ wanted, onChange, onClose }: FinderProps) {
  return (
    <div className="search">
      <Search size={20} />
      <input
        type="search"
        aria-label="Search champions"
        placeholder="Search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        autoFocus
        value={wanted}
        onChange={({ target }) => onChange(target.value)}
        onKeyDown={({ key, currentTarget }) => key === "Enter" && currentTarget.blur()}
      />
      <button type="button" className="icon-button" aria-label="Close search" onClick={onClose}>
        <Cross size={21} />
      </button>
    </div>
  );
}

/** Long names get tighter letters, and very long ones get a second line. */
const longName = ({ length }: string) => (length > 13 ? "very" : length > 9 ? "true" : undefined);

/** More than fit on a phone's screen at once. */
const FIRST = 40;

/** Building every champion at once would stop a phone for a moment, just as a turn begins. */
function Grid({ tiles, picked, onPick }: Pick<Props, "picked" | "onPick"> & { tiles: Tile[] }) {
  const count = useDeferredValue(tiles.length, FIRST);
  return (
    <div className="champions">
      {tiles.slice(0, Math.max(count, FIRST)).map(({ why, ...champion }) => (
        <button
          key={champion.id}
          type="button"
          className="champion"
          aria-label={why ? `${champion.name}, ${why}` : champion.name}
          aria-pressed={champion.id === picked}
          disabled={why !== undefined}
          onClick={() => {
            // The keyboard would cover the button.
            if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
            onPick(champion.id);
          }}
        >
          <span>
            <ChampionPicture champion={champion} />
            {why && <em>{why}</em>}
          </span>
          <span data-long={longName(champion.name)}>{champion.name}</span>
        </button>
      ))}
    </div>
  );
}

/** With less of the page in view than this, it's the keyboard and not the browser's own bar. */
const KEYBOARD = 0.75;

/** Keeps the button above the phone's keyboard, and the rest small enough for some champions. */
function useRoom(searching: boolean) {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    const fit = () => {
      // Zoomed in, this is only the part of the page that's in view.
      if (view.scale !== 1) return;
      root.style.setProperty("--room", `${view.height}px`);
      root.toggleAttribute("data-typing", searching && view.height < innerHeight * KEYBOARD);
    };
    fit();
    view.addEventListener("resize", fit);
    return () => {
      view.removeEventListener("resize", fit);
      root.style.removeProperty("--room");
      root.removeAttribute("data-typing");
    };
  }, [searching]);
}
