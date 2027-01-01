import { useEffect, useRef, useState } from "react";
import { sendCommand } from "../connection/commands";
import { getVarsel, useVarsel } from "../connection/store";
import { useKept } from "../kept";
import { Spinner } from "../parts/Card";
import { Problem, useTap } from "../parts/Problem";
import { Question, Sheet } from "../parts/Sheet";
import { opens } from "../parts/guard";
import { Check, Down, Pencil, Trash } from "../parts/icons";
import { RunePicture, runeOf, treeColor, treesFor } from "../parts/runes";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RuneBook } from "../protocol/generated/RuneBook";
import type { RunePageView } from "../protocol/generated/RunePageView";
import type { Runes } from "../protocol/generated/Runes";
import {
  type Part,
  changeSecond,
  changeTree,
  complete,
  fitted,
  putRune,
  sameRunes,
  treeOf,
} from "../runes";

/** A page the player is changing. It isn't in League until they save it. */
export interface Draft {
  /** Null for a new one. */
  page: number | null;
  name: string;
  /** What the player typed as its name. */
  typed?: string;
  runes: Runes;
}

/** League's own window doesn't let a player type more. */
const LONGEST_NAME = 25;

/** The new name for this page. Null when it's to stay the way it is. */
function newName({ page, name, typed }: Draft): string | null {
  const wanted = typed?.trim();
  return !wanted || (page !== null && wanted === name) ? null : wanted;
}

/** A new page starts with what the player has now. */
export function draftOf({ runes, runeBook }: RemoteState, page?: RunePageView): Draft {
  const now = runes.pages.find(({ id }) => id === runes.current)?.runes;
  const from = page?.runes ?? now ?? runes.recommended[0] ?? { tree: 0, second: 0, picks: [] };
  return {
    page: page?.id ?? null,
    name: page?.name ?? "New page",
    runes: fitted(runeBook, from),
  };
}

/** What the player is changing. It is done once League has it, or no longer has the page. */
export function useDraft({ runes }: Pick<RemoteState, "runes">) {
  const [draft, setDraft] = useKept<Draft | null>("rune page", null);
  const saving = useRef<string>(undefined);
  // Even when a turn has begun in the meantime.
  const pending = useVarsel((varsel) => varsel.pending);
  const saved = pending?.phase === "confirmed" && pending.id === saving.current;
  const page = draft?.page ?? null;
  const gone = page !== null && !runes.pages.some(({ id }) => id === page);
  useEffect(() => {
    if (!saved && !gone) return;
    saving.current = undefined;
    setDraft(null);
  }, [saved, gone]);
  const save = () => {
    if (!draft) return;
    const value = { page: draft.page, name: newName(draft), runes: draft.runes };
    if (!sendCommand({ action: "runesSave", value })) return;
    saving.current = getVarsel().pending?.id;
  };
  return { draft: gone ? null : draft, setDraft, save };
}

interface Props {
  state: RemoteState;
  draft: Draft;
  /** For a pick in the lobby, which has no page. */
  into?: { now: Runes | null; off: boolean };
  onChange: (draft: Draft) => void;
  onSave: () => void;
  onTree: (place: "tree" | "second") => void;
}

interface NameProps {
  draft: Draft;
  onChange: (draft: Draft) => void;
}

/** The page's name as a title, which turns into a field when it's tapped. */
export function PageName({ draft, onChange }: NameProps) {
  const [typing, setTyping] = useState(false);
  const saving = useTap();
  const off = saving?.action === "runesSave" && saving.phase === "sending";
  if (typing && !off) {
    return (
      <input
        className="page-name"
        aria-label="Page name"
        placeholder={draft.name}
        maxLength={LONGEST_NAME}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        autoFocus
        value={draft.typed ?? (draft.page === null ? "" : draft.name)}
        onChange={({ target }) =>
          onChange({ ...draft, typed: target.value.slice(0, LONGEST_NAME) })
        }
        onKeyDown={({ key, currentTarget }) => key === "Enter" && currentTarget.blur()}
        onBlur={() => setTyping(false)}
      />
    );
  }
  return (
    <button
      type="button"
      className="page-name"
      aria-description="Tap to change the name"
      disabled={off}
      onClick={() => setTyping(true)}
    >
      <span className="truncate">{newName(draft) ?? draft.name}</span>
      <Pencil size={19} />
    </button>
  );
}

/** One page with all of its runes. */
export function RunePage({ state, draft, into, onChange, onSave, onTree }: Props) {
  const { runes: view, runeBook: book, actions } = state;
  const { runes, page: id } = draft;
  const tap = useTap();
  const [shown, setShown] = useState(runes.picks[0] ?? 0);
  const [asks, setAsks] = useState(false);
  const page = view.pages.find((one) => one.id === id);
  const saving = tap?.action === (into ? "lobbyPicks" : "runesSave") && tap.phase === "sending";
  const before = into ? into.now : page?.valid ? page.runes : null;
  const changed = !before || !sameRunes(before, runes) || newName(draft) !== null;
  const off = into ? into.off : actions.runesSave !== "ready";
  const ready = changed && complete(book, runes) && !off;
  const rune = runeOf(book, shown);
  const [first, second] = [treeOf(book, runes.tree), treeOf(book, runes.second)];
  const put = (part: Part, row: number, rune: number) => {
    setShown(rune);
    onChange({ ...draft, runes: putRune(book, runes, part, row, rune) });
  };
  const row = { book, picks: runes.picks, off: saving, onPut: put };
  return (
    <>
      <div className="roll">
        <div className="runes">
          <div className="pane pane-first" style={treeColor(first?.id)}>
            <TreeButton tree={first} off={saving} onOpen={() => onTree("tree")} />
            {first?.rows.slice(0, 4).map((ids, place) => (
              <Row key={`${first.id} ${place}`} {...row} part="tree" place={place} ids={ids} />
            ))}
          </div>
          <div className="grid content-start gap-2">
            <div className="pane" style={treeColor(second?.id)}>
              <TreeButton tree={second} off={saving} onOpen={() => onTree("second")} />
              {second?.rows.slice(1, 4).map((ids, place) => (
                <Row
                  key={`${second.id} ${place}`}
                  {...row}
                  part="second"
                  place={place + 1}
                  ids={ids}
                />
              ))}
            </div>
            <div className="pane" style={treeColor()}>
              {first?.rows.slice(4).map((ids, place) => (
                <Row key={place} {...row} part="stats" place={place} ids={ids} />
              ))}
            </div>
          </div>
        </div>
        <div className="tells" role="status">
          <RunePicture key={shown} of={rune} />
          <p key={`${shown} text`} className="words min-w-0">
            <b>{rune?.name ?? "Choose your runes"}</b>
            {rune?.text ?? "Tap one to read what it does."}
          </p>
        </div>
      </div>
      <Problem tap={tap} />
      <div className="decide">
        <button
          type="button"
          className="action action-main"
          disabled={!ready || saving}
          data-sending={saving || undefined}
          onClick={onSave}
        >
          {saving && <Spinner />}
          {saving ? "Saving" : "Save"}
        </button>
        {page?.canDelete && actions.runesDelete !== "offThisPatch" && (
          <button
            type="button"
            className="save text-danger"
            aria-label={`Delete ${page.name}`}
            disabled={actions.runesDelete !== "ready"}
            onClick={opens(() => setAsks(true))}
          >
            <Trash size={21} />
          </button>
        )}
      </div>
      {asks && page && (
        <Sheet title={`Delete ${page.name}?`} onClose={() => setAsks(false)}>
          {(close) => (
            <Question
              text="You can't get this rune page back."
              ask={{ action: "runesDelete", value: page.id }}
              yes="Delete page"
              no="Keep it"
              danger
              close={close}
            />
          )}
        </Sheet>
      )}
    </>
  );
}

interface TreeButtonProps {
  tree: { id: number; name: string; icon: string } | undefined;
  /** While the page is being saved, because a change would be lost. */
  off: boolean;
  onOpen: () => void;
}

function TreeButton({ tree, off, onOpen }: TreeButtonProps) {
  return (
    <button
      type="button"
      className="tree-button"
      aria-label={`${tree?.name ?? "No tree"}, change tree`}
      disabled={off}
      onClick={onOpen}
    >
      <RunePicture key={tree?.id} of={tree} />
      <span key={tree?.name} className="words min-w-0 flex-1 truncate">
        {tree?.name}
      </span>
      <Down size={17} />
    </button>
  );
}

interface RowProps {
  book: RuneBook;
  picks: number[];
  part: Part;
  /** Which row of its part. The keystones are the first one of a tree. */
  place: number;
  ids: number[];
  off: boolean;
  onPut: (part: Part, place: number, id: number) => void;
}

function Row({ book, picks, part, place, ids, off, onPut }: RowProps) {
  // The second tree's two can be in any of its rows. The same stat rune can be in two rows.
  const [from, to] =
    part === "second" ? [4, 6] : part === "tree" ? [place, place + 1] : [6 + place, 7 + place];
  const on = picks.slice(from, to);
  const look = part === "stats" ? "stat" : part === "tree" && place === 0 ? "keystone" : undefined;
  return (
    <div className="rune-row" data-look={look}>
      {ids.map((id) => {
        const rune = runeOf(book, id);
        return (
          <button
            key={id}
            type="button"
            aria-label={rune?.name ?? "Unknown rune"}
            aria-pressed={on.includes(id)}
            disabled={off}
            onClick={() => onPut(part, place, id)}
          >
            <RunePicture of={rune} />
          </button>
        );
      })}
    </div>
  );
}

interface TreesProps {
  book: RuneBook;
  draft: Draft;
  place: "tree" | "second";
  onPick: (draft: Draft) => void;
}

/** The trees for one half of a page. */
export function Trees({ book, draft, place, onPick }: TreesProps) {
  const { runes } = draft;
  const pick = (id: number) =>
    onPick({
      ...draft,
      runes: place === "tree" ? changeTree(book, runes, id) : changeSecond(runes, id),
    });
  return (
    <div className="roll">
      <div className="trees">
        {treesFor(book, runes, place).map((tree) => (
          <button
            key={tree.id}
            type="button"
            style={treeColor(tree.id)}
            aria-pressed={tree.id === runes[place]}
            onClick={() => pick(tree.id)}
          >
            <RunePicture of={tree} />
            <span className="min-w-0 flex-1">
              <b>{tree.name}</b> <small>{tree.text}</small>
            </span>
            {tree.id === runes[place] && <Check size={20} />}
          </button>
        ))}
      </div>
    </div>
  );
}
