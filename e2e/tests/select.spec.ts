import { readFileSync } from "node:fs";
import { BAN, Draft, LANE_SWAP, PICK, WEAR, knowChampions } from "../src/draft";
import { type Game, type Phone, expect, test, turnOn } from "../src/harness";
import { CRIT, POKE, RunePages } from "../src/runes";

async function select(phone: Phone, game: Game) {
  knowChampions(game.league);
  await turnOn(phone);
  game.queue();
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  const draft = new Draft(game.league);
  game.champSelect();
  return draft;
}

/** A version that the published patch file calls checked. */
function checkedVersion() {
  const file = new URL("../../relay/public/patch.json", import.meta.url);
  const { versions } = JSON.parse(readFileSync(file, "utf8")) as {
    versions: Record<string, { champSelectChecked: boolean }>;
  };
  const patch = Object.keys(versions).find((patch) => versions[patch]?.champSelectChecked);
  return patch ? `${patch}.1.1` : null;
}

const choices = (game: Game) =>
  game.league.calls
    .filter(({ call }) => call.startsWith("PATCH"))
    .map(({ call, body }) => [call, body]);

test("ban, pick, lock in", async ({ phone, game }) => {
  const draft = await select(phone, game);
  await expect(phone.title("Pick your champion!")).toBeVisible();
  await expect(phone.page.getByRole("banner").getByText("Unchecked patch")).toBeVisible();
  await phone.tap("Twitch");
  await expect(phone.text("Your team sees Twitch")).toBeVisible();

  draft.bans();
  await expect(phone.title("Ban a champion!")).toBeVisible();
  await phone.tap("Akali");
  await phone.tap("Ban Akali");
  await expect(phone.title("Waiting for others")).toBeVisible();

  draft.othersPick();
  await expect(phone.title("Sable is picking")).toBeVisible();
  draft.myPick();
  await expect(phone.title("Pick your champion!")).toBeVisible();
  // What the player wanted from the start is still selected.
  await expect(phone.button("Lock in Twitch")).toBeEnabled();
  await expect(phone.button("Akali, Banned")).toBeDisabled();
  await expect(phone.button("Irelia, Selected")).toBeDisabled();
  await phone.tap("Jinx");
  await phone.tap("Lock in Jinx");
  await expect(phone.button("Choose another champion")).toBeHidden();
  await expect(phone.button("Crime City Jinx")).toBeEnabled();

  expect(choices(game)).toEqual([
    [PICK, { championId: 29 }],
    [BAN, { championId: 84 }],
    [BAN, { championId: 84, completed: true }],
    [PICK, { championId: 222 }],
    [PICK, { championId: 222, completed: true }],
  ]);
});

test("spells, a skin and a swap", async ({ phone, game }) => {
  const { page } = phone;
  const draft = await select(phone, game);
  await phone.tap("Spells: Flash and Heal");
  await expect(phone.sheet("Spells")).toBeVisible();
  await phone.tap("F key, Heal");
  await phone.tap("Ignite");
  await phone.tap("Close");
  await expect(phone.button("Spells: Flash and Ignite")).toBeEnabled();

  draft.bans();
  draft.othersPick();
  await expect(phone.title("Sable is picking")).toBeVisible();
  await phone.tap("Swap with Sable");
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /You would play Jungle/ }).click();
  await expect(phone.text("You asked for a lane swap")).toBeVisible();
  await phone.tap("Take it back");
  await expect(phone.text("You asked for a lane swap")).toBeHidden();

  draft.offerLane();
  await expect(phone.text("You would play Jungle")).toBeVisible();
  await phone.tap("Accept");
  await expect(phone.button("Accept")).toBeHidden();
  await expect(page.getByRole("listitem").nth(1)).toContainText("Jungle");

  draft.myPick();
  await expect(phone.title("Pick your champion!")).toBeVisible();
  await phone.tap("Jinx");
  await phone.tap("Lock in Jinx");
  await phone.tap("Crime City Jinx");
  await phone.tap("Crime City Jinx (Ruby)");
  await expect(phone.button("Crime City Jinx (Ruby)")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => draft.skin).toBe(222_002);
  await expect(phone.unsure).toBeHidden();

  const sent = game.league.calls.filter(({ call }) => !/ready-check|actions/.test(call));
  expect(sent.map(({ call, body }) => (call === WEAR ? body : call))).toEqual([
    { spell1Id: 4, spell2Id: 14 },
    `${LANE_SWAP}/request`,
    `${LANE_SWAP}/cancel`,
    `${LANE_SWAP}/accept`,
    { selectedSkinId: 222_001 },
    { selectedSkinId: 222_002 },
  ]);
});

test("rune pages", async ({ phone, game }) => {
  const { page } = phone;
  await select(phone, game);
  const pages = new RunePages(game.league);
  pages.recommend(29, POKE);
  await phone.tap("Twitch");
  await expect(phone.text("Your team sees Twitch")).toBeVisible();

  await phone.tap("Rune page: Fleet crit");
  await expect(phone.sheet("Runes")).toBeVisible();
  await expect(phone.text("Recommended for Twitch, Bot")).toBeVisible();
  await phone.tap("Summon Aery");
  await expect(phone.button("Summon Aery")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pages.runes).toEqual(POKE);
  await phone.tap("Fleet crit");
  await expect.poll(() => pages.runes).toEqual(CRIT);

  await phone.tap("Edit Fleet crit");
  await expect(phone.sheet("Fleet crit")).toBeVisible();
  await phone.tap("Lethal Tempo");
  await phone.tap("Save");
  await expect(phone.sheet("Runes")).toBeVisible();
  const tempo = [8008, ...CRIT.slice(1)];
  expect(pages.runes).toEqual(tempo);

  await phone.tap("New page");
  await expect(phone.sheet("New page")).toBeVisible();
  await phone.tap("Press the Attack");
  await phone.tap("Save");
  await expect(phone.sheet("Runes")).toBeVisible();
  // The list of champions behind the sheet has a button with this name too.
  const made = phone.sheet("Runes").getByRole("button", { name: "Twitch", exact: true });
  await expect(made).toHaveAttribute("aria-pressed", "true");
  await expect(phone.text("All your page slots are taken.")).toBeVisible();

  await phone.tap("Edit Old page");
  await phone.tap("Delete Old page");
  await phone.tap("Delete page");
  await expect(phone.sheet("Runes")).toBeVisible();
  await expect(phone.button("New page")).toBeEnabled();
  // League picks another page after that, and Varsel puts the right one back.
  await expect.poll(() => pages.runes).toEqual(CRIT);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(pages.names).toEqual(["Fleet crit", "Summon Aery Twitch", "Twitch"]);
});

test("a lock-in that League ignores says so, and a cut keeps the clock", async ({
  phone,
  phoneSide,
  game,
}) => {
  const draft = await select(phone, game);
  await expect(phone.title("Pick your champion!")).toBeVisible();
  draft.bans();
  draft.othersPick();
  // The title for the player's turn is the same as before the bans.
  await expect(phone.title("Sable is picking")).toBeVisible();
  draft.myPick();
  await expect(phone.title("Pick your champion!")).toBeVisible();
  await phone.tap("Jinx");
  draft.ignores = true;
  await phone.tap("Lock in Jinx");
  await expect(phone.unsure).toBeVisible({ timeout: 4000 });
  await expect(phone.button("Lock in Jinx")).toBeEnabled();

  const cut = phoneSide.faults.cut(9000);
  await expect(phone.lostBar).toBeVisible({ timeout: 7000 });
  await expect(phone.text("Pick there if you can.")).toBeVisible();
  const clock = phone.page.getByRole("timer");
  const before = await clock.textContent();
  await expect(clock).toHaveText(/^0:\d\d$/);
  await expect(clock).not.toHaveText(before ?? "");
  await expect(phone.text("Jinx was selected")).toBeVisible();
  await cut;
  await expect(phone.lostBar).toBeHidden({ timeout: 5000 });
  await expect(phone.button("Lock in Jinx")).toBeEnabled();
});

test.describe("on a patch that was checked", () => {
  const version = checkedVersion();
  test.use({ version });

  test("picking works without turning anything on", async ({ phone, game }) => {
    test.skip(!version, "no patch is checked right now");
    knowChampions(game.league);
    await expect(phone.text("You'll need your PC for champion select.")).toBeHidden();
    game.queue();
    game.matchFound();
    await phone.button("Accept").click();
    await expect(phone.accepted).toBeVisible();
    const draft = new Draft(game.league);
    game.champSelect();
    await expect(phone.title("Pick your champion!")).toBeVisible();
    await expect(phone.page.getByRole("banner").getByText("Unchecked patch")).toBeHidden();
    draft.bans();
    await expect(phone.title("Ban a champion!")).toBeVisible();
    await phone.tap("Akali");
    await phone.tap("Ban Akali");
    await expect(phone.title("Waiting for others")).toBeVisible();
    expect(choices(game)).toEqual([
      [BAN, { championId: 84 }],
      [BAN, { championId: 84, completed: true }],
    ]);
  });
});
