import { screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby, match, queue } from "../testing/desk";
import { close, show } from "../testing/show";

afterEach(close);

const game = { champion: null, lane: null, mode: "Arena", elapsedMs: 872_000, over: false };
const group = lobby.lobby as NonNullable<RemoteState["lobby"]>;
const penalty = { type: "penalty", remainingMs: 90_000 } as const;

/** One that moved would make the phone draw its screen again and again, once every second. */
test.each<[string, RemoteState]>([
  ["the queue", queue],
  ["a found match", match],
  ["a game", { ...inPhase("inGame"), game }],
  ["a queue penalty", { ...lobby, lobby: { ...group, blocks: [penalty] } }],
])("the time is plain text, so its digits don't move: %s", (_, state) => {
  show(state);
  const timer = screen.getByRole("timer");
  expect(timer.textContent).toMatch(/^\d+:\d\d$/);
  expect(timer.children).toHaveLength(0);
});
