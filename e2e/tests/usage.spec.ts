import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, testWithOwnRelay as test } from "../src/harness";
import { PROJECT } from "../src/programs";

/** Cloudflare's free plan: 100,000 requests a day, and 20 messages count as one. */
const FREE = 100_000;
const MESSAGES_PER_REQUEST = 20;

const WATCHED = /gameflow-phase|matchmaking\/v1\/(search|ready-check)|lobby\/v2\/lobby$/;

/** What League said in a real queue, up to champion select, with the times it took. */
async function recording(until: number) {
  const file = join(PROJECT, "crates/varsel-fake-client/recordings/queue-accept.jsonl");
  const lines = (await readFile(file, "utf8")).trim().split("\n");
  const events = lines.map((line) => JSON.parse(line));
  return events.filter(({ t, path }) => t < until && WATCHED.test(path));
}

test("a day of the free plan is enough for 1,000 matches", async ({
  phone,
  game,
  phoneSide,
  pcSide,
  own,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The browser makes no difference here.");
  test.setTimeout(90_000);
  const doors = [phoneSide, pcSide];
  const messages = () => doors.reduce((sum, { billed }) => sum + billed, 0);
  const connects = doors.reduce((sum, { opened }) => sum + opened, 0);
  const pairing = messages() / MESSAGES_PER_REQUEST + connects;

  const connections = doors.map(({ opened }) => opened);

  const start = performance.now();
  const at = async (ms: number) =>
    phone.page.waitForTimeout(Math.max(0, ms - (performance.now() - start)));
  const counts: Record<string, number> = {};
  let last = messages();
  const count = (part: string) => {
    counts[part] = messages() - last;
    last = messages();
  };
  let inMatch = false;
  for (const { t, path, type, data } of await recording(34_000)) {
    await at(t);
    if (data === "ReadyCheck") {
      count("queue");
      inMatch = true;
    }
    if (data === "ChampSelect" && inMatch) count("match");
    game.league.push(path, type === "Delete" ? null : data);
  }
  await expect(phone.title("Champion select is on your PC")).toBeVisible();
  await at(64_000);
  count("champion select");
  // Nothing went wrong, so nobody had to connect again.
  expect(doors.map(({ opened }) => opened)).toEqual(connections);

  phoneSide.faults.hangUp();
  await expect(phone.page.getByText("PC connected")).toBeHidden();
  await expect(phone.page.getByText("PC connected")).toBeVisible();
  count("reconnect");

  const { queue = 0, match = 0, "champion select": select = 0, reconnect = 0 } = counts;
  // The recording has 24 seconds in lobby and queue, and 31 seconds after the match.
  const aMinute = { queue: (queue * 60) / 24, select: (select * 60) / 31 };
  // Ten minutes in lobby and queue, three matches found, and all of champion select, with the
  // phone unlocked all along. It connects again about five times. Friends can change four times a
  // minute, and in the recording the PC accepted, so each tap adds a command and its result.
  const taps = 3 * 2;
  const sum = aMinute.queue * 10 + 4 * 10 + match * 3 + taps + aMinute.select * 6 + reconnect * 5;
  const requests = sum / MESSAGES_PER_REQUEST + 5;
  const matches = Math.floor(FREE / requests);
  console.log(
    JSON.stringify({ counts, pairing, requests: requests.toFixed(1), matches, today: own.today() }),
  );
  expect(matches).toBeGreaterThan(1000);
});
