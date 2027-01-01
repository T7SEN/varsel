import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import type { ChampSelectView } from "../protocol/generated/ChampSelectView";
import type { RunesView } from "../protocol/generated/RunesView";
import { BURST, CRIT, POKE, page, withRunes } from "../testing/runes";
import { inSelect, seat } from "../testing/select";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

const TWITCH = 29;
const tap = (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`there's no "${name}" on: ${text()}`);
  act(() => void fireEvent.click(found, { detail: 0 }));
};
const asked = () =>
  said.flatMap((one) => (one.type === "command" && "value" in one ? [[one.action, one.value]] : []));
const answer = (type: "confirmed" | "notConfirmed") => {
  const last = said.at(-1);
  act(() => answered(last?.type === "command" ? last.id : "", { type }));
};
const pressed = (name: string) => button(name)?.getAttribute("aria-pressed");

const selecting = (more: Partial<RunesView> = {}, select: Partial<ChampSelectView> = {}) => {
  const mine = [seat({ isMe: true, champion: TWITCH, spells: { first: 4, second: 7 } })];
  return withRunes(inSelect({ turn: "wait", chosen: TWITCH, mine, ...select }), more);
};
const PAGES = [page(1, "Fleet crit", CRIT), page(2, "Poke", POKE)];

test("the rune page is next to the spells, and opens the pages", () => {
  show(selecting());
  expect(button("Spells: Flash and Heal")).not.toBeNull();
  tap("Rune page: Fleet crit");
  expect(titles()).toContain("Runes");
  expect(titles()).toContain("Recommended for Twitch, Bot");
  expect(pressed("Fleet crit")).toBe("true");
  expect(pressed("Poke")).toBe("false");
  // The clock stays in view behind it.
  expect(screen.getByRole("timer")).toBeTruthy();
  tap("Close");
  expect(sheet()).toBeUndefined();
  expect(button("Rune page: Fleet crit")).not.toBeNull();
});

test("a page is picked with one tap", () => {
  show(selecting());
  tap("Rune page: Fleet crit");
  tap("Fleet crit");
  expect(asked()).toEqual([]);
  tap("Poke");
  expect(asked()).toEqual([["runesPick", 2]]);
  // It shows at once.
  expect(pressed("Poke")).toBe("true");
  expect(pressed("Fleet crit")).toBe("false");
  answer("notConfirmed");
  expect(pressed("Poke")).toBe("false");
  expect(text()).toContain("League hasn't changed your rune page. Check your PC.");
  change({ state: selecting({ current: 2 }) });
  expect(text()).not.toContain("League hasn't");
  tap("Close");
  expect(button("Rune page: Poke")).not.toBeNull();
});

test("a recommended page is used", () => {
  show(selecting());
  tap("Rune page: Fleet crit");
  tap("Electrocute");
  expect(asked()).toEqual([["runesUse", BURST]]);
  expect(pressed("Electrocute")).toBe("true");
  // League made a page for it. It's the card, so it isn't in the list as well.
  const made = page(9, "Electrocute Twitch", BURST, { recommended: true });
  change({ state: selecting({ current: 9, pages: [...PAGES, made] }) });
  expect(pressed("Electrocute")).toBe("true");
  expect(button("Electrocute Twitch")).toBeNull();
  tap("Close");
  expect(button("Rune page: Electrocute Twitch")).not.toBeNull();
  // For another champion it isn't recommended anymore.
  tap("Rune page: Electrocute Twitch");
  change({ state: selecting({ current: 9, pages: [...PAGES, made], recommended: [] }) });
  expect(pressed("Electrocute Twitch")).toBe("true");
  expect(titles()).not.toContain("Recommended for Twitch, Bot");
});

test("a recommendation without a lane doesn't name one", () => {
  show(selecting({ recommendedLane: null }));
  tap("Rune page: Fleet crit");
  expect(titles()).toContain("Recommended for Twitch");
});

const edit = (name: string) => {
  tap("Rune page: Fleet crit");
  tap(`Edit ${name}`);
};

test("a page is changed and saved", () => {
  show(selecting());
  edit("Fleet crit");
  expect(titles()).toContain("Fleet crit");
  expect(pressed("Press the Attack")).toBe("true");
  expect(button("Save")?.disabled).toBe(true);
  tap("Lethal Tempo");
  expect(text()).toContain("About Lethal Tempo.");
  expect(pressed("Press the Attack")).toBe("false");
  tap("Save");
  const runes = { ...CRIT, picks: [8008, ...CRIT.picks.slice(1)] };
  expect(asked()).toEqual([["runesSave", { page: 1, name: null, runes }]]);
  expect(button("Saving")?.disabled).toBe(true);
  change({ state: selecting({ pages: [page(1, "Fleet crit", runes), PAGES[1]!] }) });
  answer("confirmed");
  expect(titles()).toContain("Your pages");
});

const field = () => screen.queryByRole<HTMLInputElement>("textbox", { name: "Page name" });
const type = (value: string) => {
  const found = field();
  if (!found) throw new Error(`there's no field for the name on: ${text()}`);
  fireEvent.change(found, { target: { value } });
};

test("a page gets another name", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Fleet crit");
  expect(field()?.value).toBe("Fleet crit");
  expect(field()?.maxLength).toBe(25);
  expect(button("Save")?.disabled).toBe(true);
  type("Late game ");
  expect(button("Save")?.disabled).toBe(false);
  act(() => field()?.blur());
  expect(field()).toBeNull();
  expect(titles()).toContain("Late game");
  tap("Save");
  expect(asked()).toEqual([["runesSave", { page: 1, name: "Late game", runes: CRIT }]]);
  expect(button("Late game")?.disabled).toBe(true);
  answer("notConfirmed");
  expect(text()).toContain("League hasn't saved this page. Check your PC.");
  // The runes were right all along, so only the name shows that League has it.
  change({ state: selecting({ hasRoom: false }) });
  expect(text()).toContain("League hasn't saved this page. Check your PC.");
  change({ state: selecting({ pages: [page(1, "Late game", CRIT), PAGES[1]!] }) });
  expect(text()).not.toContain("League hasn't saved this page.");
});

test("a page can't be left without a name", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Fleet crit");
  type("  ");
  act(() => field()?.blur());
  expect(titles()).toContain("Fleet crit");
  expect(button("Save")?.disabled).toBe(true);
});

test("a new page can have a name from the start", () => {
  show(selecting());
  tap("Rune page: Fleet crit");
  tap("New page");
  // The phone can't know the name it gets otherwise, so there's nothing to change yet.
  tap("New page");
  expect(field()?.value).toBe("");
  type("Lane bully");
  const enter = field();
  act(() => void fireEvent.keyDown(enter!, { key: "Enter" }));
  expect(titles()).toContain("Lane bully");
  tap("Save");
  expect(asked()).toEqual([["runesSave", { page: null, name: "Lane bully", runes: CRIT }]]);
});

test("a page League didn't save stays open", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Lethal Tempo");
  tap("Save");
  answer("notConfirmed");
  expect(text()).toContain("League hasn't saved this page. Check your PC.");
  expect(pressed("Lethal Tempo")).toBe("true");
  expect(button("Save")?.disabled).toBe(false);
});

test("the second tree shows two runes from different rows", () => {
  show(selecting());
  edit("Fleet crit");
  // 8233 and 8236 are on. A third one replaces the older one.
  tap("Rune 8224");
  expect(["Rune 8224", "Rune 8233", "Rune 8236"].map(pressed)).toEqual(["true", "false", "true"]);
});

test("another tree is picked from a list", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Sorcery, change tree");
  expect(titles()).toContain("Second tree");
  // The first tree can't be the second one too.
  expect(screen.queryByRole("button", { name: /^Precision/ })).toBeNull();
  tap("Domination What Domination is for");
  expect(titles()).toContain("Fleet crit");
  expect(button("Domination, change tree")).not.toBeNull();
  expect(button("Save")?.disabled).toBe(true);
  tap("Rune 8126");
  tap("Rune 8140");
  tap("Save");
  const picks = [...CRIT.picks.slice(0, 4), 8126, 8140, ...CRIT.picks.slice(6)];
  expect(asked()).toEqual([["runesSave", { page: 1, name: null, runes: { tree: 8000, second: 8100, picks } }]]);
});

test("picking the other tree trades the two", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Precision, change tree");
  expect(titles()).toContain("First tree");
  expect(pressed("Precision What Precision is for")).toBe("true");
  tap("Sorcery What Sorcery is for");
  // The keystone is missing now, and so is a rune in the first row.
  expect(button("Save")?.disabled).toBe(true);
  expect(pressed("Rune 8236")).toBe("true");
  tap("Summon Aery");
  expect(button("Save")?.disabled).toBe(true);
  tap("Rune 8224");
  expect(button("Save")?.disabled).toBe(false);
});

test("a new page starts from the current one", () => {
  show(selecting({ current: 2 }));
  tap("Rune page: Poke");
  tap("New page");
  expect(titles()).toContain("New page");
  expect(pressed("Summon Aery")).toBe("true");
  expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
  tap("Save");
  expect(asked()).toEqual([["runesSave", { page: null, name: null, runes: POKE }]]);
});

test("without room there's no new page, and it says why", () => {
  show(selecting({ hasRoom: false }));
  tap("Rune page: Fleet crit");
  expect(button("New page")?.disabled).toBe(true);
  expect(text()).toContain("All your page slots are taken.");
});

test("deleting asks first", () => {
  show(selecting());
  edit("Poke");
  tap("Delete Poke");
  expect(titles()).toContain("Delete Poke?");
  expect(asked()).toEqual([]);
  tap("Keep it");
  tap("Delete Poke");
  tap("Delete page");
  expect(asked()).toEqual([["runesDelete", 2]]);
  change({ state: selecting({ pages: PAGES.slice(0, 1) }) });
  answer("confirmed");
  expect(titles()).toContain("Your pages");
  expect(button("Poke")).toBeNull();
});

test("a page League can't use has to be fixed first", () => {
  const broken = page(3, "Old", { ...CRIT, picks: [1, ...CRIT.picks.slice(1)] }, { valid: false });
  const fixed = page(50, "Preset", POKE, { canEdit: false, canDelete: false });
  show(selecting({ pages: [...PAGES, broken, fixed] }));
  tap("Rune page: Fleet crit");
  expect(button("Old, needs fixing")?.disabled).toBe(true);
  expect(button("Edit Preset")).toBeNull();
  tap("Edit Old");
  expect(button("Save")?.disabled).toBe(true);
  tap("Lethal Tempo");
  tap("Save");
  const picks = [8008, ...CRIT.picks.slice(1)];
  expect(asked()).toEqual([["runesSave", { page: 3, name: null, runes: { ...CRIT, picks } }]]);
});

test("a turn closes the runes and keeps what was changed", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Lethal Tempo");
  change({ state: selecting({}, { turn: "pick" }) });
  expect(titles()).toContain("Pick your champion!");
  tap("Rune page: Fleet crit");
  expect(titles()).toContain("Fleet crit");
  expect(pressed("Lethal Tempo")).toBe("true");
  // Going back drops it.
  tap("Back");
  expect(titles()).toContain("Your pages");
  tap("Edit Fleet crit");
  expect(pressed("Lethal Tempo")).toBe("false");
});

test("the last phase doesn't close the runes", () => {
  show(selecting());
  edit("Fleet crit");
  const mine = [seat({ isMe: true, champion: TWITCH, locked: true })];
  change({ state: selecting({}, { turn: "finish", mine }) });
  expect(titles()).toContain("Fleet crit");
});

test("a page that was deleted on the PC closes", () => {
  show(selecting());
  edit("Poke");
  change({ state: selecting({ pages: PAGES.slice(0, 1) }) });
  expect(titles()).toContain("Your pages");
});

test("what is off on this patch isn't offered", () => {
  const state = selecting();
  const off = "offThisPatch" as const;
  show({ ...state, actions: { ...state.actions, runesPick: off } });
  expect(button("Rune page: Fleet crit")).toBeNull();
  const actions = { ...state.actions, runesUse: off, runesSave: off, runesDelete: off };
  change({ state: { ...state, actions } });
  tap("Rune page: Fleet crit");
  expect(titles()).not.toContain("Recommended for Twitch, Bot");
  expect(button("Edit Poke")).toBeNull();
  expect(button("New page")).toBeNull();
});

test("until League has sent the pages, the button waits", () => {
  show(selecting({ current: null, pages: [], recommended: [] }));
  expect(button("Rune page")?.disabled).toBe(false);
  const state = selecting({ current: null, pages: [], recommended: [] });
  change({ state: { ...state, runeBook: { runes: [], trees: [] } } });
  expect(button("Rune page")?.disabled).toBe(true);
});

test("a lost connection keeps the page that is open", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Lethal Tempo");
  for (const state of [null, selecting()]) {
    change({ status: "lost" });
    change({ status: state ? "lost" : "connecting", state });
    change({ status: "live", state: selecting() });
    expect(titles()).toContain("Fleet crit");
    expect(pressed("Lethal Tempo")).toBe("true");
  }
});

test("the next champion select starts without the last one's page", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Lethal Tempo");
  change({ status: "connecting", state: null });
  change({ status: "live", state: { ...selecting(), phase: "lobby", champSelect: null } });
  change({ state: selecting() });
  expect(button("Rune page: Fleet crit")).not.toBeNull();
});

test("a phone that slept through a whole game starts the next draft without the old page", () => {
  const team = (...names: string[]) => [
    seat({ name: "T7SEN", isMe: true, champion: TWITCH }),
    ...names.map((name) => seat({ name })),
  ];
  const first = selecting({}, { mine: team("Kestrel", "Old Moss") });
  show(first);
  edit("Fleet crit");
  tap("Lethal Tempo");
  change({ status: "connecting", state: null });
  change({ status: "live", state: selecting({}, { mine: team("Kestrel", "Sable") }) });
  expect(titles()).not.toContain("Fleet crit");
  // The same team in another order is still the same champion select.
  edit("Fleet crit");
  change({ status: "connecting", state: null });
  change({ status: "live", state: selecting({}, { mine: team("Sable", "Kestrel") }) });
  expect(titles()).toContain("Fleet crit");
});

test("a page can't change while it's being saved", () => {
  show(selecting());
  edit("Fleet crit");
  tap("Lethal Tempo");
  tap("Save");
  expect(button("Press the Attack")?.disabled).toBe(true);
  expect(button("Precision, change tree")?.disabled).toBe(true);
  answer("notConfirmed");
  expect(button("Press the Attack")?.disabled).toBe(false);
});
