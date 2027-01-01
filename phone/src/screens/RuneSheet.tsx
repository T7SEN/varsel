// The runes on a sheet: the pages, one page with all of its runes, and the trees for it.

import { type ReactNode, useState } from "react";
import { useKept } from "../kept";
import { Sheet } from "../parts/Sheet";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RunePageView } from "../protocol/generated/RunePageView";
import type { Runes as Nine } from "../protocol/generated/Runes";
import { type Draft, PageName, RunePage, Trees, draftOf } from "./RunePage";
import { Runes } from "./Runes";

interface Props {
  state: RemoteState;
  champion: ChampionView | undefined;
  /** The page the player is changing. */
  editing: { draft: Draft | null; setDraft: (draft: Draft | null) => void; save: () => void };
  /** For a pick in the lobby. The runes go into it, and the player's pages stay as they are. */
  into?: { now: Nine | null; off: boolean; onUse: (runes: Nine) => void };
  /** Where a new page starts. It's what the player has now, unless a pick says otherwise. */
  start?: (page?: RunePageView) => Draft;
  onClose: () => void;
  /** Below everything, such as a request that can't wait. */
  children?: ReactNode;
}

export function RuneSheet(props: Props) {
  const { state, champion, editing, into, onClose, children } = props;
  const { start = (page) => draftOf(state, page) } = props;
  const { draft, setDraft, save } = editing;
  /** Which tree of the page the player is choosing. */
  const [tree, setTree] = useKept<"tree" | "second" | null>("rune tree", null);
  const [cameBack, setCameBack] = useState(false);
  const go = (then: () => void, back = false) => {
    setCameBack(back);
    then();
  };
  const level = draft ? (tree ? "trees" : "page") : "pages";
  const title = !draft
    ? "Runes"
    : tree
      ? tree === "tree"
        ? "First tree"
        : "Second tree"
      : draft.name;
  const back = tree ? () => go(() => setTree(null), true) : () => go(() => setDraft(null), true);
  return (
    <Sheet
      title={title}
      tall
      below
      head={level === "page" && !into && draft && <PageName draft={draft} onChange={setDraft} />}
      onBack={draft ? back : undefined}
      onClose={onClose}
    >
      {() => (
        <div key={level} className="level" data-from={cameBack ? "left" : draft ? "right" : undefined}>
          {!draft && (
            <Runes
              state={state}
              champion={champion}
              {...(into && { into })}
              onEdit={(page) => go(() => setDraft(start(page)))}
            />
          )}
          {draft && tree && (
            <Trees
              book={state.runeBook}
              draft={draft}
              place={tree}
              onPick={(next) => {
                setDraft(next);
                back();
              }}
            />
          )}
          {draft && !tree && (
            <RunePage
              state={state}
              draft={draft}
              {...(into && { into })}
              onChange={setDraft}
              onSave={() => go(save, true)}
              onTree={(place) => go(() => setTree(place))}
            />
          )}
          {children}
        </div>
      )}
    </Sheet>
  );
}
