import { type ReactNode, createContext, useContext } from "react";
import { type LinkStatus, useVarsel } from "../connection/store";
import { Back, Sliders } from "./icons";

/** Null where there are no settings to go to, such as during setup. */
export const OpenSettings = createContext<(() => void) | null>(null);

/** The light in the logo shows the same as the beam in the scene. */
export type Light = "teal" | "gold" | "red" | "none";

const COLORS = { teal: "#5fe3d4", gold: "#ffb84a", red: "#ff7a66" };

function Logo({ light }: { light: Light }) {
  return (
    <svg
      width="23"
      height="23"
      viewBox="0 0 256 256"
      aria-hidden="true"
      className="-mt-1.5 flex-none"
    >
      <g fill="#f4f7fa" opacity={light === "none" ? 0.6 : 1}>
        <path d="M7.9 246 51.8 124 95.8 246Z" />
        <path d="M135.8 246 191.9 90 248.1 246Z" />
      </g>
      {light === "red" && (
        <path
          fill={COLORS.red}
          d="M115.8 6 127.5 76H104.1ZM98.8 108H132.8L138.8 144.1 115.8 208 92.8 144.1Z"
        />
      )}
      {(light === "teal" || light === "gold") && (
        <path fill={COLORS[light]} d="M115.8 6 138.8 144.1 115.8 208 92.8 144.1Z" />
      )}
    </svg>
  );
}

function pill(status: LinkStatus): [dot: string, text: string] {
  switch (status) {
    case "live":
      return ["dot-on", "PC connected"];
    case "connecting":
      return ["dot-off", "Connecting"];
    case "unpaired":
      return ["dot-off", "Not paired"];
    default:
      return ["dot-bad", "PC not connected"];
  }
}

interface Props {
  light: Light;
  status?: LinkStatus | undefined;
  gear: boolean;
  onBack?: (() => void) | undefined;
  /** What's there instead of the status, where there's no PC to talk about. */
  corner?: ReactNode;
}

export function StatusBar({ light, status, gear, onBack, corner }: Props) {
  const linked = useVarsel((varsel) => varsel.status);
  const [dot, text] = pill(status ?? linked);
  const unchecked = useVarsel(({ state }) => state?.early && state.champSelect);
  const watches = useVarsel(({ state }) => state?.watchOnly);
  const note = watches ? "Watch only" : unchecked && "Unchecked patch";
  const openSettings = useContext(OpenSettings);
  return (
    <header className="top">
      {onBack ? (
        <button type="button" className="icon-button -ml-[12px]" aria-label="Back" onClick={onBack}>
          <Back size={23} />
        </button>
      ) : (
        <span className="brand">
          <Logo light={light} />
          Varsel
        </span>
      )}
      {corner ?? (
        <span className="flex items-center gap-1">
          <span role="status" className="link-status">
            <span className={`dot ${dot}`} />
            <span key={text} className="words">
              {text}
              {note && linked === "live" && (
                <small className="block text-xs leading-tight text-gold">{note}</small>
              )}
            </span>
          </span>
          {gear && openSettings && (
            <button
              type="button"
              className="icon-button -mr-[12px]"
              aria-label="Settings"
              onClick={openSettings}
            >
              <Sliders size={21} />
            </button>
          )}
        </span>
      )}
    </header>
  );
}
