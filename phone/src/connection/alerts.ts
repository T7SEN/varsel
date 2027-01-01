// This phone's alerts. They are on when the browser has an address for them. Varsel also saves
// which kinds the player turned off.

import { readSaved, save } from "../saved";
import type { PushAddress } from "../protocol/generated/PushAddress";
import { tellPc } from "./commands";

const SECOND = 1000;
/** For the worker, which downloads the whole app when it's new. */
const WORKER_TIME = 30 * SECOND;
const CONFIG_TIME = 10 * SECOND;

/** The PC this phone talks to. */
let pc = "";
export const alertsFor = (id: string) => void (pc = id);

/** On an iPhone, only the installed app can. */
export const canAlert = () =>
  Boolean(navigator.serviceWorker) && Boolean(window.PushManager) && Boolean(window.Notification);

async function subscription(): Promise<PushSubscription | null> {
  if (!canAlert() || Notification.permission !== "granted") return null;
  const worker = await navigator.serviceWorker.getRegistration();
  return (await worker?.pushManager.getSubscription()) ?? null;
}

export const alertsAreOn = async () => (await subscription()) !== null;

/** The phone asks the player, so this has to come straight from a tap. */
export async function turnOnAlerts(): Promise<"on" | "blocked" | "closed" | "failed"> {
  const answer = await Notification.requestPermission();
  if (answer !== "granted") return answer === "denied" ? "blocked" : "closed";
  try {
    await subscribe();
  } catch {
    // The player hears about it and can try again.
    save(OWED, "");
    save(ON, "");
    return "failed";
  }
  await tellAlerts();
  return "on";
}

/** For alerts that stopped working. If it fails, the next connection tries again. */
export async function turnOnAgain() {
  const answer = await turnOnAlerts();
  if (answer === "failed") save(ON, "yes");
  return answer;
}

async function subscribe() {
  const config = await fetch("/config.json", { signal: AbortSignal.timeout(CONFIG_TIME) });
  const { pushKey }: { pushKey: string } = await config.json();
  const worker = await navigator.serviceWorker.register("/sw.js");
  await works(worker);
  const { pushManager } = worker;
  save(OWED, "yes");
  // One made with another key can't be used, and it stops a new one.
  await (await pushManager.getSubscription())?.unsubscribe();
  await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey });
  save(OWED, "");
  save(ON, "yes");
}

const KINDS = ["matchFound", "invites", "turns"] as const;
export type AlertChoice = (typeof KINDS)[number];
type Wanted = Record<AlertChoice, boolean>;
const NONE: Wanted = { matchFound: false, invites: false, turns: false };
const UNWANTED = "alertsUnwanted";

/** What this phone wants to hear about while its alerts are on. A new phone wants everything. */
export function wantedAlerts(): Wanted {
  const unwanted = (readSaved(UNWANTED) ?? "").split(" ");
  const wants = (kind: AlertChoice) => !unwanted.includes(kind);
  return { matchFound: wants("matchFound"), invites: wants("invites"), turns: wants("turns") };
}

export async function wantAlert(kind: AlertChoice, on: boolean) {
  const wanted = { ...wantedAlerts(), [kind]: on };
  save(UNWANTED, KINDS.filter((one) => !wanted[one]).join(" "));
  await tellAlerts();
}

/** Set while the old address is gone and there's no new one, so alerts can't stay off unnoticed. */
const OWED = "alertsOwed";
/** Set until the player turns them off. The browser can lose an address by itself. */
const ON = "alertsOn";
let owed: Promise<void> | undefined;

async function makeUpFor() {
  if (Notification.permission !== "granted") return;
  const lost = readSaved(ON) === "yes" && (await subscription()) === null;
  if (readSaved(OWED) !== "yes" && !lost) return;
  // Two at once would undo each other.
  owed ??= subscribe()
    .catch(() => {})
    .finally(() => (owed = undefined));
  await owed;
}

export type LostAlerts = "on" | "off" | "blocked";

/** Whether alerts the player wants stopped working. `null` if they don't want any. */
export async function lostAlerts(): Promise<LostAlerts | null> {
  if (!canAlert() || readSaved(ON) !== "yes") return null;
  await makeUpFor();
  if (await alertsAreOn()) return "on";
  return Notification.permission === "denied" ? "blocked" : "off";
}

/** `ready` alone would wait forever for a worker that can't be downloaded. */
async function works({ active, waiting, installing }: ServiceWorkerRegistration) {
  if (active) return;
  const next = waiting ?? installing;
  await new Promise<void>((resolve, reject) => {
    const fail = () => reject(new Error("the worker didn't start"));
    next?.addEventListener("statechange", () => {
      if (next.state === "activated") resolve();
      if (next.state === "redundant") fail();
    });
    setTimeout(fail, WORKER_TIME);
  });
}

/** The alert service tells the PCs that aren't connected, once they use the old address. */
export async function turnOffAlerts() {
  save(OWED, "");
  save(ON, "");
  await (await subscription())?.unsubscribe();
  await tellAlerts();
}

/** The PC needs this after every connection, because it changes while the PC is away. */
export async function tellAlerts() {
  if (!canAlert()) return;
  await makeUpFor();
  const { endpoint, keys } = (await subscription())?.toJSON() ?? {};
  const { p256dh, auth } = keys ?? {};
  const address: PushAddress | null =
    endpoint && p256dh && auth ? { endpoint, p256dh, auth } : null;
  if (tellPc({ type: "alerts", address, ...(address ? wantedAlerts() : NONE) })) {
    save(TOLD, JSON.stringify({ ...told(), [pc]: endpoint }));
  }
}

/** The address each PC was given last. */
const TOLD = "alerts";
function told(): Record<string, string | undefined> {
  try {
    return { ...JSON.parse(readSaved(TOLD) ?? "{}") };
  } catch {
    // Then every PC is told again.
    return {};
  }
}

/** Whether that PC still sends to an address this phone doesn't have anymore, or to none. */
export async function missesAlerts(id: string): Promise<boolean> {
  const now = await subscription();
  return now !== null && told()[id] !== now.toJSON().endpoint;
}

/** The PC couldn't send there anymore, though the browser still thinks it works. */
export async function alertsGone(endpoint: string) {
  if ((await subscription())?.toJSON().endpoint !== endpoint) return;
  save(OWED, "yes");
  try {
    await subscribe();
  } catch {
    // Offering the old address again would only lead here again. The next connection tries.
    return;
  }
  await tellAlerts();
}

/** The PC sends it a few seconds later. */
export async function sendTestAlert() {
  await tellAlerts();
  tellPc({ type: "testAlert" });
}

/** The same for a PC this phone isn't connected to. If it has the address, that has to change. */
export async function leaveAlertsOf(id: string) {
  const now = await subscription();
  if (!now || told()[id] !== now.toJSON().endpoint) return;
  save(OWED, "yes");
  await tellAlerts();
}

/** Stops the alerts from the connected PC, which this phone is about to forget. */
export async function leaveAlerts(othersLeft: boolean) {
  if (!canAlert()) return;
  if (tellPc({ type: "alerts", address: null, ...NONE })) return;
  if (!(await alertsAreOn())) return;
  // It can't be told, so its address has to stop working.
  save(OWED, "yes");
  await (await subscription())?.unsubscribe();
  // With no PC left, the next one that's paired gets a new one.
  if (othersLeft) await makeUpFor();
}
