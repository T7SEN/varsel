import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PendingCommand } from "../connection/store";
import type { ChampionView } from "../protocol/generated/ChampionView";
import type { LobbyView } from "../protocol/generated/LobbyView";
import { inPhase, lobby, queue } from "../testing/desk";
import { button, change, close, said, show, text } from "../testing/show";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the timer counts up, next to League's estimate", () => {
  show(queue);
  expect(text()).toContain("0:10");
  expect(text()).toContain("Estimated: 1:30");
  act(() => vi.advanceTimersByTime(65_000));
  expect(text()).toContain("1:15");
});

/** The way League's own window does it. */
test("the estimate is rounded down", () => {
  show({ ...queue, queue: { elapsedMs: 0, estimateMs: 77_300 } });
  expect(text()).toContain("Estimated: 1:17");
});

test("the timer moves on as soon as its second is over", () => {
  show({ ...queue, queue: { elapsedMs: 9_600, estimateMs: null } });
  const wait = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 10) act(() => vi.advanceTimersByTime(10));
  };
  wait(390);
  expect(text()).toContain("0:09");
  wait(30);
  expect(text()).toContain("0:10");
  wait(1000);
  expect(text()).toContain("0:11");
});

test("after a dodge, it says who left", () => {
  show({ ...queue, dodged: { type: "stranger" } });
  expect(text()).toContain("Someone left champion selectYou're back in the queue.");
  change({ state: { ...queue, dodged: null } });
  expect(text()).not.toContain("left champion select");
  change({ state: { ...lobby, dodged: { type: "friend", name: "Old Thistlewood" } } });
  expect(text()).toContain("Old Thistlewood left champion selectYour group is out of the queue.");
  change({ state: { ...lobby, dodged: { type: "friend", name: "" } } });
  expect(text()).toContain("Someone in your group left champion select");
});

test("without an estimate there's only the timer", () => {
  show({ ...queue, queue: { elapsedMs: 0, estimateMs: null } });
  expect(text()).toContain("0:00");
  expect(text()).not.toContain("Estimated");
});

const card = (name: string) => screen.getByRole("region", { name });
const player = {
  player: "1",
  name: "T7SEN",
  icon: null,
  lanes: ["MIDDLE" as const, "TOP" as const],
  isLeader: true,
  isMe: true,
  canInvite: true,
};
const champion = (id: number, name: string): ChampionView => ({
  id,
  name,
  alias: name,
  lanes: [],
  mastery: 0,
  canPick: true,
  disabled: false,
});
const inQueue = (change: Partial<LobbyView>) => ({
  ...queue,
  lobby: { ...(lobby.lobby as LobbyView), members: [player], ...change },
});

test("a card says what the queue is for and who is in it", () => {
  show(inQueue({}));
  expect(card("Ranked Solo/Duo").textContent).toBe("Ranked Solo/DuoT7SENMid, Top");
  const kestrel = { ...player, player: "2", name: "Kestrel", isLeader: false, isMe: false };
  change({ state: inQueue({ members: [player, kestrel] }) });
  expect(card("Ranked Solo/Duo").textContent).toContain("2 players");
  expect(card("Ranked Solo/Duo").textContent).toContain("Kestrel");
});

test("in Swiftplay, the card shows both picks", () => {
  const pick = { champion: 29, lane: "BOTTOM" as const, spells: null, runes: null, skin: null };
  const picks = [pick, { ...pick, champion: 103, lane: "MIDDLE" as const }];
  const champions = [champion(29, "Twitch"), champion(103, "Ahri")];
  show({ ...inQueue({ queue: 480, lanes: null, picks }), champions });
  expect(card("Swiftplay").textContent).toBe("SwiftplayYour two picksTwitchBotAhriMid");
});

test("Cancel queue leaves the queue", () => {
  show(queue);
  fireEvent.click(button("Cancel queue") as HTMLElement);
  expect(button("Canceling")?.disabled).toBe(true);
  expect(said).toMatchObject([{ type: "command", action: "queueCancel", moment: "queue-1" }]);
});

test("an iPhone is told to keep Varsel open, and other phones aren't", () => {
  const note = "Keep Varsel open";
  const { unmount } = show(queue);
  expect(text()).not.toContain(note);
  unmount();
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15";
  vi.stubGlobal("navigator", { userAgent: iphone, maxTouchPoints: 5 });
  show(queue);
  expect(text()).toContain(note);
});

test("a tap that came too late for a match says so once the player is back in the queue", () => {
  const late: PendingCommand = {
    id: "1",
    moment: "match-1",
    action: "readyAccept",
    phase: "refused",
    reason: "momentPassed",
  };
  show(queue, { pending: late });
  expect(text()).toContain("Too late, that match is gone.");
  expect(text()).toContain("You're back in the queue.");
  close();
  show(lobby, { pending: late });
  expect(text()).toContain("Too late, that match is gone.");
  expect(text()).not.toContain("You're back in the queue.");
  // Someone accepted on the PC. That match isn't gone.
  change({ state: inPhase("champSelect") });
  expect(text()).not.toContain("Too late");
  change({ state: queue, pending: { ...late, action: "queueCancel" } });
  expect(text()).not.toContain("Too late");
});
