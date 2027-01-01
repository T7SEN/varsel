import type { PairedPc } from "../connection/keys";
import type { PcIntro } from "../protocol/generated/PcIntro";
import type { PcMsg } from "../protocol/generated/PcMsg";
import type { ModeView } from "../protocol/generated/ModeView";
import type { Phase } from "../protocol/generated/Phase";
import type { PhoneIntro } from "../protocol/generated/PhoneIntro";
import type { PhoneMsg } from "../protocol/generated/PhoneMsg";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { type Channel, Handshake, Identity } from "../wasm/varsel_wasm";
import { NO_RUNES } from "./runes";

/** What the phone says to the relay. */
type ToRelay = { t: string; pc?: string; signKey?: string; sig?: string };

/** Every connection the phone opened, the newest last. */
export const lines: Line[] = [];

export function newest(): Line {
  const line = lines.at(-1);
  if (!line) throw new Error("the phone didn't connect");
  return line;
}

/** Takes the place of `WebSocket`. The test decides what the relay and the PC do. */
export class Line extends EventTarget {
  binaryType = "blob";
  readonly toRelay: ToRelay[] = [];
  readonly toPc: PhoneMsg[] = [];
  readonly sealed: Uint8Array[] = [];
  pings = 0;
  /** Whether the relay answers pings, and the PC checks. */
  answers = true;
  /** False when only the PC is gone, and the relay hasn't noticed. */
  pcAnswers = true;
  closed = false;
  channel: Channel | undefined;

  constructor(readonly url: string) {
    super();
    lines.push(this);
  }

  send(data: string | Uint8Array) {
    if (this.closed) return;
    if (data === "ping") {
      this.pings += 1;
      if (this.answers) this.receive("pong");
    } else if (typeof data === "string") {
      this.toRelay.push(JSON.parse(data));
    } else if (this.channel) {
      const message: PhoneMsg = JSON.parse(new TextDecoder().decode(this.channel.open(data)));
      this.toPc.push(message);
      const answers = this.answers && this.pcAnswers;
      if (message.type === "check" && answers) this.say({ type: "checkReply", n: message.n });
    } else {
      this.sealed.push(data);
    }
  }

  close() {
    this.closed = true;
  }

  receive(data: string | ArrayBuffer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  relay(message: object) {
    this.receive(JSON.stringify(message));
  }

  /** The connection ends without the phone wanting it. */
  drop(code = 1006) {
    this.closed = true;
    this.dispatchEvent(new CloseEvent("close", { code }));
  }

  say(message: PcMsg | object) {
    const sealed = this.channel?.seal(new TextEncoder().encode(JSON.stringify(message)));
    if (!sealed) throw new Error("no session yet");
    this.receive(sealed.slice().buffer);
  }

  commands() {
    return this.toPc.filter((message) => message.type === "command");
  }
}

export class Desk {
  readonly keys = Identity.generate();
  readonly pc: PairedPc;

  constructor(name = "Desk") {
    this.pc = { id: this.keys.deviceId(), name, noisePublic: this.keys.noisePublic() };
  }

  /** The relay takes the phone, and the PC finishes the handshake. */
  meet(line = newest()) {
    line.channel = undefined;
    line.sealed.length = 0;
    line.relay({ t: "challenge", nonce: "bm9uY2U" });
    line.relay({ t: "ready" });
    const pc = Handshake.sessionAnswer(this.keys);
    pc.read(line.sealed[0] ?? new Uint8Array());
    line.receive(pc.write(new Uint8Array()).slice().buffer);
    pc.read(line.sealed[1] ?? new Uint8Array());
    line.channel = pc.finish();
    // The phone's hello came right behind its last handshake message.
    for (const early of line.sealed.splice(2)) line.send(early);
    return line;
  }

  /**
   * The PC's side of a pairing, up to the point where both have the same keys. Returns what the
   * phone said about itself.
   */
  greet(pc: Handshake, line = newest()): PhoneIntro {
    line.relay({ t: "challenge", nonce: "bm9uY2U" });
    line.relay({ t: "ready" });
    const about: PcIntro = { pcId: this.pc.id, pcName: this.pc.name };
    for (let turn = 0; ; turn += 1) {
      const said = pc.read(line.sealed[turn] ?? new Uint8Array());
      if (pc.done()) {
        line.channel = pc.finish();
        return JSON.parse(new TextDecoder().decode(said));
      }
      line.receive(pc.write(new TextEncoder().encode(JSON.stringify(about))).slice().buffer);
    }
  }

  /** The PC takes the phone, and the relay closes the slot as it always does. */
  letIn(line = newest()) {
    line.say({ type: "hello", protocol: 1, pcName: this.pc.name });
    line.relay({ t: "refused", why: "slot" });
    line.drop(1008);
  }

  /** All of it, up to the snapshot. */
  open(state: RemoteState, seq = 0) {
    const line = this.meet();
    line.say({ type: "hello", protocol: 1, pcName: this.pc.name });
    line.say({ type: "snapshot", seq, state });
    return line;
  }
}

const nothing = {
  league: { version: "", modes: [] },
  lobby: null,
  queue: null,
  readyCheck: null,
  champSelectOnPhone: false,
  early: null,
  champSelect: null,
  champions: [],
  spells: [],
  skins: [],
  runes: NO_RUNES,
  runeBook: { runes: [], trees: [] },
  friends: [],
  received: [],
  removed: false,
  dodged: null,
  game: null,
  watchOnly: false,
};

export const lobby: RemoteState = {
  ...nothing,
  phase: "lobby",
  moment: "lobby-1",
  lobby: {
    queue: 420,
    mode: "Ranked Solo/Duo",
    lanes: null,
    picks: null,
    members: [],
    invites: [],
    open: false,
    isLeader: true,
    blocks: [],
  },
  actions: { queueStart: "ready" },
};

export const queue: RemoteState = {
  ...nothing,
  phase: "inQueue",
  moment: "queue-1",
  queue: { elapsedMs: 10_000, estimateMs: 90_000 },
  actions: { queueCancel: "ready" },
};

export const match: RemoteState = {
  ...nothing,
  phase: "matchFound",
  moment: "match-1",
  readyCheck: { remainingMs: 12_000, answer: "none" },
  actions: { readyAccept: "ready", readyDecline: "ready" },
};

/** Modes in League's order, the last one new to Varsel. */
export const modes: ModeView[] = [
  { queue: 450, name: "ARAM", section: "aram" },
  { queue: 480, name: "Swiftplay", section: "summonersRift" },
  { queue: 400, name: "Normal", section: "summonersRift" },
  { queue: 420, name: "Ranked Solo/Duo", section: "summonersRift" },
  { queue: 1750, name: "Arena 3x6", section: "other" },
  { queue: 9999, name: "Nexus Rush", section: "other" },
];

/** A state where the lobby says nothing that matters. */
export const inPhase = (phase: Phase): RemoteState => ({
  ...nothing,
  phase,
  moment: `${phase}-1`,
  actions: {},
});

export function look(at: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: at });
  document.dispatchEvent(new Event("visibilitychange"));
}
