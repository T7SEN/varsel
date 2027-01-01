// The programs a test needs: the relay, Varsel on the PC, and the stand-in League client.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

export const PROJECT = resolve(import.meta.dirname, "../..");
export const APP = join(PROJECT, "phone/node_modules/.e2e");
const PROGRAMS = join(PROJECT, "target/debug");

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Ends the program and everything it started. */
function end(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // It has ended by itself.
  }
}

const newFolder = () => mkdtempSync(join(tmpdir(), "varsel-e2e-"));

function removeFolder(folder: string) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Windows can hold on to a file for a moment. The temporary folder is cleaned up anyway.
  }
}

/** The relay itself, run on this PC. */
export class Relay {
  private child: ChildProcess | undefined;
  private readonly folder = newFolder();

  private constructor(private readonly port: number) {}

  static async start(): Promise<Relay> {
    const relay = new Relay(await freePort());
    try {
      await relay.run();
    } catch (error) {
      relay.stop();
      throw error;
    }
    return relay;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private async run() {
    this.child = spawn(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        ...["dev", "--ip", "127.0.0.1", "--inspector-port", "0"],
        ...["--port", String(this.port), "--persist-to", this.folder],
      ],
      {
        cwd: join(PROJECT, "relay"),
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
        stdio: "ignore",
      },
    );
    const end = performance.now() + 60_000;
    for (;;) {
      const answer = await fetch(`${this.url}/config.json`).catch(() => null);
      if (answer?.ok) return;
      if (performance.now() > end) throw new Error("the relay didn't start");
      await pause(100);
    }
  }

  /** What the relay counted today. It rounds up, so that a restart can't lose anything. */
  today(): { requests: number; rows: number } {
    const files = readdirSync(this.folder, { recursive: true, encoding: "utf8" });
    const file = files.find((name) => /Hub.*[0-9a-f]{64}\.sqlite$/.test(name));
    const data = new DatabaseSync(join(this.folder, file ?? ""), { readOnly: true });
    const days = data.prepare("SELECT requests, rows FROM days ORDER BY day DESC").all();
    data.close();
    return days[0] as { requests: number; rows: number };
  }

  /** Everything the relay had in memory is gone afterward. */
  async restart() {
    if (this.child) end(this.child);
    await this.run();
  }

  stop() {
    if (this.child) end(this.child);
    removeFolder(this.folder);
  }
}

export interface Call {
  /** Such as `POST /lol-matchmaking/v1/ready-check/accept`. */
  call: string;
  body: unknown;
  /** In milliseconds since 1970. */
  at: number;
}

/** The stand-in League client. It only does what the test says. */
export class League {
  readonly calls: Call[] = [];
  /** Runs for every command that isn't a reading. */
  onCall: (call: Call) => void = () => {};

  private constructor(
    private readonly child: ChildProcess,
    readonly lockfile: string,
    readonly process: string,
  ) {}

  static async start(): Promise<League> {
    const child = spawn(join(PROGRAMS, "varsel-fake-client.exe"), {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout! });
    return new Promise((done, fail) => {
      child.once("exit", () => fail(new Error("the stand-in League ended")));
      child.once("error", fail);
      let league: League | undefined;
      lines.on("line", (line) => {
        const said = JSON.parse(line);
        if (!league) return done((league = new League(child, said.lockfile, said.process)));
        const call: Call = { ...said, at: Date.now() };
        league.calls.push(call);
        league.onCall(call);
      });
    });
  }

  /** Changes what a path returns, and tells everyone who listens. Null removes it. */
  push(path: string, body: unknown) {
    this.child.stdin?.write(`${JSON.stringify({ path, body })}\n`);
  }

  /** It removes its own files when nobody talks to it anymore. */
  async stop() {
    const ended = once(this.child, "exit");
    this.child.stdin?.end();
    await Promise.race([ended, pause(3000)]);
    end(this.child);
  }
}

/** Varsel on the PC, without its tray and window. It lets every phone pair. */
export class Pc {
  /** Every pairing link up to now, the newest last. */
  readonly invites: string[] = [];

  private constructor(
    private readonly child: ChildProcess,
    private readonly folder: string,
  ) {}

  static async start(site: string, league: League): Promise<Pc> {
    const folder = newFolder();
    const child = spawn(join(PROGRAMS, "varsel.exe"), ["--headless"], {
      env: {
        ...process.env,
        COMPUTERNAME: "Desk",
        VARSEL_SITE: site,
        VARSEL_FOLDER: folder,
        VARSEL_LOCKFILE: league.lockfile,
        VARSEL_PROCESS: league.process,
      },
      // Varsel ends when this closes, so it never outlives the tests.
      stdio: ["pipe", "pipe", "inherit"],
    });
    const pc = new Pc(child, folder);
    const offered = new Promise<void>((done, fail) => {
      createInterface({ input: child.stdout! }).on("line", (line) => {
        pc.invites.push(JSON.parse(line).link);
        done();
      });
      child.once("exit", () => fail(new Error("Varsel ended")));
      child.once("error", fail);
      setTimeout(() => fail(new Error("Varsel offered no pairing link")), 30_000).unref();
    });
    try {
      await offered;
    } catch (error) {
      pc.stop();
      throw error;
    }
    return pc;
  }

  /** What Varsel wrote down by itself, such as every tap and what League said. */
  log(): string {
    const folder = join(this.folder, "log");
    const days = readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
    return days.map((day) => readFileSync(join(folder, day), "utf8")).join("");
  }

  stop() {
    end(this.child);
    removeFolder(this.folder);
  }
}
