import { useEffect, useState } from "react";
import { openLeague } from "./pc";

/** Riot's own client comes first, and the player has to click Play there. */
const OPENING_TIME = 90_000;

export interface Opener {
  /** From the click until League is there, or until it took too long. */
  opening: boolean;
  /** Why it didn't work. */
  error: string | undefined;
  open: () => void;
}

/** Belongs to the whole window, so another page doesn't make it forget the click. */
export function useOpener(closed: boolean): Opener {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), OPENING_TIME);
    return () => clearTimeout(timer);
  }, [opening]);
  useEffect(() => {
    if (closed) return;
    setOpening(false);
    setError(undefined);
  }, [closed]);
  const open = () => {
    setError(undefined);
    setOpening(true);
    openLeague().catch((why) => {
      setError(String(why));
      setOpening(false);
    });
  };
  return { opening, error, open };
}
