import { useState } from "react";
import { openFavorite } from "../connection/commands";
import { currentTitle, leaves } from "../motion";
import { AlertsOff } from "../parts/AlertsOff";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { ModeIcon } from "../parts/ModeIcon";
import { LaneWords } from "../parts/Player";
import { Problem, useTap } from "../parts/Problem";
import { Removed } from "../parts/Removed";
import { Scene, Space, Title } from "../parts/Scene";
import { type Favorite, lanesText, toggleFavorite, useFavorites } from "../parts/favorites";
import { type Guard, useStill } from "../parts/guard";
import { Arrow, Check, Pencil, Star, Trash } from "../parts/icons";
import { aboutMode } from "../parts/modes";
import { useGlide } from "../parts/useGlide";
import type { RemoteState } from "../protocol/generated/RemoteState";

interface Props {
  state: RemoteState;
  onModes: () => void;
  guard: Guard;
}

/** There's no lobby, and the player can open one from here. */
export function Home({ state, onModes, guard }: Props) {
  const favorites = useFavorites();
  const [editing, setEditing] = useState(false);
  const tap = useTap();
  const list = useGlide();
  // The next favorite moves up under the finger that removed one.
  const still = useStill(`${editing} ${favorites.length}`);
  const some = favorites.length > 0;
  if (editing && !some) setEditing(false);
  return (
    <Scene art="night">
      <Title text={some ? "Tap a favorite, or choose a mode." : "Choose a mode to open a lobby."}>
        What are you playing?
      </Title>
      <div className="news">
        <Removed state={state} />
        <Problem tap={tap} />
      </div>
      <Space />
      <div className="grid grid-cols-1 gap-3">
        <AlertsOff />
        {some ? (
          <section ref={leaves} aria-label="Favorites" className="glass">
            <div className="glass-head glass-head-tall">
              <h2>Favorites</h2>
              <button
                type="button"
                className={`icon-button ${editing ? "text-teal" : "text-soft"}`}
                aria-label={editing ? "Done" : "Edit favorites"}
                onClick={guard(() => setEditing(!editing))}
              >
                {editing ? <Check size={19} /> : <Pencil size={19} />}
              </button>
            </div>
            <ul ref={list} onClickCapture={still}>
              {favorites.map((favorite) => (
                <li key={`${favorite.queue} ${lanesText(favorite, " ")}`} ref={leaves}>
                  <Row
                    favorite={favorite}
                    offered={state.league.modes.some(({ queue }) => queue === favorite.queue)}
                    guard={guard}
                    editing={editing}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <Card icon={<Star />} title="Save modes you play a lot">
            Tap the star in a lobby. They show up here.
          </Card>
        )}
        <Button onClick={guard(onModes)} disabled={tap?.phase === "sending"} opensSheet>
          Choose a mode
        </Button>
      </div>
    </Scene>
  );
}

interface RowProps {
  favorite: Favorite;
  /** Whether League lets the player choose this mode now. */
  offered: boolean;
  guard: Guard;
  editing: boolean;
}

function Row({ favorite, offered, guard, editing }: RowProps) {
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = sending && tap.favorite === favorite;
  const { icon, name, text } = aboutMode(favorite);
  const { lanes: picked } = favorite;
  const lanes = picked && <LaneWords lanes={[picked.first, picked.second]} />;
  const about = mine ? "Opening" : offered || editing ? (lanes ?? text) : "Not available now";
  const inside = (
    <>
      <span className="favorite-icon">
        {mine ? <Spinner /> : <ModeIcon art={icon} chosen={false} size={32} />}
      </span>
      <span className="row-words">
        <b>{name}</b>
        {about && <small>{about}</small>}
      </span>
    </>
  );
  if (editing) {
    const spoken = lanesText(favorite, " and ");
    return (
      <div className="favorite">
        {inside}
        <button
          type="button"
          className="icon-button -mr-[10px] text-danger"
          aria-label={`Remove ${name}${spoken && `, ${spoken}`}`}
          onClick={() => {
            toggleFavorite(favorite);
            currentTitle()?.focus({ preventScroll: true });
          }}
        >
          <Trash size={20} />
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="favorite"
      disabled={!offered || sending}
      data-sending={mine || undefined}
      onClick={guard(() => openFavorite(favorite))}
    >
      {inside}
      {offered && !mine && <Arrow size={19} className="text-teal" />}
    </button>
  );
}
