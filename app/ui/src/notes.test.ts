import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { NEWS as PHONE } from "../../../phone/src/news";
import { NEWS } from "./news";

const notes = (...version: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["notes.mjs", ...version], {
    encoding: "utf8",
  });
  return { status, stdout, stderr };
};

const current = /^version = "(.+)"/m.exec(readFileSync("../../Cargo.toml", "utf8"))![1]!;

test("the release page says what's new on the PC and on the phone", () => {
  const { status, stdout } = notes(current);
  expect(status).toBe(0);
  const [pc, phone] = stdout.split("## On your phone\n");
  expect(pc).toMatch(/^## On your PC\n\n- /);
  const inBoth = NEWS.find(({ version }) => version === current)!.items;
  for (const item of inBoth) expect(pc).toContain(`- ${item}\n`);
  for (const item of PHONE.find(({ version }) => version === current)!.items) {
    // What both lists say is on the page once.
    expect((phone ?? "").includes(`- ${item}\n`)).toBe(!inBoth.includes(item));
  }
});

test("a release without its news stops", () => {
  const { status, stdout, stderr } = notes("99.0.0");
  expect(status).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("app/ui/src/news.ts and phone/src/news.ts");
  expect(notes().status).toBe(1);
});
