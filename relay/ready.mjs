// Stops a release that still has a test key. Once phones have an alert key, changing it means that
// all of them have to turn their alerts on again.

import { readFileSync } from "node:fs";

const TEST_KEYS = {
  "public/config.json": "BP_bxdFUTRE8QMJCtFwnCQBAjKqppyYanlyJ5XXn0LvJ",
  "../crates/varsel-core/src/patch.rs": "252, 50, 88, 24, 174, 195, 149, 210",
};

const left = Object.entries(TEST_KEYS).filter(([file, key]) =>
  readFileSync(new URL(file, import.meta.url), "utf8").includes(key),
);
for (const [file] of left) console.error(`relay/${file} still has the test key.`);
if (left.length > 0) process.exit(1);
