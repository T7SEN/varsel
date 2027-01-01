import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import {
  type AboutPhone,
  backMs,
  filesOf,
  formFields,
  makeReport,
  readPcLog,
  reportText,
} from "./report";

const now = new Date(2026, 11, 30, 21, 10, 0);
const at = (hour: number, minute: number, second = 0) =>
  new Date(2026, 11, 30, hour, minute, second).getTime();

const phoneAbout = { varsel: "0.1.0", browser: "Chrome", system: "Android" } as AboutPhone;

/** The PC's clock is an hour ahead. */
const HOUR = 3_600_000;
const packed = (lines: object[], mode: string | null = "Ranked Flex") => {
  const about = {
    varsel: "0.1.0",
    system: "Windows 11",
    league: "16.25.848.5056",
    mode,
    phone: phoneAbout,
    now: now.getTime() + HOUR,
  };
  return gzipSync([about, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(""));
};

const lost = {
  id: "a-1",
  at: at(21, 6, 33),
  kind: "connection",
  text: "Phone lost its connection",
  bad: true,
};
const pcLines = [
  { at: at(18, 40) + HOUR, kind: "varsel", text: "Varsel started" },
  { at: at(21, 6, 31) + HOUR, kind: "league", text: "Match found" },
  { at: at(21, 6, 32) + HOUR, kind: "request", data: { status: 500 }, bad: true },
  { ...lost, at: lost.at + HOUR, from: "phone" },
];
const phoneLines = [
  lost,
  { id: "a-2", at: at(21, 6, 34), kind: "tap", text: "Accept tapped on the phone" },
];

const report = async (when: "now" | "today" | "before" = "now") =>
  makeReport(
    {
      said: "  Accept did nothing.  ",
      when,
      pc: await readPcLog(packed(pcLines), now.getTime()),
      phone: { about: phoneAbout, entries: phoneLines },
    },
    now,
  );

test("the PC's part and the phone's part are one story", async () => {
  expect(reportText(await report())).toBe(
    [
      "What happened",
      "Accept did nothing.",
      "",
      "Versions",
      "PC: Varsel 0.1.0, Windows 11",
      "Phone: Varsel 0.1.0, Chrome on Android",
      "League: Patch 26.25, Ranked Flex",
      "",
      "The last 30 minutes of the log",
      "21:06:31  Match found",
      "21:06:33  ! Phone lost its connection",
      "21:06:34  Accept tapped on the phone",
      "",
    ].join("\n"),
  );
});

test("what nobody reads is still in the files", async () => {
  const { entries } = await report();
  expect(entries).toHaveLength(4);
  expect(entries[1]).toMatchObject({ from: "pc", kind: "request", data: { status: 500 } });
  expect(filesOf(await report()).map(([name]) => name)).toEqual([
    "report.txt",
    "log.jsonl",
    "pc.json",
    "phone.json",
  ]);
});

test("when it happened decides how far back the log goes", async () => {
  expect((await report("today")).lines[0]).toMatchObject({ time: "18:40:00" });
  expect((await report("before")).lines[0]).toMatchObject({ time: "Dec 30, 18:40:00" });
  expect(backMs("now", now)).toBe(30 * 60_000);
  expect(backMs("today", now)).toBe(21 * HOUR + 10 * 60_000);
  expect(backMs("before", now)).toBe(7 * 24 * HOUR);
});

test("without the PC, there's only the phone's part", () => {
  const phone = { about: phoneAbout, entries: phoneLines };
  const alone = makeReport({ said: "It's gone.", when: "now", pc: null, phone }, now);
  expect(alone.versions).toEqual([["Phone", "Varsel 0.1.0, Chrome on Android"]]);
  expect(alone.lines).toHaveLength(2);
  expect(filesOf(alone).map(([name]) => name)).not.toContain("pc.json");
  const empty = makeReport({ said: "It's gone.", when: "now", pc: null, phone: null }, now);
  expect(reportText(empty)).toContain("The log is empty for that time.");
});

test("the PC's own report has the phone it knew last", async () => {
  const pc = await readPcLog(packed(pcLines, null), now.getTime());
  const { versions } = makeReport({ said: "", when: "now", pc, phone: null }, now);
  expect(versions).toEqual([
    ["PC", "Varsel 0.1.0, Windows 11"],
    ["Phone", "Varsel 0.1.0, Chrome on Android"],
    ["League", "Patch 26.25"],
  ]);
});

test("the form's address has versions in it and nothing the player wrote", async () => {
  const fields = formFields(await report());
  expect(fields).not.toContain("Accept");
  expect(Object.fromEntries(new URLSearchParams(fields))).toEqual({
    template: "problem.yml",
    when: "Just now",
    mode: "Ranked Flex",
    versions:
      "PC: Varsel 0.1.0, Windows 11; Phone: Varsel 0.1.0, Chrome on Android; " +
      "League: Patch 26.25, Ranked Flex",
  });
  // What the PC app lets through, see `form` in report.rs.
  expect(fields).toMatch(/^[\w=&%+\-.*]+$/);
});

test("a very long log is short on screen and whole in the zip", () => {
  const many = Array.from({ length: 600 }, (_, step) => ({
    id: `m-${step}`,
    at: at(21, 0) + step,
    kind: "tap",
    text: `Step ${step}`,
  }));
  const long = makeReport(
    { said: "x", when: "now", pc: null, phone: { about: phoneAbout, entries: many } },
    now,
  );
  expect(reportText(long)).toContain("What happened before that is in the zip.");
  expect(reportText(long)).not.toContain("Step 99\n");
  expect(reportText(long)).toContain("Step 599\n");
  expect(reportText(long, true)).toContain("Step 0\n");
});
