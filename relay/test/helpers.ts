import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import type { FromRelay, ToRelay } from "../src/messages";

export const hub = () => env.HUB.getByName("hub-0");

export function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const text = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export const fromBase64url = (text: string) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** A slot or device ID: 16 bytes as 26 lowercase letters and digits. */
export function shortId(bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(16))): string {
  let bits = "";
  for (const byte of bytes.slice(0, 16)) bits += byte.toString(2).padStart(8, "0");
  const groups = bits.match(/.{1,5}/g) ?? [];
  const letters = "abcdefghijklmnopqrstuvwxyz234567";
  return groups.map((five) => letters[parseInt(five.padEnd(5, "0"), 2)]).join("");
}

/** The keys of a PC or a phone. */
export class Device {
  private constructor(
    private readonly keys: CryptoKeyPair,
    readonly signKey: string,
    readonly id: string,
  ) {}

  static async make(): Promise<Device> {
    const made = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    const keys = made as CryptoKeyPair;
    const raw = (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer;
    const hash = await crypto.subtle.digest("SHA-256", raw);
    return new Device(keys, base64url(raw), shortId(new Uint8Array(hash)));
  }

  async sign(nonce: string, pc: string): Promise<string> {
    const text = new TextEncoder().encode(`varsel-relay-v1${nonce}${pc}`);
    return base64url(await crypto.subtle.sign("Ed25519", this.keys.privateKey, text));
  }
}

type Closed = { closed: number };
type Seen = FromRelay | Uint8Array | string | Closed;

/** A new network address each time, so that tests don't share the limits of one. */
let addresses = 0;
export function newAddress(): string {
  addresses += 1;
  return `10.${addresses >> 16}.${(addresses >> 8) & 255}.${addresses & 255}`;
}

const upgrade = (address: string) =>
  new Request("https://relay.test/ws", {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": address },
  });

/** Skips the limiter in front of the hub. */
export const knock = (address: string) => hub().fetch(upgrade(address));

/** One connection to the relay, and everything that came through it so far. */
export class Socket {
  private readonly seen: Seen[] = [];
  private wake: () => void = () => {};

  private constructor(private readonly ws: WebSocket) {
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") this.push(new Uint8Array(data as ArrayBuffer));
      else this.push(data.startsWith("{") ? (JSON.parse(data) as FromRelay) : data);
    });
    ws.addEventListener("close", ({ code }) => this.push({ closed: code }));
    ws.accept();
  }

  static async open(address = newAddress()): Promise<Socket> {
    return Socket.from(await exports.default.fetch(upgrade(address)));
  }

  static from(answer: Response): Socket {
    if (!answer.webSocket) throw new Error(`no WebSocket, status ${answer.status}`);
    return new Socket(answer.webSocket);
  }

  private push(seen: Seen) {
    this.seen.push(seen);
    this.wake();
  }

  /** Waits long enough for a slow computer. This isn't about how fast the relay is. */
  async next(): Promise<Seen> {
    const end = performance.now() + 10_000;
    while (this.seen.length === 0) {
      if (performance.now() > end) throw new Error("nothing came within 10 seconds");
      await new Promise<void>((done) => {
        this.wake = done;
        setTimeout(done, 100);
      });
    }
    return this.seen.shift() as Seen;
  }

  async nonce(): Promise<string> {
    const message = (await this.next()) as { t: string; nonce: string };
    expect(message.t).toBe("challenge");
    return message.nonce;
  }

  /** The connection ID in the next message, which has to be `peerOpen`. */
  async peer(): Promise<{ conn: string; phone: string | null; slot: string | null }> {
    const message = (await this.next()) as Extract<FromRelay, { t: "peerOpen" }>;
    expect(message.t).toBe("peerOpen");
    return { conn: message.conn, phone: message.phone, slot: message.slot };
  }

  async quiet(): Promise<void> {
    await new Promise((done) => setTimeout(done, 60));
    expect(this.seen).toEqual([]);
  }

  async refused(why: string): Promise<void> {
    expect(await this.next()).toEqual({ t: "refused", why });
    expect(await this.next()).toEqual({ closed: 1008 });
  }

  say(message: ToRelay) {
    this.ws.send(JSON.stringify(message));
  }

  send(raw: string | Uint8Array) {
    this.ws.send(raw);
  }

  /** What the PC sends: the connection ID, then the sealed message. */
  sendTo(conn: string, bytes: Uint8Array) {
    this.ws.send(framed(conn, bytes));
  }

  close() {
    this.ws.close(1000, "bye");
  }
}

export function framed(conn: string, bytes: Uint8Array): Uint8Array {
  const id = fromBase64url(conn);
  expect(id.length).toBe(16);
  const all = new Uint8Array(16 + bytes.length);
  all.set(id);
  all.set(bytes, 16);
  return all;
}

/** Answers the challenge as a PC. The next message should be `ready`. */
export async function answerAsPc(socket: Socket, pc: Device) {
  const sig = await pc.sign(await socket.nonce(), pc.id);
  socket.say({ t: "pc", signKey: pc.signKey, sig });
}

export async function answerAsPhone(socket: Socket, phone: Device, pc: string) {
  const sig = await phone.sign(await socket.nonce(), pc);
  socket.say({ t: "phone", pc, signKey: phone.signKey, sig });
}

export async function connectPc(pc: Device): Promise<Socket> {
  const socket = await Socket.open();
  await answerAsPc(socket, pc);
  expect(await socket.next()).toEqual({ t: "ready" });
  return socket;
}

/** Connects an allowed phone while its PC is there, and returns its connection ID too. */
export async function connectPhone(phone: Device, pc: Device, pcSocket: Socket) {
  const socket = await Socket.open();
  await answerAsPhone(socket, phone, pc.id);
  expect(await socket.next()).toEqual({ t: "ready" });
  const { conn } = await pcSocket.peer();
  return { socket, conn };
}

/** A PC with one paired phone, both connected. */
export async function pairOfDevices() {
  const [pc, phone] = [await Device.make(), await Device.make()];
  const pcSocket = await connectPc(pc);
  pcSocket.say({ t: "allowPhone", signKey: phone.signKey });
  const { socket: phoneSocket, conn } = await connectPhone(phone, pc, pcSocket);
  return { pc, phone, pcSocket, phoneSocket, conn };
}

export const bytes = (...values: number[]) => new Uint8Array(values);
