// What this phone did in the last week, for a report the player can send. The PC gets it too, so
// a report from either side has both.
//
// Nothing private goes in: no names, no IDs, no addresses, and of a tap only which button it was.

import { tellPc } from "./connection/commands";
import { type LinkStatus, type PendingCommand, getVarsel, onVarsel } from "./connection/store";
import type { Action } from "./protocol/generated/Action";
import type { AboutPhone, PhoneEntry } from "./report";
import { readSaved, save } from "./saved";
import { onIphone, phoneName } from "./setup/platform";

const KEY = "log";
/** Up to which entry each PC has them. */
const SENT = "log-sent";
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MOST = 1000;
const SAVE_AFTER = 300;
/** Entries go to the PC together, because every message counts against the server's daily limit. */
const SEND_AFTER = 10_000;
const MOST_AT_ONCE = 50;
/** A freeze the player can feel, in milliseconds. */
const FREEZE = 250;

const run = Math.random().toString(36).slice(2, 8);
let count = 0;
let entries: PhoneEntry[] | null = null;
let saving: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function read<T>(key: string, otherwise: T): T {
  try {
    return (JSON.parse(readSaved(key) ?? "null") as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
}

/** Everything of the last week, the oldest first. */
export function phoneLog(): PhoneEntry[] {
  entries ??= read<PhoneEntry[]>(KEY, []);
  const since = Date.now() - WEEK;
  entries = entries.filter(({ at }) => at >= since).slice(-MOST);
  return entries;
}

function saveNow() {
  clearTimeout(saving);
  saving = undefined;
  save(KEY, JSON.stringify(phoneLog()));
}

export function note(kind: string, more: Omit<PhoneEntry, "id" | "at" | "kind"> = {}) {
  const all = phoneLog();
  const at = Math.max(Date.now(), (all.at(-1)?.at ?? 0) + 1);
  count += 1;
  all.push({ id: `${run}-${count}`, at, kind, ...more });
  if (more.bad) saveNow();
  else saving ??= setTimeout(saveNow, SAVE_AFTER);
  for (const listener of listeners) listener();
}

/** Only for tests. */
export function forgetLog() {
  clearTimeout(saving);
  saving = undefined;
  entries = [];
  saveNow();
  save(SENT, "{}");
}

// What this phone is.

const BROWSERS: [name: string, mark: RegExp][] = [
  ["Samsung Internet", /SamsungBrowser\/([\d.]+)/],
  ["Edge", /Edg(?:A|iOS)?\/([\d.]+)/],
  ["Opera", /OPR\/([\d.]+)/],
  ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/],
  ["Chrome", /(?:Chrome|CriOS)\/([\d.]+)/],
  ["Safari", /Version\/([\d.]+)/],
];

function system(): string {
  if (onIphone()) return /iPhone|iPod/.test(navigator.userAgent) ? "iPhone" : "iPad";
  if (/Android/.test(navigator.userAgent)) return "Android";
  return "a computer";
}

export async function aboutPhone(): Promise<AboutPhone> {
  const { userAgent, language, hardwareConcurrency } = navigator;
  const found = BROWSERS.find(([, mark]) => mark.test(userAgent));
  const { connection } = navigator as { connection?: { effectiveType?: string } };
  return {
    varsel: __VERSION__,
    browser: found?.[0] ?? "Another browser",
    version: found?.[1].exec(userAgent)?.[1] ?? "",
    system: system(),
    systemVersion: /(?:Android |OS )([\d._]+)/.exec(userAgent)?.[1] ?? "",
    model: await phoneName(),
    screen: `${window.innerWidth}x${window.innerHeight}`,
    pixelRatio: window.devicePixelRatio,
    processors: hardwareConcurrency,
    language,
    installed: window.matchMedia("(display-mode: standalone)").matches,
    lessMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    alerts: window.Notification?.permission ?? "none",
    network: connection?.effectiveType ?? "unknown",
  };
}

// What gets written down.

/** The same names as in the PC's log. */
const NAMES: Record<Action, string> = {
  queueStart: "Find match",
  queueCancel: "Cancel queue",
  readyAccept: "Accept",
  readyDecline: "Decline",
  lobbyReturn: "Back to lobby",
  lobbyMode: "Change mode",
  lobbyLanes: "Change lanes",
  lobbyLeave: "Leave lobby",
  lobbyOpen: "Open to friends",
  lobbyInvite: "Invite",
  lobbyInviteName: "Invite by Riot ID",
  lobbyPicks: "Swiftplay picks",
  lobbyKick: "Kick",
  lobbyPromote: "Make leader",
  lobbyPermit: "Allow to invite",
  inviteAccept: "Join",
  inviteDecline: "Decline invite",
  champSelectSelect: "Select champion",
  champSelectBan: "Ban",
  champSelectLock: "Lock in",
  champSelectTake: "Take champion",
  champSelectSpells: "Change spells",
  champSelectSkin: "Change skin",
  swapAsk: "Ask for a swap",
  swapAccept: "Accept swap",
  swapDecline: "Decline swap",
  swapCancel: "Cancel swap",
  runesPick: "Pick rune page",
  runesUse: "Use runes",
  runesSave: "Save rune page",
  runesDelete: "Delete rune page",
};

const STATUS: Partial<Record<LinkStatus, { text: string; bad?: true }>> = {
  live: { text: "Phone connected to the PC" },
  lost: { text: "Phone lost its connection", bad: true },
  pcOffline: { text: "Phone can't reach the PC", bad: true },
  updateNeeded: { text: "One side needs an update", bad: true },
  replaced: { text: "Varsel was opened in another window" },
  relayFull: { text: "Phone was told that Varsel's server is full", bad: true },
  unpaired: { text: "This phone isn't paired" },
};

/** While a phone pairs again, the PC has let go of it for a moment. That's not worth reading. */
const PAIRS_AGAIN = 3000;

function noteTap({ id, action, phase, reason }: PendingCommand, before: PendingCommand | null) {
  const name = NAMES[action];
  if (before?.id !== id) note("tap", { text: `${name} tapped on the phone`, data: { action } });
  if (phase === "sending" || (before?.id === id && before.phase === phase)) return;
  const data = { action, phase, ...(reason && { reason }) };
  if (phase === "confirmed") return note("tap", { data });
  const how = phase === "refused" ? "was refused" : "got no answer on the phone";
  note("tap", { text: `${name} ${how}`, bad: true, data });
}

/** Only where it happened. The message could hold anything. */
export function noteError(error: unknown) {
  const { name, stack } = error instanceof Error ? error : { name: typeof error, stack: "" };
  const places = [...(stack ?? "").matchAll(/([\w.-]+\.[jt]sx?):(\d+):(\d+)/g)];
  const stackData = places.slice(0, 12).map((place) => place.slice(1).join(":"));
  note("error", { text: "The phone app had an error", bad: true, data: { name, at: stackData } });
}

function watchFreezes() {
  if (!PerformanceObserver.supportedEntryTypes?.includes("longtask")) return;
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) {
      if (duration >= FREEZE) note("freeze", { data: { ms: Math.round(duration) } });
    }
  }).observe({ type: "longtask" });
}

/** Writes down everything from here on. */
export function startLog(): () => void {
  let before = getVarsel();
  let unpaired: ReturnType<typeof setTimeout> | undefined;
  const noteStatus = (status: LinkStatus) => {
    clearTimeout(unpaired);
    const data = { status };
    if (status !== "unpaired") return note("connection", { ...STATUS[status], data });
    note("connection", { data });
    unpaired = setTimeout(() => note("connection", { ...STATUS.unpaired, data }), PAIRS_AGAIN);
  };
  const stop = onVarsel(() => {
    const now = getVarsel();
    const [was, tapped] = [before, now.pending];
    before = now;
    if (now.status !== was.status) noteStatus(now.status);
    if (tapped && tapped !== was.pending) noteTap(tapped, was.pending);
  });
  const failed = ({ error }: ErrorEvent) => noteError(error);
  const rejected = ({ reason }: PromiseRejectionEvent) => noteError(reason);
  const looked = () => {
    note("screen", { data: { visible: document.visibilityState === "visible" } });
    if (document.visibilityState === "hidden") saveNow();
  };
  const network = () => note("network", { data: { online: navigator.onLine } });
  window.addEventListener("error", failed);
  window.addEventListener("unhandledrejection", rejected);
  document.addEventListener("visibilitychange", looked);
  window.addEventListener("online", network);
  window.addEventListener("offline", network);
  if (typeof PerformanceObserver !== "undefined") watchFreezes();
  note("app", { text: "Varsel opened on the phone", data: { varsel: __VERSION__ } });
  return () => {
    stop();
    clearTimeout(unpaired);
    window.removeEventListener("error", failed);
    window.removeEventListener("unhandledrejection", rejected);
    document.removeEventListener("visibilitychange", looked);
    window.removeEventListener("online", network);
    window.removeEventListener("offline", network);
  };
}

/** Passes the log on to this PC while the phone is connected to it. */
export function passLog(pc: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let live = false;
  const send = () => {
    timer = undefined;
    const sent = read<Record<string, number>>(SENT, {});
    const last = sent[pc] ?? 0;
    const now = Date.now();
    const next = phoneLog().filter(({ at }) => at > last).slice(0, MOST_AT_ONCE);
    const end = next.at(-1);
    if (!end) return;
    const notes = next.map(({ id, at, kind, text, bad, data }) => ({
      id,
      agoMs: Math.max(0, now - at),
      kind,
      text: text ?? null,
      bad: bad ?? false,
      data: data ?? null,
    }));
    if (!tellPc({ type: "notes", notes })) return;
    save(SENT, JSON.stringify({ ...sent, [pc]: end.at }));
    if (next.length === MOST_AT_ONCE) timer = setTimeout(send, 200);
  };
  const later = () => {
    if (live) timer ??= setTimeout(send, SEND_AFTER);
  };
  const changed = () => {
    const now = getVarsel().status === "live";
    if (now === live) return;
    live = now;
    clearTimeout(timer);
    timer = undefined;
    if (!live) return;
    timer = setTimeout(send, 1000);
    // A PC that was just started doesn't know what this phone is.
    void aboutPhone().then((data) => {
      const about = { id: `${run}-about`, agoMs: 0, kind: "about", text: null, bad: false, data };
      tellPc({ type: "notes", notes: [about] });
    });
  };
  const stop = onVarsel(changed);
  listeners.add(later);
  changed();
  return () => {
    stop();
    listeners.delete(later);
    clearTimeout(timer);
  };
}
