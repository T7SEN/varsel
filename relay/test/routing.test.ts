import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";
import rust from "../../crates/varsel-protocol/src/lib.rs?raw";
import {
  Device,
  Socket,
  answerAsPc,
  answerAsPhone,
  bytes,
  connectPc,
  connectPhone,
  framed,
  fromBase64url,
  hub,
  knock,
  newAddress,
  pairOfDevices,
} from "./helpers";

const KIB = 1024;

test("passes binary frames both ways without changing them", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  const every = Uint8Array.from({ length: 256 }, (_, i) => i);

  phoneSocket.send(every);
  expect(await pcSocket.next()).toEqual(framed(conn, every));
  pcSocket.sendTo(conn, every);
  expect(await phoneSocket.next()).toEqual(every);
});

test("keeps the order of messages", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  for (let i = 0; i < 20; i++) pcSocket.sendTo(conn, bytes(i));
  for (let i = 0; i < 20; i++) expect(await phoneSocket.next()).toEqual(bytes(i));
});

test("tells the PC which phone connected", async () => {
  const { pc, pcSocket } = await pairOfDevices();
  const phone = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
  await answerAsPhone(await Socket.open(), phone, pc.id);
  expect(await pcSocket.peer()).toEqual({
    conn: expect.any(String),
    phone: phone.signKey,
    slot: null,
  });
});

test("sends each phone only its own messages", async () => {
  const { pc, pcSocket, phoneSocket, conn } = await pairOfDevices();
  const second = await Device.make();
  pcSocket.say({ t: "allowPhone", signKey: second.signKey });
  const other = await connectPhone(second, pc, pcSocket);

  pcSocket.sendTo(other.conn, bytes(2));
  expect(await other.socket.next()).toEqual(bytes(2));
  await phoneSocket.quiet();
  pcSocket.sendTo(conn, bytes(1));
  expect(await phoneSocket.next()).toEqual(bytes(1));
  await other.socket.quiet();
});

test("keeps two PCs' phones apart", async () => {
  const [a, b] = [await pairOfDevices(), await pairOfDevices()];
  a.pcSocket.sendTo(b.conn, bytes(1));
  await b.phoneSocket.quiet();
  a.phoneSocket.send(bytes(2));
  expect(await a.pcSocket.next()).toEqual(framed(a.conn, bytes(2)));
  await b.pcSocket.quiet();
});

test("one PC can't remove another PC's phone", async () => {
  const [a, b] = [await pairOfDevices(), await pairOfDevices()];
  a.pcSocket.say({ t: "removePhone", signKey: b.phone.signKey });
  await b.phoneSocket.quiet();
  b.pcSocket.sendTo(b.conn, bytes(3));
  expect(await b.phoneSocket.next()).toEqual(bytes(3));

  const again = await Socket.open();
  await answerAsPhone(again, b.phone, b.pc.id);
  expect(await again.next()).toEqual({ t: "ready" });
});

test("a phone can't let other phones in", async () => {
  const { pc, pcSocket, phoneSocket } = await pairOfDevices();
  const friend = await Device.make();
  phoneSocket.say({ t: "allowPhone", signKey: friend.signKey });
  await phoneSocket.quiet();
  const socket = await Socket.open();
  await answerAsPhone(socket, friend, pc.id);
  await socket.refused("auth");
  await pcSocket.quiet();
});

test("only saves real keys", async () => {
  const { pc, phone, pcSocket } = await pairOfDevices();
  for (const signKey of ["", "x", phone.signKey + "A"]) pcSocket.say({ t: "allowPhone", signKey });
  await pcSocket.quiet();
  const saved = await runInDurableObject(hub(), (_, state) =>
    state.storage.sql.exec("SELECT key FROM phones WHERE pc = ?", pc.id).toArray(),
  );
  expect(saved).toEqual([{ key: phone.signKey }]);
});

test("a closed connection doesn't come back when the hub wakes up", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  const left = await runInDurableObject(hub(), (it, state) => {
    const ws = state.getWebSockets(conn)[0] as WebSocket;
    it.webSocketClose(ws, 1000);
    return ws.deserializeAttachment();
  });
  expect(left).toBeNull();
  expect(await phoneSocket.next()).toEqual({ closed: 1000 });
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
});

test("a connection the hub has closed doesn't come back either", async () => {
  const { pcSocket, conn } = await pairOfDevices();
  const left = await runInDurableObject(hub(), async (it, state) => {
    const ws = state.getWebSockets(conn)[0] as WebSocket;
    await it.webSocketMessage(ws, new ArrayBuffer(64 * KIB + 1));
    return ws.deserializeAttachment();
  });
  expect(left).toMatchObject({ role: null });
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
});

test("a second connection from the same PC replaces the first", async () => {
  const { pc, phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  const second = await connectPc(pc);
  expect(await pcSocket.next()).toEqual({ closed: 4001 });

  expect(await phoneSocket.next()).toEqual({ t: "pcOffline" });
  await answerAsPhone(phoneSocket, phone, pc.id);
  expect(await phoneSocket.next()).toEqual({ t: "ready" });
  expect(await second.peer()).toMatchObject({ phone: phone.signKey });
  second.sendTo(conn, bytes(4));
  expect(await phoneSocket.next()).toEqual(bytes(4));
});

test("a second connection from the same phone replaces the first", async () => {
  const { pc, phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  const socket = await Socket.open();
  await answerAsPhone(socket, phone, pc.id);
  expect(await socket.next()).toEqual({ t: "ready" });
  expect(await phoneSocket.next()).toEqual({ closed: 4001 });
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
  expect((await pcSocket.peer()).conn).not.toBe(conn);
});

test("a sign-in that comes late doesn't end a newer connection", async () => {
  const [pc, phone] = [await Device.make(), await Device.make()];
  const [latePc, latePhone] = [await Socket.open(), await Socket.open()];
  await new Promise((done) => setTimeout(done, 20));
  const pcSocket = await connectPc(pc);
  pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
  const { socket, conn } = await connectPhone(phone, pc, pcSocket);
  // What matters is when each one connected, even after a sleep.
  await evictDurableObject(hub());
  await answerAsPhone(latePhone, phone, pc.id);
  expect(await latePhone.next()).toEqual({ closed: 4001 });
  await answerAsPc(latePc, pc);
  expect(await latePc.next()).toEqual({ closed: 4001 });
  socket.send(bytes(1));
  expect(await pcSocket.next()).toEqual(framed(conn, bytes(1)));
});

test("tells phones pcOffline when the PC drops", async () => {
  const { pcSocket, phoneSocket } = await pairOfDevices();
  pcSocket.close();
  expect(await phoneSocket.next()).toEqual({ t: "pcOffline" });
});

test("tells the PC when a phone drops", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  phoneSocket.close();
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
  pcSocket.sendTo(conn, bytes(1));
  await pcSocket.quiet();
});

test("a phone that connects first waits for its PC", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  phoneSocket.close();
  await pcSocket.next();
  pcSocket.close();

  const early = await Socket.open();
  await answerAsPhone(early, phone, pc.id);
  expect(await early.next()).toEqual({ t: "pcOffline" });

  const back = await connectPc(pc);
  await answerAsPhone(early, phone, pc.id);
  expect(await early.next()).toEqual({ t: "ready" });
  expect(await back.peer()).toMatchObject({ phone: phone.signKey });
});

test("a message meant for the PC's last connection never reaches its next one", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  pcSocket.close();
  expect(await phoneSocket.next()).toEqual({ t: "pcOffline" });
  phoneSocket.send(bytes(1));

  const back = await connectPc(pc);
  phoneSocket.send(bytes(2));
  await back.quiet();
  await answerAsPhone(phoneSocket, phone, pc.id);
  expect(await phoneSocket.next()).toEqual({ t: "ready" });
  phoneSocket.send(bytes(3));
  const { conn } = await back.peer();
  expect(await back.next()).toEqual(framed(conn, bytes(3)));
});

test("removePhone closes that phone at once and refuses it afterward", async () => {
  const { pc, phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  pcSocket.say({ t: "removePhone", signKey: phone.signKey });
  await phoneSocket.refused("auth");
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });

  const again = await Socket.open();
  await answerAsPhone(again, phone, pc.id);
  await again.refused("auth");
});

test("a phone removed while its signature is being checked stays out", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  phoneSocket.close();
  await pcSocket.next();
  const socket = await Socket.open();
  const sig = await phone.sign(await socket.nonce(), pc.id);
  socket.say({ t: "phone", pc: pc.id, signKey: phone.signKey, sig });
  pcSocket.say({ t: "removePhone", signKey: phone.signKey });
  // Whichever came first, the phone ends up refused.
  let message = await socket.next();
  if ((message as { t?: string }).t === "ready") message = await socket.next();
  expect(message).toEqual({ t: "refused", why: "auth" });
});

test("a PC's whole list takes the place of the old one", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  const other = await Device.make();
  pcSocket.say({ t: "phones", signKeys: [other.signKey, "not a key"] });
  await phoneSocket.refused("auth");
  expect(await pcSocket.next()).toMatchObject({ t: "peerClosed" });
  await connectPhone(other, pc, pcSocket);
  const again = await Socket.open();
  await answerAsPhone(again, phone, pc.id);
  await again.refused("auth");
});

test("a list that is the same changes nothing", async () => {
  const { phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  const rows = () => runInDurableObject(hub(), (it) => it.usedToday().rows);
  const before = await rows();
  pcSocket.say({ t: "phones", signKeys: [phone.signKey, phone.signKey] });
  pcSocket.sendTo(conn, bytes(1));
  expect(await phoneSocket.next()).toEqual(bytes(1));
  expect(await rows()).toBe(before);
});

test("a phone stays allowed after the PC and the hub restart", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  await evictDurableObject(hub(), { webSockets: "close" });
  await pcSocket.next();
  await phoneSocket.next();
  await connectPhone(phone, pc, await connectPc(pc));
});

test("still routes after the hub hibernates", async () => {
  const { pc, pcSocket, phoneSocket, conn } = await pairOfDevices();
  const waiting = await Socket.open();
  await evictDurableObject(hub());
  phoneSocket.send(bytes(1));
  expect(await pcSocket.next()).toEqual(framed(conn, bytes(1)));

  await evictDurableObject(hub());
  pcSocket.sendTo(conn, bytes(2));
  expect(await phoneSocket.next()).toEqual(bytes(2));

  await evictDurableObject(hub());
  const other = await Device.make();
  await answerAsPc(waiting, other);
  expect(await waiting.next()).toEqual({ t: "ready" });

  await evictDurableObject(hub());
  await connectPc(pc);
  expect(await pcSocket.next()).toEqual({ closed: 4001 });
  expect(await phoneSocket.next()).toEqual({ t: "pcOffline" });
});

test("a phone that leaves while the hub sleeps is reported", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  await evictDurableObject(hub());
  phoneSocket.close();
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
});

test("phones hear that the PC left while the hub slept", async () => {
  const { pcSocket, phoneSocket } = await pairOfDevices();
  await evictDurableObject(hub());
  pcSocket.close();
  expect(await phoneSocket.next()).toEqual({ t: "pcOffline" });
});

test("a PC that leaves while the hub sleeps can come straight back", async () => {
  const { pc, phone, pcSocket, phoneSocket } = await pairOfDevices();
  await evictDurableObject(hub());
  pcSocket.close();
  const back = await connectPc(pc);
  phoneSocket.close();
  const { socket, conn } = await connectPhone(phone, pc, back);
  socket.send(bytes(1));
  expect(await back.next()).toEqual(framed(conn, bytes(1)));
});

test("a connection that ends while the hub sleeps is counted once", async () => {
  const address = "203.0.113.90";
  const [one] = [Socket.from(await knock(address)), Socket.from(await knock(address))];
  const open = () => runInDurableObject(hub(), (it) => it.openFrom(address));
  expect(await open()).toBe(2);
  await evictDurableObject(hub());
  one.close();
  await new Promise((done) => setTimeout(done, 100));
  expect(await open()).toBe(1);
});

test("answers ping with pong", async () => {
  const { pcSocket, phoneSocket } = await pairOfDevices();
  for (const socket of [pcSocket, phoneSocket]) {
    socket.send("ping");
    expect(await socket.next()).toBe("pong");
  }
});

test("passes 64 KiB and closes a phone that sends more", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  const most = new Uint8Array(64 * KIB).fill(7);
  phoneSocket.send(most);
  expect(await pcSocket.next()).toEqual(framed(conn, most));
  phoneSocket.send(new Uint8Array(64 * KIB + 1));
  expect(await phoneSocket.next()).toEqual({ closed: 1009 });
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
});

test("closes a PC that sends too much text", async () => {
  const pcSocket = await connectPc(await Device.make());
  pcSocket.send("x".repeat(64 * KIB + 1));
  expect(await pcSocket.next()).toEqual({ closed: 1009 });
});

test("ignores messages it doesn't know from a connected PC", async () => {
  const { pcSocket, phoneSocket, conn } = await pairOfDevices();
  for (const odd of ['{"t":"future"}', "nonsense", "null", '{"t":"allowPhone"}']) pcSocket.send(odd);
  pcSocket.send(bytes(1, 2, 3));
  phoneSocket.send('{"t":"allowPhone","signKey":"x"}');
  pcSocket.sendTo(conn, bytes(5));
  expect(await phoneSocket.next()).toEqual(bytes(5));
  await pcSocket.quiet();
});

test("gives the phone app its settings", async () => {
  const answer = await exports.default.fetch("https://relay.test/config.json");
  const inRust = /PROTOCOL_VERSION: u16 = (\d+);/.exec(rust)?.[1];
  const { pushKey, protocol } = await answer.json<{ pushKey: string; protocol: number }>();
  expect(protocol).toBe(Number(inRust));
  // A browser only takes a real key here.
  const curve = { name: "ECDSA", namedCurve: "P-256" };
  await crypto.subtle.importKey("raw", fromBase64url(pushKey), curve, false, ["verify"]);
});

test("only takes WebSockets at /ws", async () => {
  const answer = await exports.default.fetch("https://relay.test/ws");
  expect(answer.status).toBe(426);
  await answer.text();
});

test("another website can't open connections with its visitors' browsers", async () => {
  const from = (origin: string) =>
    exports.default.fetch(
      new Request("https://relay.test/ws", {
        headers: { Upgrade: "websocket", "CF-Connecting-IP": newAddress(), Origin: origin },
      }),
    );
  for (const origin of ["https://evil.test", "https://relay.test.evil.test", "null"]) {
    const answer = await from(origin);
    expect(answer.status).toBe(403);
    await answer.text();
  }
  await Socket.from(await from("https://relay.test")).nonce();
});
