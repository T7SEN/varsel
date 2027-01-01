import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import { getVarsel } from "../connection/store";
import type { LobbyPick } from "../protocol/generated/LobbyPick";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { Outcome } from "../protocol/generated/Outcome";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { lobby } from "../testing/desk";
import { BURST, CRIT, POKE, withRunes } from "../testing/runes";
import { CHAMPIONS, SKINS, SPELLS } from "../testing/select";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

const twitch: LobbyPick = {
  champion: 29,
  lane: "BOTTOM",
  spells: { first: 7, second: 4 },
  runes: CRIT,
  skin: 29_055,
};
const ahri: LobbyPick = {
  champion: 103,
  lane: "MIDDLE",
  spells: { first: 14, second: 4 },
  runes: POKE,
  skin: 103_000,
};
const empty: LobbyPick = { champion: null, lane: null, spells: null, runes: null, skin: null };

/** A Swiftplay lobby. What the player looks at is on the PC as well. */
function swiftplay(picks = [twitch, ahri], more: Partial<RemoteState> = {}): RemoteState {
  const whole = picks.every(({ champion, lane }) => champion !== null && lane !== null);
  const state = withRunes(
    {
      ...lobby,
      lobby: { ...(lobby.lobby as LobbyView), queue: 480, mode: "Swiftplay", picks },
      champions: CHAMPIONS,
      spells: SPELLS,
      skins: SKINS,
      ...more,
    },
    { current: null, usual: BURST },
  );
  const start = whole ? "ready" : "notNow";
  return {
    ...state,
    actions: { queueStart: start, lobbyPicks: "ready", ...more.actions },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

const FIRST = "First pick: Twitch, Bot. Change";
const SECOND = "Second pick: Ahri, Mid. Change";
const tap = (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`there's no "${name}" button on: ${text()}`);
  fireEvent.click(found);
};
const open = (name = FIRST, state = swiftplay()) => {
  show(state);
  tap(name);
};
const sent = () => said.filter(({ type }) => type === "command");
const looks = () => said.filter(({ type }) => type === "lookAt");
const answer = (outcome: Outcome) =>
  act(() => answered(getVarsel().pending?.id ?? "", outcome));
const CONFIRMED: Outcome = { type: "confirmed" };
const pressed = (name: string) => button(name)?.getAttribute("aria-pressed");

test("a Swiftplay lobby shows both picks", () => {
  show(swiftplay());
  expect(button(FIRST)?.textContent).toContain("Twitch");
  expect(button(SECOND)?.textContent).toContain("Mid");
  expect(button("Find match")?.disabled).toBe(false);
});

test("the picks are made here, so the player doesn't need the PC for them", () => {
  show(swiftplay());
  expect(text()).not.toContain("You'll need your PC");
});

test("other lobbies have no picks", () => {
  show(lobby);
  expect(text()).not.toContain("pick");
});

test("the button says which pick is missing", () => {
  show(swiftplay([twitch, empty]));
  expect(button("Add a second pick")?.disabled).toBe(true);
  expect(button("Second pick: not chosen. Change")?.textContent).toContain("Champion and lane");
  close();
  show(swiftplay([{ ...twitch, lane: null }, ahri]));
  expect(button("Add a first pick")?.disabled).toBe(true);
  close();
  show(swiftplay([empty, empty]));
  expect(button("Add your picks")?.disabled).toBe(true);
});

test("a pick without runes says so", () => {
  show(swiftplay([{ ...twitch, runes: null }, ahri]));
  expect(button(FIRST)?.textContent).toContain("Bot,no runes");
});

test("another champion is sent with the button that names it", () => {
  open();
  expect(titles()).toContain("First pick");
  expect(looks()).toEqual([{ type: "lookAt", champion: 29, lane: "BOTTOM" }]);
  tap("Jinx");
  expect(looks().at(-1)).toEqual({ type: "lookAt", champion: 222, lane: "BOTTOM" });
  expect(sent()).toEqual([]);
  tap("Use Jinx");
  const jinx = { ...twitch, champion: 222, runes: null, skin: null };
  expect(sent()).toMatchObject([{ action: "lobbyPicks", value: [jinx, null] }]);
  expect(titles()).toContain("First pick");
  answer(CONFIRMED);
  expect(titles()).toEqual(["Swiftplay", "Your group"]);
  expect(looks().at(-1)).toEqual({ type: "lookAt", champion: null, lane: null });
  // The focus goes back to where it was.
  expect(document.activeElement).toBe(button(FIRST));
});

test("without a change, the button only closes the pick", () => {
  open();
  tap("Done");
  expect(titles()).toEqual(["Swiftplay", "Your group"]);
  expect(sent()).toEqual([]);
});

test("the lane of the other pick trades the two, and the screen says so first", () => {
  open();
  expect(pressed("Bot")).toBe("true");
  tap("Mid");
  expect(text()).toContain("Your second pick moves to Bot.");
  tap("Use Twitch");
  expect(sent()).toMatchObject([
    { value: [{ champion: 29, lane: "MIDDLE" }, { champion: 103, lane: "BOTTOM" }] },
  ]);
});

test("a new pick needs a champion and a lane", () => {
  open("Second pick: not chosen. Change", swiftplay([twitch, empty]));
  expect(titles()).toContain("Second pick");
  expect(button("Choose a champion")?.disabled).toBe(true);
  expect(button("Runes")?.disabled).toBe(true);
  tap("Ahri");
  expect(button("Pick a lane")?.disabled).toBe(true);
  // The first pick is in this lane, and there's none to give for it.
  expect(button("Bot")?.disabled).toBe(true);
  tap("Mid");
  tap("Use Ahri");
  const spells = { first: 14, second: 4 };
  const value = [null, { champion: 103, lane: "MIDDLE", spells, runes: null, skin: null }];
  expect(sent()).toMatchObject([{ action: "lobbyPicks", value }]);
});

test("a champion the player doesn't have isn't in the list", () => {
  open();
  expect(button("Yasuo")).toBeNull();
  expect(button("Zed, Disabled")?.disabled).toBe(true);
});

test("the search takes the place of the lanes until it's closed", () => {
  open();
  tap("Search");
  expect(screen.queryByRole("group", { name: "Lane" })).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search champions" });
  fireEvent.change(search, { target: { value: "kaisa" } });
  expect(button("Kai'Sa")).not.toBeNull();
  expect(button("Jinx")).toBeNull();
  tap("Close search");
  expect(button("Jinx")).not.toBeNull();
  expect(screen.getByRole("group", { name: "Lane" })).toBeTruthy();
});

test("when League doesn't take a pick, the screen stays and says why", () => {
  open();
  tap("Jinx");
  tap("Use Jinx");
  answer({ type: "notConfirmed" });
  expect(screen.getByRole("alert").textContent).toContain("League hasn't changed your pick.");
  expect(button("Use Jinx")?.disabled).toBe(false);
});

test("an unsaved champion is saved before its spells open", () => {
  open();
  tap("Jinx");
  tap("Spells: Heal and Flash");
  expect(sent()).toMatchObject([{ value: [{ champion: 222 }, null] }]);
  expect(titles()).toContain("First pick");
  answer(CONFIRMED);
  expect(sheet()).toBe("Spells");
  tap("Close");
  expect(sheet()).toBeUndefined();
  expect(titles()).toContain("First pick");
});

test("an unsaved champion that isn't taken doesn't open anything", () => {
  open();
  tap("Jinx");
  tap("Spells: Heal and Flash");
  answer({ type: "refused", reason: "clientError" });
  expect(titles()).toContain("First pick");
  expect(screen.getByRole("alert").textContent).toContain("League didn't allow this.");
});

test("spells go into the pick", () => {
  open();
  tap("Spells: Heal and Flash");
  tap("Ignite");
  const spells = { first: 14, second: 4 };
  expect(sent()).toMatchObject([
    { action: "lobbyPicks", value: [{ ...twitch, spells }, null] },
  ]);
  // It shows right away.
  expect(button("D key, Ignite")).not.toBeNull();
});

test("a skin goes into the pick", () => {
  open();
  tap("Skin: Cheddar Chief Twitch");
  expect(pressed("Cheddar Chief Twitch")).toBe("true");
  tap("Twitch");
  expect(sent()).toMatchObject([{ value: [{ ...twitch, skin: 29_000 }, null] }]);
});

test("recommended runes and the player's own go into the pick, and the pages stay", () => {
  open();
  tap("Runes: Press the Attack");
  expect(pressed("Fleet crit")).toBe("true");
  expect(button("Edit Fleet crit")).toBeNull();
  expect(button("New page")).toBeNull();
  tap("Electrocute");
  expect(sent()).toMatchObject([{ value: [{ ...twitch, runes: BURST }, null] }]);
  answer(CONFIRMED);
  change({ state: swiftplay([{ ...twitch, runes: BURST }, ahri]) });
  expect(pressed("Electrocute")).toBe("true");
  tap("Poke");
  expect(sent().at(-1)).toMatchObject({ value: [{ runes: POKE }, null] });
});

test("the runes of a pick can be changed one by one", () => {
  open();
  tap("Runes: Press the Attack");
  tap("Edit these runes");
  expect(titles()).toContain("Edit runes");
  expect(button("Delete")).toBeNull();
  expect(button("Save")?.disabled).toBe(true);
  tap("Lethal Tempo");
  tap("Save");
  const runes = { ...CRIT, picks: [8008, ...CRIT.picks.slice(1)] };
  expect(sent()).toMatchObject([{ action: "lobbyPicks", value: [{ ...twitch, runes }, null] }]);
  expect(button("Save")).toBeNull();
  answer(CONFIRMED);
  expect(button("Edit these runes")).not.toBeNull();
});

test("a new champion shows the runes and the skin it comes with", () => {
  open();
  tap("Jinx");
  expect(button("Runes: Electrocute")).not.toBeNull();
  expect(button("Skin")).not.toBeNull();
});

test("the pick closes when it can't be changed anymore", () => {
  open();
  change({ state: swiftplay(undefined, { actions: { lobbyPicks: "notNow" } }) });
  expect(titles()).toEqual(["Swiftplay", "Your group"]);
  // It doesn't open by itself later.
  change({ state: swiftplay() });
  expect(titles()).toEqual(["Swiftplay", "Your group"]);
});

test("on a patch where picks don't work, they are only shown", () => {
  show(swiftplay(undefined, { actions: { lobbyPicks: "offThisPatch", queueStart: "ready" } }));
  expect(button(FIRST)).toBeNull();
  expect(text()).toContain("Twitch");
  expect(text()).toContain("Changing your picks doesn't work on this patch");
});

test("a pick that changes on the PC changes here", () => {
  open();
  change({ state: swiftplay([{ ...twitch, champion: 222, runes: POKE }, ahri]) });
  expect(pressed("Jinx")).toBe("true");
  expect(button("Runes: Summon Aery")).not.toBeNull();
});

/** The phone was locked for a moment, for example. */
const blink = (state = swiftplay()) => {
  change({ status: "connecting", state: null });
  change({ status: "live", state });
};

test("a lost connection keeps what the player was choosing", () => {
  open();
  tap("Jinx");
  blink();
  expect(titles()).toContain("First pick");
  expect(button("Use Jinx")).not.toBeNull();
  // Going back drops it.
  tap("Back");
  tap(FIRST);
  expect(button("Use Jinx")).toBeNull();
  tap("Runes: Press the Attack");
  tap("Edit these runes");
  tap("Lethal Tempo");
  blink();
  expect(titles()).toContain("Edit runes");
  expect(pressed("Lethal Tempo")).toBe("true");
});

test("another lobby doesn't open the pick from the last one", () => {
  open();
  tap("Jinx");
  blink({ ...swiftplay(), moment: "lobby-2" });
  expect(button(FIRST)).not.toBeNull();
  tap(FIRST);
  expect(button("Use Jinx")).toBeNull();
});

test("a champion chosen while another one is saved isn't lost", () => {
  open();
  tap("Jinx");
  tap("Use Jinx");
  tap("Ahri");
  answer(CONFIRMED);
  expect(titles()).toContain("First pick");
  expect(button("Use Ahri")?.disabled).toBe(false);
});

test("while one change is on its way, the next one has to wait", () => {
  open();
  tap("Spells: Heal and Flash");
  tap("Ignite");
  expect(button("Cleanse")?.disabled).toBe(true);
  answer(CONFIRMED);
  expect(button("Cleanse")?.disabled).toBe(false);
  tap("Close");
  tap("Runes: Press the Attack");
  tap("Electrocute");
  expect(button("Poke")?.disabled).toBe(true);
  answer(CONFIRMED);
  tap("Edit these runes");
  tap("Lethal Tempo");
  tap("Save");
  expect(button("Press the Attack")?.disabled).toBe(true);
});

test("runes for a champion that isn't picked anymore close", () => {
  open();
  tap("Runes: Press the Attack");
  tap("Edit these runes");
  change({ state: swiftplay([{ ...twitch, champion: 222 }, ahri]) });
  expect(titles()).not.toContain("Edit runes");
});
