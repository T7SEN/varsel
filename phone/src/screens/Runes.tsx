import { sendCommand } from "../connection/commands";
import { Problem, useTap } from "../parts/Problem";
import { Add, Check, Pencil } from "../parts/icons";
import { LANES } from "../parts/lanes";
import { PagePicture, isAmong, pageNow, runeOf, runesNow } from "../parts/runes";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RunePageView } from "../protocol/generated/RunePageView";
import type { Runes as Nine } from "../protocol/generated/Runes";
import { sameRunes } from "../runes";

interface Props {
  state: RemoteState;
  champion: ChampionView | undefined;
  /** For a pick in the lobby. The runes go into it, and the player's pages stay as they are. */
  into?: Into;
  /** Without a page, it's a new one, or the runes of the pick. */
  onEdit: (page?: RunePageView) => void;
}

interface Into {
  now: Nine | null;
  off: boolean;
  onUse: (runes: Nine) => void;
}

/** What League recommends, and the player's own pages. */
export function Runes({ state, champion, into, onEdit }: Props) {
  const { runes, runeBook: book, actions } = state;
  const tap = useTap();
  const now = into ? (into.now ?? undefined) : runesNow(tap, state);
  const current = into
    ? runes.pages.find((page) => into.now && sameRunes(page.runes, into.now))?.id
    : pageNow(tap, state);
  const recommended = !into && actions.runesUse === "offThisPatch" ? [] : runes.recommended;
  const use = into?.onUse ?? ((value: Nine) => void sendCommand({ action: "runesUse", value }));
  const edits = actions.runesSave !== "offThisPatch" && book.trees.length > 0;
  // League makes a page out of a card. It's the same thing, so it isn't there twice.
  const pages = runes.pages.filter(
    (page) => !(page.recommended && isAmong(page.runes, recommended)),
  );
  const lane = runes.recommendedLane && LANES[runes.recommendedLane].name;
  return (
    <>
      <div className="roll">
        {champion && recommended.length > 0 && (
          <section>
            <div className="pool-title">
              <h2>
                Recommended for {champion.name}
                {lane && `, ${lane}`}
              </h2>
            </div>
            <div className="recommended">
              {recommended.map((one) => (
                <button
                  key={`${one.tree} ${one.second} ${one.picks.join()}`}
                  type="button"
                  aria-pressed={now !== undefined && sameRunes(one, now)}
                  disabled={into ? into.off : actions.runesUse !== "ready"}
                  onClick={() => {
                    if (!now || !sameRunes(one, now)) use(one);
                  }}
                >
                  <PagePicture book={book} runes={one} />
                  {runeOf(book, one.picks[0] ?? 0)?.name}
                </button>
              ))}
            </div>
          </section>
        )}
        {(pages.length > 0 || (!into && edits)) && (
          <section>
            <div className="pool-title">
              <h2>Your pages</h2>
              {!into && edits && (
                <button
                  type="button"
                  className="icon-button text-teal"
                  aria-label="New page"
                  disabled={!runes.hasRoom}
                  onClick={() => onEdit()}
                >
                  <Add size={21} />
                </button>
              )}
            </div>
            {!into && edits && !runes.hasRoom && (
              <p className="rune-note">All your page slots are taken.</p>
            )}
            <ul className="list">
              {pages.map((page) => (
                <li key={page.id} className="page">
                  <button
                    type="button"
                    className="page-pick"
                    aria-label={page.valid ? page.name : `${page.name}, needs fixing`}
                    aria-pressed={page.id === current}
                    disabled={!page.valid || (into ? into.off : actions.runesPick !== "ready")}
                    onClick={() => {
                      if (page.id === current) return;
                      if (into) into.onUse(page.runes);
                      else sendCommand({ action: "runesPick", value: page.id });
                    }}
                  >
                    <PagePicture book={book} runes={page.runes} />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate">{page.name}</b>
                      {!page.valid && <small>Needs fixing</small>}
                    </span>
                    {page.id === current && <Check size={20} className="tick text-teal" />}
                  </button>
                  {!into && edits && page.canEdit && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Edit ${page.name}`}
                      onClick={() => onEdit(page)}
                    >
                      <Pencil size={19} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <Problem tap={tap} />
      {into && book.trees.length > 0 && (
        <button
          type="button"
          className="action action-quiet"
          disabled={into.off}
          onClick={() => onEdit()}
        >
          Edit these runes
        </button>
      )}
    </>
  );
}
