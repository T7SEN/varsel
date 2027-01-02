import { DurableObject } from "cloudflare:workers";
import config from "../public/config.json";
import { deviceId, fromBase64url, isKey, isProven, isShortId, newNonce, toBase64url } from "./auth";
import {
  ANSWER_TIME,
  Addresses,
  Changes,
  DailyUse,
  LARGEST_MESSAGE,
  MOST_CODE_TRIES,
  MOST_OPEN,
  MOST_PHONES,
  MOST_SLOTS,
  MOST_WAITING,
  Pace,
  PushPace,
  SLOT_TIME,
  network,
  warn,
} from "./limits";
import { CLOSED, readMessage } from "./messages";
import type { FromRelay, Refusal, SlotKind, ToRelay } from "./messages";
import { Alerts } from "./push";

const CONN_BYTES = 16;

interface Slot {
  slot: string;
  kind: SlotKind;
  until: number;
  tries: number;
}

type Role =
  /** Hasn't proven who it is. `again` means it did before, and its PC has just come back. */
  | { is: "new"; nonce: string; since: number; again: boolean }
  /** `unsaved` are phones it lets in that didn't fit in the day's rows. */
  | { is: "pc"; pc: string; slots: Slot[]; unsaved: string[] }
  /** `live` is false while its PC isn't connected. */
  | { is: "phone"; pc: string; key: string; live: boolean }
  /** A phone in a pairing slot. Nobody knows who it is yet. */
  | { is: "pair"; pc: string; slot: string };

interface Peer {
  conn: string;
  ws: WebSocket;
  address: string;
  /** When it connected. */
  opened: number;
  role: Role;
  pace: Pace;
  checking: boolean;
}

/**
 * What is kept with a connection while the hub sleeps, until it is closed. The role is null once
 * the hub has said goodbye, but the other side hasn't yet.
 */
interface Saved {
  address: string;
  opened: number;
  role: Role | null;
}

/**
 * Connects every PC with its phones. There is one hub for all of them, because the free plan
 * counts the time a hub is awake and not how many it serves.
 *
 * It sleeps whenever nothing is happening, and the connections stay open. That clears its memory,
 * so everything that matters is saved with each connection or in the database.
 */
export class Hub extends DurableObject<Cloudflare.Env> {
  private readonly peers = new Map<string, Peer>();
  private readonly pcs = new Map<string, Peer>();
  /** The connections that count as open for their address. */
  private readonly counted = new Set<string>();
  private readonly addresses = new Addresses();
  private readonly pushes = new PushPace();
  private readonly use: DailyUse;
  private readonly changes: Changes;
  private readonly alerts: Alerts;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS phones (
      pc TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (pc, key)
    ) WITHOUT ROWID`);
    this.use = new DailyUse(ctx.storage.sql, (message) => {
      ctx.waitUntil(warn(env.WARN_WEBHOOK_URL, message));
    });
    this.changes = new Changes(ctx.storage.sql);
    this.alerts = new Alerts({
      privateKey: env.VAPID_PRIVATE_KEY,
      pushKey: config.pushKey,
      contact: env.CONTACT_URL,
      sql: ctx.storage.sql,
      mayWrite: () => this.use.mayWrite,
      wrote: (rows) => this.use.wrote(rows),
    });
    // Answered without waking the hub, so keeping a connection alive is free.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    for (const ws of ctx.getWebSockets()) this.remember(ws);
  }

  /** Picks up a connection from before the hub slept. */
  private remember(ws: WebSocket) {
    const saved = ws.deserializeAttachment() as Saved | null;
    const conn = this.ctx.getTags(ws)[0];
    if (!saved || !conn || this.counted.has(conn)) return;
    const { address, opened, role } = saved;
    this.count(conn, address);
    // This PC may have connected again already.
    if (!role || (role.is === "pc" && this.pcs.has(role.pc))) return;
    this.add({ conn, ws, address, opened, role, pace: new Pace(), checking: false });
  }

  private count(conn: string, address: string) {
    this.counted.add(conn);
    this.addresses.setOpen(address, this.addresses.open(address) + 1);
  }

  usedToday(): { requests: number; rows: number } {
    return this.use.today;
  }

  openFrom(address: string): number {
    return this.addresses.open(network(address));
  }

  override async fetch(request: Request): Promise<Response> {
    const full = this.use.full;
    this.use.connection();
    if (full) return new Response("full", { status: 503 });
    const address = network(request.headers.get("CF-Connecting-IP") ?? "");
    this.addresses.connected(address);
    if (this.addresses.tooMuch(address) || this.addresses.open(address) >= MOST_OPEN) {
      return new Response("rate", { status: 429 });
    }
    this.closeUnanswered();

    const [client, ws] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const conn = toBase64url(crypto.getRandomValues(new Uint8Array(CONN_BYTES)));
    this.ctx.acceptWebSocket(ws, [conn]);
    this.count(conn, address);
    const role: Role = { is: "new", nonce: "", since: 0, again: false };
    const opened = Date.now();
    const peer = { conn, ws, address, opened, role, pace: new Pace(), checking: false };
    this.add(peer);
    this.challenge(peer, false);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    this.use.message();
    const saved = ws.deserializeAttachment() as Saved | null;
    if (saved) this.addresses.message(saved.address);
    const peer = this.peerOf(ws);
    // Closing doesn't stop the other side from sending. That still counts against its address.
    if (!peer) return;
    if ((typeof data === "string" ? data.length : data.byteLength) > LARGEST_MESSAGE) {
      return this.drop(peer, CLOSED.tooBig);
    }
    const { role } = peer;
    const message = typeof data === "string" ? readMessage(data) : undefined;
    const push = role.is === "pc" && message?.t === "push" ? message : undefined;
    // Alerts have their own limit, because a PC sends one to each phone at the same moment.
    const mayPush = push && role.is === "pc" && !this.pushes.tooMany(role.pc, peer.address);
    const tooFast = !mayPush && peer.pace.tooFast(() => this.phonesNow(peer));
    if (tooFast || this.addresses.tooMuch(peer.address)) return this.refuse(peer, "rate");
    if (typeof data !== "string") return this.pass(peer, new Uint8Array(data));

    if (role.is === "new") await this.meet(peer, role, message);
    else if (role.is !== "pc" || !message) return;
    else if (message.t !== "push") this.obey(peer, role, message);
    else await this.alert(peer, role.pc, message, mayPush === true);
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    // When this is what woke the hub, the connection was missing from the list of open ones.
    this.remember(ws);
    const sendable = code === 1000 || (code >= 3000 && code < 5000);
    const peer = this.peerOf(ws);
    if (peer) this.drop(peer, sendable ? code : undefined);
    this.gone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.remember(ws);
    const peer = this.peerOf(ws);
    if (peer) this.drop(peer);
    this.gone(ws);
  }

  /** The other side is really gone now. This can be called twice. */
  private gone(ws: WebSocket) {
    const saved = ws.deserializeAttachment() as Saved | null;
    if (!saved) return;
    ws.serializeAttachment(null);
    this.counted.delete(this.ctx.getTags(ws)[0] ?? "");
    this.addresses.setOpen(saved.address, this.addresses.open(saved.address) - 1);
  }

  // Finding out who is connecting.

  private challenge(peer: Peer, again: boolean) {
    const nonce = newNonce();
    this.become(peer, { is: "new", nonce, since: Date.now(), again });
    this.tell(peer, { t: "challenge", nonce });
  }

  private async meet(peer: Peer, role: Role & { is: "new" }, message: ToRelay | undefined) {
    // One answer for each nonce. Anything sent while it is being checked is too early.
    if (peer.checking) return;
    if (message?.t === "pair") return this.letPair(peer, message.slot);
    if (message?.t !== "pc" && message?.t !== "phone") return this.refuse(peer, "auth");

    peer.checking = true;
    const { signKey, sig } = message;
    const pc = message.t === "pc" ? await deviceId(signKey) : message.pc;
    const proven = pc !== undefined && (await isProven({ nonce: role.nonce, pc, signKey, sig }));
    peer.checking = false;
    // It may have hung up in the meantime.
    if (this.peers.get(peer.conn) !== peer) return;
    if (!proven) this.refuse(peer, "auth");
    else if (message.t === "pc") this.letPcIn(peer, pc);
    else this.letPhoneIn(peer, pc, signKey);
  }

  private letPcIn(peer: Peer, pc: string) {
    const before = this.pcs.get(pc);
    if (before && before.opened > peer.opened) return this.drop(peer, CLOSED.replaced);
    // One without phones can wait until tomorrow.
    if (this.use.nearlyFull && this.saved(pc).size === 0) return this.refuse(peer, "full");
    if (before) this.drop(before, CLOSED.replaced);
    this.become(peer, { is: "pc", pc, slots: [], unsaved: [] });
    this.tell(peer, { t: "ready" });
    // The phones sign in again. That separates what they sent to the PC's last connection,
    // which this one can't read, from what they send now.
    for (const [phone] of this.phonesOf(pc)) this.challenge(phone, true);
  }

  private letPhoneIn(peer: Peer, pc: string, key: string) {
    const allowed = this.ctx.storage.sql.exec(
      "SELECT 1 FROM phones WHERE pc = ? AND key = ?",
      pc,
      key,
    );
    if (allowed.toArray().length === 0) {
      const pcPeer = this.pcs.get(pc);
      if (pcPeer?.role.is !== "pc" || !pcPeer.role.unsaved.includes(key)) {
        return this.refuse(peer, "auth");
      }
      // There may be room by now.
      this.change(pcPeer, pcPeer.role, [key], []);
    }
    const before = this.phonesOf(pc).filter(([, role]) => role.key === key);
    // A sign-in can get stuck on the way and arrive after the phone has connected again.
    if (before.some(([phone]) => phone.opened > peer.opened)) {
      return this.drop(peer, CLOSED.replaced);
    }
    for (const [phone] of before) this.drop(phone, CLOSED.replaced);
    const pcPeer = this.pcs.get(pc);
    this.become(peer, { is: "phone", pc, key, live: pcPeer !== undefined });
    if (!pcPeer) return this.tell(peer, { t: "pcOffline" });
    this.tell(peer, { t: "ready" });
    this.tell(pcPeer, { t: "peerOpen", conn: peer.conn, phone: key, slot: null });
  }

  private letPair(peer: Peer, slot: string) {
    if (this.use.nearlyFull) return this.refuse(peer, "full");
    if (this.addresses.guessing(peer.address)) return this.refuse(peer, "rate");
    const found = this.findSlot(slot);
    if (!found) {
      this.addresses.guessed(peer.address);
      return this.refuse(peer, "slot");
    }
    // The relay can't see whether a typed code was right, but each connection is one guess.
    if (found.open.kind === "code" && found.open.tries >= MOST_CODE_TRIES) {
      return this.refuse(peer, "slot");
    }
    found.open.tries += 1;
    this.become(found.peer, found.peer.role);
    this.become(peer, { is: "pair", pc: found.pc, slot });
    this.tell(peer, { t: "ready" });
    this.tell(found.peer, { t: "peerOpen", conn: peer.conn, phone: null, slot });
  }

  // What a PC can ask for.

  private obey(peer: Peer, role: Role & { is: "pc" }, message: ToRelay) {
    const { pc } = role;
    switch (message.t) {
      case "openSlot": {
        const slots = role.slots.filter(({ until }) => until > Date.now());
        const { slot, kind } = message;
        if (!isShortId(slot) || slots.length >= MOST_SLOTS || this.findSlot(slot)) return;
        slots.push({ slot, kind, until: Date.now() + SLOT_TIME, tries: 0 });
        return this.become(peer, { ...role, slots });
      }
      case "closeSlot":
        return this.closeSlots(peer, role, (slot) => slot === message.slot);
      case "allowPhone": {
        if (!isKey(message.signKey)) return;
        const count = this.saved(pc).size + role.unsaved.length;
        const now = count < MOST_PHONES ? this.change(peer, role, [message.signKey], []) : role;
        // A phone was paired, so this pairing is used up.
        return this.closeSlots(peer, now, () => true);
      }
      case "removePhone":
        this.change(peer, role, [], [message.signKey]);
        return this.shutOut(pc, (key) => key === message.signKey);
      case "phones": {
        const wanted = new Set(message.signKeys.filter(isKey).slice(0, MOST_PHONES));
        const saved = this.saved(pc);
        const gone = [...saved].filter((key) => !wanted.has(key));
        const missing = [...wanted].filter((key) => !saved.has(key));
        this.change(peer, { ...role, unsaved: [] }, missing, gone);
        this.shutOut(pc, (key) => !wanted.has(key));
      }
    }
  }

  private saved(pc: string): Set<string> {
    const { sql } = this.ctx.storage;
    const rows = sql.exec<{ key: string }>("SELECT key FROM phones WHERE pc = ?", pc).toArray();
    return new Set(rows.map(({ key }) => key));
  }

  /**
   * Changes the list of phones this PC lets in. It may be too late in the day for that. Then new
   * phones get in for as long as the PC stays connected, and it sends its whole list again on the
   * next connection. It refuses removed phones itself.
   */
  private change(peer: Peer, role: Role & { is: "pc" }, add: string[], remove: string[]) {
    const { address } = peer;
    const { pc } = role;
    const others = role.unsaved.filter((key) => !add.includes(key) && !remove.includes(key));
    const fits = this.use.mayWrite && !this.changes.tooMany(address);
    const now = { ...role, unsaved: fits ? others : [...others, ...add] };
    this.become(peer, now);
    if (fits) this.write(address, pc, add, remove);
    return now;
  }

  private write(address: string, pc: string, add: string[], remove: string[]) {
    const { sql } = this.ctx.storage;
    const write = (query: string, keys: string[]) =>
      keys.reduce((rows, key) => rows + sql.exec(query, pc, key).rowsWritten, 0);
    const rows =
      write("DELETE FROM phones WHERE pc = ? AND key = ?", remove) +
      write("INSERT OR IGNORE INTO phones (pc, key) VALUES (?, ?)", add);
    if (rows > 0) this.use.wrote(rows + this.changes.made(address, rows));
  }

  private shutOut(pc: string, which: (key: string) => boolean) {
    for (const [phone, { key }] of this.phonesOf(pc)) if (which(key)) this.refuse(phone, "auth");
  }

  private async alert(peer: Peer, pc: string, push: ToRelay & { t: "push" }, allowed: boolean) {
    const { endpoint, body, id } = push;
    // Without a phone, there's nobody to tell. Anyone can make keys for a PC.
    const { role, address } = peer;
    const hasPhone = role.is === "pc" && (role.unsaved.length > 0 || this.saved(pc).size > 0);
    const status =
      allowed && hasPhone
        ? await this.alerts.send(endpoint, body, address, push.seconds)
        : 429;
    // The PC may have connected again in the meantime.
    const result = { t: "pushResult", endpoint, status } as const;
    this.tell(this.pcs.get(pc) ?? peer, id === undefined ? result : { ...result, id });
  }

  private closeSlots(peer: Peer, role: Role & { is: "pc" }, which: (slot: string) => boolean) {
    if (role.slots.some(({ slot }) => which(slot))) {
      this.become(peer, { ...role, slots: role.slots.filter(({ slot }) => !which(slot)) });
    }
    for (const { peer: phone, role: { slot } } of this.pairingWith(role.pc)) {
      if (which(slot)) this.refuse(phone, "slot");
    }
  }

  private findSlot(slot: string) {
    for (const [pc, peer] of this.pcs) {
      const slots = peer.role.is === "pc" ? peer.role.slots : [];
      const open = slots.find((one) => one.slot === slot && one.until > Date.now());
      if (open) return { pc, peer, open };
    }
    return undefined;
  }

  // Passing on what the relay can't read.

  private pass(from: Peer, message: Uint8Array) {
    const { role } = from;
    if (role.is === "new") {
      // Meant for the PC's last connection, or sent too early.
      if (role.again || from.checking) return;
      return this.refuse(from, "auth");
    }
    if (role.is === "pc") {
      const to = this.peers.get(toBase64url(message.subarray(0, CONN_BYTES)));
      if (to && this.pcOf(to) === from) this.send(to, message.subarray(CONN_BYTES));
      return;
    }
    const pc = this.pcOf(from);
    const conn = fromBase64url(from.conn, CONN_BYTES);
    if (!pc || !conn) return;
    const framed = new Uint8Array(CONN_BYTES + message.length);
    framed.set(conn);
    framed.set(message, CONN_BYTES);
    this.send(pc, framed);
  }

  /** The PC this phone can talk to right now. */
  private pcOf({ role }: Peer): Peer | undefined {
    const live = role.is === "pair" || (role.is === "phone" && role.live);
    return live ? this.pcs.get(role.pc) : undefined;
  }

  // Keeping track of connections.

  private peerOf(ws: WebSocket): Peer | undefined {
    return this.peers.get(this.ctx.getTags(ws)[0] ?? "");
  }

  private add(peer: Peer) {
    this.peers.set(peer.conn, peer);
    if (peer.role.is === "pc") this.pcs.set(peer.role.pc, peer);
  }

  private become(peer: Peer, role: Role) {
    peer.role = role;
    this.keep(peer, role);
    this.add(peer);
  }

  private keep({ ws, address, opened }: Peer, role: Role | null) {
    ws.serializeAttachment({ address, opened, role } satisfies Saved);
  }

  /** How many phones a PC is talking to. */
  private phonesNow({ role }: Peer): number {
    if (role.is !== "pc") return 0;
    return this.phonesOf(role.pc).length + this.pairingWith(role.pc).length;
  }

  private phonesOf(pc: string) {
    const found: [Peer, Role & { is: "phone" }][] = [];
    for (const peer of this.peers.values()) {
      if (peer.role.is === "phone" && peer.role.pc === pc) found.push([peer, peer.role]);
    }
    return found;
  }

  private pairingWith(pc: string) {
    const found: { peer: Peer; role: Role & { is: "pair" } }[] = [];
    for (const peer of this.peers.values()) {
      if (peer.role.is === "pair" && peer.role.pc === pc) found.push({ peer, role: peer.role });
    }
    return found;
  }

  private refuse(peer: Peer, why: Refusal) {
    this.tell(peer, { t: "refused", why });
    this.drop(peer, CLOSED.refused, why);
  }

  /** Forgets a connection, closes it, and tells the other side. */
  private drop(peer: Peer, code?: number, reason?: string) {
    const { role } = peer;
    if (!this.peers.delete(peer.conn)) return;
    const pc = this.pcOf(peer);
    if (role.is === "pc") this.pcs.delete(role.pc);
    try {
      this.keep(peer, null);
      peer.ws.close(code, reason);
    } catch {
      // It was closed already.
    }
    if (pc) {
      pc.pace.phoneLeft();
      this.tell(pc, { t: "peerClosed", conn: peer.conn });
    }
    if (role.is !== "pc") return;
    for (const { peer: phone } of this.pairingWith(role.pc)) this.refuse(phone, "slot");
    for (const [phone, was] of this.phonesOf(role.pc)) {
      if (!was.live) continue;
      this.become(phone, { ...was, live: false });
      this.tell(phone, { t: "pcOffline" });
    }
  }

  /** Done when someone connects, because a timer would keep the hub awake. */
  private closeUnanswered() {
    const before = Date.now() - ANSWER_TIME;
    for (const peer of this.peers.values()) {
      if (peer.role.is === "new" && peer.role.since <= before) this.drop(peer, CLOSED.noAnswer);
    }
  }

  private tell(peer: Peer, message: FromRelay) {
    this.send(peer, JSON.stringify(message));
  }

  private send(peer: Peer, message: string | Uint8Array) {
    if (!this.peers.has(peer.conn)) return;
    if (peer.ws.bufferedAmount > MOST_WAITING) return this.drop(peer, CLOSED.tooSlow);
    try {
      peer.ws.send(message);
    } catch {
      // It is closing, and `webSocketClose` or `webSocketError` follows.
    }
  }
}
