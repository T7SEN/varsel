import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AlertBody } from "./protocol/generated/AlertBody";

const match: AlertBody = {
  kind: "match",
  pc: "desk",
  moment: "7",
  title: "Match found",
  text: "Tap to accept.",
};

/** What the worker listens to, without the events of the test before. */
const listeners = new Map<string, (event: object) => void>();
const showNotification = vi.fn(async (_title: string, _options: object) => {});
const page = { focus: vi.fn(async () => {}), postMessage: vi.fn(), visibilityState: "hidden", url: "https://varsel.test/app" };
const clients = {
  matchAll: vi.fn(async () => [] as (typeof page)[]),
  openWindow: vi.fn(async () => null),
  claim: vi.fn(async () => {}),
};
const skipWaiting = vi.fn();
const subscribe = vi.fn(async () => {});
/** The alerts that are still on the phone. */
let showing: { tag: string; close: () => void }[];
/** The browser's caches, by name. */
let saved: Map<string, Set<string>>;
let online: boolean;
/** What the site gives as its first page. */
let html: string;

const caches = {
  open: async (name: string) => {
    const files = saved.get(name) ?? new Set<string>();
    saved.set(name, files);
    return {
      addAll: async (requests: { url: string }[]) => {
        if (!online) throw new TypeError("offline");
        for (const { url } of requests) files.add(url);
      },
      match: async (path: string) =>
        files.has(path) ? { saved: path, text: async () => html } : undefined,
    };
  },
  keys: async () => [...saved.keys()],
  delete: async (name: string) => saved.delete(name),
};

/** Sends the worker an event, and gives back what it promised to do or to answer with. */
async function send(type: string, event: object = {}) {
  let work: unknown;
  const keep = (promise: unknown) => void (work = promise);
  listeners.get(type)?.({ waitUntil: keep, respondWith: keep, ...event });
  return work;
}

const push = (data: unknown) => send("push", { data: data && { json: () => data } });
const click = (action: string) => {
  const [, options] = showNotification.mock.lastCall ?? [];
  const { data } = options as { data: unknown };
  return send("notificationclick", { action, notification: { data, close: vi.fn() } });
};
const get = (url: string, mode = "cors") =>
  send("fetch", { request: { method: "GET", mode, url: `https://varsel.test${url}` } });

beforeEach(async () => {
  saved = new Map();
  showing = [];
  online = true;
  html = '<script type="module" src="/assets/index-abc.js"></script>';
  listeners.clear();
  clients.matchAll.mockResolvedValue([]);
  vi.stubGlobal("self", {
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    build: { version: "2", files: ["/app", "/assets/index-abc.js"] },
  });
  vi.stubGlobal("location", new URL("https://varsel.test/sw.js"));
  vi.stubGlobal("registration", {
    showNotification,
    getNotifications: async () => showing,
    pushManager: { subscribe },
  });
  vi.stubGlobal("Request", class {
    constructor(readonly url: string) {}
  });
  vi.stubGlobal("clients", clients);
  vi.stubGlobal("caches", caches);
  vi.stubGlobal("skipWaiting", skipWaiting);
  vi.stubGlobal("fetch", async ({ url }: { url: string }) => `from the web: ${url}`);
  vi.resetModules();
  await import("./sw");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("an alert shows what the PC wrote, and only a repeated test makes a sound again", async () => {
  await push(match);
  expect(showNotification).toHaveBeenLastCalledWith(
    "Match found",
    expect.objectContaining({ body: "Tap to accept.", tag: "match-7", renotify: false }),
  );
  await push({ ...match, kind: "test", title: "Test alert" });
  expect(showNotification).toHaveBeenLastCalledWith(
    "Test alert",
    expect.objectContaining({ tag: "test-7", renotify: true }),
  );
});

test("every push shows a notification", async () => {
  await push(null);
  const broken = () => {
    throw new SyntaxError("not JSON");
  };
  await send("push", { data: { json: broken } });
  await push("text");
  expect(showNotification).toHaveBeenCalledTimes(3);
  for (const [title] of showNotification.mock.calls) expect(title).toBe("Varsel");
});

test("only a match has buttons", async () => {
  await push(match);
  expect(showNotification.mock.lastCall?.[1]).toMatchObject({
    actions: [
      { action: "accept", title: "Accept" },
      { action: "decline", title: "Decline" },
    ],
  });
  await push({ ...match, kind: "test" });
  expect(showNotification.mock.lastCall?.[1]).not.toHaveProperty("actions");
});

test("tapping opens the match screen", async () => {
  await push(match);
  await click("");
  expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith("/app#/match?moment=7&pc=desk");
});

test("tapping focuses the open app and tells it which match", async () => {
  clients.matchAll.mockResolvedValue([page]);
  await push(match);
  await click("");
  expect(page.focus).toHaveBeenCalledOnce();
  expect(page.postMessage).toHaveBeenCalledExactlyOnceWith("#/match?moment=7&pc=desk");
  expect(clients.openWindow).not.toHaveBeenCalled();
});

test.each([
  ["the licenses", "https://varsel.test/licenses/packages.txt"],
  ["the page about Varsel", "https://varsel.test/#download"],
])("a tap never goes to %s, which can't answer", async (_, url) => {
  clients.matchAll.mockResolvedValue([{ ...page, url, visibilityState: "visible" }]);
  await push(match);
  await click("accept");
  expect(page.postMessage).not.toHaveBeenCalled();
  expect(clients.openWindow).toHaveBeenCalledOnce();
});

test("when the open app can't be focused, a new one opens", async () => {
  clients.matchAll.mockResolvedValue([page]);
  page.focus.mockRejectedValueOnce(new Error("not allowed"));
  await push(match);
  await click("");
  expect(page.postMessage).not.toHaveBeenCalled();
  expect(clients.openWindow).toHaveBeenCalledOnce();
});

test("a button on the alert says what to do", async () => {
  await push(match);
  await click("accept");
  expect(clients.openWindow).toHaveBeenLastCalledWith("/app#/match?moment=7&pc=desk&do=accept");
  await click("decline");
  expect(clients.openWindow).toHaveBeenLastCalledWith("/app#/match?moment=7&pc=desk&do=decline");
});

test.each(["invite", "turn"] as const)("tapping an alert opens the right PC: %s", async (kind) => {
  await push({ ...match, kind });
  await click("");
  expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith("/app#/pc?pc=desk");
});

test("a test alert only opens the app", async () => {
  await push({ ...match, kind: "test" });
  await click("");
  expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith("/app");
});

test("the app opens without a connection", async () => {
  await send("install");
  online = false;
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("offline");
  });
  expect(await get("/app", "navigate")).toMatchObject({ saved: "/app" });
  expect(await get("/app?from=home", "navigate")).toMatchObject({ saved: "/app" });
  expect(await get("/assets/index-abc.js")).toMatchObject({ saved: "/assets/index-abc.js" });
});

test("what isn't part of the app comes from the web", async () => {
  await send("install");
  expect(await get("/", "navigate")).toBeUndefined();
  expect(await get("/config.json")).toBeUndefined();
  expect(await get("/licenses/league.txt", "navigate")).toBeUndefined();
  const elsewhere = { method: "GET", mode: "cors", url: "https://pictures.test/" };
  expect(await send("fetch", { request: elsewhere })).toBeUndefined();
  // The browser can clear a cache when space runs low.
  saved.clear();
  expect(await get("/app", "navigate")).toBe("from the web: https://varsel.test/app");
});

test("a new version waits until the app asks for it", async () => {
  await send("install");
  expect(skipWaiting).not.toHaveBeenCalled();
  await send("message", { data: "update" });
  expect(skipWaiting).toHaveBeenCalledOnce();
});

test("a new version removes the old one only once it takes over", async () => {
  saved.set("varsel-1", new Set(["/app"]));
  saved.set("another app", new Set());
  await send("install");
  expect([...saved.keys()]).toEqual(["varsel-1", "another app", "varsel-2"]);
  await send("activate");
  expect([...saved.keys()]).toEqual(["another app", "varsel-2"]);
  expect(clients.claim).toHaveBeenCalledOnce();
});

test("a version that couldn't be downloaded whole isn't installed", async () => {
  online = false;
  await expect(send("install")).rejects.toThrow("offline");
});

test("a page from another version isn't saved with this one", async () => {
  html = '<script type="module" src="/assets/index-xyz.js"></script>';
  await expect(send("install")).rejects.toThrow("another version");
  expect([...saved.keys()]).toEqual([]);
});

test("a new address for alerts replaces the one the browser took away", async () => {
  vi.stubGlobal("fetch", async () => ({ json: async () => ({ pushKey: "the relay's key" }) }));
  await send("pushsubscriptionchange");
  expect(subscribe).toHaveBeenCalledExactlyOnceWith({
    userVisibleOnly: true,
    applicationServerKey: "the relay's key",
  });
});

test("a new match takes away the alert of the one before", async () => {
  const alert = (tag: string) => ({ tag, close: vi.fn() });
  const [before, same, test] = [alert("match-6"), alert("match-7"), alert("test-1")];
  showing = [before, same, test];
  await push(match);
  expect(before.close).toHaveBeenCalledOnce();
  expect(same.close).not.toHaveBeenCalled();
  expect(test.close).not.toHaveBeenCalled();
});

test("a turn takes the place of the match and the turn before, and an invite stays", async () => {
  const alert = (tag: string) => ({ tag, close: vi.fn() });
  const [found, turn, invite] = [alert("match-6"), alert("turn-8"), alert("invite-1")];
  showing = [found, turn, invite];
  await push({ ...match, kind: "turn", moment: "9" });
  expect(found.close).toHaveBeenCalledOnce();
  expect(turn.close).toHaveBeenCalledOnce();
  await push({ ...match, kind: "invite", moment: "2" });
  expect(invite.close).not.toHaveBeenCalled();
});

test("a phone without room for a copy still opens the app from the web", async () => {
  vi.stubGlobal("caches", {
    open: async () => {
      throw new DOMException("no room", "QuotaExceededError");
    },
  });
  expect(await get("/app", "navigate")).toBe("from the web: https://varsel.test/app");
});
