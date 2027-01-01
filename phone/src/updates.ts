// New versions of the app. One is downloaded in the background, and used only at a good moment.

/** How often an app that stays open looks for a new version. Opening it always looks. */
const PAUSE = 60 * 60_000;

let allowed = false;
/** What is open on the screen and would be gone after a restart. */
let held = 0;
/** Another version has taken over, so this page belongs to the old one. */
let old = false;
let registration: ServiceWorkerRegistration | undefined;
let restart = () => {};

export async function watchUpdates(reload = () => location.reload()) {
  const { serviceWorker } = navigator;
  if (!serviceWorker) return;
  restart = reload;
  // The first version takes over from nothing.
  let first = !serviceWorker.controller;
  serviceWorker.addEventListener("controllerchange", () => {
    old = !first;
    first = false;
    step();
  });
  registration = await serviceWorker.register("/sw.js");
  const follow = () => registration?.installing?.addEventListener("statechange", step);
  registration.addEventListener("updatefound", follow);
  follow();
  let looked = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - looked < PAUSE) return;
    looked = Date.now();
    void registration?.update().catch(() => {});
  });
  step();
}

/** The app says when a restart wouldn't get in the way. */
export function allowUpdate(now: boolean) {
  allowed = now;
  step();
}

/** No restart until the function it returns is called. */
export function holdUpdate(): () => void {
  held += 1;
  return () => {
    held -= 1;
    step();
  };
}

function step() {
  if (!allowed || held > 0) return;
  if (old) {
    old = false;
    restart();
  } else {
    registration?.waiting?.postMessage("update");
  }
}

/** For the player who taps Update now. False when the new version couldn't be downloaded. */
export async function updateNow(reload = () => location.reload()): Promise<boolean> {
  try {
    await registration?.update();
  } catch {
    // Offline, or the relay is down.
    return false;
  }
  const next = registration?.installing;
  // Reloading alone would open the saved copy again, so a new version has to take over first.
  if (!next && !registration?.waiting) {
    reload();
    return true;
  }
  allowUpdate(true);
  if (!next) return true;
  return new Promise((resolve) => {
    // The browser throws away one that broke off.
    next.addEventListener("statechange", () => resolve(next.state !== "redundant"), { once: true });
  });
}
