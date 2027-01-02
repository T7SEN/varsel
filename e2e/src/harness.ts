// Everything between a tap on the phone and League, all of it real except League itself.

import { type Page, type TestInfo, test as base, expect } from "@playwright/test";
import { Door } from "./faults";
import { APP, League, Pc, Relay } from "./programs";

export { expect };

const PHASE = "/lol-gameflow/v1/gameflow-phase";
const LOBBY = "/lol-lobby/v2/lobby";
const SEARCH = "/lol-matchmaking/v1/search";
const CHECK = "/lol-matchmaking/v1/ready-check";

export const START = "POST /lol-lobby/v2/lobby/matchmaking/search";
export const CANCEL = "DELETE /lol-lobby/v2/lobby/matchmaking/search";
export const ACCEPT = "POST /lol-matchmaking/v1/ready-check/accept";
export const DECLINE = "POST /lol-matchmaking/v1/ready-check/decline";

/** League counts up to this second, and the match is over with the next one. */
const LAST_SECOND = 12;

const LANES = { firstPositionPreference: "MIDDLE", secondPositionPreference: "TOP" };
const LOBBY_BODY = {
  canStartActivity: true,
  gameConfig: { isCustom: false, queueId: 420, showPositionSelector: true },
  localMember: { ...LANES, allowedStartActivity: true, isLeader: true, puuid: "me" },
  members: [{ ...LANES, isLeader: true, puuid: "me", summonerId: 1, summonerName: "" }],
  partyType: "closed",
  restrictions: [],
};

/** One dark pixel. */
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgklIAAAB2AEU0NKbhAAAAAElFTkSuQmCC",
  "base64",
);

export type Answer = "None" | "Accepted" | "Declined";

/**
 * League as a player sees it. It moves the way the recordings of the real client show, except
 * that a test can end a match early.
 */
export class Game {
  /** What League knows about the match that was found last. */
  answer: Answer = "None";
  /** Every answer that League took. */
  readonly answers: { match: number; answer: Answer; at: number }[] = [];
  /** How many matches were found. */
  match = 0;
  /** How long League takes to do what it's told. Null if it never does. */
  reaction: number | null = 120;
  private phase = "";
  private second = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly league: League) {
    league.onCall = ({ call }) => {
      if (this.reaction === null) return;
      const { phase, match } = this;
      setTimeout(() => {
        // Whatever this was for is over.
        if (phase !== this.phase || match !== this.match) return;
        if (call === START && phase === "Lobby") this.queue();
        // With a match found, League refuses to cancel.
        if (call === CANCEL && phase === "Matchmaking") this.lobby();
        if (phase !== "ReadyCheck" || this.answer !== "None") return;
        if (call === ACCEPT) this.answered("Accepted");
        if (call === DECLINE) this.answered("Declined");
      }, this.reaction);
    };
    league.push(LOBBY, LOBBY_BODY);
    this.lobby();
  }

  lobby() {
    this.enter("Lobby");
    this.stopCheck();
    this.league.push(SEARCH, null);
  }

  /** The player left it, or someone kicked them. */
  noLobby() {
    this.enter("None");
    this.league.push(LOBBY, null);
  }

  /** Even when a match falls through because someone else didn't accept. */
  queue() {
    this.stopCheck();
    this.league.push(SEARCH, { errors: [], estimatedQueueTime: 88, timeInQueue: 0 });
    this.enter("Matchmaking");
  }

  /** `passed` is how many seconds of the time to answer are gone already. */
  matchFound(passed = 0) {
    this.stopCheck();
    this.match += 1;
    this.answer = "None";
    this.second = passed;
    this.enter("ReadyCheck");
    this.tell();
    this.timer = setInterval(() => {
      this.second += 1;
      if (this.second <= LAST_SECOND) this.tell();
      else if (this.answer === "Accepted") this.queue();
      else this.lobby();
    }, 1000);
  }

  /** On the PC, or because the phone asked for it. */
  answered(answer: Answer) {
    this.answer = answer;
    this.answers.push({ match: this.match, answer, at: Date.now() });
    this.tell();
  }

  /** Everyone accepted. */
  champSelect() {
    this.tell("EveryoneReady");
    this.stopCheck();
    this.enter("ChampSelect");
  }

  private enter(phase: string) {
    this.phase = phase;
    this.league.push(PHASE, phase);
  }

  private tell(state = "InProgress") {
    const { answer, second } = this;
    this.league.push(CHECK, { playerResponse: answer, state, timer: second });
  }

  stopCheck() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.league.push(CHECK, null);
  }

  /** Everything that League was asked to do. */
  calls(): string[] {
    return this.league.calls.map(({ call }) => call);
  }
}

/** The phone's screen. */
export class Phone {
  constructor(
    readonly page: Page,
    /** What its PC wrote down. */
    readonly pcLog: () => string,
  ) {}

  button(name: string) {
    return this.page.getByRole("button", { name, exact: true });
  }

  /**
   * As a person would. For half a second, a button that just came up ignores touches, because they
   * may be for what was there before. Only Accept works right away.
   */
  async tap(name: string) {
    await expect(this.button(name)).toBeEnabled();
    await this.page.waitForTimeout(600);
    await this.button(name).click();
  }

  /** What the screen says. For a moment, a copy of the old one can still be on its way out. */
  text(text: string) {
    return this.page.getByText(text).and(this.page.locator(":not([data-ghost] *)"));
  }

  title(name: string) {
    return this.page.getByRole("heading", { level: 1, name });
  }

  /** A sheet that came up over the screen. */
  sheet(name: string) {
    return this.page.getByRole("dialog", { name, exact: true });
  }

  get accepted() {
    return this.page.getByRole("status").filter({ hasText: "Accepted" });
  }

  /** Next to the buttons, when a tap didn't work or nobody knows whether it did. */
  get unsure() {
    return this.page.getByRole("alert").filter({ hasText: "League hasn't confirmed" });
  }

  get lostBar() {
    return this.page.getByRole("alert").filter({ hasText: "Lost connection" });
  }

  /** As if the player locked the phone, or picked it up again. */
  async look(at: "visible" | "hidden") {
    await this.page.evaluate((at) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: at });
      document.dispatchEvent(new Event("visibilitychange"));
    }, at);
  }
}

interface Desk {
  /** League's version, if it matters for the test. */
  version: string | null;
  /** Where the relay is. Most tests share one. */
  relay: () => string;
  game: Game;
  /** The PC's side of the relay. */
  pcSide: Door;
  /** The phone's side of the relay. */
  phoneSide: Door;
  phone: Phone;
}

interface Everyone {
  page: Page;
  pc: Pc;
  game: Game;
  said: string[];
}

/** Keeps what every side knows about a test that failed. The times can be compared. */
async function keep(info: TestInfo, { page, pc, game, said }: Everyone) {
  const calls = game.league.calls.map((call) =>
    JSON.stringify({ ...call, at: new Date(call.at).toISOString() }),
  );
  const notes = {
    "varsel on the pc": () => pc.log(),
    "varsel on the phone": () => page.evaluate(() => localStorage.getItem("log") ?? ""),
    "the phone's console": () => said.join("\n"),
    "what league was told": () => calls.join("\n"),
  };
  for (const [name, read] of Object.entries(notes)) {
    // Whatever broke the test can also keep one of them from being read.
    const late = new Promise<string>((done) => setTimeout(done, 3000, "It didn't answer."));
    const text = Promise.resolve().then(read);
    const body = await Promise.race([text, late]).catch((error) => `It can't be read: ${error}`);
    await info.attach(name, { body: body || "nothing", contentType: "text/plain" });
  }
}

export const test = base.extend<Desk>({
  relay: async ({}, use) => {
    const { VARSEL_RELAY = "" } = process.env;
    await use(() => VARSEL_RELAY);
  },
  version: [null, { option: true }],
  game: async ({ version }, use) => {
    const league = await League.start();
    if (version) league.push("/system/v1/builds", { version });
    const game = new Game(league);
    await use(game);
    game.stopCheck();
    await league.stop();
  },
  pcSide: async ({ relay }, use) => {
    const door = await Door.open({ relay });
    await use(door);
    door.close();
  },
  phoneSide: async ({ relay }, use) => {
    const door = await Door.open({ relay, app: APP });
    await use(door);
    door.close();
  },
  phone: async ({ page, game, pcSide, phoneSide }, use, info) => {
    const pc = await Pc.start(pcSide.url, game.league);
    const blocked: string[] = [];
    const said: string[] = [];
    const now = () => new Date().toISOString();
    page.on("console", (message) => {
      said.push(`${now()} ${message.type()}: ${message.text()}`);
      if (/content.security.policy/i.test(message.text())) blocked.push(message.text());
    });
    page.on("pageerror", (error) => said.push(`${now()} ${error.stack ?? error}`));
    let works = false;
    try {
      await page.addInitScript(() => localStorage.setItem("asked", "yes"));
      // The real pictures depend on the internet, and there are none for the stand-in's version.
      const browser = page.context();
      await browser.route("https://ddragon.leagueoflegends.com/**", (route) =>
        route.fulfill({ contentType: "image/png", body: PICTURE }),
      );
      const link = pc.invites.at(-1) ?? "";
      await page.goto(`${phoneSide.url}/app${link.slice(link.indexOf("#"))}`);
      const phone = new Phone(page, () => pc.log());
      await expect(phone.button("Find match")).toBeEnabled({ timeout: 15_000 });
      await use(phone);
      works = info.status === info.expectedStatus;
      // After a failure, the picture of the screen would count as well, and hide what went wrong.
      if (works) works = blocked.length === 0;
      else blocked.length = 0;
      expect(blocked, "the page needs something its rules don't allow").toEqual([]);
    } finally {
      if (!works) await keep(info, { page, pc, game, said });
      pc.stop();
    }
  },
});

/** For a test that restarts its relay. The others share theirs, and wouldn't like that. */
export const testWithOwnRelay = test.extend<{ own: Relay }>({
  own: async ({}, use) => {
    const relay = await Relay.start();
    await use(relay);
    relay.stop();
  },
  relay: async ({ own }, use) => use(() => own.url),
});

/** Nobody ever checks the stand-in's League version, so the player has to turn picking on. */
export async function turnOn(phone: Phone) {
  const { page } = phone;
  await expect(phone.text("You'll need your PC for champion select.")).toBeVisible();
  await phone.tap("Settings");
  // Settings ignores touches for its first half second, like every screen that a tap opens.
  await page.waitForTimeout(600);
  await page.getByRole("switch", { name: "Use it on this patch" }).click();
  await expect(phone.text("you could get a dodge penalty")).toBeVisible();
  await phone.tap("Turn on");
  await expect(page.getByRole("switch", { name: "Use it on this patch" })).toBeChecked();
  await expect(phone.sheet("Use it on this patch?")).toBeHidden();
  await phone.button("Back").click();
  await expect(phone.text("You'll need your PC for champion select.")).toBeHidden();
}
