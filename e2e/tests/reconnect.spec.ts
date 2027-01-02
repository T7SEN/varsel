import { ACCEPT, START, expect, test, testWithOwnRelay } from "../src/harness";

testWithOwnRelay(
  "relay restart mid-match: both sides are back for the next match",
  async ({ phone, own, game }) => {
    testWithOwnRelay.setTimeout(90_000);
    game.queue();
    game.matchFound();
    await expect(phone.button("Accept")).toBeVisible();
    await own.restart();
    // Starting it takes about as long as a match can be accepted, so this is the next one.
    await expect(phone.button("Find match")).toBeEnabled({ timeout: 25_000 });
    await phone.tap("Find match");
    await expect(phone.button("Cancel queue")).toBeVisible();
    game.matchFound();
    await phone.button("Accept").click();
    await expect(phone.accepted).toBeVisible();
    expect(game.calls()).toEqual([START, ACCEPT]);
  },
);

test("the PC's connection drops in queue, and the phone finds out", async ({
  phone,
  pcSide,
  game,
}) => {
  await phone.tap("Find match");
  await expect(phone.button("Cancel queue")).toBeVisible();
  pcSide.faults.hangUp();
  game.matchFound();
  await expect(phone.button("Accept")).toBeVisible({ timeout: 8000 });
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  expect(game.calls()).toEqual([START, ACCEPT]);
});

for (const side of ["phoneSide", "pcSide"] as const) {
  test(`a match on a connection that died without a word, on the ${side}`, async ({
    phone,
    game,
    phoneSide,
    pcSide,
  }) => {
    await phone.tap("Find match");
    await expect(phone.button("Cancel queue")).toBeVisible();
    const door = { phoneSide, pcSide }[side];
    const { opened } = door;
    door.faults.silence();
    game.matchFound();
    // Nobody is told, so Varsel has to find out by itself. It notices within 6 seconds and waits
    // up to 0.6 before it connects again. How long connecting takes is up to the computer.
    await expect
      .poll(() => door.opened, { timeout: 7500, intervals: [100] })
      .toBeGreaterThan(opened);
    // League takes the match away after 12 seconds, so an Accept that comes too late fails below.
    await expect(phone.button("Accept")).toBeVisible({ timeout: 12_000 });
    await phone.button("Accept").click();
    await expect(phone.accepted).toBeVisible();
    expect(game.calls()).toEqual([START, ACCEPT]);
  });
}

for (const side of ["phoneSide", "pcSide"] as const) {
  test(`lost messages on the ${side} don't leave a wrong screen`, async ({
    phone,
    game,
    phoneSide,
    pcSide,
  }) => {
    const door = { phoneSide, pcSide }[side];
    // The phone has just introduced itself. Without that, its PC would only hang up.
    door.faults.dropNext(2, "toPhone");
    game.queue();
    await phone.page.waitForTimeout(300);
    game.matchFound();
    await expect(phone.button("Accept")).toBeVisible({ timeout: 11_000 });
    await phone.button("Accept").click();
    await expect(phone.accepted).toBeVisible();
    expect(game.calls()).toEqual([ACCEPT]);
  });
}
