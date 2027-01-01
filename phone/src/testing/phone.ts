// The phone around the app: its browser, its alerts and its workers.

import { vi } from "vitest";
import { type FromPairing, type ToPairing, pairInWorker } from "../setup/handshake";

const AGENTS = {
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/145.0 Mobile",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) Version/18.4 Safari/604.1",
  pc: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0 Safari/537.36",
  "old iphone": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3_1 like Mac OS X) Version/16.3 Safari/604.1",
};

/** Call it before the app opens. `vi.unstubAllGlobals` takes it back. */
export function bePhone(kind: keyof typeof AGENTS, { installed = false, alerts = true } = {}) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(AGENTS[kind]);
  vi.stubGlobal("matchMedia", () => ({ matches: installed }));
  vi.stubGlobal("Worker", InPlaceWorker);
  push.address = null;
  push.made = 0;
  push.answer = "granted";
  push.works = true;
  push.installs = true;
  push.letsGo = true;
  Notification.permission = "default";
  Notification.requestPermission.mockClear();
  const canAlert = alerts && kind !== "old iphone" && (kind === "android" || installed);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: canAlert ? serviceWorker : undefined,
  });
  vi.stubGlobal("PushManager", canAlert ? class {} : undefined);
  vi.stubGlobal("Notification", canAlert ? Notification : undefined);
  const config = { json: async () => ({ pushKey: "the relay's key", protocol: 1 }) };
  vi.stubGlobal("fetch", async () => config);
}

/** The alert service. */
export const push = {
  /** Where this phone's alerts go now. */
  address: null as string | null,
  made: 0,
  /** What the player chooses when the phone asks. */
  answer: "granted" as NotificationPermission,
  works: true,
  /** Whether the worker can be downloaded. */
  installs: true,
  /** Whether an address can be given up, which needs a connection. */
  letsGo: true,
};

export const Notification = {
  permission: "default" as NotificationPermission,
  requestPermission: vi.fn(async () => {
    Notification.permission = push.answer;
    return push.answer;
  }),
};

const subscription = {
  toJSON: () => ({ endpoint: push.address, keys: { p256dh: "its key", auth: "its secret" } }),
  unsubscribe: async () => {
    if (!push.letsGo) throw new DOMException("no network", "AbortError");
    push.address = null;
    return true;
  },
};
/** Its download breaks off right after it starts. */
class BrokenWorker extends EventTarget {
  state = "installing";
  constructor() {
    super();
    queueMicrotask(() => {
      this.state = "redundant";
      this.dispatchEvent(new Event("statechange"));
    });
  }
}
const registration = {
  get active() {
    return push.installs ? {} : null;
  },
  get installing() {
    return push.installs ? null : new BrokenWorker();
  },
  pushManager: {
    getSubscription: async () => (push.address ? subscription : null),
    subscribe: async ({ applicationServerKey }: PushSubscriptionOptionsInit) => {
      if (!push.works || applicationServerKey !== "the relay's key") throw new Error("no service");
      push.made += 1;
      push.address = `https://alerts.test/${push.made}`;
      return subscription;
    },
  },
};
const serviceWorker = {
  register: async () => registration,
  get ready() {
    return push.installs ? Promise.resolve(registration) : new Promise(() => {});
  },
  getRegistration: async () => registration,
};

/** Runs on the test's own thread. Whether it was closed is all that differs. */
class InPlaceWorker {
  onmessage: ((event: { data: FromPairing }) => void) | null = null;
  constructor() {
    workers.push(this);
  }
  closed = false;
  postMessage(data: ToPairing) {
    void pairInWorker(data, (message) => {
      if (!this.closed) this.onmessage?.({ data: message });
    });
  }
  terminate() {
    this.closed = true;
  }
}

export const workers: InPlaceWorker[] = [];
