// Runs in the background, even while the app is closed. It shows the alerts and keeps a copy of
// the app, so the app opens without a connection.

import type { AlertBody } from "./protocol/generated/AlertBody";

interface WorkerEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface PushEvent extends WorkerEvent {
  data: { json(): AlertBody } | null;
}
interface ClickEvent extends WorkerEvent {
  action: string;
  notification: Notification;
}
interface FetchEvent extends WorkerEvent {
  request: Request;
  respondWith(answer: Promise<Response>): void;
}
interface Page {
  url: string;
  visibilityState: DocumentVisibilityState;
  focus(): Promise<unknown>;
  postMessage(link: string): void;
}

declare const registration: ServiceWorkerRegistration;
declare const clients: {
  matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<Page[]>;
  openWindow(url: string): Promise<unknown>;
  claim(): Promise<void>;
};
declare const skipWaiting: () => Promise<void>;

/** The build puts this in front. Without it, there's nothing to keep a copy of. */
const { build } = self as unknown as { build?: { version: string; files: string[] } };
const files = new Set(build?.files);
/** Where the app is. The page at `/` is about Varsel, and isn't part of it. */
const APP = "/app";
const COPY = `varsel-${build?.version ?? ""}`;

// Alerts

self.addEventListener("push", (event) => {
  const push = event as PushEvent;
  push.waitUntil(show(read(push)));
});

/** An iPhone can stop the alerts of an app that doesn't show one, so there's always something. */
function read({ data }: PushEvent): Partial<AlertBody> {
  try {
    const alert = data?.json();
    if (alert?.title) return alert;
  } catch {
    // It can't be read.
  }
  return { title: "Varsel", text: "Open the app to see what's happening." };
}

async function show({ kind, pc = "", moment = "", title = "", text = "" }: Partial<AlertBody>) {
  const found = kind === "match";
  const opensPc = kind === "invite" || kind === "turn";
  const tag = `${kind}-${moment}`;
  await registration.showNotification(title, {
    body: text,
    icon: "/icon-192.png",
    badge: "/badge-96.png",
    // The same alert can come twice, and the second one takes the place of the first. A test that
    // is sent again is meant to be heard again.
    tag,
    renotify: kind === "test",
    data: found
      ? `#/match?${new URLSearchParams({ moment, pc })}`
      : opensPc
        ? `#/pc?${new URLSearchParams({ pc })}`
        : "",
    // iPhones don't show these.
    ...(found && {
      actions: [
        { action: "accept", title: "Accept" },
        { action: "decline", title: "Decline" },
      ],
    }),
  } as NotificationOptions);
  // There's only ever one match and one turn, so an older alert has nothing to say anymore.
  if (!found && kind !== "turn") return;
  for (const old of await registration.getNotifications()) {
    if (/^(match|turn)-/.test(old.tag) && old.tag !== tag) old.close();
  }
}

/** The browser replaced this phone's address. The PC gets the new one the next time it's there. */
self.addEventListener("pushsubscriptionchange", (event) => {
  (event as WorkerEvent).waitUntil(subscribeAgain());
});

async function subscribeAgain() {
  const { pushKey }: { pushKey: string } = await (await fetch("/config.json")).json();
  await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey });
}

self.addEventListener("notificationclick", (event) => {
  const click = event as ClickEvent;
  const { action, notification } = click;
  notification.close();
  const link: string = notification.data ?? "";
  const answer = link && (action === "accept" || action === "decline") ? `&do=${action}` : "";
  click.waitUntil(open(link + answer));
});

async function open(link: string) {
  const pages = await clients.matchAll({ type: "window", includeUncontrolled: true });
  // Nothing listens on the page about Varsel, or in the tab that the licenses open in.
  const apps = pages.filter(({ url }) => new URL(url).pathname === APP);
  const page = apps.find((page) => page.visibilityState === "visible") ?? apps[0];
  if (page) {
    try {
      await page.focus();
      return page.postMessage(link);
    } catch {
      // Some browsers don't allow it.
    }
  }
  await clients.openWindow(`${APP}${link}`);
}

// The copy of the app

self.addEventListener("install", (event) => {
  (event as WorkerEvent).waitUntil(download());
});

/** All of it or nothing, so an update that broke off is tried again later. */
async function download() {
  const copy = await caches.open(COPY);
  await copy.addAll([...files].map((file) => new Request(file, { cache: "no-cache" })));
  // A release can come out in the middle of this, and its page wants files that aren't here.
  const page = (await (await copy.match(APP))?.text()) ?? "";
  const wanted = page.match(/\/assets\/[\w.-]+/g) ?? [];
  if (wanted.every((file) => files.has(file))) return;
  await caches.delete(COPY);
  throw new Error("the page belongs to another version");
}

self.addEventListener("activate", (event) => {
  (event as WorkerEvent).waitUntil(takeOver());
});

async function takeOver() {
  const old = (await caches.keys()).filter((name) => name.startsWith("varsel-") && name !== COPY);
  await Promise.all(old.map((name) => caches.delete(name)));
  await clients.claim();
}

self.addEventListener("message", (event) => {
  if ((event as MessageEvent).data === "update") void skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event as FetchEvent;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin || !files.has(pathname)) return;
  (event as FetchEvent).respondWith(fromCopy(pathname, request));
});

async function fromCopy(file: string, request: Request): Promise<Response> {
  try {
    const saved = await (await caches.open(COPY)).match(file);
    if (saved) return saved;
  } catch {
    // The phone has no room for a copy, for example.
  }
  return fetch(request);
}
