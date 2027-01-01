// Match alerts. The PC has already encrypted them, so this only signs them for Google's, Apple's,
// Mozilla's or Microsoft's alert service and sends them there.
//
// An address lets anyone who has it try to reach that phone, so it is never logged or saved.

import { fromBase64url, toBase64url } from "./auth";

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

/** Seconds. A match can be accepted for 12, so an alert that comes later is no use. */
const LIFETIME = 10;
/** The PC can ask for longer, up to this. An invite can wait for a few minutes. */
const LONGEST_LIFETIME = 300;
/** For each of two tries. */
const TIMEOUT = 2 * SECOND;
/** How long an alert waits while others go to the same service. */
const LONGEST_WAIT = 2 * SECOND;
/** Cloudflare lets six requests wait for an answer at once, so no service may take them all. */
const MOST_AT_ONCE = 2;

/** The services take up to a day, and Apple wants the same signature for at least an hour. */
const SIGNATURE_LIFETIME = 12 * HOUR;
const SIGNATURE_USED_FOR = 6 * HOUR;

const LONGEST_ADDRESS = 2048;
/** The most that the services take. */
const LARGEST_BODY = 4096;

const SERVICES = ["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com"];
/** Microsoft has many servers, each with a name in front of this. */
const WINDOWS = "notify.windows.com";

const ES256 = { name: "ECDSA", namedCurve: "P-256" };

export interface AlertSettings {
  /** As `cargo xtask alert-key new` writes it. */
  privateKey: string | undefined;
  /** The public half, which phones get from `config.json`. */
  pushKey: string;
  /** Tells the services who sends the alerts. */
  contact: string;
  sql: SqlStorage;
  mayWrite: () => boolean;
  wrote: (rows: number) => void;
}

interface Service {
  /** The network addresses whose alerts are on their way. */
  sending: string[];
  /** Each one takes the place that has come free. */
  waiting: Set<Waiting>;
}

interface Waiting {
  from: string;
  go: () => void;
}

interface Signature {
  text: Promise<string>;
  made: number;
}

export class Alerts {
  private key: Promise<CryptoKey | undefined> | undefined;
  private readonly signatures = new Map<string, Signature>();
  private readonly services = new Map<string, Service>();
  private readonly reported = new Set<string>();

  constructor(private readonly settings: AlertSettings) {
    settings.sql.exec(`CREATE TABLE IF NOT EXISTS signatures (
      origin TEXT PRIMARY KEY, text TEXT NOT NULL, made INTEGER NOT NULL
    ) WITHOUT ROWID`);
  }

  /**
   * The alert service's answer, or 0 if the alert never got there. `from` is the PC's network
   * address.
   */
  async send(endpoint: string, body: string, from: string, seconds = LIFETIME): Promise<number> {
    const end = Date.now() + Math.min(seconds, LONGEST_LIFETIME) * SECOND;
    const to = readAddress(endpoint);
    const bytes = readBody(body);
    if (!to || !bytes) return 0;
    const authorization = await this.sign(to);
    if (!authorization) return 0;

    const service = this.serviceOf(to.name);
    if (!(await this.takeTurn(service, from))) return 0;
    try {
      let status = await post(to.url, authorization, bytes, end);
      // Two alerts are better than none. The phone shows them as one.
      if (status === 0 || status >= 500) {
        status = (await post(to.url, authorization, bytes, end)) || status;
      }
      if ([400, 401, 403].includes(status)) {
        this.report(`${to.name} refused an alert with status ${status}.`);
      }
      return status;
    } finally {
      this.endTurn(service, from);
    }
  }

  private serviceOf(name: string): Service {
    const service = this.services.get(name) ?? { sending: [], waiting: new Set() };
    this.services.set(name, service);
    return service;
  }

  /** False if it took too long. */
  private takeTurn(service: Service, from: string): boolean | Promise<boolean> {
    if (service.sending.length < MOST_AT_ONCE) {
      service.sending.push(from);
      return true;
    }
    return new Promise((done) => {
      const go = () => {
        clearTimeout(timer);
        done(true);
      };
      const one = { from, go };
      const timer = setTimeout(() => {
        service.waiting.delete(one);
        done(false);
      }, LONGEST_WAIT);
      service.waiting.add(one);
    });
  }

  /** Somebody whose alerts aren't being sent yet goes first, so nobody can hold up the others. */
  private endTurn({ sending, waiting }: Service, from: string) {
    sending.splice(sending.indexOf(from), 1);
    const all = [...waiting];
    const next = all.find((one) => !sending.includes(one.from) && one.from !== from) ?? all[0];
    if (!next) return;
    waiting.delete(next);
    sending.push(next.from);
    next.go();
  }

  /** Shows the service that this is the relay the phone agreed to get alerts from (RFC 8292). */
  private async sign({ name, url }: Address): Promise<string | undefined> {
    this.key ??= this.readKey();
    const key = await this.key;
    if (!key) return undefined;
    // Anyone can make up a name in front of Microsoft's, so those would fill the database.
    if (name === WINDOWS) return this.makeSignature(key, url.origin);

    // Alerts that come at the same time get the same one.
    let signature = this.signatures.get(url.origin);
    if (!signature || !isFresh(signature.made)) {
      signature = this.findSignature(key, url.origin);
      this.signatures.set(url.origin, signature);
    }
    return signature.text;
  }

  private findSignature(key: CryptoKey, origin: string): Signature {
    const { sql, pushKey, mayWrite, wrote } = this.settings;
    type Row = { text: string; made: number };
    const find = "SELECT text, made FROM signatures WHERE origin = ?";
    const saved = sql.exec<Row>(find, origin).toArray()[0];
    if (saved && isFresh(saved.made) && saved.text.endsWith(` k=${pushKey}`)) {
      return { text: Promise.resolve(saved.text), made: saved.made };
    }
    const made = Date.now();
    const text = this.makeSignature(key, origin).then((text) => {
      if (!mayWrite()) return text;
      try {
        const save = "INSERT OR REPLACE INTO signatures (origin, text, made) VALUES (?, ?, ?)";
        wrote(sql.exec(save, origin, text, made).rowsWritten);
      } catch {
        // It still works until the hub sleeps.
      }
      return text;
    });
    return { text, made };
  }

  private async makeSignature(key: CryptoKey, origin: string): Promise<string> {
    const part = (value: object) => toBase64url(new TextEncoder().encode(JSON.stringify(value)));
    const exp = Math.floor((Date.now() + SIGNATURE_LIFETIME) / SECOND);
    const claims = { aud: origin, exp, sub: this.settings.contact };
    const token = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
    const signed = new TextEncoder().encode(token);
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signed);
    return `vapid t=${token}.${toBase64url(new Uint8Array(signature))}, k=${this.settings.pushKey}`;
  }

  private async readKey(): Promise<CryptoKey | undefined> {
    const { privateKey = "", pushKey } = this.settings;
    let key: CryptoKey;
    let jwk: JsonWebKey;
    try {
      const text = privateKey.trim().replaceAll("-", "+").replaceAll("_", "/");
      const der = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
      key = await crypto.subtle.importKey("pkcs8", der, ES256, true, ["sign"]);
      jwk = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
    } catch {
      this.report("Alerts are off: VAPID_PRIVATE_KEY is missing or can't be used.");
      return undefined;
    }
    const half = (text = "") => fromBase64url(text, 32) ?? [];
    const point = Uint8Array.of(4, ...half(jwk.x), ...half(jwk.y));
    if (toBase64url(point) === pushKey) return key;
    // The services would turn down every alert.
    this.report("Alerts are off: pushKey in config.json doesn't belong to VAPID_PRIVATE_KEY.");
    return undefined;
  }

  /** Once is enough until the hub sleeps. */
  private report(message: string) {
    if (this.reported.has(message)) return;
    this.reported.add(message);
    console.error(message);
  }
}

const isFresh = (made: number) => Date.now() - made < SIGNATURE_USED_FOR;

async function post(
  url: URL,
  authorization: string,
  body: Uint8Array,
  end: number,
): Promise<number> {
  const left = Math.ceil((end - Date.now()) / SECOND);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const answer = await fetch(url.href, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(Math.max(left, 1)),
        Urgency: "high",
      },
      body,
      // Following one could lead to an address that isn't an alert service.
      redirect: "manual",
      signal: controller.signal,
    });
    await answer.body?.cancel();
    return answer.status;
  } catch {
    // The error can have the address in it.
    return 0;
  } finally {
    // A running timer would keep the hub awake.
    clearTimeout(timer);
  }
}

interface Address {
  /** The service's name, without anything that tells phones apart. */
  name: string;
  url: URL;
}

/** Undefined unless it belongs to one of the alert services. */
function readAddress(endpoint: string): Address | undefined {
  if (endpoint.length > LONGEST_ADDRESS || !URL.canParse(endpoint)) return undefined;
  const url = new URL(endpoint);
  const name = url.hostname.endsWith(`.${WINDOWS}`) ? WINDOWS : url.hostname;
  const known = name === WINDOWS ? url.hostname !== WINDOWS : SERVICES.includes(name);
  const plain = url.protocol === "https:" && !url.port && !url.username && !url.password;
  return known && plain ? { name, url } : undefined;
}

function readBody(body: string): Uint8Array | undefined {
  const length = Math.floor((body.length * 3) / 4);
  if (length === 0 || length > LARGEST_BODY) return undefined;
  return fromBase64url(body, length);
}
