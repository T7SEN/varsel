import { afterEach, expect, test } from "vitest";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { Phase } from "../protocol/generated/Phase";
import { inPhase, lobby, match, queue } from "../testing/desk";
import { change, close, show, text, titles } from "../testing/show";

afterEach(close);

const none = { champion: null, lane: null, spells: null, runes: null, skin: null };

// Every phase has to be here, or this doesn't compile.
const screens: Record<Phase, [title: string, more: string]> = {
  leagueClosed: ["League is closed", "Open it on your PC and your lobby shows up here."],
  noLobby: ["No lobby yet", "Make one on your PC and it shows up here."],
  lobby: ["Ranked Solo/Duo", "Find match"],
  inQueue: ["Finding match", "Cancel queue"],
  matchFound: ["Match found", "Accept"],
  champSelect: ["Champion select is on your PC", "Ban, pick and lock in there."],
  inGame: ["In a game", "Your lobby comes back here after the game."],
  honor: ["Game over", "Honor a teammate on your PC first if you want to."],
  afterGame: ["Game over", "Your results are on your PC."],
  unsupported: ["Not supported here, use your PC", "This part of League only works on your PC."],
};
const states = { lobby, inQueue: queue, matchFound: match };
const stateFor = (phase: Phase) => states[phase as keyof typeof states] ?? inPhase(phase);

test.each(Object.entries(screens) as [Phase, [string, string]][])(
  "each phase shows its screen: %s",
  (phase, [title, more]) => {
    show(stateFor(phase));
    expect(titles()[0]).toBe(title);
    expect(text()).toContain(more);
    expect(text()).toContain("PC connected");
  },
);

test("the screen follows League", () => {
  show(lobby);
  change({ state: queue });
  expect(titles()).toEqual(["Finding match"]);
  change({ state: match });
  expect(titles()).toEqual(["Match found"]);
});

test("the warnings about champion select appear only while picking is off", () => {
  const warning = "You'll need your PC for champion select.";
  show(lobby);
  expect(text()).toContain(warning);
  change({ state: match });
  expect(text()).toContain(warning);
  change({ state: inPhase("champSelect") });
  expect(text()).toContain("Champion select is on your PC");

  const champSelectOnPhone = true;
  change({ state: { ...lobby, champSelectOnPhone } });
  expect(text()).not.toContain(warning);
  change({ state: { ...match, champSelectOnPhone } });
  expect(text()).not.toContain(warning);
  change({ state: { ...inPhase("champSelect"), champSelectOnPhone } });
  expect(text()).not.toContain("is on your PC");
});

test("with the picks made before the queue, there's nothing to do on the PC", () => {
  const picks = [none, none];
  const swiftplay = { ...(lobby.lobby as LobbyView), queue: 480, lanes: null, picks };
  show({ ...inPhase("champSelect"), lobby: swiftplay });
  expect(titles()).toEqual(["Getting your game ready"]);
  expect(text()).toContain("Your picks are set.");
  expect(text()).not.toContain("lock in");
});

test("champion select says why it's on the PC", () => {
  const state = inPhase("champSelect");
  show({ ...state, actions: { champSelectLock: "offThisPatch" } });
  expect(text()).toContain("Picking isn't working on this patch. Ban, pick and lock in there.");
  change({ state: { ...state, early: false } });
  expect(text()).toContain("This patch isn't checked yet. Ban, pick and lock in there.");
});
