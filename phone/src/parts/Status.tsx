import type { ReactNode } from "react";
import { leaves } from "../motion";
import { Computer } from "./icons";

interface StatusProps {
  picture: ReactNode;
  title: string;
  text: string;
  /** On the right side. */
  end?: ReactNode;
}

/** What Varsel waits for, in the same place on every screen. */
export const Status = ({ picture, title, text, end }: StatusProps) => (
  <div ref={leaves} role="status" className="card status">
    {picture}
    <span key={`${title} ${text}`} className="card-words words">
      <b className="card-title">{title}</b>
      <small className="card-text">{text}</small>
    </span>
    {end}
  </div>
);

export const Ring = ({ children }: { children: ReactNode }) => (
  <span className="status-ring">{children}</span>
);

interface PcProps {
  name: string;
  end?: ReactNode;
  children: string;
}

export const Pc = ({ name, end, children }: PcProps) => (
  <Status
    picture={
      <Ring>
        <Computer size={21} />
      </Ring>
    }
    title={name}
    text={children}
    end={end}
  />
);
