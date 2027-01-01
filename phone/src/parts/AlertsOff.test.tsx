import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { Desk, inPhase, lobby, look, match, modes, newest, queue } from "../testing/desk";
import { open, shut, tap } from "../testing/open";
import { Notification, bePhone, push } from "../testing/phone";
import { button, text } from "../testing/show";

let desk: Desk;

beforeEach(() => void (desk = new Desk("Desk PC")));
afterEach(() => {
  vi.useRealTimers();
  shut();
});

const OFF = "Alerts are off";
const home: RemoteState = {
  ...inPhase("noLobby"),
  league: { version: "", modes },
  actions: { lobbyMode: "ready" },
};
const connect = (state = lobby) => act(async () => void desk.open(state));
const told = () => newest().toPc.filter(({ type }) => type === "alerts");
const address = { endpoint: "https://alerts.test/1", p256dh: "its key", auth: "its secret" };

/** This phone had alerts, and the app was installed after that. It has to ask again. */
async function lose(state = lobby, permission: NotificationPermission = "default") {
  bePhone("android", { installed: true });
  await open({ pcs: [desk.pc], asked: true });
  localStorage.setItem("alertsOn", "yes");
  Notification.permission = permission;
  await connect(state);
}

/** The player was in the phone's settings, and the connection was gone for a moment. */
async function comeBack() {
  await act(async () => look("hidden"));
  await act(async () => look("visible"));
  await connect();
}

test.each([
  ["without a lobby", home],
  ["while the PC makes the lobbies", inPhase("noLobby")],
  ["in a lobby", lobby],
  ["in the queue", queue],
])("alerts that stopped working are noticed: %s", async (_, state) => {
  await lose(state);
  expect(text()).toContain(OFF);
  expect(text()).toContain("You could miss a match.");
  expect(Notification.requestPermission).not.toHaveBeenCalled();
});

test.each([
  ["a match is found", match],
  ["there's a game", inPhase("inGame")],
])("nothing about alerts gets in the way while %s", async (_, state) => {
  await lose(state);
  expect(text()).not.toContain(OFF);
});

test("alerts that the player never had, or turned off, aren't missed", async () => {
  bePhone("android");
  await open({ pcs: [desk.pc], asked: true });
  await connect();
  expect(text()).not.toContain(OFF);
});

test("an address that Varsel replaces by itself is nothing to tell the player about", async () => {
  await lose(lobby, "granted");
  expect(push.made).toBe(1);
  expect(text()).not.toContain(OFF);
  expect(text()).not.toContain("Alerts are on again");
});

test("one tap turns alerts on again, and then the notice goes away", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await lose();
  await tap("Turn on");
  expect(Notification.requestPermission).toHaveBeenCalledOnce();
  expect(told().at(-1)).toMatchObject({ address, matchFound: true });
  expect(text()).toContain("Alerts are on again");
  await act(async () => void vi.advanceTimersByTime(6000));
  expect(text()).not.toContain("Alerts are on again");
  expect(text()).not.toContain(OFF);
});

test("closing the phone's question isn't an answer", async () => {
  await lose();
  push.answer = "default";
  await tap("Turn on");
  expect(text()).toContain(OFF);
  expect(button("Turn on")?.disabled).toBe(false);
});

test("a phone that blocks alerts says where to allow them, and sees when that's done", async () => {
  await lose();
  push.answer = "denied";
  await tap("Turn on");
  expect(text()).toContain("Alerts are blocked");
  expect(text()).toContain("Allow notifications for Varsel in your phone's settings.");
  expect(button("Turn on")).toBeNull();
  await comeBack();
  expect(text()).toContain("Alerts are blocked");
  Notification.permission = "granted";
  await comeBack();
  expect(text()).toContain("Alerts are on again");
  expect(told().at(-1)).toMatchObject({ address });
});

test("the player can leave alerts off, and isn't told again", async () => {
  await lose();
  await tap("Leave alerts off");
  expect(text()).not.toContain(OFF);
  await comeBack();
  expect(text()).not.toContain(OFF);
  expect(told().at(-1)).toMatchObject({ address: null });
});

test("when the alert service can't be reached, the player can try again", async () => {
  await lose();
  push.works = false;
  await tap("Turn on");
  expect(text()).toContain("Alerts couldn't be turned on");
  push.works = true;
  await tap("Turn on");
  expect(text()).toContain("Alerts are on again");
});

test("alerts turned on in Settings are noticed too", async () => {
  await lose();
  await tap("Settings");
  await tap("Alerts on this phone");
  await tap("Back");
  expect(text()).not.toContain(OFF);
});

test("nothing good is said about alerts that were turned off in Settings", async () => {
  await lose();
  await tap("Settings");
  await tap("Alerts on this phone");
  await tap("Alerts on this phone");
  await tap("Back");
  expect(text()).not.toContain("Alerts are");
});
