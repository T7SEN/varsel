import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Desk, lobby, match, newest } from "../testing/desk";
import { heading, open, shut, tap } from "../testing/open";
import { Notification, bePhone, push } from "../testing/phone";
import { button, text } from "../testing/show";

let desk: Desk;

beforeEach(() => void (desk = new Desk("Desk PC")));
afterEach(shut);

const connect = (state = lobby) => act(async () => void desk.open(state));
const told = () => newest().toPc.filter(({ type }) => type === "alerts" || type === "testAlert");
const address = (n: number) => ({
  type: "alerts",
  address: { endpoint: `https://alerts.test/${n}`, p256dh: "its key", auth: "its secret" },
  matchFound: true,
  invites: true,
  turns: true,
});
const none = {
  type: "alerts",
  address: null,
  matchFound: false,
  invites: false,
  turns: false,
};

/** Paired, and not asked about alerts yet. */
async function toAlerts(phone: "android" | "iphone" = "android") {
  bePhone(phone, { installed: phone === "iphone" });
  await open({ pcs: [desk.pc] });
  await connect();
  expect(heading()).toBe("Get an alert when your match is found");
}

test("alert permission is asked only from a tap", async () => {
  await toAlerts();
  // This is what one looks like.
  expect(text()).toContain("Tap to accept. You have a few seconds.");
  expect(Notification.requestPermission).not.toHaveBeenCalled();
  expect(push.made).toBe(0);
  await tap("Turn on alerts");
  expect(Notification.requestPermission).toHaveBeenCalledOnce();
  expect(heading()).toBe("Did you hear the test alert?");
  // The PC can only send the test once it knows where to.
  expect(told()[0]).toEqual(none);
  expect(told().slice(-2)).toEqual([address(1), { type: "testAlert" }]);
});

test("the player can go on without alerts, and isn't asked again", async () => {
  await toAlerts();
  await tap("Not now");
  expect(Notification.requestPermission).not.toHaveBeenCalled();
  expect(heading()).toBe("You're all set");
  await tap("Go to your lobby");
  expect(heading()).toBe("Ranked Solo/Duo");
  expect(localStorage.getItem("asked")).toBe("yes");
});

test("setup states that a lost signal means picking at the PC", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  await tap("Yes, I heard it");
  expect(heading()).toBe("You're all set");
  expect(text()).toContain("Lost your signal?");
  expect(text()).toContain("Accept and pick on your PC until it's back.");
});

test.each([
  ["iphone", ["Turn off silent mode", "Turn off Focus, or allow Varsel in it", "In Settings"]],
  ["android", ["Turn off silent mode", "Turn off Do Not Disturb", "turn on sound"]],
] as const)(
  "answering No to the test alert shows Focus, silent switch and notification help: %s",
  async (phone, help) => {
    await toAlerts(phone);
    await tap("Turn on alerts");
    await tap("No, help me fix it");
    expect(heading()).toBe("No sound? Check these");
    for (const step of help) expect(text()).toContain(step);
    await tap("Send it again");
    expect(heading()).toBe("Did you hear the test alert?");
    expect(told().filter(({ type }) => type === "testAlert")).toHaveLength(2);
    await tap("No, help me fix it");
    await tap("Skip for now");
    expect(heading()).toBe("You're all set");
  },
);

test("when the player doesn't allow alerts, setup says where to change that", async () => {
  await toAlerts();
  push.answer = "denied";
  await tap("Turn on alerts");
  expect(heading()).toBe("Alerts are blocked");
  expect(text()).toContain("Allow notifications");
  expect(push.made).toBe(0);
  // It's been changed in the settings.
  push.answer = "granted";
  await tap("Try again");
  expect(heading()).toBe("Did you hear the test alert?");
});

test("closing the phone's question isn't a no", async () => {
  await toAlerts();
  push.answer = "default";
  await tap("Turn on alerts");
  expect(heading()).toBe("Get an alert when your match is found");
  push.answer = "granted";
  await tap("Turn on alerts");
  expect(heading()).toBe("Did you hear the test alert?");
});

test("when the phone can't download the worker, the player can go on", async () => {
  await toAlerts();
  push.installs = false;
  await tap("Turn on alerts");
  expect(text()).toContain("Alerts couldn't be turned on");
  push.installs = true;
  await tap("Turn on alerts");
  expect(heading()).toBe("Did you hear the test alert?");
});

test("an address that stopped working is replaced", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  const gone = (n: number) => ({ type: "alertsGone", endpoint: `https://alerts.test/${n}` });
  await act(async () => newest().say(gone(1)));
  expect(push.made).toBe(2);
  expect(told().at(-1)).toEqual(address(2));
  // The PC can say it twice, and the new address is fine.
  await act(async () => newest().say(gone(1)));
  expect(push.made).toBe(2);
});

test("an address that couldn't be replaced is replaced on the next connection", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  push.works = false;
  const gone = { type: "alertsGone", endpoint: "https://alerts.test/1" };
  await act(async () => newest().say(gone));
  const count = push.made;
  await connect();
  expect(told().at(-1)).toEqual(none);
  push.works = true;
  await connect();
  expect(push.made).toBeGreaterThan(count);
  expect(told().at(-1)).toEqual(address(push.made));
  // That's settled now.
  const made = push.made;
  await connect();
  expect(push.made).toBe(made);
});

test("a dead address is never offered again, not even when the site can't be reached", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  const { fetch } = globalThis;
  globalThis.fetch = async () => Promise.reject(new TypeError("offline"));
  const gone = { type: "alertsGone", endpoint: "https://alerts.test/1" };
  await act(async () => newest().say(gone));
  globalThis.fetch = fetch;
  await connect();
  expect(told().at(-1)).toEqual(address(2));
});

test("when the alert service can't be reached, the player can try again", async () => {
  await toAlerts();
  push.works = false;
  await tap("Turn on alerts");
  expect(text()).toContain("Alerts couldn't be turned on");
  push.works = true;
  await tap("Turn on alerts");
  expect(heading()).toBe("Did you hear the test alert?");
});

test("the test alert waits for the PC", async () => {
  bePhone("android");
  await open({ pcs: [desk.pc] });
  await tap("Turn on alerts");
  expect(button("Send it again")?.disabled).toBe(true);
  await connect();
  expect(told().at(-1)).toEqual({ type: "testAlert" });
});

test("a match that is found comes before setup", async () => {
  await toAlerts();
  await act(async () => newest().say({ type: "snapshot", seq: 1, state: match }));
  expect(button("Accept")).not.toBeNull();
  await act(async () => newest().say({ type: "snapshot", seq: 2, state: lobby }));
  expect(heading()).toBe("Get an alert when your match is found");
});

test("the PC gets the address again each time the phone connects", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  const before = told().length;
  await connect();
  expect(told()).toHaveLength(before + 1);
  expect(told().at(-1)).toEqual(address(1));
});

test("an address the browser lost is replaced on the next connection", async () => {
  await toAlerts();
  await tap("Turn on alerts");
  push.address = null;
  await connect();
  expect(told().at(-1)).toEqual(address(2));
});

test("something unreadable in the browser doesn't stop the alerts", async () => {
  await toAlerts();
  for (const saved of ["{", "null", "7"]) {
    localStorage.setItem("alerts", saved);
    await connect();
  }
  await tap("Turn on alerts");
  expect(heading()).toBe("Did you hear the test alert?");
});

test("a phone that can't even ask says that it didn't work", async () => {
  await toAlerts();
  Notification.requestPermission.mockRejectedValueOnce(new Error("no"));
  await tap("Turn on alerts");
  expect(text()).toContain("Alerts couldn't be turned on");
  expect(button("Turn on alerts")?.disabled).toBe(false);
});
