import { ACCEPT, type Answer, DECLINE, type Game, type Phone, expect, test } from "../src/harness";
import type { Door } from "../src/faults";

/** Each browser plays half of them. */
const MATCHES = 200;
const PARTS = 10;
/** Set this to play others. A failure names the one it had. */
const SEED = Number(process.env.VARSEL_SEED ?? 0);
/**
 * Varsel can send a tap this long after its match is over, because it hasn't heard about the end
 * yet. League refuses it then.
 */
const CROSSED = 250;

/** The same numbers in every run, so a failure can be repeated. */
function numbers(seed: number) {
  let last = seed;
  return () => {
    last = (Math.imul(last, 1_103_515_245) + 12_345) & 0x7fffffff;
    return last / 0x7fffffff;
  };
}

/** Everything about one match is picked at random before it starts, so no delay can change it. */
function draw(next: () => number) {
  const wants = next() < 0.85 ? (next() < 0.8 ? "Accept" : "Decline") : null;
  const slow = next();
  return {
    side: next() < 0.5 ? "phone" : "pc",
    fault: (["cut", "drop", "hangUp", "delay", "none"] as const)[Math.floor(next() * 5)] ?? "none",
    size: next(),
    wants,
    before: Math.round(next() * 400),
    /** Whether the fault comes before the tap or after it. */
    early: next() < 0.5,
    /** How long League takes. Null if it never answers. */
    reaction: slow < 0.7 ? 120 : slow < 0.9 ? 1000 : null,
    /** The match ends this soon after the tap. Null if the phone gets the time to settle. */
    ends: next() < 0.3 ? Math.round(next() * 700) : null,
  };
}
type Plan = ReturnType<typeof draw>;

function cause({ fault, size }: Plan, { faults }: Door) {
  if (fault === "cut") void faults.cut(100 + size * 900);
  if (fault === "drop") {
    // A real connection doesn't go on after it lost something.
    faults.dropNext(1 + Math.floor(size * 3));
    setTimeout(() => {
      faults.dropNext(0);
      faults.hangUp();
    }, 400);
  }
  if (fault === "hangUp") faults.hangUp();
  if (fault === "delay") {
    faults.delay(size * 300);
    setTimeout(() => faults.delay(0), 600);
  }
}

/** Writes down every tap on an answer, and every answer the screen shows and when, however short. */
async function watch(phone: Phone) {
  await phone.page.evaluate(() => {
    const seen: { answer: string; at: number }[] = [];
    const taps: string[] = [];
    Object.assign(window, { seen, taps });
    const tap = ({ target }: Event) => {
      const name = (target as Element).closest("button")?.textContent?.trim();
      if (name === "Accept" || name === "Decline") taps.push(name);
    };
    document.addEventListener("click", tap, true);
    let last: string | undefined;
    new MutationObserver(() => {
      const texts = [...document.querySelectorAll('main [role="status"]')];
      const found = texts.map(({ textContent }) => /Accepted|Declined/.exec(textContent)?.[0]);
      const answer = found.find(Boolean);
      if (answer && answer !== last) seen.push({ answer, at: Date.now() });
      last = answer;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}
const takeAnswers = (phone: Phone) =>
  phone.page.evaluate(() =>
    (window as unknown as { seen: { answer: string; at: number }[] }).seen.splice(0),
  );

/**
 * The taps that landed, and not what became of `click()`: on a slow PC it can give up on a tap that
 * lands a moment later.
 */
const readTaps = (phone: Phone) =>
  phone.page.evaluate(() => (window as unknown as { taps: ("Accept" | "Decline")[] }).taps);

/**
 * When Varsel sent its answer number `index`. On a slow PC, League can get it a good while later.
 * Varsel writes it down once League replies, and it waits 3 seconds for that.
 */
async function sentAt(phone: Phone, index: number): Promise<number> {
  const find = () => {
    const lines = phone.pcLog().split("\n").slice(0, -1);
    return lines.filter((line) => /"POST".*\/ready-check\//.test(line))[index];
  };
  await expect.poll(find, { timeout: 4000 }).toBeDefined();
  const { at, data } = JSON.parse(find()!) as { at: number; data: { ms: number } };
  return at - data.ms;
}

/** What the screen says about the tap. */
async function verdict(phone: Phone): Promise<Answer | "unsure" | null> {
  const shows = (text: string) =>
    phone.page.getByRole("status").filter({ hasText: text }).isVisible();
  if (await shows("Accepted")) return "Accepted";
  if (await shows("Declined")) return "Declined";
  return (await phone.unsure.isVisible()) ? "unsure" : null;
}

/** Right now, without waiting for the button. */
const canAccept = (phone: Phone) =>
  phone.page.locator("button:enabled", { hasText: /^Accept$/ }).isVisible();

/**
 * Plays one match, up to its end. Returns what was wrong, and whether League got the tap. With
 * `rushed`, the phone may still have shown the match before when this one was found.
 */
async function play(
  phone: Phone,
  game: Game,
  doors: Record<string, Door>,
  plan: Plan,
  rushed: boolean,
) {
  const wrong: string[] = [];
  const door = doors[plan.side];
  if (!door) throw new Error(`no ${plan.side}`);
  const before = game.calls().length;
  const earlier = (await readTaps(phone)).length;
  game.reaction = plan.reaction;
  game.matchFound();
  const { page } = phone;
  await page.waitForTimeout(plan.before);
  if (plan.early) cause(plan, door);
  let tapped = false;
  if (plan.wants) {
    const button = phone.button(plan.wants);
    // Decline ignores a touch this soon, but not a keyboard, and that's what this click looks like.
    // Without a fault the button always comes, but a slow PC may need longer to draw it.
    const timeout = plan.fault === "none" ? 5000 : 1500;
    const click =
      plan.wants === "Accept"
        ? button.click({ timeout })
        : button
            .click({ timeout, trial: true })
            .then(() => button.evaluate((it: HTMLElement) => it.click(), null, { timeout: 500 }));
    await click.catch(() => {});
    tapped = (await readTaps(phone)).length > earlier;
  }
  if (!plan.early) cause(plan, door);

  if (plan.ends !== null) {
    await page.waitForTimeout(plan.ends);
  } else if (tapped) {
    // The phone never keeps quiet about a tap: it's League's answer, or nobody knows. Only a tap
    // that was for the match before is forgotten, and then the button is back for this one.
    const settled = expect.poll(
      async () => {
        const shown = await verdict(phone);
        if (game.answer !== "None") return shown === game.answer;
        return shown === "unsure" || (rushed && !shown && (await canAccept(phone)));
      },
      { timeout: 9000 },
    );
    await settled.toBe(true).catch(async () => {
      wrong.push(`after the tap, the phone shows ${await verdict(phone)}, League ${game.answer}`);
    });
  } else {
    await page.waitForTimeout(500);
  }
  const { answer } = game;
  const ended = Date.now();
  game.queue();
  // The next match can't come sooner than this.
  await page.waitForTimeout(CROSSED + 50);

  const calls = game.league.calls.slice(before);
  // Read after the calls, so every call already has its tap here.
  const taps = (await readTaps(phone)).slice(earlier);
  const allowed: string[] = taps.map((name) => (name === "Accept" ? ACCEPT : DECLINE));
  if (!rushed && plan.fault === "none" && plan.wants && taps.length === 0) {
    wrong.push("there was nothing to tap");
  }
  if (calls.length > 1 || calls.some(({ call }) => !allowed.includes(call))) {
    wrong.push(`League got ${calls.map(({ call }) => call)}, tapped: ${taps}`);
  }
  for (const [index, { at }] of calls.entries()) {
    if (at <= ended + CROSSED) continue;
    const late = (await sentAt(phone, before + index)) - ended;
    if (late > CROSSED) wrong.push(`a call ${late} ms after the match was over`);
  }
  const settledWell = !rushed && plan.fault === "none" && tapped && plan.ends === null;
  if (settledWell && calls.length !== 1) wrong.push("the tap never reached League");
  for (const shown of await takeAnswers(phone)) {
    const real = game.answers.filter(({ match, at }) => match >= game.match - 1 && at <= shown.at);
    if (real.at(-1)?.answer !== shown.answer) wrong.push(`${shown.answer} before League said it`);
  }
  return { wrong, tapped: taps.length > 0, reached: calls.length > 0, answer };
}

for (let part = 1; part <= PARTS; part += 1) {
  test(`${MATCHES} matches with random faults, part ${part}`, async ({
    phone,
    phoneSide,
    pcSide,
    game,
    browserName,
  }) => {
    const mine = (browserName === "webkit") === (part % 2 === 0);
    test.skip(!mine, "The other browser plays this part.");
    test.setTimeout(240_000);
    const seed = SEED * PARTS + part;
    const next = numbers(seed);
    const doors = { phone: phoneSide, pc: pcSide };
    await watch(phone);
    game.queue();
    const wrong: string[] = [];
    const sum = { tapped: 0, reached: 0, answered: 0 };
    let rushed = false;
    for (let match = 1; match <= MATCHES / PARTS; match += 1) {
      const plan = draw(next);
      const result = await play(phone, game, doors, plan, rushed);
      wrong.push(...result.wrong.map((it) => `match ${match}: ${it}, ${JSON.stringify(plan)}`));
      sum.tapped += Number(result.tapped);
      sum.reached += Number(result.reached);
      sum.answered += Number(result.answer !== "None");
      // After a match that ended early, the next one is found while the phone may still be away.
      rushed = plan.ends !== null && match < MATCHES / PARTS;
      if (rushed) continue;
      await expect(phone.button("Cancel queue"), `after match ${match}`).toBeVisible({
        timeout: 20_000,
      });
    }
    console.log(`seed ${seed}: ${JSON.stringify(sum)}`);
    expect(wrong, `seed ${seed}`).toEqual([]);
    // With fewer, the test wouldn't say much. How many reach League depends on how soon the
    // matches end.
    expect(sum.tapped).toBeGreaterThanOrEqual(10);
    expect(sum.reached).toBeGreaterThanOrEqual(5);
  });
}
