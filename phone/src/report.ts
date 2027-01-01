// A report about a problem: what the player reads before they send it, and the zip they send.
// The PC's window uses this too.

import { gunzip, zip } from "./zip";

export type When = "now" | "today" | "before";

export const WHENS: [When, string][] = [
  ["now", "Just now"],
  ["today", "Earlier today"],
  ["before", "Before today"],
];

export const LOG_OF: Record<When, string> = {
  now: "The last 30 minutes of the log",
  today: "Today's log",
  before: "The log of the last 7 days",
};

/** What the phone wrote down. */
export interface PhoneEntry {
  id: string;
  /** By this phone's clock. No two have the same one. */
  at: number;
  kind: string;
  /** What a person reads. Without one, it's only a detail. */
  text?: string;
  bad?: boolean;
  data?: unknown;
}

export interface AboutPhone {
  varsel: string;
  browser: string;
  version: string;
  system: string;
  model: string;
  [more: string]: unknown;
}

export interface AboutPc {
  varsel: string;
  system: string;
  league: string;
  /** Of the last lobby. */
  mode: string | null;
  /** The last phone that was connected. */
  phone: AboutPhone | null;
  /** When it was packed, by the PC's clock. */
  now: number;
  [more: string]: unknown;
}

export interface Entry extends Omit<PhoneEntry, "id"> {
  from: "pc" | "phone";
  id?: string;
}

export interface PcPart {
  about: AboutPc;
  entries: Entry[];
}

export interface Report {
  said: string;
  when: When;
  /** What it was sent from and about: the PC, the phone and League. */
  versions: [what: string, text: string][];
  mode: string;
  lines: { time: string; text: string; bad: boolean }[];
  /** Everything, including what nobody reads. */
  entries: Entry[];
  pc: AboutPc | null;
  phone: AboutPhone | null;
}

const MINUTE = 60_000;

/** How far back the log has to go. */
export function backMs(when: When, now = new Date()): number {
  if (when === "now") return 30 * MINUTE;
  if (when === "before") return 7 * 24 * 60 * MINUTE;
  return now.getTime() - new Date(now).setHours(0, 0, 0, 0);
}

/** Reads what the PC packed. The two clocks can differ, so its times become this one's. */
export async function readPcLog(packed: Uint8Array, now = Date.now()): Promise<PcPart> {
  const [first = "{}", ...rest] = (await gunzip(packed)).trimEnd().split("\n");
  const about = JSON.parse(first) as AboutPc;
  const entries = rest.map((line) => {
    const entry = JSON.parse(line) as Entry;
    return { ...entry, from: entry.from ?? "pc", at: entry.at - about.now + now };
  });
  return { about, entries };
}

/** Riot counts its patches by the year, and the client by its seasons: 16.25 is patch 26.25. */
function patch(version: string): string {
  const [major, minor] = version.split(".");
  return `Patch ${Number(major) + 10}.${minor}`;
}

const two = (number: number) => String(number).padStart(2, "0");

/** The same everywhere, whatever language the phone is in. */
function timeOf(at: number, withDay: boolean): string {
  const date = new Date(at);
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(":");
  if (!withDay) return time;
  return `${date.toLocaleString("en-US", { month: "short" })} ${date.getDate()}, ${time}`;
}

interface Parts {
  said: string;
  when: When;
  pc: PcPart | null;
  phone: { about: AboutPhone; entries: PhoneEntry[] } | null;
}

export function makeReport({ said, when, pc, phone }: Parts, now = new Date()): Report {
  const about = phone?.about ?? pc?.about.phone ?? null;
  // The PC has most of this phone's entries already.
  const mine = new Set(phone?.entries.map(({ id }) => id));
  const fromPc = pc?.entries.filter(({ id }) => id === undefined || !mine.has(id)) ?? [];
  const fromPhone = phone?.entries.map((entry): Entry => ({ ...entry, from: "phone" })) ?? [];
  const since = now.getTime() - backMs(when, now);
  const entries = [...fromPc, ...fromPhone].filter(({ at }) => at >= since);
  entries.sort((one, other) => one.at - other.at);
  const league = pc?.about.league ? patch(pc.about.league) : "";
  const mode = pc?.about.mode ?? "";
  const versions: [string, string | null][] = [
    ["PC", pc && `Varsel ${pc.about.varsel}, ${pc.about.system}`],
    ["Phone", about && `Varsel ${about.varsel}, ${about.browser} on ${about.system}`],
    ["League", [league, mode].filter(Boolean).join(", ")],
  ];
  return {
    said: said.trim(),
    when,
    versions: versions.filter((row): row is [string, string] => !!row[1]),
    mode,
    lines: entries.flatMap(({ at, text, bad }) =>
      text ? [{ time: timeOf(at, when === "before"), text, bad: bad ?? false }] : [],
    ),
    entries,
    pc: pc?.about ?? null,
    phone: about,
  };
}

/** The most that's shown or copied. A form on GitHub takes about 65,000 letters. */
const MOST_LINES = 500;
/** What the player can write, for the same reason. */
export const MOST_LETTERS = 4000;
export const NOTHING = "The log is empty for that time.";
export const OLDER = "What happened before that is in the zip.";

/** The newest lines, and whether there are older ones. */
export const newest = ({ lines }: Report) => ({
  lines: lines.slice(-MOST_LINES),
  older: lines.length > MOST_LINES,
});

/** The part a person reads. */
export function reportText(report: Report, whole = false): string {
  const { said, when, versions } = report;
  const { lines, older } = whole ? { lines: report.lines, older: false } : newest(report);
  const log = lines.map(({ time, text, bad }) => `${time}  ${bad ? "! " : ""}${text}`);
  return [
    "What happened",
    said,
    "",
    "Versions",
    ...versions.map(([what, text]) => `${what}: ${text}`),
    "",
    LOG_OF[when],
    ...(older ? [OLDER] : []),
    ...(log.length > 0 ? log : [NOTHING]),
    "",
  ].join("\n");
}

/** What's in the zip, with a word about each file. */
export function filesOf({ entries, pc, phone }: Report): [name: string, about: string][] {
  const steps = entries.length === 1 ? "1 step" : `${entries.length.toLocaleString("en-US")} steps`;
  const files: [string, string | null][] = [
    ["report.txt", "What you read here"],
    ["log.jsonl", `Everything Varsel did, ${steps}`],
    ["pc.json", pc && "Your PC and League's version"],
    ["phone.json", phone && "Your phone and its browser"],
  ];
  return files.filter((file): file is [string, string] => file[1] !== null);
}

export function reportZip(report: Report): Promise<Uint8Array> {
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const lines = report.entries.map(({ at, ...entry }) =>
    JSON.stringify({ time: new Date(at).toISOString(), ...entry }),
  );
  const texts: Record<string, string> = {
    "report.txt": reportText(report, true),
    "log.jsonl": lines.map((line) => `${line}\n`).join(""),
    // Already in a file of its own.
    "pc.json": json({ ...report.pc, phone: undefined }),
    "phone.json": json(report.phone),
  };
  return zip(filesOf(report).map(([name]) => ({ name, text: texts[name] ?? "" })));
}

export const REPORT_NAME = "varsel-report.zip";
export const FORM = "https://github.com/T7SEN/varsel/issues/new";

/** Fills in the form's small fields. The report itself is never in an address. */
export function formFields({ when, versions, mode }: Report): string {
  const [, label = ""] = WHENS.find(([one]) => one === when) ?? [];
  const all = versions.map(([what, text]) => `${what}: ${text}`).join("; ");
  const fields = { template: "problem.yml", when: label, mode, versions: all };
  return new URLSearchParams(fields).toString();
}
