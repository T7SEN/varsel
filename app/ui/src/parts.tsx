// What more than one page of the window uses.

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Back, Check, Cross, Pen } from "./icons";
import { renamePhone } from "./pc";
import type { Phone } from "./pc";

/** The title of a page that has another one above it. */
export const Title = ({ children, up, onUp }: { children: string; up: string; onUp: () => void }) => (
  <div className="title">
    <button type="button" className="button" onClick={onUp}>
      <Back size={14} />
      {up}
    </button>
    <h1>{children}</h1>
  </div>
);

/** A line and a smaller one below it. */
export const Fact = ({ title, text, warns }: { title: string; text: string; warns?: boolean }) => (
  <span className="fact">
    <b key={title}>{title}</b>
    <small key={text} className={warns ? "text-gold" : undefined}>
      {text}
    </small>
  </span>
);

/** Something went wrong. It's over the page, so nothing has to move for it. */
export const Alert = ({ children }: { children: string | undefined }) =>
  children ? (
    <p role="alert" className="alert glass">
      {children}
    </p>
  ) : null;

/** It takes the place of an icon. */
export const Spinner = ({ size = 15 }: { size?: number }) => (
  <i className="spinner" style={{ width: size, height: size }} aria-hidden="true" />
);

/** A little phone that shows Varsel. It's lit while it's connected. */
export const Device = ({ on }: { on: boolean }) => (
  <span className="device" data-off={!on || undefined} aria-hidden="true">
    <span className="screen">
      <i />
    </span>
  </span>
);

export const Light = ({ on, children }: { on: boolean; children: string }) => (
  <span className="light" data-off={!on || undefined}>
    <span key={String(on)} className={on ? "dot-on" : "dot-off"} />
    <span key={children} className="words">
      {children}
    </span>
  </span>
);

interface IconButtonProps {
  name: string;
  icon: ReactNode;
  className?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onClick: () => void;
}

export const IconButton = ({ name, icon, className = "", ...rest }: IconButtonProps) => (
  <button type="button" className={`icon ${className}`} aria-label={name} title={name} {...rest}>
    {icon}
  </button>
);

/** The longest name that Varsel keeps. */
const LONGEST = 40;

interface Naming {
  /** The name, or where to type another. */
  name: ReactNode;
  /** The buttons for it. */
  buttons: ReactNode;
  typing: boolean;
}

/** A phone's name, which the player can change. */
export function useName(
  { id, name }: Pick<Phone, "id" | "name">,
  onError: (why: string | undefined) => void,
  others?: ReactNode,
): Naming {
  const [typed, setTyped] = useState<string>();
  /** The button that was pressed goes away, and the keyboard carries on with this one. */
  const [cameBack, setCameBack] = useState(false);
  const typing = typed !== undefined;
  const end = () => {
    setTyped(undefined);
    setCameBack(true);
    onError(undefined);
  };
  const save = async () => {
    if (!typed?.trim() || typed === name) return end();
    try {
      await renamePhone(id, typed);
      end();
    } catch (why) {
      onError(String(why));
    }
  };
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!typing) return;
    box.current?.focus();
    box.current?.select();
  }, [typing]);
  if (typing) {
    return {
      typing,
      name: (
        <input
          ref={box}
          className="name"
          aria-label="Name"
          maxLength={LONGEST}
          value={typed}
          onChange={({ target }) => setTyped(target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            // Or Enter would press the button that comes back and has the focus then.
            event.preventDefault();
            if (event.key === "Enter") void save();
            else end();
          }}
        />
      ),
      buttons: (
        <span key="typing" className="icons">
          <IconButton name="Save" icon={<Check />} className="icon-main" onClick={() => void save()} />
          <IconButton name="Cancel" icon={<Cross />} onClick={end} />
        </span>
      ),
    };
  }
  return {
    typing,
    name: (
      <b key={name} dir="auto" title={name} className="words">
        {name}
      </b>
    ),
    buttons: (
      <span key="name" className="icons">
        <IconButton
          name={`Rename ${name}`}
          icon={<Pen />}
          autoFocus={cameBack}
          onClick={() => setTyped(name)}
        />
        {others}
      </span>
    ),
  };
}
