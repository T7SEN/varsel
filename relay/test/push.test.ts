import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Alerts } from "../src/push";
import type { FromRelay } from "../src/messages";
import {
  Device,
  Socket,
  answerAsPc,
  base64url,
  bytes,
  connectPc,
  framed,
  fromBase64url,
  hub,
  pairOfDevices,
} from "./helpers";

const FCM = "https://fcm.googleapis.com/fcm/send/abc:123";
const BODY = base64url(crypto.getRandomValues(new Uint8Array(200)));

interface Sent {
  to: string;
  headers: Headers;
  body: Uint8Array;
  init: RequestInit;
}

const HOUR = 3_600_000;
const PHONE = base64url(crypto.getRandomValues(new Uint8Array(32)));

let sent: Sent[] = [];
let answer: (to: string) => Response | Promise<Response>;
let logged: unknown[] = [];
let minute = Math.floor(Date.now() / 60_000);

/** Stands in for Google and Apple, so no test reaches the internet. */
beforeEach(() => {
  sent = [];
  logged = [];
  answer = () => new Response(null, { status: 201 });
  // Every test starts a minute of its own, so they don't share a limit, and none of them runs into
  // the next one.
  minute += 1;
  vi.useFakeTimers({ toFake: ["Date"], now: minute * 60_000 });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (to, init = {}) => {
    const body = new Uint8Array(init.body as Uint8Array);
    sent.push({ to: String(to), headers: new Headers(init.headers), body, init });
    return answer(String(to));
  });
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Alerts as the hub makes them, with other keys. */
const alertsWith = <T>(
  keys: { privateKey?: string; pushKey?: string },
  use: (alerts: Alerts) => Promise<T>,
) =>
  runInDurableObject(hub(), (_, state) =>
    use(
      new Alerts({
        privateKey: env.VAPID_PRIVATE_KEY,
        pushKey: env.TEST_ALERT_PUBLIC,
        contact: "https://varsel.example",
        sql: state.storage.sql,
        mayWrite: () => true,
        wrote: () => {},
        ...keys,
      }),
    ),
  );

/** Forgets the signatures that other tests left. */
const forgetSignatures = async () => {
  await runInDurableObject(hub(), (_, state) => {
    state.storage.sql.exec("DELETE FROM signatures");
  });
  await evictDurableObject(hub());
};

/** A PC that has a phone. Nobody else can send alerts. */
async function connectDesk(device: Device) {
  const pc = await connectPc(device);
  pc.say({ t: "allowPhone", signKey: PHONE });
  return pc;
}

const signature = (i: number) => sent[i]?.headers.get("Authorization");

const push = (endpoint = FCM, body = BODY) => ({ t: "push", endpoint, body }) as const;
const result = (status: number, endpoint = FCM) => ({ t: "pushResult", endpoint, status });

test("sends the PC's bytes with TTL 10 and Urgency high", async () => {
  const pc = await connectDesk(await Device.make());
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(sent).toHaveLength(1);
  const { to, headers, body, init } = sent[0]!;
  expect(to).toBe(FCM);
  expect(init.method).toBe("POST");
  expect(headers.get("TTL")).toBe("10");
  expect(headers.get("Urgency")).toBe("high");
  expect(headers.get("Content-Encoding")).toBe("aes128gcm");
  expect(headers.get("Content-Type")).toBe("application/octet-stream");
  expect(base64url(body)).toBe(BODY);
});

test("says which alert a result is for", async () => {
  const pc = await connectDesk(await Device.make());
  pc.say({ ...push(), id: 7 });
  expect(await pc.next()).toEqual({ ...result(201), id: 7 });
  for (const id of ["8", null, 1.5, {}]) {
    pc.say({ ...push(), id } as never);
    expect(await pc.next()).toEqual(result(201));
  }
});

test("signs with the relay's key for the endpoint's origin", async () => {
  const pc = await connectDesk(await Device.make());
  const endpoints = [FCM, "https://wns2-par02p.notify.windows.com/w/?token=x"];
  for (const endpoint of endpoints) {
    pc.say(push(endpoint));
    expect(await pc.next()).toEqual(result(201, endpoint));
  }
  for (const [i, origin] of [
    "https://fcm.googleapis.com",
    "https://wns2-par02p.notify.windows.com",
  ].entries()) {
    const found = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/;
    const parts = found.exec(sent[i]!.headers.get("Authorization") ?? "") ?? [];
    const [, header, claims, signature, key] = parts as string[];
    expect(key).toBe(env.TEST_ALERT_PUBLIC);

    const read = (text = "") => JSON.parse(new TextDecoder().decode(fromBase64url(text)));
    expect(read(header)).toEqual({ typ: "JWT", alg: "ES256" });
    const { aud, exp, sub } = read(claims);
    expect(aud).toBe(origin);
    expect(sub).toMatch(/^https:\/\//);
    // The services refuse more than a day.
    const left = exp - Date.now() / 1000;
    expect(left).toBeGreaterThan(3600);
    expect(left).toBeLessThan(86_400);

    const curve = { name: "ECDSA", namedCurve: "P-256" };
    const raw = fromBase64url(key ?? "");
    const checker = await crypto.subtle.importKey("raw", raw, curve, false, ["verify"]);
    const signed = new TextEncoder().encode(`${header}.${claims}`);
    const ecdsa = { name: "ECDSA", hash: "SHA-256" };
    const sig = fromBase64url(signature ?? "");
    expect(await crypto.subtle.verify(ecdsa, checker, sig, signed)).toBe(true);
  }
});

test.each([
  FCM,
  "https://web.push.apple.com/QOabc",
  "https://updates.push.services.mozilla.com/wpush/v2/abc",
  "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA%2b",
])("sends to %s", async (endpoint) => {
  const pc = await connectDesk(await Device.make());
  pc.say(push(endpoint));
  expect(await pc.next()).toEqual(result(201, endpoint));
  expect(sent[0]?.to).toBe(endpoint);
});

test.each([
  "http://fcm.googleapis.com/fcm/send/abc",
  "https://fcm.googleapis.com:8443/fcm/send/abc",
  "https://user:pass@fcm.googleapis.com/fcm/send/abc",
  "https://fcm.googleapis.com.example.com/abc",
  "https://example.com/fcm.googleapis.com",
  "https://example.com#fcm.googleapis.com",
  "https://evil-fcm.googleapis.com/abc",
  "https://notify.windows.com/w/",
  "https://notify.windows.com.example.com/w/",
  "https://x.notify.windows.com.example.com/w/",
  "https://evilnotify.windows.com/w/",
  "https://x.web.push.apple.com/abc",
  "https://127.0.0.1/abc",
  "file:///etc/passwd",
  "fcm.googleapis.com/abc",
  "",
  `https://fcm.googleapis.com/${"a".repeat(2048)}`,
])("never sends to %.60s", async (endpoint) => {
  const pc = await connectDesk(await Device.make());
  pc.say(push(endpoint));
  expect(await pc.next()).toEqual(result(0, endpoint));
  expect(sent).toEqual([]);
});

test("doesn't follow a service that points somewhere else", async () => {
  answer = () => new Response(null, { status: 307, headers: { Location: "https://example.com" } });
  const pc = await connectDesk(await Device.make());
  pc.say(push());
  expect(await pc.next()).toEqual(result(307));
  expect(sent[0]?.init.redirect).toBe("manual");
});

test("only takes a body that a service would take", async () => {
  const pc = await connectDesk(await Device.make());
  const largest = base64url(new Uint8Array(4096));
  pc.say(push(FCM, largest));
  expect(await pc.next()).toEqual(result(201));
  expect(sent[0]?.body).toHaveLength(4096);
  for (const body of ["", "not base64", `${BODY}=`, base64url(new Uint8Array(4097))]) {
    pc.say(push(FCM, body));
    expect(await pc.next()).toEqual(result(0));
  }
  expect(sent).toHaveLength(1);
});

test("ignores a request that isn't written properly", async () => {
  const pc = await connectDesk(await Device.make());
  for (const wrong of [{}, { endpoint: FCM }, { body: BODY }, { endpoint: [FCM], body: BODY }]) {
    pc.send(JSON.stringify({ t: "push", ...wrong }));
  }
  await pc.quiet();
  expect(sent).toEqual([]);
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
});

test("passes on what the service said", async () => {
  const pc = await connectDesk(await Device.make());
  for (const status of [404, 410, 403, 429, 500]) {
    answer = () => new Response("a reason", { status });
    pc.say(push());
    expect(await pc.next()).toEqual(result(status));
  }
});

test("uses the same signature for hours, even after the hub was asleep", async () => {
  await forgetSignatures();
  const pc = await connectDesk(await Device.make());
  pc.say(push());
  pc.say(push());
  for (let i = 0; i < 2; i++) expect(await pc.next()).toEqual(result(201));
  await evictDurableObject(hub());
  vi.setSystemTime(Date.now() + 5 * HOUR);
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(signature(0)).toMatch(/^vapid /);
  expect([signature(1), signature(2)]).toEqual([signature(0), signature(0)]);

  vi.setSystemTime(Date.now() + 2 * HOUR);
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(signature(3)).not.toBe(signature(0));
});

test("doesn't use a signature that was made with another key", async () => {
  await forgetSignatures();
  const old = `vapid t=a.b.c, k=${env.TEST_ALERT_PUBLIC.replace(/.$/, "x")}`;
  await runInDurableObject(hub(), (_, state) => {
    const save = "INSERT INTO signatures (origin, text, made) VALUES (?, ?, ?)";
    state.storage.sql.exec(save, "https://fcm.googleapis.com", old, Date.now());
  });
  const pc = await connectDesk(await Device.make());
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(signature(0)).toContain(env.TEST_ALERT_PUBLIC);
});

test("counts the rows it writes, and saves none for Windows or when rows run out", async () => {
  await forgetSignatures();
  const rows = () => runInDurableObject(hub(), (it) => it.usedToday().rows);
  const saved = () =>
    runInDurableObject(hub(), (_, state) =>
      state.storage.sql.exec("SELECT origin FROM signatures").toArray(),
    );
  const pc = await connectDesk(await Device.make());
  const windows = "https://wns2-par02p.notify.windows.com/w/?token=x";
  pc.say(push(windows));
  expect(await pc.next()).toEqual(result(201, windows));
  expect(await saved()).toEqual([]);

  const before = await rows();
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(await saved()).toEqual([{ origin: "https://fcm.googleapis.com" }]);
  expect(await rows()).toBeGreaterThan(before);

  await forgetSignatures();
  await runInDurableObject(hub(), async (_, state) => {
    const { sql } = state.storage;
    const given = { privateKey: env.VAPID_PRIVATE_KEY, pushKey: env.TEST_ALERT_PUBLIC, contact: "" };
    const alerts = new Alerts({ ...given, sql, mayWrite: () => false, wrote: () => {} });
    expect(await alerts.send(FCM, BODY, "home")).toBe(201);
  });
  expect(await saved()).toEqual([]);
});

test("still sends when the signature can't be saved", async () => {
  await forgetSignatures();
  await runInDurableObject(hub(), async (_, state) => {
    const { sql } = state.storage;
    const broken = {
      exec(query: string, ...values: unknown[]) {
        if (query.startsWith("INSERT")) throw new Error("no rows left today");
        return sql.exec(query, ...values);
      },
    } as SqlStorage;
    const given = { privateKey: env.VAPID_PRIVATE_KEY, pushKey: env.TEST_ALERT_PUBLIC, contact: "" };
    const alerts = new Alerts({ ...given, sql: broken, mayWrite: () => true, wrote: () => {} });
    expect(await alerts.send(FCM, BODY, "home")).toBe(201);
    expect(await alerts.send(FCM, BODY, "home")).toBe(201);
  });
  expect(signature(1)).toBe(signature(0));
});

test("tries once more after a brief failure", async () => {
  const pc = await connectDesk(await Device.make());
  const failures = [() => new Response(null, { status: 503 }), () => Promise.reject(new Error("no"))];
  for (const failure of failures) {
    sent = [];
    answer = () => (sent.length === 1 ? failure() : new Response(null, { status: 201 }));
    pc.say(push());
    expect(await pc.next()).toEqual(result(201));
    expect(sent).toHaveLength(2);
  }
  sent = [];
  answer = () => new Response(null, { status: 500 });
  pc.say(push());
  expect(await pc.next()).toEqual(result(500));
  expect(sent).toHaveLength(2);
  // An answer says more than none.
  answer = () =>
    sent.length % 2 ? new Response(null, { status: 503 }) : Promise.reject(new Error("no"));
  sent = [];
  pc.say(push());
  expect(await pc.next()).toEqual(result(503));
  for (const status of [400, 404, 410, 429]) {
    sent = [];
    answer = () => new Response(null, { status });
    pc.say(push());
    expect(await pc.next()).toEqual(result(status));
    expect(sent).toHaveLength(1);
  }
});

test("drops what the service writes in its answer", async () => {
  // An answer that nobody reads keeps its connection.
  let dropped = 0;
  const text = () => new ReadableStream({ cancel: () => void (dropped += 1) });
  answer = () => new Response(text(), { status: 201 });
  expect(await alertsWith({}, (alerts) => alerts.send(FCM, BODY, "home"))).toBe(201);
  expect(dropped).toBe(1);
});

test("a second try doesn't make the alert live longer", async () => {
  answer = () => {
    if (sent.length > 1) return new Response(null, { status: 201 });
    vi.setSystemTime(Date.now() + 2000);
    return new Response(null, { status: 503 });
  };
  const pc = await connectDesk(await Device.make());
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  expect(sent.map(({ headers }) => headers.get("TTL"))).toEqual(["10", "8"]);
});

test("an alert lives as long as the PC says, up to five minutes", async () => {
  const pc = await connectDesk(await Device.make());
  for (const seconds of [4, 0, 60, 900, -1, 2.5, "3", null]) {
    pc.say({ ...push(), seconds } as never);
    expect(await pc.next()).toEqual(result(201));
  }
  const lives = sent.map(({ headers }) => headers.get("TTL"));
  expect(lives).toEqual(["4", "1", "60", "300", "1", "3", "10", "10"]);
});

test("says 0 when the service never answers, after 2 seconds for each try", async () => {
  const start = globalThis.setTimeout;
  const waited: number[] = [];
  answer = () =>
    new Promise((_, fail) => {
      const signal = sent.at(-1)?.init.signal;
      signal?.addEventListener("abort", () => fail(new Error("too late")));
    });
  const status = await alertsWith({}, (alerts) => {
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((done: () => void, ms: number) => {
      waited.push(ms);
      return start(done, 0);
    }) as typeof setTimeout);
    return alerts.send(FCM, BODY, "home");
  });
  expect(status).toBe(0);
  expect(waited).toEqual([2000, 2000]);
});

test("a service that hangs only holds up its own alerts", async () => {
  let hangs = true;
  answer = async (to) => {
    while (hangs && to.includes("apple")) await scheduler.wait(5);
    return new Response(null, { status: 201 });
  };
  const apple = "https://web.push.apple.com/abc";
  const pc = await connectDesk(await Device.make());
  for (let i = 0; i < 4; i++) pc.say(push(apple));
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
  // Cloudflare lets a few requests wait at once. One service gets two of them.
  expect(sent.filter(({ to }) => to === apple)).toHaveLength(2);
  hangs = false;
  for (let i = 0; i < 4; i++) expect(await pc.next()).toEqual(result(201, apple));
  expect(sent).toHaveLength(5);
});

test("an alert doesn't wait longer than 2 seconds for its turn", async () => {
  let hangs = true;
  answer = async () => {
    while (hangs) await scheduler.wait(5);
    return new Response(null, { status: 201 });
  };
  await alertsWith({}, async (alerts) => {
    const first = [alerts.send(FCM, BODY, "home"), alerts.send(FCM, BODY, "home")];
    while (sent.length < 2) await scheduler.wait(1);
    const start = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((done: () => void, ms: number) =>
      start(done, ms === 2000 ? 0 : ms)) as typeof setTimeout);
    const late = [alerts.send(FCM, BODY, "home"), alerts.send(FCM, BODY, "home")];
    expect(await Promise.all(late)).toEqual([0, 0]);
    spy.mockRestore();
    hangs = false;
    expect(await Promise.all(first)).toEqual([201, 201]);
    // Those that gave up don't keep a place.
    expect(await Promise.all([alerts.send(FCM, BODY, "home"), alerts.send(FCM, BODY, "home")])).toEqual([201, 201]);
  });
  expect(sent).toHaveLength(4);
});

test("a PC without a phone can't take up the alert services", async () => {
  const pc = await connectPc(await Device.make());
  pc.say(push());
  expect(await pc.next()).toEqual(result(429));
  expect(sent).toEqual([]);
});

test("an address that sends many alerts doesn't get in front of others", async () => {
  const waiting: (() => void)[] = [];
  answer = () =>
    new Promise((done) => waiting.push(() => done(new Response(null, { status: 201 }))));
  await alertsWith({}, async (alerts) => {
    const order: string[] = [];
    const from = async (address: string) => {
      await alerts.send(FCM, BODY, address);
      order.push(address);
    };
    const all = ["busy", "busy", "busy", "busy", "home"].map(from);
    while (order.length < 5) {
      waiting.shift()?.();
      await scheduler.wait(1);
    }
    await Promise.all(all);
    expect(order.indexOf("home")).toBe(2);
  });
});

test("tells the PC's new connection when it connected again while an alert was sent", async () => {
  const device = await Device.make();
  const old = await connectDesk(device);
  let hangs = true;
  answer = async () => {
    while (hangs) await scheduler.wait(5);
    return new Response(null, { status: 410 });
  };
  old.say(push());
  while (sent.length === 0) await scheduler.wait(5);
  const pc = await connectDesk(device);
  hangs = false;
  expect(await pc.next()).toEqual(result(410));
});

test("20 alerts at once don't count as sending too fast", async () => {
  const pc = await connectPc(await Device.make());
  for (let i = 0; i < 20; i++) {
    pc.say({ t: "allowPhone", signKey: base64url(crypto.getRandomValues(new Uint8Array(32))) });
  }
  for (let i = 0; i < 20; i++) pc.say(push());
  for (let i = 0; i < 20; i++) expect(await pc.next()).toEqual(result(201));
  // Alerts over the limit do count.
  vi.setSystemTime(Date.now() + 1000);
  for (let i = 0; i < 31; i++) pc.say(push());
  for (let i = 0; i < 30; i++) expect(await pc.next()).toEqual(result(429));
  await pc.refused("rate");
});

test("doesn't keep the hub awake once the service has answered", async () => {
  const pc = await connectDesk(await Device.make());
  for (const reply of [() => new Response("a reason"), () => Promise.reject(new Error("no"))]) {
    answer = reply;
    pc.say(push());
    await pc.next();
    await scheduler.wait(20);
    const before = performance.now();
    await evictDurableObject(hub());
    expect(performance.now() - before).toBeLessThan(1000);
  }
});

test("only a connected PC can ask for a push", async () => {
  const { pcSocket, phoneSocket } = await pairOfDevices();
  phoneSocket.say(push());
  await phoneSocket.quiet();

  const stranger = await Socket.open();
  await stranger.nonce();
  stranger.say(push());
  await stranger.refused("auth");

  const slot = "abcdefghijklmnopqrstuvwxyz";
  pcSocket.say({ t: "openSlot", slot, kind: "qr" });
  await pcSocket.quiet();
  const pairing = await Socket.open();
  await pairing.nonce();
  pairing.say({ t: "pair", slot });
  expect(await pairing.next()).toEqual({ t: "ready" });
  pairing.say(push());
  await pairing.quiet();
  expect(sent).toEqual([]);
});

test("more than 20 pushes a minute from one PC are refused, and others still get theirs", async () => {
  const device = await Device.make();
  let pc = await connectDesk(device);
  for (let i = 0; i < 20; i++) {
    pc.say(push());
    expect(await pc.next()).toEqual(result(201));
  }
  pc.say(push());
  expect(await pc.next()).toEqual(result(429));
  // Connecting again doesn't help.
  pc.close();
  pc = await connectDesk(device);
  pc.say(push());
  expect(await pc.next()).toEqual(result(429));
  expect(sent).toHaveLength(20);

  const other = await connectDesk(await Device.make());
  other.say(push());
  expect(await other.next()).toEqual(result(201));

  vi.setSystemTime(Date.now() + 60_000);
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
});

test("one address can't send more than 200 a minute with many PCs", async () => {
  const address = "203.0.113.9";
  for (let i = 0; i < 11; i++) {
    const socket = await Socket.open(address);
    await answerAsPc(socket, await Device.make());
    expect(await socket.next()).toEqual({ t: "ready" });
    socket.say({ t: "allowPhone", signKey: PHONE });
    for (let j = 0; j < 20; j++) {
      socket.say(push());
      expect(await socket.next()).toEqual(result(i < 10 ? 201 : 429));
    }
  }
  expect(sent).toHaveLength(200);
});

test("a slow service doesn't hold up other messages", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  let finished = false;
  answer = async () => {
    while (!finished) await new Promise((done) => setTimeout(done, 5));
    return new Response(null, { status: 201 });
  };
  pcSocket.say(push());
  pcSocket.sendTo(conn, bytes(1, 2, 3));
  expect(await phoneSocket.next()).toEqual(bytes(1, 2, 3));
  phoneSocket.send(bytes(4));
  expect(await pcSocket.next()).toEqual(framed(conn, bytes(4)));
  finished = true;
  expect(await pcSocket.next()).toEqual(result(201));
});

test("still works after the hub was asleep", async () => {
  const pc = await connectDesk(await Device.make());
  await evictDurableObject(hub());
  pc.say(push());
  expect(await pc.next()).toEqual(result(201));
});

test("never logs an address, even when something goes wrong", async () => {
  const pc = await connectDesk(await Device.make());
  const answers: (() => Response | Promise<Response>)[] = [
    () => new Response(null, { status: 201 }),
    () => new Response(FCM, { status: 403 }),
    () => Promise.reject(new Error(`can't reach ${FCM}`)),
  ];
  for (const next of answers) {
    answer = next;
    pc.say(push());
    expect(((await pc.next()) as FromRelay).t).toBe("pushResult");
  }
  const text = logged.map((one) => (one instanceof Error ? one.stack : String(one))).join("\n");
  expect(text).not.toContain("fcm/send");
  expect(text).not.toContain(BODY);
});

test("without a usable key nothing is sent, and the log says so", async () => {
  for (const privateKey of [undefined, "", "nonsense", env.TEST_ALERT_PUBLIC]) {
    logged = [];
    const send = async (alerts: Alerts) => [await alerts.send(FCM, BODY, "home"), await alerts.send(FCM, BODY, "home")];
    expect(await alertsWith({ privateKey }, send)).toEqual([0, 0]);
    expect(logged).toEqual(["Alerts are off: VAPID_PRIVATE_KEY is missing or can't be used."]);
  }
  expect(sent).toEqual([]);
});

test("a key that isn't the one phones get turns alerts off, and the log says so", async () => {
  const pushKey = env.TEST_ALERT_PUBLIC.replace(/.$/, "x");
  expect(await alertsWith({ pushKey }, (alerts) => alerts.send(FCM, BODY, "home"))).toBe(0);
  expect(logged).toEqual([
    "Alerts are off: pushKey in config.json doesn't belong to VAPID_PRIVATE_KEY.",
  ]);
  expect(sent).toEqual([]);
});

test("logs once when a service turns down the relay's signature", async () => {
  answer = () => new Response(null, { status: 403 });
  await alertsWith({}, async (alerts) => {
    const secret = "https://secret-place.notify.windows.com/w/?token=x";
    for (const to of [FCM, FCM, secret]) expect(await alerts.send(to, BODY, "home")).toBe(403);
  });
  expect(logged).toEqual([
    "fcm.googleapis.com refused an alert with status 403.",
    "notify.windows.com refused an alert with status 403.",
  ]);
});
