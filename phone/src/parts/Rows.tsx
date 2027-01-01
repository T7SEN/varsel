// The lines of Settings: a heading, switches, and what opens something.

import type { ReactNode } from "react";
import { opens } from "./guard";
import { Arrow } from "./icons";

/** Names what comes below it. `end` is a button for all of that. */
export const Section = ({ children, end }: { children: ReactNode; end?: ReactNode }) => (
  <div className="section-head">
    <h2>{children}</h2>
    {end}
  </div>
);

interface SwitchProps {
  name: string;
  text?: string | undefined;
  on: boolean;
  /** It belongs to the switch above it. */
  sub?: boolean;
  disabled?: boolean;
  opensSheet?: boolean;
  onClick: () => void;
}

export const SwitchRow = ({ name, text, on, sub, disabled, opensSheet, onClick }: SwitchProps) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={name}
    aria-description={text}
    className={`row ${sub ? "row-sub" : ""}`}
    disabled={disabled}
    onClick={opensSheet ? opens(onClick) : onClick}
  >
    <Words name={name} text={text} />
    <span className="switch" />
  </button>
);

interface LinkProps {
  name: string;
  text?: string;
  icon?: ReactNode;
  autoFocus?: boolean;
  opensSheet?: boolean;
  onClick: () => void;
}

export const LinkRow = ({ name, text, icon, autoFocus, opensSheet, onClick }: LinkProps) => (
  <button
    type="button"
    className="row"
    aria-label={name}
    aria-description={text}
    aria-haspopup={opensSheet ? "dialog" : undefined}
    autoFocus={autoFocus}
    onClick={opensSheet ? opens(onClick) : onClick}
  >
    {icon}
    <Words name={name} text={text} />
    <Arrow size={18} />
  </button>
);

const Words = ({ name, text }: { name: string; text?: string | undefined }) => (
  <span className="row-words">
    <b>{name}</b>
    {text && <small>{text}</small>}
  </span>
);
