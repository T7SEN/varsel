// The phone's connection to one PC, through the relay. It comes back by itself after every loss.

import { forgetKept } from "../kept";
import type { Change } from "../protocol/generated/Change";
import type { PcMsg } from "../protocol/generated/PcMsg";
import type { PhoneMsg } from "../protocol/generated/PhoneMsg";
import { type Channel, Handshake, type Identity } from "../wasm/varsel_wasm";
import { alertsFor, alertsGone, tellAlerts } from "./alerts";
import { Beat } from "./beat";
import { answered, forgetCommands, lineDown, lineUp, stateShown } from "./commands";
import type { PairedPc } from "./keys";
import { logPiece } from "./pcLog";
import { type FromRelay, relayAddress } from "./relay";
import {
  type LinkStatus,
  applyChange,
  getVarsel,
  remaining,
  resetVarsel,
  setVarsel,
  withChange,
} from "./store";

/** Has to be the same as `PROTOCOL_VERSION` in `varsel-protocol`. */
const PROTOCOL = 1;
const PURPOSE = "varsel-relay-v1";

const SECOND = 1000;
/** Up to the relay's first message. A phone that just woke may need a moment for this. */
const OPEN_TIME = 8 * SECOND;
/** For each step after that. */
const STEP_TIME = 5 * SECOND;
/** For any step while there are only seconds to accept or to pick. */
const MATCH_STEP_TIME = 3 * SECOND;
const RETRIES = [0.5 * SECOND, SECOND, 2 * SECOND, 5 * SECOND];
/** After this long, a lost connection counts as a new problem. */
const STEADY = 5 * SECOND;
/** The longest wait in the same seconds. */
const MATCH_RETRY = SECOND;
const WAIT_FULL = 15 * 60 * SECOND;
const WAIT_RATE = 60 * SECOND;
/** The same while there are only seconds to accept or to pick. */
const MATCH_WAIT_RATE = 10 * SECOND;
/** Close code: another page on this phone has connected. */
const REPLACED = 4001;

export interface LinkOptions {
  /** The web address of the relay, such as `location.origin`. */
  site: string;
  me: Identity;
  pc: PairedPc;
}

let link: Link | null = null;

/** Connects to this PC and leaves the one before. */
export function startLink(options: LinkOptions) {
  stopLink();
  alertsFor(options.pc.id);
  link = new Link(options);
}

export function stopLink() {
  link?.stop();
  link = null;
  forgetCommands();
  forgetKept();
  resetVarsel();
}

/** Connects right away if the connection is gone, even when another page has taken its place. */
export const retryLink = () => link?.retry();

class Link {
  private ws: WebSocket | null = null;
  private handshake: Handshake | null = null;
  private channel: Channel | null = null;
  /** The number of the last update. Null until a snapshot says where they start. */
  private seq: number | null = null;
  /** The long lists of the next snapshot. */
  private parts: Change[] = [];
  private asksRelay: Beat | null = null;
  private asksPc: Beat | null = null;
  private asksRelayOften = false;
  private asksPcOften = false;
  private checks = 0;

  /** The limit for the current step while connecting, or the wait for the next try. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tries = 0;
  /** Since when this connection has worked, with or without the PC. */
  private goodSince: number | null = null;
  /** The relay said no, and wants to be left alone for this long. */
  private no: { at: number; wait: number } | null = null;

  constructor(private readonly options: LinkOptions) {
    document.addEventListener("visibilitychange", this.wake);
    window.addEventListener("online", this.online);
    this.connect();
  }

  stop() {
    document.removeEventListener("visibilitychange", this.wake);
    window.removeEventListener("online", this.online);
    this.hangUp();
  }

  /**
   * After a sleep, a connection can look fine and still be dead. Making a new one is faster than
   * finding out.
   */
  private readonly wake = () => this.startOver("connecting");

  /** The phone was awake, so its countdown is still right and goes on. */
  private readonly online = () => this.startOver("lost");

  retry() {
    if (!this.ws) this.startOver("lost");
  }

  private startOver(status: LinkStatus) {
    if (document.visibilityState === "hidden") return;
    if (this.no) {
      // The date and not `performance.now()`, which may stand still while the phone sleeps, as
      // the timer does. If the clock was changed, the worst case is one try too early.
      const left = this.no.wait - Math.abs(Date.now() - this.no.at);
      if (left > 0) return this.connectAfter(left);
    }
    this.tries = 0;
    this.show(status);
    this.connect();
  }

  private connect() {
    this.hangUp();
    const ws = new WebSocket(relayAddress(this.options.site));
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.addEventListener("message", ({ data }) => {
      if (this.ws !== ws) return;
      try {
        this.receive(data);
      } catch {
        // The keys don't fit, or a message is broken. Only a new session can fix that.
        this.lose();
      }
    });
    ws.addEventListener("close", ({ code }) => {
      if (this.ws !== ws) return;
      if (code === REPLACED) this.end("replaced");
      else this.lose();
    });
    this.limit(OPEN_TIME);
  }

  private hangUp() {
    clearTimeout(this.timer);
    this.endSession();
    this.asksRelay?.stop();
    this.asksRelay = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private endSession() {
    lineDown();
    this.asksPc?.stop();
    this.asksPc = null;
    this.handshake = null;
    this.channel = null;
    this.seq = null;
    this.parts = [];
  }

  private limit(time: number, patience = 1) {
    clearTimeout(this.timer);
    const most = timeRunsOut() ? Math.min(time, MATCH_STEP_TIME) : time;
    this.timer = setTimeout(() => this.lose(), most * patience);
  }

  /**
   * The PC is there, and a snapshot is on its way. On a weak signal it can take a while, and
   * hanging up would only make it start over. So each failed try gives the next one more time.
   */
  private waitForSnapshot() {
    this.limit(STEP_TIME, 2 ** Math.min(Math.max(this.tries - 1, 0), 2));
  }

  /** Hangs up, and tries again only after `wait`, if there is one. */
  private end(status: LinkStatus, wait?: number) {
    this.hangUp();
    this.show(status);
    if (wait !== undefined) this.connectAfter(wait);
  }

  private connectAfter(wait: number) {
    clearTimeout(this.timer);
    setVarsel({ retryAt: performance.now() + wait });
    this.timer = setTimeout(() => {
      // A page nobody looks at stays quiet. It connects when it's opened again.
      if (document.visibilityState !== "hidden") this.connect();
    }, wait);
  }

  private lose() {
    if (this.goodSince !== null && performance.now() - this.goodSince >= STEADY) this.tries = 0;
    this.goodSince = null;
    const usual = RETRIES[Math.min(this.tries, RETRIES.length - 1)] ?? 0;
    const wait = timeRunsOut() ? Math.min(usual, MATCH_RETRY) : usual;
    this.tries += 1;
    // A page in the background connects again when it's opened, and starts with what is here now.
    const status = document.visibilityState === "hidden" ? "connecting" : "lost";
    // Phones shouldn't all come back at the same moment after the relay was down.
    this.end(status, wait * (1 + 0.2 * Math.random()));
  }

  private show(status: LinkStatus) {
    const { state } = getVarsel();
    const countsDown = status === "lost" || status === "pcOffline";
    const keep = countsDown && (state?.phase === "matchFound" || state?.champSelect);
    setVarsel({ status, state: keep ? state : null, update: null });
  }

  // What comes in.

  private receive(data: string | ArrayBuffer) {
    this.asksRelay?.answered();
    if (typeof data !== "string") this.unseal(new Uint8Array(data));
    else if (data !== "pong") this.obey(JSON.parse(data));
  }

  private obey(message: FromRelay) {
    switch (message.t) {
      case "challenge":
        return this.signIn(message.nonce);
      case "ready":
        this.endSession();
        this.handshake = Handshake.sessionStart(this.options.me, this.options.pc.noisePublic);
        this.ws?.send(this.handshake.write(new Uint8Array()) as Uint8Array<ArrayBuffer>);
        return this.limit(STEP_TIME);
      case "pcOffline":
        clearTimeout(this.timer);
        this.endSession();
        this.goodSince ??= performance.now();
        return this.show("pcOffline");
      case "refused":
        return this.refused(message.why);
    }
  }

  /** The relay also asks for this when the PC is back. What came before is over then. */
  private signIn(nonce: string) {
    this.endSession();
    if (getVarsel().status === "live") this.show("connecting");
    const { me, pc } = this.options;
    const sig = me.sign(new TextEncoder().encode(PURPOSE + nonce + pc.id));
    const signKey = base64url(me.signPublic());
    this.ws?.send(JSON.stringify({ t: "phone", pc: pc.id, signKey, sig: base64url(sig) }));
    this.limit(STEP_TIME);
    if (!this.asksRelay) this.askRelay(false);
  }

  private refused(why: string) {
    if (why === "auth") return this.end("unpaired");
    if (why !== "full" && why !== "rate") return this.lose();
    const rate = timeRunsOut() ? MATCH_WAIT_RATE : WAIT_RATE;
    const wait = why === "full" ? WAIT_FULL : rate;
    this.no = { at: Date.now(), wait };
    this.end(why === "full" ? "relayFull" : "lost", wait);
  }

  private unseal(message: Uint8Array) {
    if (this.channel) {
      this.asksPc?.answered();
      return this.hear(JSON.parse(new TextDecoder().decode(this.channel.open(message))));
    }
    if (!this.handshake) return;
    this.handshake.read(message);
    this.ws?.send(this.handshake.write(new Uint8Array()) as Uint8Array<ArrayBuffer>);
    this.channel = this.handshake.finish();
    this.handshake = null;
    this.say({ type: "hello", protocol: PROTOCOL });
    this.waitForSnapshot();
  }

  private hear(message: PcMsg) {
    switch (message.type) {
      case "snapshot": {
        const { seq } = message;
        const state = this.parts.reduce(withChange, message.state);
        this.parts = [];
        const first = getVarsel().status !== "live";
        this.seq = seq;
        clearTimeout(this.timer);
        this.no = null;
        this.goodSince ??= performance.now();
        setVarsel({ status: "live", state, receivedAt: performance.now(), update: null });
        this.stateShown();
        if (first) {
          lineUp((message) => this.say(message));
          void tellAlerts();
        }
        return;
      }
      case "part":
        // The snapshot it belongs to comes right behind it.
        this.parts.push(message.change);
        if (getVarsel().status !== "live") this.waitForSnapshot();
        return;
      case "update":
        // After a gap, only the next snapshot can be trusted.
        if (this.seq === null) return;
        if (message.seq !== this.seq + 1) {
          this.seq = null;
          return this.say({ type: "snapshotRequest" });
        }
        this.seq = message.seq;
        applyChange(message.change);
        return this.stateShown();
      case "result":
        return answered(message.id, message.outcome);
      case "alertsGone":
        return void alertsGone(message.endpoint);
      case "log":
        return logPiece(message);
      case "updateNeeded":
        clearTimeout(this.timer);
        this.show("updateNeeded");
        return setVarsel({ update: message.side });
    }
  }

  private stateShown() {
    const { state } = getVarsel();
    if (!state) return;
    stateShown(state);
    const found = state.phase === "matchFound";
    const picking = state.champSelect !== null;
    this.askRelay(found || picking || state.phase === "inQueue");
    this.askPc(found || picking);
  }

  /**
   * In queue, a match can be found on a line that's already dead, so this has to notice within 6
   * seconds. Otherwise it's 11. These are free, unlike what goes on to the PC.
   */
  private askRelay(often: boolean) {
    if (this.asksRelay && this.asksRelayOften === often) return;
    this.asksRelay?.stop();
    this.asksRelayOften = often;
    this.asksRelay = new Beat(
      (often ? 3 : 5) * SECOND,
      (often ? 1.5 : 3) * SECOND,
      () => this.ws?.send("ping"),
      () => this.lose(),
    );
  }

  /** The relay can take minutes to notice that a PC is gone, so the phone asks the PC itself. */
  private askPc(often: boolean) {
    if (this.asksPc && this.asksPcOften === often) return;
    this.asksPc?.stop();
    this.asksPcOften = often;
    // With a match or a pick to answer, a dead connection shows within 6 seconds. Otherwise it's 21.
    this.asksPc = new Beat(
      (often ? 3 : 15) * SECOND,
      (often ? 1.5 : 3) * SECOND,
      () => this.say({ type: "check", n: this.checks++ }),
      () => this.lose(),
    );
  }

  private say(message: PhoneMsg) {
    const sealed = this.channel?.seal(new TextEncoder().encode(JSON.stringify(message)));
    if (sealed) this.ws?.send(sealed as Uint8Array<ArrayBuffer>);
  }
}

/** Whether a countdown is on screen that the player has to answer. */
function timeRunsOut(): boolean {
  const { state, receivedAt } = getVarsel();
  const left =
    state?.phase === "matchFound" ? state.readyCheck?.remainingMs : state?.champSelect?.remainingMs;
  return left != null && remaining(left, receivedAt) > 0;
}

function base64url(bytes: Uint8Array): string {
  const text = btoa(String.fromCharCode(...bytes));
  return text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
