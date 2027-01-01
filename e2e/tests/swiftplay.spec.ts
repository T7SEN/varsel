import { knowChampions } from "../src/draft";
import { START, expect, test } from "../src/harness";
import { RunePages } from "../src/runes";
import { Swiftplay } from "../src/swiftplay";

test("two picks, then the queue", async ({ phone, game }) => {
  const { page } = phone;
  knowChampions(game.league);
  new RunePages(game.league);
  const lobby = new Swiftplay(game.league);
  await expect(phone.button("Add a second pick")).toBeDisabled();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /^Second pick/ }).click();
  await expect(phone.title("Second pick")).toBeVisible();
  await phone.tap("Mid");
  await phone.tap("Akali");
  // The player doesn't have this champion.
  await expect(phone.button("Irelia")).toHaveCount(0);
  await phone.tap("Use Akali");
  await expect.poll(() => lobby.slots[1]).toMatchObject({
    championId: 84,
    positionPreference: "MIDDLE",
    skinId: 84_000,
    spell1: 14,
    spell2: 4,
  });
  expect(lobby.slots[1]?.perks).toContain("8005");
  // The first pick is the way it was.
  expect(lobby.slots[0]).toMatchObject({ championId: 29, positionPreference: "BOTTOM" });

  await expect(phone.button("Find match")).toBeEnabled();
  await page.getByRole("button", { name: /^Second pick/ }).click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /^Skin/ }).click();
  await phone.tap("Stinger Akali");
  await expect.poll(() => lobby.slots[1]?.skinId).toBe(84_001);
  await phone.tap("Back");
  await phone.tap("Done");

  await phone.tap("Find match");
  await expect.poll(() => game.calls()).toContain(START);
  await expect(phone.button("Cancel queue")).toBeVisible();
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  game.champSelect();
  await expect(page.getByText("Your picks are set.")).toBeVisible();
});

test("an invite with a Riot ID", async ({ phone, game }) => {
  const { page } = phone;
  const lobby = new Swiftplay(game.league);
  lobby.knows("Thistle", "EUW", 9);
  await phone.tap("Invite friends");
  await page.waitForTimeout(600);
  const search = page.getByRole("searchbox");
  await search.fill("Birch#EUW");
  await phone.tap("Invite Birch#EUW");
  await expect(page.getByRole("alert")).toContainText("Nobody is called Birch#EUW");
  await search.fill("Thistle#EUW");
  await phone.tap("Invite Thistle#EUW");
  const thistle = page.getByRole("listitem").filter({ hasText: "Thistle" });
  await expect(thistle.getByRole("img", { name: "Waiting" })).toBeVisible();
  await expect(search).toHaveValue("");
  expect(game.calls()).toEqual(["POST /lol-lobby/v2/lobby/invitations"]);
});

test("someone kicked the player", async ({ phone, game }) => {
  const notices = "/lol-lobby/v2/notifications";
  game.league.push(notices, []);
  await expect(phone.button("Find match")).toBeEnabled();
  game.league.push(notices, [{ notificationId: "one", notificationReason: "KICKED" }]);
  game.noLobby();
  await expect(phone.page.getByRole("alert")).toContainText("You were removed from the lobby");
});
