// A door in front of the relay. The PC and the phone each go through their own, and a test can
// break the connection there on purpose.

import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { extname, join, resolve, sep } from "node:path";
import { WebSocket, WebSocketServer } from "ws";

const KINDS: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

/** What Cloudflare sends with every file of the app. */
async function headers(app: string): Promise<[string, string][]> {
  const lines = (await readFile(join(app, "_headers"), "utf8")).split(/\r?\n/);
  const values = lines.filter((line) => line.startsWith("  "));
  return values.map((line) => {
    const at = line.indexOf(":");
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  });
}

/** Close codes that can't be sent. They mean that the connection just ended. */
const canBeSent = (code: number) =>
  code > 2999 || (code >= 1000 && code < 1015 && ![1004, 1005, 1006].includes(code));

export interface DoorOptions {
  /** Where the relay is. It can change between two connections. */
  relay: () => string;
  /** The finished phone app, for the phone's door. Everything else comes from the relay. */
  app?: string;
}

export class Door {
  private readonly server = createServer((request, answer) => void this.serve(request, answer));
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly lines = new Set<Line>();
  /** The relay counts new connections per address, and a test makes more than a player would. */
  private readonly address = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  private wait = 0;
  private toDrop = 0;
  private dropsAny = true;
  private deadUntil = 0;
  /** Tried to connect while there was no signal. */
  private readonly unheard = new Set<Duplex>();
  /** Messages that reached the relay and that Cloudflare counts. It answers a ping for free. */
  billed = 0;
  /** Connections that were asked for. */
  opened = 0;
  /** Set this to bring out a new version of the phone app. */
  version: string | null = null;

  private constructor(private readonly options: DoorOptions) {
    this.server.on("upgrade", (request, socket, head) => {
      this.opened += 1;
      if (this.dead) return void this.unheard.add(socket);
      this.sockets.handleUpgrade(request, socket, head, (near) => {
        const far = new WebSocket(`${this.options.relay().replace("http", "ws")}${request.url}`, {
          headers: { "CF-Connecting-IP": this.address },
        });
        const line = new Line(near, far, this);
        this.lines.add(line);
        line.over.then(() => this.lines.delete(line));
      });
    });
  }

  static async open(options: DoorOptions): Promise<Door> {
    const door = new Door(options);
    await new Promise<void>((done) => door.server.listen(0, "127.0.0.1", done));
    return door;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** What a test can do to this side's connection. */
  readonly faults = {
    /**
     * Nothing gets through for this long, or until this has happened, and nobody is told. That's
     * what a lost signal is like. Afterward, the connections from before are gone. With `silent`,
     * nobody is told that either.
     */
    cut: async (time: number | Promise<void>, after: "ended" | "silent" = "ended") => {
      const before = [...this.lines];
      this.deadUntil = typeof time === "number" ? performance.now() + time : Infinity;
      if (typeof time === "number") await new Promise((done) => setTimeout(done, time));
      else await time;
      this.deadUntil = Math.min(this.deadUntil, performance.now());
      for (const line of before) {
        if (after === "ended") line.end();
        else line.silence();
      }
      for (const socket of this.unheard) socket.destroy();
      this.unheard.clear();
    },
    /** The connections made so far still look open to both sides, but carry nothing anymore. */
    silence: () => {
      for (const line of this.lines) line.silence();
    },
    /** From now on, every message takes this much longer in each direction. */
    delay: (ms: number) => {
      this.wait = ms;
    },
    /**
     * Loses the next messages, and lets the ones after them through. That's in either direction, or
     * only what the PC says to the phone.
     */
    dropNext: (n: number, which: "any" | "toPhone" = "any") => {
      this.toDrop = n;
      this.dropsAny = which === "any";
    },
    /** Ends every connection at once, and both sides notice. */
    hangUp: () => {
      for (const line of this.lines) line.end();
    },
  };

  /** How long to hold a message back. Null if it's lost. */
  held(toRelay: boolean): number | null {
    if (this.dead) return null;
    // The phone's door has the app. What the PC says comes out of the relay there.
    const toPhone = toRelay === !this.options.app;
    if (this.toDrop > 0 && (toPhone || this.dropsAny)) {
      this.toDrop -= 1;
      return null;
    }
    return this.wait;
  }

  get dead(): boolean {
    return performance.now() < this.deadUntil;
  }

  close() {
    this.faults.hangUp();
    for (const socket of this.unheard) socket.destroy();
    this.server.close();
    this.server.closeAllConnections();
  }

  private async serve({ url = "/", method }: IncomingMessage, answer: ServerResponse) {
    const path = new URL(url, "http://door").pathname;
    const { app } = this.options;
    try {
      if (app && path !== "/config.json") {
        const file = resolve(join(app, path === "/app" ? "app.html" : path));
        if (!file.startsWith(resolve(app) + sep)) throw new Error("outside the app");
        const body = await readFile(file);
        for (const [name, value] of await headers(app)) answer.setHeader(name, value);
        answer.setHeader("Content-Type", KINDS[extname(file)] ?? "application/octet-stream");
        if (path !== "/sw.js" || !this.version) return void answer.end(body);
        const next = `"version":"${this.version}"`;
        return void answer.end(body.toString().replace(/"version":"\w+"/, next));
      }
      const from = await fetch(this.options.relay() + path, { method: method ?? "GET" });
      answer.statusCode = from.status;
      answer.setHeader("Content-Type", from.headers.get("Content-Type") ?? "text/plain");
      answer.end(Buffer.from(await from.arrayBuffer()));
    } catch {
      answer.writeHead(404).end();
    }
  }
}

/** One connection, from `near` through the door to the relay at `far`. */
class Line {
  readonly over: Promise<void>;
  private finish = () => {};
  private silent = false;

  constructor(
    private readonly near: WebSocket,
    private readonly far: WebSocket,
    private readonly door: Door,
  ) {
    this.over = new Promise((done) => (this.finish = done));
    this.pass(near, far);
    this.pass(far, near);
  }

  private pass(from: WebSocket, to: WebSocket) {
    // One line for all of them. With a timer for each, two messages could change places, and a
    // real connection never does that.
    const waiting: { at: number; act: () => void }[] = [];
    const next = () => {
      for (;;) {
        const [first] = waiting;
        if (!first) return;
        const left = first.at - performance.now();
        if (left > 0) return void setTimeout(next, left);
        waiting.shift();
        first.act();
      }
    };
    const later = (wait: number, act: () => void) => {
      waiting.push({ at: performance.now() + wait, act });
      if (waiting.length === 1) next();
    };
    const ready = new Promise<void>((done) => {
      if (to.readyState === WebSocket.OPEN) done();
      else to.once("open", done);
    });
    from.on("message", (data, isBinary) => {
      const wait = this.door.held(to === this.far);
      if (wait === null || this.silent) return;
      later(wait, () => {
        const send = () => {
          if (to.readyState !== WebSocket.OPEN) return;
          to.send(data, { binary: isBinary });
          if (to === this.far && String(data) !== "ping") this.door.billed += 1;
        };
        if (to.readyState === WebSocket.CONNECTING) void ready.then(send);
        else send();
      });
    });
    from.on("close", (code, reason) => {
      if (this.door.dead || this.silent) return;
      // After the last message, however long that one takes.
      later(0, () => {
        if (canBeSent(code)) to.close(code, reason);
        else to.terminate();
        this.finish();
      });
    });
    // A close always follows.
    from.on("error", () => {});
  }

  silence() {
    this.silent = true;
  }

  end() {
    this.near.terminate();
    this.far.terminate();
    this.finish();
  }
}
