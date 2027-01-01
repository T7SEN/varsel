import type { ReactNode } from "react";

interface Step {
  text: string;
  /** What to look for. */
  picture?: ReactNode;
}

/** A few things to do in order. */
export const Guide = ({ steps }: { steps: Step[] }) => (
  <ol className="list guide">
    {steps.map(({ text, picture }, place) => (
      <li key={text}>
        <b>{place + 1}</b>
        <span className="words">{text}</span>
        {picture && <span className="guide-picture">{picture}</span>}
      </li>
    ))}
  </ol>
);
