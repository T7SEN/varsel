// The link behind an alert. For a match it's `#/match?moment=<id>&pc=<id>`, and on Android also
// `&do=accept` or `&do=decline`. The others only say which PC sent them: `#/pc?pc=<id>`.

export interface MatchLink {
  /** Empty when it isn't about a match. */
  moment: string;
  /** The PC that sent the alert. */
  pc: string | null;
  /** What the player tapped on the alert. Null for the alert itself. */
  answer: "readyAccept" | "readyDecline" | null;
}

const ANSWERS = new Map([
  ["accept", "readyAccept"],
  ["decline", "readyDecline"],
] as const);

export function readMatchLink(hash: string): MatchLink | null {
  const [path, query] = hash.split("?");
  const parts = new URLSearchParams(query);
  if (path === "#/pc") return { moment: "", pc: parts.get("pc"), answer: null };
  if (path !== "#/match") return null;
  const answer = ANSWERS.get(parts.get("do") as "accept" | "decline") ?? null;
  return { moment: parts.get("moment") ?? "", pc: parts.get("pc"), answer };
}

let hear: ((link: MatchLink) => void) | null = null;
/** What the player tapped while the app was still loading. */
let early: MatchLink | null = null;

/** The worker tells an open page about a tapped alert. Call this before anything slow. */
export function listenForAlerts() {
  const { serviceWorker } = navigator;
  serviceWorker?.addEventListener?.("message", ({ data }) => {
    const link = readMatchLink(String(data));
    if (link && hear) hear(link);
    else early = link ?? early;
  });
  serviceWorker?.startMessages?.();
}

/** Runs until the function it returns is called. */
export function onMatchLink(listener: (link: MatchLink) => void): () => void {
  hear = listener;
  if (early) listener(early);
  early = null;
  return () => {
    if (hear === listener) hear = null;
  };
}

/** Takes the link out of the address bar, so opening the page again doesn't answer again. */
export function takeMatchLink(): MatchLink | null {
  const link = readMatchLink(location.hash);
  if (link) history.replaceState(history.state, "", location.pathname + location.search);
  return link;
}
