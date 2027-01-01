// Who is connecting. A device is named after its public signing key, so there are no accounts:
// it proves that it has the private key by signing a random number the relay just made up.

const PURPOSE = "varsel-relay-v1";
const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";

const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

export function toBase64url(bytes: Uint8Array): string {
  const text = btoa(String.fromCharCode(...bytes));
  return text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Undefined unless it is exactly this long and written in the one normal way. */
export function fromBase64url(text: string, length: number): Uint8Array | undefined {
  if (text.length !== Math.ceil((length * 4) / 3) || !/^[\w-]*$/.test(text)) return undefined;
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(plain, (c) => c.charCodeAt(0));
  return toBase64url(bytes) === text ? bytes : undefined;
}

export const newNonce = () => toBase64url(crypto.getRandomValues(new Uint8Array(32)));

export const isKey = (text: string) => fromBase64url(text, KEY_BYTES) !== undefined;

/** Device IDs and pairing slots: 16 bytes as 26 lowercase letters and digits. */
export const isShortId = (text: string) => /^[a-z2-7]{26}$/.test(text);

/** The first 16 bytes of the key's SHA-256. Undefined if this isn't a key. */
export async function deviceId(signKey: string): Promise<string | undefined> {
  const key = fromBase64url(signKey, KEY_BYTES);
  if (!key) return undefined;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  let [id, bits, value] = ["", 0, 0];
  for (const byte of hash.subarray(0, 16)) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      id += LETTERS[(value >> bits) & 31];
    }
  }
  return id + LETTERS[(value << (5 - bits)) & 31];
}

export interface Proof {
  nonce: string;
  /** The PC being connected to, or the PC itself. */
  pc: string;
  signKey: string;
  sig: string;
}

export async function isProven({ nonce, pc, signKey, sig }: Proof): Promise<boolean> {
  const key = fromBase64url(signKey, KEY_BYTES);
  const signature = fromBase64url(sig, SIGNATURE_BYTES);
  if (!key || !signature) return false;
  const signed = new TextEncoder().encode(PURPOSE + nonce + pc);
  try {
    const checker = await crypto.subtle.importKey("raw", key, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", checker, signature, signed);
  } catch {
    return false;
  }
}
