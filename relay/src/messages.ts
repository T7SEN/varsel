// What the relay says to PCs and phones, and what they say to it. This part isn't encrypted.
// Everything that is goes through as binary messages, which the relay can't read.
//
// Keys, signatures, nonces, connection IDs and alert bodies are base64url without padding.

export type Refusal = "auth" | "full" | "slot" | "rate";

export type FromRelay =
  | { t: "challenge"; nonce: string }
  | { t: "ready" }
  | { t: "peerOpen"; conn: string; phone: string | null; slot: string | null }
  | { t: "peerClosed"; conn: string }
  | { t: "pcOffline" }
  /**
   * The alert service's status, 0 if it was never reached, or 429 from the relay's own limit. The
   * ID is the one from the `push`.
   */
  | { t: "pushResult"; endpoint: string; status: number; id?: number }
  | { t: "refused"; why: Refusal };

export type SlotKind = "qr" | "code";

export type ToRelay =
  | { t: "pc"; signKey: string; sig: string }
  | { t: "phone"; pc: string; signKey: string; sig: string }
  | { t: "pair"; slot: string }
  | { t: "openSlot"; slot: string; kind: SlotKind }
  | { t: "closeSlot"; slot: string }
  | { t: "allowPhone"; signKey: string }
  | { t: "removePhone"; signKey: string }
  /** The whole list, after every `ready`. Any other phone is removed. */
  | { t: "phones"; signKeys: string[] }
  /** An alert for a phone, and how long it's any use. The body is encrypted already. */
  | { t: "push"; endpoint: string; body: string; seconds?: number; id?: number };

/** Why the relay closed a connection. */
export const CLOSED = {
  /** A `refused` message with the reason came first. */
  refused: 1008,
  tooBig: 1009,
  /** The same PC or phone connected again. This side shouldn't reconnect. */
  replaced: 4001,
  /** Nobody answered the challenge. */
  noAnswer: 4002,
  /** Messages piled up because this side wasn't taking them. */
  tooSlow: 4003,
} as const;

/** Undefined if this isn't a message the relay knows. */
export function readMessage(text: string): ToRelay | undefined {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof message !== "object" || message === null) return undefined;
  const { t, pc, signKey, sig, slot, kind, endpoint, body, signKeys } = message;
  const isText = (...values: unknown[]) => values.every((value) => typeof value === "string");
  const known =
    (t === "pc" && isText(signKey, sig)) ||
    (t === "phone" && isText(pc, signKey, sig)) ||
    (t === "pair" && isText(slot)) ||
    (t === "openSlot" && isText(slot) && (kind === "qr" || kind === "code")) ||
    (t === "closeSlot" && isText(slot)) ||
    (t === "push" && isText(endpoint, body)) ||
    (t === "phones" && Array.isArray(signKeys) && isText(...signKeys)) ||
    ((t === "allowPhone" || t === "removePhone") && isText(signKey));
  if (typeof message.seconds !== "number") delete message.seconds;
  if (!Number.isInteger(message.id)) delete message.id;
  return known ? (message as ToRelay) : undefined;
}
