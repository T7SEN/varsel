// How long things take. These run after the others, because a busy PC would slow them down.

import { START, expect, test } from "../src/harness";

test("phone asleep for 60 s: correct state within 2 s of waking", async ({
  phone,
  phoneSide,
  game,
}) => {
  test.setTimeout(100_000);
  const { page } = phone;
  await page.clock.install();
  await page.reload();
  await phone.tap("Find match");
  await expect(phone.button("Cancel queue")).toBeVisible();
  // The page stands still, and by the time it goes on, its connection only looks alive.
  await phone.look("hidden");
  await page.clock.pauseAt(Date.now() + 100);
  const asleep = phoneSide.faults.cut(60_000, "silent");
  await new Promise((done) => setTimeout(done, 30_000));
  game.matchFound();
  await new Promise((done) => setTimeout(done, 5000));
  game.answered("Accepted");
  await new Promise((done) => setTimeout(done, 2000));
  game.champSelect();
  await asleep;
  await page.clock.fastForward(60_000);
  await expect(phone.button("Cancel queue")).toBeVisible();
  await expect(page.getByText("PC connected")).toBeVisible();
  await phone.look("visible");
  await page.clock.resume();
  await expect(phone.title("Champion select is on your PC")).toBeVisible({ timeout: 2000 });
  expect(game.calls()).toEqual([START]);
});

test("100 taps with 80 ms network delay: 95 confirmed under 1 s, median under 500 ms", async ({
  phone,
  phoneSide,
  pcSide,
  game,
}, about) => {
  // There and back, half of it on each side of the relay.
  for (const { faults } of [phoneSide, pcSide]) faults.delay(20);
  const times = await phone.page.evaluate(async () => {
    const button = (name: string) =>
      [...document.querySelectorAll("button")].find(
        // The last screen fades out as a copy that can't be tapped.
        (one) => one.textContent?.trim() === name && !one.disabled && !one.closest("[inert]"),
      );
    const times: number[] = [];
    const appears = async (name: string) => {
      const end = performance.now() + 5000;
      for (;;) {
        const found = button(name);
        if (found) return found;
        if (performance.now() > end) {
          throw new Error(`tap ${times.length + 1}: no "${name}" on ${document.body.innerText}`);
        }
        await new Promise((done) => setTimeout(done, 4));
      }
    };
    let [now, other] = ["Find match", "Cancel queue"] as const as [string, string];
    for (let n = 0; n < 100; n += 1) {
      const tapped = await appears(now);
      const start = performance.now();
      tapped.click();
      await appears(other);
      times.push(performance.now() - start);
      await new Promise((done) => setTimeout(done, 100));
      [now, other] = [other, now];
    }
    return times.sort((one, other) => one - other);
  });
  const [median = 0, slow = 0] = [times[50], times[94]];
  const text = `median ${median.toFixed()} ms, 95th ${slow.toFixed()} ms`;
  about.annotations.push({ type: "times", description: text });
  console.log(`${about.project.name}: ${text}`);
  expect(median).toBeLessThan(500);
  expect(slow).toBeLessThan(1000);
  expect(game.calls()).toHaveLength(100);
});
