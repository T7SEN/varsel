import { useEffect, useState } from "react";

const SHOWS_FOR = 1700;

/** A check that draws itself over the next screen, which works already. The status bar has the
    words for it. */
export function Paired() {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), SHOWS_FOR);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <svg className="done paired" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="29" pathLength="1" />
      <path d="M19 33.5 28.5 43 46 23" pathLength="1" />
    </svg>
  );
}
