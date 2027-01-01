import { useEffect, useRef } from "react";
import { asGradient, forShader } from "../../../phone/src/valley/covers";
import { type LiveValley, type Shown, addLiveValley } from "../../../phone/src/valley/live";
import type { Art } from "../../../phone/src/valley/looks";
import type { Page } from "./App";
import { coverFor } from "./covers";
import type { View } from "./pc";

/** The window has no test alert, so it doesn't need that one. */
export type PcArt = Exclude<Art, "alert" | "welcome">;

/** The two lights become one as soon as the phone is paired. */
export function artFor(page: Page, { phase, relay }: View["status"], paired = false): PcArt {
  if (page === "pair" && !paired) return "pairing";
  if (phase === "leagueClosed") return "closed";
  if (relay !== "connected") return "lost";
  if (phase === "matchFound") return "match";
  return phase === "inQueue" || phase === "champSelect" ? "queue" : "night";
}

/** The mouse does what tilting does on the phone. */
function followMouse(lean: (x: number, y: number) => void) {
  const page = document.documentElement;
  const move = ({ clientX, clientY }: MouseEvent) =>
    lean((clientX / innerWidth) * 2 - 1, 1 - (clientY / innerHeight) * 2);
  const leave = () => lean(0, 0);
  addEventListener("pointermove", move);
  page.addEventListener("pointerleave", leave);
  return () => {
    removeEventListener("pointermove", move);
    page.removeEventListener("pointerleave", leave);
  };
}

/** The valley behind every page: a picture, with the live one over it. */
interface Props {
  page: Page;
  status: View["status"];
  /** The pairing on this page has worked. */
  paired?: boolean;
  /** Whether the live valley may be there at all. */
  live?: boolean;
  /** It's there, but nothing in it moves. */
  still?: boolean;
}

export function Scene({ page, status, paired, live: moves = true, still = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<LiveValley>(undefined);
  const art = artFor(page, status, paired);
  const cover = coverFor(page, art);
  const shown = useRef<Shown>(undefined);

  useEffect(() => {
    shown.current = { art, cover: forShader(cover), still };
    live.current?.update();
  }, [art, cover, still]);

  useEffect(() => {
    if (!host.current || !moves) return;
    const valley = addLiveValley(host.current, {
      where: "pc",
      shown: () => shown.current ?? { art: "night", cover: forShader([]) },
      follow: followMouse,
    });
    live.current = valley;
    valley.update();
    return () => {
      live.current = undefined;
      valley.remove();
    };
  }, [moves]);

  return (
    <div ref={host} className="scene" data-art={art} aria-hidden="true">
      <div style={{ backgroundImage: asGradient(cover) }} />
    </div>
  );
}
