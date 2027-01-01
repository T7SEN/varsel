import { ACCEPT, expect, test } from "../src/harness";

test("cut at 9 s left: the lost bar shows within 7 s, no false Accepted", async ({
  phone,
  phoneSide,
  game,
}) => {
  game.queue();
  game.matchFound(3);
  await expect(phone.button("Accept")).toBeEnabled();
  const start = performance.now();
  const cut = phoneSide.faults.cut(10_000);
  await expect(phone.lostBar).toBeVisible({ timeout: 7000 });
  expect(performance.now() - start).toBeLessThan(7000);
  await expect(phone.button("Accept")).toBeHidden();
  await expect(phone.accepted).toBeHidden();
  expect(game.calls()).toEqual([]);
  await cut;
});

test("a tap on Accept while the signal is gone never looks accepted", async ({
  phone,
  phoneSide,
  game,
}) => {
  game.queue();
  game.matchFound(3);
  await expect(phone.button("Accept")).toBeEnabled();
  const cut = phoneSide.faults.cut(9000);
  await phone.button("Accept").click();
  let looked = 0;
  for (const end = performance.now() + 8000; performance.now() < end; looked += 1) {
    expect(await phone.accepted.isVisible()).toBe(false);
    await phone.page.waitForTimeout(50);
  }
  expect(looked).toBeGreaterThan(20);
  expect(game.calls()).toEqual([]);
  await cut;
});

for (const side of ["phoneSide", "pcSide"] as const) {
  test(`cut right after the tap, on the ${side}: it ends the way League says`, async ({
    phone,
    game,
    phoneSide,
    pcSide,
  }) => {
    const door = { phoneSide, pcSide }[side];
    game.queue();
    game.matchFound();
    await phone.button("Accept").click();
    await door.faults.cut(1500);
    // Either the tap got through, or the phone says that it doesn't know.
    await expect(phone.accepted.or(phone.unsure)).toBeVisible({ timeout: 9000 });
    await expect(phone.page.getByText("PC connected")).toBeVisible();
    if (game.answer === "None") {
      expect(game.calls()).toEqual([]);
      await phone.button("Accept").click();
    }
    await expect(phone.accepted).toBeVisible();
    expect(game.answer).toBe("Accepted");
    expect(game.calls()).toEqual([ACCEPT]);
  });
}

test("a tap is sent again on a new connection, and League gets it once", async ({
  phone,
  phoneSide,
  game,
}) => {
  // Longer than Varsel waits for League, so it can't tell from the answer that this tap is done.
  game.reaction = 5000;
  game.queue();
  game.matchFound();
  await phone.button("Accept").click();
  await expect.poll(() => game.calls(), { intervals: [10] }).toEqual([ACCEPT]);
  const { opened } = phoneSide;
  phoneSide.faults.hangUp();
  await expect(phone.lostBar).toBeVisible();
  // Varsel waits up to 0.6 seconds. How long connecting takes is up to the computer.
  await expect.poll(() => phoneSide.opened, { timeout: 1000, intervals: [50] }).toBe(opened + 1);
  await expect(phone.lostBar).toBeHidden({ timeout: 4000 });
  expect(phoneSide.opened).toBe(opened + 1);
  expect(game.answer).toBe("None");
  await expect(phone.accepted).toBeVisible({ timeout: 8000 });
  expect(game.calls()).toEqual([ACCEPT]);
});

test("a lost tap doesn't count for the next match", async ({ phone, phoneSide, game }) => {
  game.queue();
  game.matchFound();
  await expect(phone.button("Accept")).toBeEnabled();
  // A click waits until Accept has stopped growing. The real one has to come during the cut.
  await phone.button("Accept").click({ trial: true });
  const cut = phoneSide.faults.cut(600);
  await phone.button("Accept").click();
  game.queue();
  await phone.page.waitForTimeout(200);
  game.matchFound();
  await cut;
  await expect(phone.lostBar).toBeHidden({ timeout: 5000 });
  await expect(phone.button("Accept")).toBeVisible();
  await phone.page.waitForTimeout(2500);
  expect(game.calls()).toEqual([]);
  await expect(phone.accepted).toBeHidden();
  await expect(phone.button("Accept")).toBeEnabled();
});

test("a tap that League ignores says so", async ({ phone, game }) => {
  game.reaction = null;
  game.queue();
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.page.getByRole("alert").last()).toContainText("Check your PC", {
    timeout: 4000,
  });
  await expect(phone.accepted).toBeHidden();
  expect(game.calls()).toEqual([ACCEPT]);
});

test("a 5 s delayed accept for an old match is refused", async ({ phone, phoneSide, game }) => {
  game.queue();
  game.matchFound(6);
  await expect(phone.button("Accept")).toBeEnabled();
  phoneSide.faults.delay(5000);
  const { billed } = phoneSide;
  await phone.button("Accept").click();
  await phone.page.waitForTimeout(500);
  // Someone else declined, and the next match is found before the tap arrives.
  game.queue();
  await phone.page.waitForTimeout(1000);
  game.matchFound();
  await expect.poll(() => phoneSide.billed, { timeout: 6000 }).toBeGreaterThan(billed);
  phoneSide.faults.delay(0);
  // Long enough for the PC to act on it.
  await phone.page.waitForTimeout(500);
  expect(game.calls()).toEqual([]);
  expect(game.answer).toBe("None");
  await expect(phone.button("Accept")).toBeVisible({ timeout: 10_000 });
  await expect(phone.accepted).toBeHidden();
});
