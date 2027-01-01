// The phone's side of a pairing, through the relay. It ends when the PC's own words can be read,
// because only then has the PC saved this phone.

import type { PairedPc } from "../connection/keys";
import { type FromRelay, relayAddress } from "../connection/relay";
import type { PcIntro } from "../protocol/generated/PcIntro";
import init, { type Channel, Handshake, Identity, Invite, codeKeys } from "../wasm/varsel_wasm";

export type Why =
  /** The code is wrong, used up or too old. The relay can't tell which. */
  | "badCode"
  | "tooManyTries"
  | "full"
  | "noConnection"
  /** The digits were already on screen. */
  | "stopped"
  | "newer"
  /** The phone has no room for it, or keeps nothing. */
  | "notSaved";

export class PairError extends Error {
  constructor(readonly why: Why) {
    super(why);
  }
}

export interface Phone {
  /** The web address of the relay, such as `location.origin`. */
  site: string;
  me: Identity;
  /** What the PC will call it. */
  name: string;
}

const SECOND = 1000;
const OPEN_TIME = 8 * SECOND;
const STEP_TIME = 5 * SECOND;
/** The PC ends it before this. */
const APPROVE_TIME = 4 * 60 * SECOND;

export async function pairByLink(
  phone: Phone,
  link: string,
  signal: AbortSignal,
): Promise<PairedPc> {
  signal.throwIfAborted();
  let invite: Invite;
  try {
    invite = Invite.fromFragment(link);
  } catch (error) {
    throw new PairError(String(error).includes("newer") ? "newer" : "badCode");
  }
  return meet(phone, invite.slot, () => Handshake.qrPairStart(phone.me, invite), signal);
}

export type ToPairing = { site: string; me: Uint8Array; name: string; code: string };
export type FromPairing = { digits: string } | { pc: PairedPc } | { why: Why };

/**
 * The keys behind a typed code take 64 MB, and only closing the worker gives that back. So the
 * whole pairing runs in there.
 */
export async function pairByCode(
  { site, me, name }: Phone,
  code: string,
  signal: AbortSignal,
  onDigits: (digits: string) => void,
): Promise<PairedPc> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./codeWorker.ts", import.meta.url), { type: "module" });
  const result = new Promise<PairedPc>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    worker.onerror = () => reject(new PairError("noConnection"));
    worker.onmessage = ({ data }: MessageEvent<FromPairing>) => {
      if ("digits" in data) onDigits(data.digits);
      else if ("pc" in data) resolve(data.pc);
      else reject(new PairError(data.why));
    };
  });
  worker.postMessage({ site, me: me.toBytes(), name, code } satisfies ToPairing);
  return result.finally(() => worker.terminate());
}

export async function pairInWorker(
  { site, me, name, code }: ToPairing,
  say: (message: FromPairing) => void,
) {
  try {
    await init();
    const phone = { site, me: Identity.fromBytes(me), name };
    const keys = readCode(code);
    const start = () => Handshake.codePairStart(phone.me, keys);
    // The page stops it by closing the worker.
    const never = new AbortController().signal;
    say({ pc: await meet(phone, keys.slot, start, never, (digits) => say({ digits })) });
  } catch (error) {
    say({ why: error instanceof PairError ? error.why : "noConnection" });
  }
}

function readCode(code: string) {
  try {
    return codeKeys(code);
  } catch {
    throw new PairError("badCode");
  }
}

function meet(
  { site, me, name }: Phone,
  slot: string,
  start: () => Handshake,
  signal: AbortSignal,
  onDigits?: (digits: string) => void,
): Promise<PairedPc> {
  const ws = new WebSocket(relayAddress(site));
  ws.binaryType = "arraybuffer";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shake: Handshake | null = null;
  let channel: Channel | null = null;
  let pc: PairedPc | null = null;

  const result = new Promise<PairedPc>((resolve, reject) => {
    const fail = (why: Why) => reject(new PairError(why));
    const limit = (time: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail("noConnection"), time);
    };
    const send = (bytes: Uint8Array) => ws.send(bytes as Uint8Array<ArrayBuffer>);

    const obey = (message: FromRelay) => {
      switch (message.t) {
        case "challenge":
          ws.send(JSON.stringify({ t: "pair", slot }));
          return limit(STEP_TIME);
        case "ready":
          shake = start();
          send(shake.write(new Uint8Array()));
          return limit(STEP_TIME);
        case "refused":
          if (message.why === "rate") return fail("tooManyTries");
          if (message.why === "full") return fail("full");
          return fail(onDigits && channel ? "stopped" : "badCode");
      }
    };

    const unseal = (message: Uint8Array) => {
      if (channel) {
        channel.open(message);
        if (pc) resolve(pc);
        return;
      }
      if (!shake) return;
      const intro = shake.read(message);
      send(shake.write(me.intro(name)));
      // A typed code takes one more round.
      if (!shake.done()) return limit(STEP_TIME);
      const { pcId, pcName }: PcIntro = JSON.parse(new TextDecoder().decode(intro));
      channel = shake.finish();
      shake = null;
      pc = { id: pcId, name: pcName, noisePublic: channel.peer() };
      const digits = channel.fourDigits();
      if (!onDigits) return limit(STEP_TIME);
      if (!digits) return fail("badCode");
      onDigits(digits);
      limit(APPROVE_TIME);
    };

    signal.addEventListener("abort", () => reject(signal.reason));
    ws.addEventListener("close", () => fail("noConnection"));
    ws.addEventListener("message", ({ data }) => {
      try {
        if (typeof data === "string") obey(JSON.parse(data));
        else unseal(new Uint8Array(data));
      } catch {
        // The keys don't fit, so this isn't the PC that made the code.
        fail("badCode");
      }
    });
    limit(OPEN_TIME);
  });
  return result.finally(() => {
    clearTimeout(timer);
    ws.close();
  });
}
