import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import { getVarsel } from "../connection/store";
import type { Answer } from "../protocol/generated/Answer";
import type { Outcome } from "../protocol/generated/Outcome";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { match, queue } from "../testing/desk";
import { button, change, close, said, show, text, titles } from "../testing/show";

const matchWith = (answer: Answer, remainingMs = 12_000): RemoteState => ({
  ...match,
  readyCheck: { remainingMs, answer },
  actions: { readyAccept: "notNow", readyDecline: "notNow" },
});
const tap = (name: string) => fireEvent.click(button(name) as HTMLElement);
const settle = (outcome: Outcome) => act(() => answered(getVarsel().pending?.id ?? "", outcome));

/** The title is one too, so a screen reader says it at once. */
const lastAlert = () => screen.getAllByRole("alert").at(-1);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

test("accept shows Accepting, then Accepted only after Confirmed", () => {
  show(match);
  tap("Accept");
  expect(said).toMatchObject([{ type: "command", action: "readyAccept", moment: "match-1" }]);
  expect(button("Accepting")?.disabled).toBe(true);
  expect(button("Decline")?.disabled).toBe(true);
  expect(text()).not.toContain("Accepted");
  settle({ type: "confirmed" });
  expect(text()).toContain("Accepted");
  expect(text()).toContain("Waiting for the other players");
  expect(titles()).toEqual(["Match found"]);
  expect(screen.queryAllByRole("button")).toEqual([]);
});

test("decline shows Declined after Confirmed", () => {
  show(match);
  tap("Decline");
  expect(said).toMatchObject([{ type: "command", action: "readyDecline" }]);
  settle({ type: "confirmed" });
  expect(text()).toContain("Declined");
  expect(text()).not.toContain("Accepted");
});

test("the countdown goes on by itself and stops at zero", () => {
  show(match);
  expect(text()).toContain("0:12");
  act(() => vi.advanceTimersByTime(4000));
  expect(text()).toContain("0:08");
  act(() => vi.advanceTimersByTime(20_000));
  expect(text()).toContain("0:00");
});

test("a match without its details yet has no countdown and nothing to tap", () => {
  show({ ...match, readyCheck: null, actions: { readyAccept: "notNow", readyDecline: "notNow" } });
  expect(titles()).toEqual(["Match found"]);
  expect(text()).not.toContain("0:");
  expect(button("Accept")?.disabled).toBe(true);
});

test("an accept that League didn't confirm can be tapped again", () => {
  show(match);
  tap("Accept");
  act(() => vi.advanceTimersByTime(2000));
  expect(lastAlert()?.textContent).toBe(
    "League hasn't confirmed this yet. Check your PC.",
  );
  tap("Accept");
  expect(said).toHaveLength(2);
  expect(lastAlert()?.textContent).toBe("Match found");
});

test("after a reconnect, the match's own answer counts more than a tap that wasn't confirmed", () => {
  show(match);
  tap("Accept");
  change({ status: "lost" });
  act(() => vi.advanceTimersByTime(2000));
  expect(getVarsel().pending?.phase).toBe("notConfirmed");
  change({ status: "live", state: matchWith("accepted", 9000), receivedAt: performance.now() });
  expect(text()).toContain("Accepted");
  expect(text()).not.toContain("hasn't confirmed");
  change({ state: matchWith("declined", 9000) });
  expect(text()).toContain("Declined");
});

test("a match that another phone answered says so", () => {
  show(match);
  tap("Accept");
  settle({ type: "refused", reason: "alreadyAnswered" });
  expect(text()).toContain("This match was already answered.");
  expect(text()).not.toContain("Accepted");
  expect(button("Accept")).toBeNull();
  change({ state: matchWith("accepted") });
  expect(text()).toContain("Accepted");
  expect(text()).toContain("This match was already answered.");
});

test("a slow Cancel queue doesn't hold up Accept", () => {
  show(queue);
  tap("Cancel queue");
  change({ state: match });
  expect(button("Accept")?.disabled).toBe(false);
  tap("Accept");
  expect(said).toMatchObject([{ action: "queueCancel" }, { action: "readyAccept" }]);
});

test("when both answers are off on this patch, the screen says it once", () => {
  show({ ...match, actions: { readyAccept: "offThisPatch", readyDecline: "offThisPatch" } });
  expect(text().split("Not working on this patch, use your PC.")).toHaveLength(2);
  expect(screen.queryAllByRole("button")).toEqual([]);
});

test.each(["lost", "pcOffline"] as const)("the lost bar replaces the action buttons: %s", (status) => {
  show(match);
  act(() => vi.advanceTimersByTime(4000));
  change({ status });
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(lastAlert()?.textContent).toBe("Lost connection to your PC");
  expect(text()).toContain("Accept there if you can.");
  expect(text()).toContain("0:08");
  expect(text()).toContain("PC not connected");
  act(() => vi.advanceTimersByTime(3000));
  expect(text()).toContain("0:05");
});

test("a lost connection doesn't ask to accept a match that is accepted", () => {
  show(matchWith("accepted"));
  change({ status: "lost" });
  expect(text()).toContain("Accepted");
  expect(text()).toContain("Trying to reconnect");
  expect(text()).not.toContain("Accept there");
});

test("once the time is up, a lost connection no longer talks about the match", () => {
  show(match, { status: "lost" });
  act(() => vi.advanceTimersByTime(12_000));
  expect(titles()).toEqual(["Lost connection to your PC"]);
  expect(text()).not.toContain("Accept there if you can");
});
