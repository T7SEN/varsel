// What keeps one connection from hurting the others, and all of them inside the free plan.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

/** 64 KiB, before the relay adds the connection ID. */
export const LARGEST_MESSAGE = 64 * 1024;
/**
 * Bytes waiting for a connection that isn't taking them. All connections share 128 MB, so even
 * 200 stuck ones from one address have to fit.
 */
export const MOST_WAITING = 128 * 1024;
/** Many homes can share one address on mobile data, so this is far more than one home needs. */
export const MOST_OPEN = 200;
export const ANSWER_TIME = 30 * SECOND;
export const SLOT_TIME = 2 * MINUTE;
export const MOST_CODE_TRIES = 5;
export const MOST_SLOTS = 4;
export const MOST_PHONES = 20;

/** Changes to lists of phones in a day. One provider's customers may share an address. */
const MOST_CHANGES = 100;

const MESSAGES_A_SECOND = 30;
const UNKNOWN_SLOTS = 5;
const PUSHES_FROM_PC = 20;
const PUSHES_FROM_ADDRESS = 200;

/** Cloudflare's free plan, per day. It counts 20 incoming messages as one request. */
const FREE_REQUESTS = 100_000;
const WARN_AT = FREE_REQUESTS * 0.5;
/** From here on, only PCs and phones the relay knows get in. They may be in the middle of a match. */
const NEARLY_FULL_AT = FREE_REQUESTS * 0.8;
/** The rest is for connections that are open already. */
const FULL_AT = FREE_REQUESTS * 0.95;
/** The free plan allows as many rows written as requests. */
const LAST_ROWS_AT = FREE_REQUESTS * 0.9;
/** The most that one address may use in a day, or one block of IPv6 addresses. */
const ONE_ADDRESS = FREE_REQUESTS * 0.05;
const MOST_AHEAD = 100;
const MESSAGES_PER_REQUEST = 20;

export const dayNumber = () => Math.floor(Date.now() / DAY);

/** Counts one connection's messages. */
export class Pace {
  private second = 0;
  private count = 0;
  private left = 0;

  /** `phones` is only asked for when it matters. A PC sends to all of its phones at once. */
  tooFast(phones: () => number): boolean {
    this.look();
    this.count += 1;
    if (this.count <= MESSAGES_A_SECOND) return false;
    return this.count > MESSAGES_A_SECOND * (1 + phones() + this.left);
  }

  /** What the PC sent this phone in the same second still counts, so the phone does too. */
  phoneLeft() {
    this.look();
    this.left += 1;
  }

  private look() {
    const second = Math.floor(Date.now() / SECOND);
    if (second !== this.second) [this.second, this.count, this.left] = [second, 0, 0];
  }
}

interface Known {
  open: number;
  connections: number;
  messages: number;
  guesses: number;
  guessesUntil: number;
}

/**
 * What each network address has done today, so that one of them can't use up everything. It is
 * only in memory: the hub forgets it when nobody at all has used it for 10 seconds, apart from
 * the connections that are open.
 */
export class Addresses {
  private readonly known = new Map<string, Known>();
  private day = -1;

  open(address: string): number {
    return this.of(address).open;
  }

  setOpen(address: string, open: number) {
    this.of(address).open = open;
  }

  connected(address: string) {
    this.of(block(address)).connections += 1;
  }

  message(address: string) {
    this.of(block(address)).messages += 1;
  }

  tooMuch(address: string): boolean {
    const { connections, messages } = this.of(block(address));
    return connections + messages / MESSAGES_PER_REQUEST >= ONE_ADDRESS;
  }

  /** Asked for a pairing slot that doesn't exist. */
  guessed(address: string) {
    const known = this.of(address);
    if (known.guessesUntil <= Date.now()) {
      [known.guesses, known.guessesUntil] = [0, Date.now() + 2 * MINUTE];
    }
    known.guesses += 1;
  }

  guessing(address: string): boolean {
    const { guesses, guessesUntil } = this.of(address);
    return guesses >= UNKNOWN_SLOTS && guessesUntil > Date.now();
  }

  private of(address: string): Known {
    const day = dayNumber();
    if (day !== this.day) {
      this.day = day;
      for (const [key, known] of this.known) {
        if (known.open === 0) this.known.delete(key);
        else known.connections = known.messages = 0;
      }
    }
    let known = this.known.get(address);
    if (!known) {
      known = { open: 0, connections: 0, messages: 0, guesses: 0, guessesUntil: 0 };
      this.known.set(address, known);
    }
    return known;
  }
}

/** Counts the alerts sent this minute. Like the addresses, this is only in memory. */
export class PushPace {
  private minute = 0;
  private readonly sent = new Map<string, number>();

  /** Anyone can make keys for more PCs, so their address has a limit too. */
  tooMany(pc: string, address: string): boolean {
    const minute = Math.floor(Date.now() / MINUTE);
    if (minute !== this.minute) {
      this.minute = minute;
      this.sent.clear();
    }
    return !this.count(`pc ${pc}`, PUSHES_FROM_PC) || !this.count(address, PUSHES_FROM_ADDRESS);
  }

  private count(key: string, most: number): boolean {
    const sent = this.sent.get(key) ?? 0;
    if (sent < most) this.sent.set(key, sent + 1);
    return sent < most;
  }
}

/**
 * Counts each network's changes to lists of phones. Every change writes to the database, which is
 * what the free plan has least of, so this count outlasts a sleep.
 */
export class Changes {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS change_counts (
      day INTEGER NOT NULL, part INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (day, part)
    ) WITHOUT ROWID`);
  }

  tooMany(address: string): boolean {
    const find = "SELECT count FROM change_counts WHERE day = ? AND part = ?";
    const row = this.sql.exec<{ count: number }>(find, dayNumber(), part(address)).toArray()[0];
    return (row?.count ?? 0) >= MOST_CHANGES;
  }

  /** Returns how many rows this wrote. */
  made(address: string, count: number): number {
    const day = dayNumber();
    const add = `INSERT INTO change_counts (day, part, count) VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET count = count + excluded.count`;
    return (
      this.sql.exec("DELETE FROM change_counts WHERE day < ?", day).rowsWritten +
      this.sql.exec(add, day, part(address), count).rowsWritten
    );
  }
}

/** Some providers give one customer thousands of IPv6 networks, so only their start counts. */
const block = (network: string) => network.split(":").slice(0, 3).join(":");

/**
 * The internet in 4096 parts. A million IPv4 addresses share each one, so what is saved doesn't
 * tell who it was.
 */
function part(network: string): number {
  let hash = 0x811c9dc5;
  for (const char of block(network)) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash ^ (hash >>> 16)) & 0xfff;
}

/** One home has a whole block of IPv6 addresses, so only the first half counts. */
export function network(address: string): string {
  const old = /^::ffff:([\d.]+)$/i.exec(address)?.[1];
  if (old) return old;
  if (!address.includes(":")) return address;
  const [start = "", end] = address.toLowerCase().split("::");
  const groups = start === "" ? [] : start.split(":");
  if (end !== undefined) {
    const rest = end === "" ? 0 : end.split(":").length;
    while (groups.length < 8 - rest) groups.push("0");
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

/**
 * How much of the free plan is used today. It starts again at midnight UTC, as the plan does.
 * There are two limits of the same size: requests, and rows written to the database.
 *
 * Saving the count writes a row too, so it is saved in blocks that grow while the hub is awake,
 * and always a block ahead. After a sleep the count can be a little too high, never too low.
 */
export class DailyUse {
  private day = -1;
  private requests = 0;
  private rows = 0;
  private savedRequests = 0;
  private savedRows = 0;
  private sinceWaking = 0;
  private warned = false;
  private paidMessages = 0;

  constructor(
    private readonly sql: SqlStorage,
    private readonly onHalf: (message: string) => void,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS days (
      day INTEGER PRIMARY KEY, requests INTEGER NOT NULL, rows INTEGER NOT NULL,
      warned INTEGER NOT NULL DEFAULT 0
    )`);
  }

  get today(): { requests: number; rows: number } {
    this.load();
    return { requests: this.requests, rows: this.rows };
  }

  get nearlyFull(): boolean {
    this.load();
    return Math.max(this.requests, this.rows) >= NEARLY_FULL_AT;
  }

  get full(): boolean {
    this.load();
    return Math.max(this.requests, this.rows) >= FULL_AT;
  }

  /** The last rows are kept for the count itself. Without any, the hub couldn't even start. */
  get mayWrite(): boolean {
    this.load();
    return this.rows < LAST_ROWS_AT;
  }

  connection() {
    this.add(1, 0);
  }

  /** Counts 20 messages in advance, at the first of them. */
  message() {
    this.load();
    if (this.paidMessages === 0) {
      this.add(1, 0);
      this.paidMessages = MESSAGES_PER_REQUEST;
    }
    this.paidMessages -= 1;
  }

  wrote(rows: number) {
    if (rows > 0) this.add(0, rows);
  }

  private load() {
    const day = dayNumber();
    if (day === this.day) return;
    type Row = { requests: number; rows: number; warned: number };
    const find = "SELECT requests, rows, warned FROM days WHERE day = ?";
    const row = this.sql.exec<Row>(find, day).toArray()[0];
    this.day = day;
    this.requests = this.savedRequests = row?.requests ?? 0;
    this.rows = this.savedRows = row?.rows ?? 0;
    this.warned = row?.warned === 1;
    this.sinceWaking = 0;
    this.paidMessages = 0;
    if (!row) this.rows += this.sql.exec("DELETE FROM days WHERE day < ?", day).rowsWritten;
  }

  private add(requests: number, rows: number) {
    this.load();
    this.requests += requests;
    this.rows += rows;
    this.sinceWaking += requests + rows;
    const warn = Math.max(this.requests, this.rows) >= WARN_AT && !this.warned;
    this.warned ||= warn;
    if (warn || this.requests > this.savedRequests || this.rows > this.savedRows) this.save();
    if (warn) {
      this.onHalf(
        "Varsel's relay has used 50% of today's free limit. It stops new connections at 80%.",
      );
    }
  }

  private save() {
    const ahead = Math.min(Math.floor(this.sinceWaking / 8), MOST_AHEAD);
    this.rows += 1;
    this.savedRequests = this.requests + ahead;
    this.savedRows = this.rows + ahead;
    try {
      this.sql.exec(
        "INSERT OR REPLACE INTO days (day, requests, rows, warned) VALUES (?, ?, ?, ?)",
        this.day,
        this.savedRequests,
        this.savedRows,
        Number(this.warned),
      );
    } catch {
      // Passing on messages matters more than counting them. The next block tries again.
    }
  }
}

/** Tells the maintainer. The address is a secret, so it never goes in the log. */
export async function warn(webhook: string | undefined, message: string): Promise<void> {
  if (webhook) {
    try {
      const answer = await fetch(webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Discord reads one of these and Slack the other.
        body: JSON.stringify({ content: message, text: message }),
      });
      await answer.body?.cancel();
      if (answer.ok) return;
    } catch {
      // The log line below is the fallback.
    }
  }
  console.warn(message);
}
