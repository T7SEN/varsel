import { evictDurableObject } from "cloudflare:test";
import { afterEach, expect, test, vi } from "vitest";
import type { SlotKind } from "../src/messages";
import { Device, Socket, bytes, connectPc, framed, hub, shortId } from "./helpers";

afterEach(() => vi.useRealTimers());

async function pcWithSlot(kind: SlotKind) {
  const pc = await Device.make();
  const pcSocket = await connectPc(pc);
  const slot = shortId();
  pcSocket.say({ t: "openSlot", slot, kind });
  await pcSocket.quiet();
  return { pc, pcSocket, slot };
}

/** Each try comes from its own address, unless one is given. */
async function pair(slot: string, address?: string) {
  const socket = await Socket.open(address);
  await socket.nonce();
  socket.say({ t: "pair", slot });
  return socket;
}

test("a new phone and the PC can talk through a slot", async () => {
  const { pcSocket, slot } = await pcWithSlot("qr");
  const phone = await pair(slot);
  expect(await phone.next()).toEqual({ t: "ready" });
  const { conn, ...rest } = await pcSocket.peer();
  expect(rest).toEqual({ phone: null, slot });

  phone.send(bytes(1));
  expect(await pcSocket.next()).toEqual(framed(conn, bytes(1)));
  pcSocket.sendTo(conn, bytes(2));
  expect(await phone.next()).toEqual(bytes(2));
});

test("a slot still works after the hub hibernates", async () => {
  const { pcSocket, slot } = await pcWithSlot("code");
  await evictDurableObject(hub());
  expect(await (await pair(slot)).next()).toEqual({ t: "ready" });
  expect(await pcSocket.peer()).toMatchObject({ slot });
});

test("a pairing slot closes after one successful pairing", async () => {
  const { pcSocket, slot } = await pcWithSlot("qr");
  const code = shortId();
  pcSocket.say({ t: "openSlot", slot: code, kind: "code" });
  const phone = await pair(slot);
  await phone.next();
  const { conn } = await pcSocket.peer();

  pcSocket.sendTo(conn, bytes(9));
  pcSocket.say({ t: "allowPhone", signKey: (await Device.make()).signKey });
  // The PC's last message still arrives before the connection closes.
  expect(await phone.next()).toEqual(bytes(9));
  await phone.refused("slot");
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
  // The window shows a QR code and a typed code for the same pairing, so both are used up.
  await (await pair(slot)).refused("slot");
  await (await pair(code)).refused("slot");
});

test("a pairing slot closes after 2 minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { pcSocket, slot } = await pcWithSlot("qr");
  vi.setSystemTime(Date.now() + 119_000);
  expect(await (await pair(slot)).next()).toEqual({ t: "ready" });
  await pcSocket.peer();
  vi.setSystemTime(Date.now() + 1_000);
  await (await pair(slot)).refused("slot");
});

test("opening the same slot again doesn't give it more time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { pcSocket, slot } = await pcWithSlot("qr");
  vi.setSystemTime(Date.now() + 60_000);
  pcSocket.say({ t: "openSlot", slot, kind: "qr" });
  await pcSocket.quiet();
  vi.setSystemTime(Date.now() + 60_000);
  await (await pair(slot)).refused("slot");
});

test("closeSlot closes the slot and whoever is in it", async () => {
  const { pcSocket, slot } = await pcWithSlot("code");
  const phone = await pair(slot);
  await phone.next();
  const { conn } = await pcSocket.peer();
  pcSocket.say({ t: "closeSlot", slot });
  await phone.refused("slot");
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
  await (await pair(slot)).refused("slot");
});

test("a slot closes with its PC", async () => {
  const { pcSocket, slot } = await pcWithSlot("qr");
  const phone = await pair(slot);
  await phone.next();
  pcSocket.close();
  await phone.refused("slot");
  await (await pair(slot)).refused("slot");
});

test("a code slot closes after 5 failed handshakes", async () => {
  const { pcSocket, slot } = await pcWithSlot("code");
  for (let i = 0; i < 5; i++) {
    const phone = await pair(slot);
    expect(await phone.next()).toEqual({ t: "ready" });
    const { conn } = await pcSocket.peer();
    phone.close();
    expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });
    if (i === 2) await evictDurableObject(hub());
  }
  await (await pair(slot)).refused("slot");
});

test("another PC can't take over a slot", async () => {
  const { pcSocket, slot } = await pcWithSlot("qr");
  const other = await connectPc(await Device.make());
  other.say({ t: "openSlot", slot, kind: "qr" });
  other.say({ t: "closeSlot", slot });
  await other.quiet();
  expect(await (await pair(slot)).next()).toEqual({ t: "ready" });
  expect(await pcSocket.peer()).toMatchObject({ slot });
  await other.quiet();
});

test("a phone in a slot can't act as a PC", async () => {
  const { pcSocket, slot } = await pcWithSlot("qr");
  const phone = await pair(slot);
  await phone.next();
  await pcSocket.peer();
  const mine = shortId();
  phone.say({ t: "openSlot", slot: mine, kind: "qr" });
  await phone.quiet();
  await (await pair(mine)).refused("slot");
});

test("only opens slots with a real name", async () => {
  const { pcSocket } = await pcWithSlot("qr");
  pcSocket.say({ t: "openSlot", slot: "1234", kind: "qr" });
  await pcSocket.quiet();
  await (await pair("1234")).refused("slot");
});

test("a PC can have 4 slots open at once", async () => {
  const { pcSocket } = await pcWithSlot("qr");
  const more = [shortId(), shortId(), shortId(), shortId()];
  for (const slot of more) pcSocket.say({ t: "openSlot", slot, kind: "qr" });
  await pcSocket.quiet();
  expect(await (await pair(more[2]!)).next()).toEqual({ t: "ready" });
  await (await pair(more[3]!)).refused("slot");
});

test("5 unknown slots from one network address within 2 minutes are refused with rate", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { slot } = await pcWithSlot("qr");
  for (let i = 0; i < 5; i++) await (await pair(shortId(), "203.0.113.5")).refused("slot");
  // Even the right slot is refused now, so it doesn't help to keep guessing.
  await (await pair(slot, "203.0.113.5")).refused("rate");
  expect(await (await pair(slot, "203.0.113.6")).next()).toEqual({ t: "ready" });
  vi.setSystemTime(Date.now() + 120_000);
  await (await pair(shortId(), "203.0.113.5")).refused("slot");
});

test("counts one home's IPv6 addresses as one", async () => {
  for (let i = 0; i < 5; i++) await (await pair(shortId(), `2001:db8:1:2::${i}`)).refused("slot");
  await (await pair(shortId(), "2001:db8:1:2:ffff::1")).refused("rate");
  await (await pair(shortId(), "2001:db8:1:3::1")).refused("slot");
});
