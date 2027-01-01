import { type Page } from "@playwright/test";
import { ACCEPT, START, expect, test } from "../src/harness";

const copies = (page: Page) => page.evaluate(() => caches.keys());
/** What opening the app does too. It ends once the new version is downloaded. */
const lookForUpdate = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });

test("a new version waits for the end of the match, and then the app restarts by itself", async ({
  phone,
  phoneSide,
  game,
}) => {
  const { page } = phone;
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The first version only runs the page from the next start on.
  await page.reload();
  await phone.tap("Find match");
  await expect(phone.button("Cancel queue")).toBeVisible();
  let restarts = 0;
  page.on("domcontentloaded", () => (restarts += 1));

  phoneSide.version = "next";
  await lookForUpdate(page);
  await expect.poll(() => copies(page)).toHaveLength(2);
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  await page.waitForTimeout(1000);
  expect(restarts).toBe(0);
  expect(await copies(page)).toHaveLength(2);

  game.lobby();
  await expect.poll(() => restarts).toBe(1);
  await expect(phone.button("Find match")).toBeEnabled({ timeout: 15_000 });
  expect(await copies(page)).toEqual(["varsel-next"]);
  // Once is enough.
  await page.waitForTimeout(1000);
  expect(restarts).toBe(1);
  expect(game.calls()).toEqual([START, ACCEPT]);
});
