import type { ReactNode } from "react";
import { opens } from "./guard";

interface Props {
  look?: "main" | "quiet";
  /** Submits the form it's in when there's no `onClick`. */
  onClick?: () => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Before the words. */
  icon?: ReactNode;
  opensSheet?: boolean;
  children: ReactNode;
}

/** For everything the phone does itself. `ActionButton` is for what League does. */
export function Button(props: Props) {
  const { look = "main", onClick, disabled, autoFocus, icon, opensSheet, children } = props;
  return (
    <button
      type={onClick ? "button" : "submit"}
      className={`action action-${look}`}
      aria-haspopup={opensSheet ? "dialog" : undefined}
      onClick={opensSheet && onClick ? opens(onClick) : onClick}
      disabled={disabled}
      autoFocus={autoFocus}
    >
      {icon}
      {children}
    </button>
  );
}
