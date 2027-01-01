import { ACCEPT, CANCEL, START, expect, test } from "../src/harness";

test("queue, match, accept, champion select", async ({ phone, game }) => {
  await phone.tap("Find match");
  await expect(phone.button("Cancel queue")).toBeVisible();
  await phone.tap("Cancel queue");
  await expect(phone.button("Find match")).toBeVisible();
  await phone.tap("Find match");
  await expect(phone.button("Cancel queue")).toBeVisible();
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  game.champSelect();
  await expect(phone.title("Champion select is on your PC")).toBeVisible();
  const calls = game.league.calls.map(({ call }) => call);
  expect(calls).toEqual([START, CANCEL, START, ACCEPT]);
});
