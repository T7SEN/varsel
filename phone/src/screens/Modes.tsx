import { useState } from "react";
import { sendCommand } from "../connection/commands";
import { useVarsel } from "../connection/store";
import { Spinner } from "../parts/Card";
import { ModeIcon } from "../parts/ModeIcon";
import { useTap } from "../parts/Problem";
import { Sheet } from "../parts/Sheet";
import { SECTIONS, aboutMode } from "../parts/modes";
import type { ModeView } from "../protocol/generated/ModeView";
import type { RemoteState } from "../protocol/generated/RemoteState";

/** Whether the player is choosing a mode, for the screens they can do that from. */
export function useModes() {
  const status = useVarsel(({ state }) => state?.actions.lobbyMode);
  const tap = useTap();
  const [wanted, setWanted] = useState(false);
  const [sent, setSent] = useState(false);
  const sending = tap?.action === "lobbyMode" && tap.phase === "sending";
  const settled = sent && !sending;
  // It doesn't come back by itself when the mode can be changed again.
  if (wanted && (settled || (status !== "ready" && !sending))) {
    close();
  }
  function close() {
    setWanted(false);
    setSent(false);
  }
  return {
    status,
    choosing: wanted,
    open: () => setWanted(true),
    close,
    choose: (queue: number) => {
      sendCommand({ action: "lobbyMode", value: queue });
      setSent(true);
    },
  };
}

interface Props {
  state: RemoteState;
  onChoose: (queue: number) => void;
  onClose: () => void;
}

/** Every mode League offers now. */
export function Modes({ state, onChoose, onClose }: Props) {
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const opening = sending && tap.action === "lobbyMode" ? tap.value : null;
  const now = state.lobby?.queue;
  const mode = (one: ModeView, close: () => void) => (
    <Mode
      key={one.queue}
      mode={one}
      chosen={one.queue === now}
      opening={one.queue === opening}
      disabled={sending}
      onClick={() => (one.queue === now ? close() : onChoose(one.queue))}
    />
  );
  return (
    <Sheet title="Choose a mode" onClose={onClose}>
      {(close) =>
        SECTIONS.map(([section, name]) => {
          const modes = state.league.modes.filter((one) => one.section === section);
          if (modes.length === 0) return null;
          return (
            <section key={section} aria-label={name}>
              <h3 className="section-title">{name}</h3>
              <div className="modes">{modes.map((one) => mode(one, close))}</div>
            </section>
          );
        })
      }
    </Sheet>
  );
}

interface ModeProps {
  mode: ModeView;
  /** The lobby has it now. */
  chosen: boolean;
  opening: boolean;
  disabled: boolean;
  onClick: () => void;
}

function Mode({ mode, chosen, opening, disabled, onClick }: ModeProps) {
  const { icon, name, text } = aboutMode(mode);
  const about = opening ? "Opening" : text;
  return (
    <button
      type="button"
      className="mode"
      aria-pressed={chosen}
      disabled={disabled}
      data-sending={opening || undefined}
      onClick={onClick}
    >
      <span className="mode-icon">
        {opening ? <Spinner /> : <ModeIcon art={icon} chosen={chosen} size={32} />}
      </span>
      <span className="min-w-0">
        <b>{name}</b>
        {about && <small>{about}</small>}
      </span>
    </button>
  );
}
