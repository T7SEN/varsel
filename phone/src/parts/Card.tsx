import type { ReactNode } from "react";
import { leaves } from "../motion";

interface Props {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  /** On the right side. */
  end?: ReactNode;
  look?: "plain" | "warning" | "answer" | "alerts";
  role?: "alert" | "status";
}

export function Card({ icon, title, children, end, look = "plain", role }: Props) {
  return (
    <div ref={leaves} className={`card card-${look}`} role={role}>
      {icon}
      <div className="card-words">
        <p className="card-title">{title}</p>
        {children && <p className="card-text">{children}</p>}
      </div>
      {end}
    </div>
  );
}

/** A ring that turns while Varsel waits. The words next to it say what for. */
export const Spinner = () => <span className="spinner" aria-hidden="true" />;

/** What a switch has on its right side. It says where it was until League confirms a change. */
export const Toggle = ({ sending }: { sending: boolean }) =>
  sending ? (
    <span className="switch-waits">
      <Spinner />
    </span>
  ) : (
    <span className="switch" />
  );

export const Reconnecting = () => (
  <p className="reconnecting">
    <Spinner /> Trying to reconnect
  </p>
);
