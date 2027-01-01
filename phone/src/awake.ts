// Keeps the screen on while a match could be found, on phones that can.

import { getVarsel, onVarsel } from "./connection/store";

/** How long the screen stays on without a connection. It usually comes back in seconds. */
const LOSS = 60_000;

/** Runs until the function it returns is called. */
export function stayAwake(): () => void {
  let wanted = false;
  let lock: WakeLockSentinel | null = null;
  let asking = false;
  /** The page came back while the phone was still being asked. */
  let again = false;
  let lost: ReturnType<typeof setTimeout> | undefined;

  const letGo = () => {
    wanted = false;
    void lock?.release();
    lock = null;
  };
  const ask = async () => {
    if (!wanted || lock || document.visibilityState !== "visible") return;
    if (asking) return void (again = true);
    asking = true;
    try {
      // The phone says no when its battery is low, for example.
      const got = await navigator.wakeLock?.request("screen");
      if (wanted) lock = got ?? null;
      else void got?.release();
      // The phone can take it back at any time, for example to save power.
      got?.addEventListener("release", () => {
        if (lock === got) lock = null;
      });
    } catch {
      // It's asked again when the page is opened again.
    }
    asking = false;
    if (!again) return;
    again = false;
    void ask();
  };
  const follow = () => {
    const { state, status } = getVarsel();
    // A match stays on screen without a connection, so `state` alone says nothing.
    if (status !== "live" && status !== "unpaired") {
      if (wanted) lost ??= setTimeout(letGo, LOSS);
      return;
    }
    clearTimeout(lost);
    lost = undefined;
    if (state?.phase !== "inQueue" && state?.phase !== "matchFound") return letGo();
    wanted = true;
    void ask();
  };
  const look = () => {
    // The browser takes the lock back when the page is hidden.
    if (document.visibilityState !== "visible") lock = null;
    else void ask();
  };

  const stop = onVarsel(follow);
  document.addEventListener("visibilitychange", look);
  follow();
  return () => {
    stop();
    document.removeEventListener("visibilitychange", look);
    clearTimeout(lost);
    letGo();
  };
}
