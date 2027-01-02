import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { network, warn } from "../src/limits";
import {
  Device,
  Socket,
  answerAsPc,
  answerAsPhone,
  bytes,
  connectPc,
  connectPhone,
  framed,
  hub,
  knock,
  newAddress,
  pairOfDevices,
} from "./helpers";

const DAY = 86_400_000;
let today = Date.UTC(2027, 0, 1, 12);
let sent: string[] = [];

beforeEach(() => {
  // Every test gets its own day, so they don't share a count.
  today += DAY;
  vi.useFakeTimers({ toFake: ["Date"], now: today });
  sent = catchWarnings();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const usage = () => runInDurableObject(hub(), (it) => it.usedToday());
const used = async () => (await usage()).requests;

/** Starts the day with this much used, as if the hub had been busy and just woke up. */
async function setUsed(requests: number, rows = 0) {
  await runInDurableObject(hub(), (_, state) => {
    const day = Math.floor(Date.now() / DAY);
    const row = "INSERT OR REPLACE INTO days (day, requests, rows) VALUES (?, ?, ?)";
    state.storage.sql.exec(row, day, requests, rows);
  });
  await evictDurableObject(hub());
}

/** Catches what would go to the webhook, so no test reaches the internet. */
function catchWarnings() {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (to, init) => {
    expect(String(to)).toBe("https://warn.example/hook");
    sent.push(String(init?.body));
    return new Response();
  });
  return sent;
}

test("a phone that leaves doesn't make its PC too fast", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  // All in the same second, because the clock stands still. This is fine for a PC with one phone.
  for (let i = 0; i < 40; i++) pcSocket.sendTo(conn, bytes(1));
  for (let i = 0; i < 40; i++) await phoneSocket.next();
  phoneSocket.close();
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
  // It can't know yet that the phone is gone.
  pcSocket.sendTo(conn, bytes(1));
  await pcSocket.quiet();
  // It still can't send without a limit.
  for (let i = 0; i < 30; i++) pcSocket.sendTo(conn, bytes(1));
  await pcSocket.refused("rate");
});

test("30 messages in a second are fine, and one more closes the connection with rate", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  vi.setSystemTime(Date.now() + 1000);
  for (let i = 0; i < 30; i++) phoneSocket.send(bytes(i));
  for (let i = 0; i < 30; i++) expect(await pcSocket.next()).toEqual(framed(conn, bytes(i)));
  vi.setSystemTime(Date.now() + 1000);
  for (let i = 0; i < 31; i++) phoneSocket.send(bytes(i));
  await phoneSocket.refused("rate");
});

test("counts a connection as one and 20 messages as one", async () => {
  const { phoneSocket, pcSocket } = await pairOfDevices();
  const before = await used();
  await Socket.open();
  expect(await used()).toBe(before + 1);
  for (let second = 0; second < 2; second++) {
    vi.setSystemTime(Date.now() + 1000);
    for (let i = 0; i < 20; i++) phoneSocket.send(bytes(i));
    for (let i = 0; i < 20; i++) await pcSocket.next();
  }
  expect(await used()).toBe(before + 3);
});

test("never counts too little when the hub hibernates between messages", async () => {
  const { phoneSocket, pcSocket } = await pairOfDevices();
  await evictDurableObject(hub());
  const before = await used();
  for (let i = 0; i < 3; i++) {
    await evictDurableObject(hub());
    phoneSocket.send(bytes(i));
    await pcSocket.next();
  }
  expect(await used()).toBeGreaterThanOrEqual(before + 1);
  expect(await used()).toBeLessThanOrEqual(before + 3);
});

test("starts again from zero the next day", async () => {
  await setUsed(95_000);
  const refused = await Socket.open();
  await refused.refused("full");
  today += DAY;
  vi.setSystemTime(today);
  await connectPc(await Device.make());
  expect(await used()).toBeLessThan(5);
  expect((await usage()).rows).toBeLessThan(10);
});

test("at 50% sends one warning per day", async () => {
  await setUsed(49_998);
  await Socket.open();
  expect(sent).toHaveLength(0);
  await Socket.open();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toContain("50%");

  await Socket.open();
  await evictDurableObject(hub());
  await Socket.open();
  expect(sent).toHaveLength(1);

  today += DAY;
  vi.setSystemTime(today);
  await setUsed(50_000);
  await Socket.open();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
});

test("at 80% refuses PCs and phones it doesn't know and keeps open ones working", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  await setUsed(80_000);
  const stranger = await Socket.open();
  await answerAsPc(stranger, await Device.make());
  await stranger.refused("full");
  const pairing = await Socket.open();
  await pairing.nonce();
  pairing.say({ t: "pair", slot: "a".repeat(26) });
  await pairing.refused("full");

  pcSocket.sendTo(conn, bytes(1));
  expect(await phoneSocket.next()).toEqual(bytes(1));
  phoneSocket.send(bytes(2));
  expect(await pcSocket.next()).toEqual(framed(conn, bytes(2)));
});

test("a paired phone and its PC can still connect again at 80%", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  await setUsed(80_000);
  phoneSocket.close();
  pcSocket.close();
  const again = await connectPc(pc);
  await connectPhone(phone, pc, again);
});

test("at 95% refuses every new connection, so open ones last until the end of the day", async () => {
  const { pc } = await pairOfDevices();
  await setUsed(95_000);
  await expect(connectPc(pc)).rejects.toThrow();
  await (await Socket.open()).refused("full");
});

test("refused connections don't use up what is left for open ones", async () => {
  await setUsed(95_000);
  await (await Socket.open()).refused("full");
  const before = await used();
  for (let i = 0; i < 20; i++) await (await Socket.open()).refused("full");
  expect(await used()).toBe(before);
});

test("still gives out the settings when it is full", async () => {
  await setUsed(96_000);
  await (await Socket.open()).refused("full");
  const answer = await exports.default.fetch("https://relay.test/config.json");
  expect(answer.status).toBe(200);
  await answer.text();
});

test("closes a phone that has stopped taking messages", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  await runInDurableObject(hub(), (_, state) => {
    const [ws] = state.getWebSockets(conn);
    Object.defineProperty(ws, "bufferedAmount", { value: 128 * 1024 + 1 });
  });
  pcSocket.sendTo(conn, bytes(1));
  expect(await phoneSocket.next()).toEqual({ closed: 4003 });
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
});

test("a PC can allow 20 phones", async () => {
  const pc = await Device.make();
  const pcSocket = await connectPc(pc);
  const keys = [];
  for (let i = 0; i < 21; i++) keys.push((await Device.make()).signKey);
  for (const signKey of keys) pcSocket.say({ t: "allowPhone", signKey });
  await pcSocket.quiet();
  const saved = await runInDurableObject(hub(), (_, state) =>
    state.storage.sql.exec("SELECT key FROM phones WHERE pc = ?", pc.id).toArray(),
  );
  expect(saved.map((row) => row.key).sort()).toEqual(keys.slice(0, 20).sort());
});

test("writes the warning to the log when there is no webhook, or it fails", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  await warn(undefined, "half used");
  await warn("", "half used");
  const post = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
  await warn("https://warn.example/secret", "half used");
  post.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await warn("https://warn.example/secret", "half used");
  expect(log).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
});

test("puts addresses from one home together", () => {
  expect(network("203.0.113.5")).toBe("203.0.113.5");
  expect(network("2001:db8:1:2:3:4:5:6")).toBe(network("2001:DB8:1:2::9"));
  expect(network("2001:db8::1")).toBe(network("2001:0db8:0:0:ffff::"));
  expect(network("2001:db8:1:2::1")).not.toBe(network("2001:db8:1:3::1"));
  expect(network("::ffff:203.0.113.5")).toBe("203.0.113.5");
});

test("a PC may send more when it has more phones", async () => {
  const pc = await Device.make();
  const pcSocket = await connectPc(pc);
  const phones: Awaited<ReturnType<typeof connectPhone>>[] = [];
  for (let i = 0; i < 16; i++) {
    const phone = await Device.make();
    pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
    phones.push(await connectPhone(phone, pc, pcSocket));
    vi.setSystemTime(Date.now() + 1000);
  }
  // What a match does: an update and an alert for each phone, all at once.
  for (const { conn } of phones) for (const i of [1, 2, 3]) pcSocket.sendTo(conn, bytes(i));
  for (const { socket } of phones) {
    for (const i of [1, 2, 3]) expect(await socket.next()).toEqual(bytes(i));
  }
  vi.setSystemTime(Date.now() + 1000);
  for (let i = 0; i < 17 * 30 + 1; i++) pcSocket.sendTo(phones[0]!.conn, bytes(1));
  for (let i = 0; i < 17 * 30; i++) await phones[0]!.socket.next();
  await pcSocket.refused("rate");
});

test("counts what it writes, and writes little when it's busy", async () => {
  await evictDurableObject(hub());
  const before = await usage();
  const socket = await Socket.open();
  await socket.nonce();
  await runInDurableObject(hub(), async (it, state) => {
    const own = state.getWebSockets().find((one) => one.deserializeAttachment()?.role?.is === "new");
    // Nobody waits for these: the pace check refuses the connection, and the rest still count.
    for (let i = 0; i < 20 * 1000; i++) await it.webSocketMessage(own as WebSocket, bytes(1).buffer);
  });
  const after = await usage();
  expect(after.requests - before.requests).toBeGreaterThanOrEqual(1000);
  expect(after.requests - before.requests).toBeLessThan(1010);
  expect(after.rows - before.rows).toBeGreaterThan(10);
  expect(after.rows - before.rows).toBeLessThan(80);

  await evictDurableObject(hub());
  const saved = await usage();
  expect(saved.requests).toBeGreaterThanOrEqual(after.requests);
  expect(saved.requests).toBeLessThan(after.requests * 1.15 + 5);
  expect(saved.rows).toBeGreaterThanOrEqual(after.rows);
});

test("counts changes to the list of phones as rows", async () => {
  const pcSocket = await connectPc(await Device.make());
  const before = (await usage()).rows;
  const { signKey } = await Device.make();
  for (let i = 0; i < 10; i++) {
    pcSocket.say({ t: "allowPhone", signKey });
    pcSocket.say({ t: "removePhone", signKey });
  }
  await pcSocket.quiet();
  expect((await usage()).rows - before).toBeGreaterThanOrEqual(20);
});

/** Lets phones in and removes them again until the network's day is used up. */
async function useUpChanges(address: string) {
  const [pc, pcSocket] = await pcFrom(address);
  const { signKey } = await Device.make();
  for (let second = 0; second < 6; second++) {
    vi.setSystemTime(Date.now() + 1000);
    for (let i = 0; i < 10; i++) {
      pcSocket.say({ t: "allowPhone", signKey });
      pcSocket.say({ t: "removePhone", signKey });
    }
    // Its answer shows that the relay is through with all of them, and the clock can go on. Two
    // rounds in one second would be too fast.
    pcSocket.say({ t: "push", endpoint: "nowhere", body: "" });
    expect(await pcSocket.next()).toMatchObject({ t: "pushResult" });
  }
  return { pc, pcSocket };
}

async function pcFrom(address: string): Promise<[Device, Socket]> {
  const [pc, socket] = [await Device.make(), Socket.from(await knock(address))];
  await answerAsPc(socket, pc);
  expect(await socket.next()).toEqual({ t: "ready" });
  return [pc, socket];
}

/** The relay's answer comes next. */
async function knockAsPhone(phone: Device, pc: Device): Promise<Socket> {
  const socket = await Socket.open();
  await answerAsPhone(socket, phone, pc.id);
  return socket;
}

const savedFor = (pc: Device) =>
  runInDurableObject(hub(), (_, state) =>
    state.storage.sql.exec("SELECT key FROM phones WHERE pc = ?", pc.id).toArray(),
  );

test("one network can't use up everyone's rows by changing lists of phones", async () => {
  const before = (await usage()).rows;
  await useUpChanges("203.0.113.20");
  expect((await usage()).rows - before).toBeLessThan(300);
  // A sleep and new keys don't help.
  await evictDurableObject(hub());
  const [pc, pcSocket] = await pcFrom("203.0.113.20");
  const phone = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
  pcSocket.say({ t: "phones", signKeys: [phone.signKey] });
  await pcSocket.quiet();
  expect(await savedFor(pc)).toEqual([]);

  const [other, otherSocket] = await pcFrom("203.0.113.21");
  otherSocket.say({ t: "phones", signKeys: [phone.signKey] });
  await otherSocket.quiet();
  expect(await savedFor(other)).toEqual([{ key: phone.signKey }]);
});

test("a phone still gets in when its network can't change lists anymore", async () => {
  const address = "203.0.113.24";
  await useUpChanges(address);
  const [pc, pcSocket] = await pcFrom(address);
  const [one, two] = [await Device.make(), await Device.make()];
  // One just paired. The other was on the PC's list already.
  pcSocket.say({ t: "phones", signKeys: [two.signKey] });
  pcSocket.say({ t: "allowPhone", signKey: one.signKey });
  await pcSocket.quiet();
  const before = await connectPhone(one, pc, pcSocket);
  await connectPhone(two, pc, pcSocket);
  // Even after the hub slept.
  await evictDurableObject(hub());
  before.socket.close();
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn: before.conn });
  const { socket } = await connectPhone(one, pc, pcSocket);
  expect(await savedFor(pc)).toEqual([]);

  pcSocket.say({ t: "removePhone", signKey: one.signKey });
  await socket.refused("auth");
  await (await knockAsPhone(one, pc)).refused("auth");
  pcSocket.say({ t: "phones", signKeys: [] });
  await (await knockAsPhone(two, pc)).refused("auth");
});

test("a phone that couldn't be saved is saved once there is room again", async () => {
  const address = "203.0.113.25";
  await useUpChanges(address);
  const [pc, pcSocket] = await pcFrom(address);
  const phone = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
  await pcSocket.quiet();
  today += DAY;
  vi.setSystemTime(today);
  await connectPhone(phone, pc, pcSocket);
  expect(await savedFor(pc)).toEqual([{ key: phone.signKey }]);
});

test("a PC has no more than 20 phones, saved or not", async () => {
  const address = "203.0.113.26";
  await useUpChanges(address);
  const [pc, pcSocket] = await pcFrom(address);
  const phones = await Promise.all(Array.from({ length: 21 }, () => Device.make()));
  for (const { signKey } of phones) pcSocket.say({ t: "allowPhone", signKey });
  await pcSocket.quiet();
  await connectPhone(phones[19]!, pc, pcSocket);
  await (await knockAsPhone(phones[20]!, pc)).refused("auth");
});

test("no network address gets into the database", async () => {
  await useUpChanges("203.0.113.27");
  await useUpChanges("2001:db8:9:1::1");
  const saved = await runInDurableObject(hub(), (_, { storage: { sql } }) => {
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray();
    const names = tables.map(({ name }) => String(name)).filter((name) => !name.startsWith("_"));
    return JSON.stringify(names.map((name) => sql.exec(`SELECT * FROM "${name}"`).toArray()));
  });
  expect(saved).not.toContain("203.0.113");
  expect(saved).not.toContain("2001:db8");
});

test("a network can change its lists again the next day", async () => {
  await useUpChanges("203.0.113.22");
  today += DAY;
  vi.setSystemTime(today);
  const [pc, pcSocket] = await pcFrom("203.0.113.22");
  const { signKey } = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey });
  await pcSocket.quiet();
  expect(await savedFor(pc)).toEqual([{ key: signKey }]);
  const days = await runInDurableObject(hub(), (_, state) =>
    state.storage.sql.exec("SELECT DISTINCT day FROM change_counts").toArray(),
  );
  expect(days).toHaveLength(1);
});

test("changes from one provider's block of IPv6 addresses count together", async () => {
  await useUpChanges("2001:db8:7:1::1");
  const [pc, pcSocket] = await pcFrom("2001:db8:7:2::1");
  pcSocket.say({ t: "allowPhone", signKey: (await Device.make()).signKey });
  await pcSocket.quiet();
  expect(await savedFor(pc)).toEqual([]);
});

test("a phone removed after too many changes is still cut off", async () => {
  const address = "203.0.113.23";
  const [pc, pcSocket] = await pcFrom(address);
  const [one, two] = [await Device.make(), await Device.make()];
  pcSocket.say({ t: "phones", signKeys: [one.signKey, two.signKey] });
  const first = await connectPhone(one, pc, pcSocket);
  const second = await connectPhone(two, pc, pcSocket);
  await useUpChanges(address);
  pcSocket.say({ t: "removePhone", signKey: one.signKey });
  await first.socket.refused("auth");
  pcSocket.say({ t: "phones", signKeys: [] });
  await second.socket.refused("auth");
});

test("is full when the rows run out, and then stops changing lists but keeps routing", async () => {
  const { pc, phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  await setUsed(100, 80_000);
  const stranger = await Socket.open();
  await answerAsPc(stranger, await Device.make());
  await stranger.refused("full");
  expect(sent).toHaveLength(1);

  await setUsed(100, 90_000);
  const { signKey } = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey });
  await pcSocket.quiet();
  const saved = await runInDurableObject(hub(), (_, state) =>
    state.storage.sql.exec("SELECT key FROM phones WHERE pc = ?", pc.id).toArray(),
  );
  expect(saved).toEqual([{ key: phone.signKey }]);
  pcSocket.sendTo(conn, bytes(1));
  expect(await phoneSocket.next()).toEqual(bytes(1));
  // Removing a phone still cuts it off, even if the list can't be changed.
  pcSocket.say({ t: "removePhone", signKey: phone.signKey });
  await phoneSocket.refused("auth");
});

test("keeps routing when the count can't be saved", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  await runInDurableObject(hub(), (_, state) => {
    state.storage.sql.exec("ALTER TABLE days RENAME TO gone");
  });
  for (let second = 0; second < 3; second++) {
    vi.setSystemTime(Date.now() + 1000);
    for (let i = 0; i < 25; i++) phoneSocket.send(bytes(i));
    for (let i = 0; i < 25; i++) expect(await pcSocket.next()).toEqual(framed(conn, bytes(i)));
  }
  await runInDurableObject(hub(), (_, state) => {
    state.storage.sql.exec("ALTER TABLE gone RENAME TO days");
  });
});

test("one address can't keep connecting", async () => {
  const [address, other] = [newAddress(), newAddress()];
  // The count starts over with every minute of the real clock, so all of this has to fit in one.
  const left = 60_000 - (vi.getRealSystemTime() % 60_000);
  if (left < 10_000) await new Promise((done) => setTimeout(done, left));
  for (let i = 0; i < 60; i++) (await Socket.open(address)).close();
  await (await Socket.open(address)).refused("rate");
  await (await Socket.open(other)).nonce();
}, 20_000);

test("one address can have 200 connections open", async () => {
  const address = newAddress();
  const open: Socket[] = [];
  for (let i = 0; i < 200; i++) open.push(Socket.from(await knock(address)));
  await evictDurableObject(hub());
  const refused = await knock(address);
  expect(refused.status).toBe(429);
  await refused.text();
  await (await Socket.open(address)).refused("rate");
  await Socket.from(await knock(newAddress())).nonce();

  open[0]!.close();
  await open[1]!.nonce();
  await open[1]!.quiet();
  await Socket.from(await knock(address)).nonce();
});

test("closed and refused connections don't count as open", async () => {
  const address = newAddress();
  for (let i = 0; i < 210; i++) {
    const socket = Socket.from(await knock(address));
    await socket.nonce();
    if (i % 2) {
      socket.close();
    } else {
      socket.send("nonsense");
      await socket.refused("auth");
    }
  }
  const open = await runInDurableObject(hub(), (it) => it.openFrom(address));
  expect(open).toBeLessThanOrEqual(1);
});

test("a whole block of IPv6 addresses can use 5% of the day, not each part of it", async () => {
  const flood = Socket.from(await knock("2001:db8:77:1::1"));
  const nonce = await flood.nonce();
  await runInDurableObject(hub(), async (it, state) => {
    const ws = state
      .getWebSockets()
      .find((one) => one.deserializeAttachment()?.role?.nonce === nonce) as WebSocket;
    for (let i = 0; i < 20 * 5000; i++) await it.webSocketMessage(ws, bytes(1).buffer);
  });
  const refused = await knock("2001:db8:77:2::1");
  expect(refused.status).toBe(429);
  await refused.text();
  await Socket.from(await knock("2001:db8:78:1::1")).nonce();
});

test("one address can use 5% of the day, and refused connections count too", async () => {
  const address = newAddress();
  const flood = Socket.from(await knock(address));
  const nonce = await flood.nonce();
  const calm = Socket.from(await knock(address));
  await calm.nonce();
  await runInDurableObject(hub(), async (it, state) => {
    const ws = state
      .getWebSockets()
      .find((one) => one.deserializeAttachment()?.role?.nonce === nonce) as WebSocket;
    for (let i = 0; i < 20 * 5000; i++) await it.webSocketMessage(ws, bytes(1).buffer);
  });
  const refused = await knock(address);
  expect(refused.status).toBe(429);
  await refused.text();
  // What is still open from there is closed as soon as it sends something.
  calm.send("hello");
  await calm.refused("rate");
  await Socket.from(await knock(newAddress())).nonce();

  today += DAY;
  vi.setSystemTime(today);
  await Socket.from(await knock(address)).nonce();
});
