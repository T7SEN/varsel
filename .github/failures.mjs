// Marks the line in the code where each Rust test failed, and lists them on the run's page. The web
// tests do the same by themselves.
//
//   node .github/failures.mjs <what `cargo test` printed>

import { appendFileSync, readFileSync } from "node:fs";

const printed = readFileSync(process.argv[2], "utf8").replace(/\x1b\[[0-9;]*m/g, "");
const PANIC =
  /^thread '(.+?)'.* panicked at (.+?):(\d+):(\d+):\r?\n([\s\S]*?)(?=^(?:note: |stack backtrace:|---- |thread '|failures:)|\r?\n\r?\n)/gm;
const found = [...printed.matchAll(PANIC)].map(([, test, file, line, column, message]) => ({
  test,
  file: file.replaceAll("\\", "/"),
  line,
  column,
  message: message.trim(),
}));

/** GitHub ends a mark at a line break, and its parts at `,` and `:`. */
const text = (value) =>
  value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const part = (value) => text(value).replaceAll(":", "%3A").replaceAll(",", "%2C");

for (const { test, file, line, column, message } of found) {
  const place = `file=${part(file)},line=${line},col=${column},title=${part(test)}`;
  console.log(`::error ${place}::${text(message)}`);
}
const { GITHUB_STEP_SUMMARY } = process.env;
if (GITHUB_STEP_SUMMARY && found.length > 0) {
  const list = found.map(
    ({ test, file, line, message }) =>
      `**${test}** in \`${file}:${line}\`\n\n\`\`\`text\n${message}\n\`\`\`\n`,
  );
  appendFileSync(GITHUB_STEP_SUMMARY, `## Failed Rust tests\n\n${list.join("\n")}`);
}
