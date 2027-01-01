import { type ReactNode, useLayoutEffect } from "react";
import type { LinkStatus } from "../connection/store";
import { leaves } from "../motion";
import type { Art } from "../valley/looks";
import { showValley } from "../valley/valley";
import { useBack } from "./back";
import { useStill } from "./guard";
import { type Light, StatusBar } from "./StatusBar";

const LIGHTS: Record<Art, Light> = {
  night: "teal",
  queue: "teal",
  match: "gold",
  lost: "red",
  closed: "none",
  pairing: "teal",
  alert: "teal",
  welcome: "teal",
};

interface Props {
  art: Art;
  /** Darker, for a screen full of text. */
  dense?: boolean;
  /** What the status bar says while the connection has nothing to do with the screen. */
  status?: LinkStatus;
  /** Whether the player can go to Settings from here. */
  gear?: boolean;
  onBack?: (() => void) | undefined;
  /** Takes the place of the status at the top. */
  corner?: ReactNode;
  /** It opened from a tap, so it doesn't take the end of a double tap for another one. */
  opened?: boolean | "back" | undefined;
  /** Starts higher up, where the most is on screen. */
  full?: boolean;
  /** As tall as the phone, for a list that scrolls inside it. */
  tall?: boolean;
  children: ReactNode;
}

/** A whole screen. What comes after a `Space` goes to the bottom, near the thumb. */
export function Scene(props: Props) {
  const { art, dense, status, gear = true, onBack, corner, opened, full, tall, children } = props;
  useBack(onBack);
  const still = useStill();
  useLayoutEffect(() => showValley(art, dense), [art, dense]);
  return (
    <div
      ref={leaves}
      className={`screen screen-${art} ${tall ? "screen-tall" : ""}`}
      data-from={opened === "back" ? "left" : opened ? "right" : undefined}
    >
      <StatusBar light={LIGHTS[art]} status={status} gear={gear} onBack={onBack} corner={corner} />
      <main
        className={`flex min-h-0 flex-1 flex-col ${full ? "pt-1" : "pt-3.5"}`}
        onClickCapture={opened ? still : undefined}
      >
        {children}
      </main>
    </div>
  );
}

export const Space = () => <div className="space" />;

export function Title({ children, text }: { children: ReactNode; text?: ReactNode }) {
  return (
    <>
      <h1 tabIndex={-1} className="title outline-none">
        {children}
      </h1>
      {text && <p className="lead">{text}</p>}
    </>
  );
}
