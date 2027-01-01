import { Aram, CARD, TAKE, TRADE, openAram } from "../src/aram";
import { type Game, type Phone, expect, test, turnOn } from "../src/harness";
import { RunePages } from "../src/runes";

async function select(phone: Phone, game: Game) {
  openAram(game.league);
  await turnOn(phone);
  game.queue();
  game.matchFound();
  await phone.button("Accept").click();
  await expect(phone.accepted).toBeVisible();
  const aram = new Aram(game.league);
  new RunePages(game.league);
  game.champSelect();
  return aram;
}

const sent = (game: Game) =>
  game.league.calls
    .filter(({ call }) => call.includes("champ-select"))
    .map(({ call, body }) => (body ? [call, body] : call));

test("a card, a champion from the team and a trade", async ({ phone, game }) => {
  const { page } = phone;
  const aram = await select(phone, game);
  await expect(phone.title("Choose a card!")).toBeVisible();
  // Marking a card is only on the phone, because League has nothing like it.
  await phone.tap("Irelia");
  await phone.tap("Twitch");
  await phone.tap("Choose Twitch");
  await expect(phone.title("Waiting for your team")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Twitch" })).toBeVisible();

  aram.finish();
  await expect(phone.title("Prepare your loadout!")).toBeVisible();
  await phone.tap("Take Irelia");
  await expect(page.getByRole("heading", { name: "Irelia" })).toBeVisible();
  // The old one is there for everyone now.
  await expect(phone.button("Take Twitch")).toBeEnabled();

  await phone.tap("Trade with Sable, who has Jinx");
  await phone.tap("Ask for Jinx");
  await expect(page.getByText("You asked for Jinx")).toBeVisible();
  aram.answer(6, false);
  await expect(phone.button("Sable said no")).toBeDisabled();
  await expect(page.getByText("You asked for Jinx")).toBeHidden();

  aram.ask(7);
  await expect(page.getByText("Juniper gets your Irelia")).toBeVisible();
  await phone.tap("Accept");
  await expect(page.getByRole("heading", { name: "Akali" })).toBeVisible();
  expect(aram.champion).toBe(84);
  await expect(phone.unsure).toBeHidden();

  expect(sent(game)).toEqual([
    [CARD, { championId: 29, completed: true }],
    `${TAKE}/39`,
    `${TRADE}/20/request`,
    `${TRADE}/21/accept`,
  ]);
});

test("the spells of ARAM, and someone who was faster", async ({ phone, game }) => {
  const { page } = phone;
  const aram = await select(phone, game);
  await phone.tap("Twitch");
  await phone.tap("Choose Twitch");
  await expect(phone.title("Waiting for your team")).toBeVisible();
  aram.finish();

  await phone.tap("Spells: Flash and Mark");
  await expect(phone.sheet("Spells")).toBeVisible();
  await expect(phone.button("Ignite")).toBeVisible();
  await expect(page.getByText("Teleport")).toBeHidden();
  await phone.tap("Close");
  await expect(phone.button("Rune page: Fleet crit")).toBeVisible();

  // It's gone right when the player's tap gets to League.
  game.league.onCall = ({ call }) => {
    if (call === `${TAKE}/39`) aram.loseBench(39, 222);
  };
  await phone.tap("Take Irelia");
  await expect(page.getByText("Someone else took Irelia first.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Twitch" })).toBeVisible();
  await expect(phone.button("Take Jinx")).toBeEnabled();
});
