import { runInDurableObject } from "cloudflare:test";
import { afterEach, expect, test, vi } from "vitest";
import { deviceId, isKey, isProven } from "../src/auth";
import {
  Device,
  Socket,
  answerAsPc,
  answerAsPhone,
  bytes,
  connectPc,
  hub,
  pairOfDevices,
} from "./helpers";

afterEach(() => vi.useRealTimers());

test("checks a signature made by the PC app", async () => {
  // The same sample is in crates/varsel-protocol/tests/relay.rs.
  const nonce = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
  const signKey = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw";
  const sig =
    "HvyF8wQg5-DImW2t3JCh-avWwZMV1ij7LpW5e1jzzuvL3u1YzWA9iUKG0Jo_roT3C51hMFdDAE2DvYJCw9dcBA";

  expect(await deviceId(signKey)).toBe("72asyextvngonlc5w2nmguxzay");
  expect(await isProven({ nonce, pc: "72asyextvngonlc5w2nmguxzay", signKey, sig })).toBe(true);
  expect(await isProven({ nonce, pc: "a2asyextvngonlc5w2nmguxzay", signKey, sig })).toBe(false);
});

test("each key can only be written one way", () => {
  // Both end in the same bits, so without this check a phone could be known by several names.
  expect(isKey("6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw")).toBe(true);
  expect(isKey("6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0ix")).toBe(false);
});

test("refuses a PC whose signature is wrong", async () => {
  const [pc, other] = [await Device.make(), await Device.make()];
  const socket = await Socket.open();
  const sig = await other.sign(await socket.nonce(), pc.id);
  socket.say({ t: "pc", signKey: pc.signKey, sig });
  await socket.refused("auth");
});

test("refuses a replayed signature", async () => {
  const pc = await Device.make();
  const first = await Socket.open();
  const sig = await pc.sign(await first.nonce(), pc.id);
  first.say({ t: "pc", signKey: pc.signKey, sig });
  expect(await first.next()).toEqual({ t: "ready" });

  const second = await Socket.open();
  await second.nonce();
  second.say({ t: "pc", signKey: pc.signKey, sig });
  await second.refused("auth");
  await first.quiet();
});

test("refuses a phone the PC has not allowed", async () => {
  const [pc, phone] = [await Device.make(), await Device.make()];
  const pcSocket = await connectPc(pc);
  const socket = await Socket.open();
  await answerAsPhone(socket, phone, pc.id);
  await socket.refused("auth");
  await pcSocket.quiet();
});

test("a phone allowed by one PC is refused by another", async () => {
  const { phone } = await pairOfDevices();
  const other = await Device.make();
  await connectPc(other);
  const socket = await Socket.open();
  await answerAsPhone(socket, phone, other.id);
  await socket.refused("auth");
});

test("refuses a phone that signed for a different PC", async () => {
  const { pc, phone } = await pairOfDevices();
  const other = await Device.make();
  const socket = await Socket.open();
  const sig = await phone.sign(await socket.nonce(), other.id);
  socket.say({ t: "phone", pc: pc.id, signKey: phone.signKey, sig });
  await socket.refused("auth");
});

test.each([
  ["text that isn't JSON", "hello"],
  ["an unknown message", '{"t":"admin"}'],
  ["missing fields", '{"t":"pc"}'],
  ["null", "null"],
  ["fields of the wrong type", '{"t":"pc","signKey":7,"sig":{}}'],
  ["a key that isn't base64url", '{"t":"pc","signKey":"%%%","sig":"%%%"}'],
  ["a key that is too short", '{"t":"pc","signKey":"AAAA","sig":"AAAA"}'],
  ["a message only a PC may send", '{"t":"openSlot","slot":"x","kind":"qr"}'],
  ["an encrypted message", bytes(1, 2, 3)],
])("refuses %s before anyone has proven who they are", async (_, message) => {
  const socket = await Socket.open();
  await socket.nonce();
  socket.send(message);
  await socket.refused("auth");
});

/** The hub's own end of the connection that was asked to sign this. */
function asked(state: DurableObjectState, nonce: string): WebSocket {
  const found = state.getWebSockets().filter((ws) => {
    const saved = ws.deserializeAttachment() as { role: { nonce?: string } } | null;
    return saved?.role.nonce === nonce;
  });
  expect(found).toHaveLength(1);
  return found[0] as WebSocket;
}

test("two answers at once count once", async () => {
  const pc = await Device.make();
  const socket = await Socket.open();
  const nonce = await socket.nonce();
  const sig = await pc.sign(nonce, pc.id);
  const answer = JSON.stringify({ t: "pc", signKey: pc.signKey, sig });
  await runInDurableObject(hub(), async (it, state) => {
    const ws = asked(state, nonce);
    await Promise.all([it.webSocketMessage(ws, answer), it.webSocketMessage(ws, answer)]);
  });
  expect(await socket.next()).toEqual({ t: "ready" });
  await socket.quiet();
});

test("a phone that hangs up while its signature is being checked is gone", async () => {
  const { pc, phone, pcSocket, phoneSocket, conn } = await pairOfDevices();
  phoneSocket.close();
  expect(await pcSocket.next()).toEqual({ t: "peerClosed", conn });

  const socket = await Socket.open();
  const nonce = await socket.nonce();
  const sig = await phone.sign(nonce, pc.id);
  const answer = JSON.stringify({ t: "phone", pc: pc.id, signKey: phone.signKey, sig });
  await runInDurableObject(hub(), async (it, state) => {
    const ws = asked(state, nonce);
    const checking = it.webSocketMessage(ws, answer);
    it.webSocketClose(ws, 1000);
    await checking;
  });
  await pcSocket.quiet();
});

test("a connection that doesn't answer is closed when someone else connects later", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const silent = await Socket.open();
  await silent.nonce();

  vi.setSystemTime(Date.now() + 29_000);
  await Socket.open();
  await silent.quiet();

  vi.setSystemTime(Date.now() + 2_000);
  await Socket.open();
  // It isn't told "refused", because a phone would take that as "no longer paired".
  expect(await silent.next()).toEqual({ closed: 4002 });
});

test("a PC that is connected is never closed for being quiet", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { pcSocket, phoneSocket } = await pairOfDevices();
  vi.setSystemTime(Date.now() + 3_600_000);
  await answerAsPc(await Socket.open(), await Device.make());
  await pcSocket.quiet();
  await phoneSocket.quiet();
});
