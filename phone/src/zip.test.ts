import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { gunzip, zip } from "./zip";

test("another program can open the zip", async () => {
  const folder = mkdtempSync(join(tmpdir(), "varsel-zip-"));
  const long = "Match found\n".repeat(5000);
  const files = [
    { name: "report.txt", text: "Accept did nothing. \u00e4\u4f60" },
    { name: "log.jsonl", text: long },
    { name: "empty.txt", text: "" },
  ];
  const bytes = await zip(files);
  expect(bytes.length).toBeLessThan(2000);
  writeFileSync(join(folder, "report.zip"), bytes);
  // Both check every sum.
  const windows = `${process.env.SystemRoot}/System32/tar.exe`;
  const [program, ...how] = process.platform === "win32" ? [windows, "-xf"] : ["unzip", "-q"];
  execFileSync(program, [...how, "report.zip"], { cwd: folder });
  for (const { name, text } of files) expect(readFileSync(join(folder, name), "utf8")).toBe(text);
});

test("what the PC packed can be read", async () => {
  expect(await gunzip(gzipSync("one\ntwo"))).toBe("one\ntwo");
});
