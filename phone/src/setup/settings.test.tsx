import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tellAlerts } from "../connection/alerts";
import { pairedPcs } from "../connection/keys";
import { Desk, lines, lobby, match, newest, queue } from "../testing/desk";
import { heading, open, shut, tap } from "../testing/open";
import { Notification, bePhone, push } from "../testing/phone";
import { animationsAreOn } from "../animations";
import { inSelect } from "../testing/select";
import { button, sheet, text } from "../testing/show";
import { tiltIsOn } from "../valley/tilt";

// These tests don't scan anything.
vi.mock("./camera", () => ({ watchCamera: async () => {} }));

let desk: Desk;
let laptop: Desk;

beforeEach(() => {
  desk = new Desk("Desk PC");
  laptop = new Desk("Laptop");
  bePhone("android");
});
afterEach(shut);

const told = (type: string) => newest().toPc.filter((message) => message.type === type);
const alerts = () => screen.getByRole<HTMLButtonElement>("switch", { name: "Alerts on this phone" });
const names = async () => (await pairedPcs()).map(({ name }) => name).toSorted();
const row = (name: string) => within(screen.getByRole("listitem", { name }));

async function openSettings(on = false, pcs = [desk.pc]) {
  if (on) {
    Notification.permission = "granted";
    push.address = "https://alerts.test/0";
  }
  localStorage.clear();
  await open({ pcs, asked: true });
  await act(async () => void desk.open(lobby));
  await tap("Settings");
  expect(heading()).toBe("Settings");
}

test("settings turns alerts on and off, and the PC gets the change", async () => {
  await openSettings();
  expect(alerts().getAttribute("aria-checked")).toBe("false");
  await tap("Alerts on this phone");
  expect(alerts().getAttribute("aria-checked")).toBe("true");
  expect(told("alerts").at(-1)).toMatchObject({
    address: { endpoint: "https://alerts.test/1" },
    matchFound: true,
    invites: true,
    turns: true,
  });
  await tap("Alerts on this phone");
  expect(alerts().getAttribute("aria-checked")).toBe("false");
  expect(told("alerts").at(-1)).toMatchObject({ address: null, matchFound: false });
  // Every other PC finds out from the alert service.
  expect(push.address).toBeNull();
});

test("each kind of alert has its own switch, and the phone remembers it", async () => {
  await openSettings();
  const kind = (name: string) => screen.getByRole<HTMLButtonElement>("switch", { name });
  // Nothing to choose while there are no alerts at all.
  expect(kind("Lobby invites").disabled).toBe(true);
  expect(kind("Lobby invites").getAttribute("aria-checked")).toBe("false");
  await tap("Alerts on this phone");
  for (const name of ["Match found", "Lobby invites", "Your turn to ban or pick"]) {
    expect(kind(name).getAttribute("aria-checked")).toBe("true");
  }
  await tap("Lobby invites");
  expect(kind("Lobby invites").getAttribute("aria-checked")).toBe("false");
  expect(told("alerts").at(-1)).toMatchObject({ matchFound: true, invites: false, turns: true });
  await tap("Your turn to ban or pick");
  expect(told("alerts").at(-1)).toMatchObject({ matchFound: true, invites: false, turns: false });
  // The next connection says the same.
  await act(async () => void desk.open(lobby));
  expect(told("alerts").at(-1)).toMatchObject({ matchFound: true, invites: false, turns: false });
  await tap("Lobby invites");
  expect(told("alerts").at(-1)).toMatchObject({ matchFound: true, invites: true, turns: false });
});

test("a switch that can't be turned on says why", async () => {
  await openSettings();
  push.answer = "denied";
  await tap("Alerts on this phone");
  expect(alerts().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("alert").textContent).toContain("Alerts are blocked");
});

test("a switch that can't be turned off says so and still works", async () => {
  await openSettings(true);
  push.letsGo = false;
  await tap("Alerts on this phone");
  expect(alerts().getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("Alerts couldn't be turned off");
  push.letsGo = true;
  await tap("Alerts on this phone");
  expect(alerts().getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a PC that doesn't know where alerts go now says how to fix that", async () => {
  await openSettings(true, [desk.pc, laptop.pc]);
  const fix = "Switch to it once to get its alerts";
  expect(await row("Laptop").findByText(fix)).toBeTruthy();
  await tap("Switch to Laptop");
  await act(async () => void laptop.open(lobby));
  expect(row("Desk PC").getByText("Not connected")).toBeTruthy();
  // Both know this address. A new one is only told to the PC that's connected.
  await tap("Alerts on this phone");
  expect(row("Desk PC").getByText("Not connected")).toBeTruthy();
  await tap("Alerts on this phone");
  expect(await row("Desk PC").findByText(fix)).toBeTruthy();
});

test("settings sends a test alert", async () => {
  await openSettings(true);
  await waitFor(() => expect(alerts().getAttribute("aria-checked")).toBe("true"));
  await tap("Send a test alert");
  expect(told("testAlert")).toHaveLength(1);
  // The PC leaves out a second one that comes right after.
  expect(button("Test alert on its way")?.disabled).toBe(true);
  expect(text()).toContain("Lock your phone to hear it the way you will in queue.");
});

test("an Android phone says that heat can hold alerts back", async () => {
  const note = "A very warm phone can hold alerts back. Keep Varsel open until it cools down.";
  await openSettings();
  expect(text()).toContain(note);
  // It doesn't come and go with the switch, which would move everything below it.
  await tap("Alerts on this phone");
  expect(text()).toContain(note);
});

test("an iPhone says nothing about heat", async () => {
  bePhone("iphone", { installed: true });
  await openSettings(true);
  await waitFor(() => expect(alerts().getAttribute("aria-checked")).toBe("true"));
  expect(text()).not.toContain("warm phone");
});

test("there's no test alert while alerts are off or the PC is away", async () => {
  await openSettings();
  expect(button("Send a test alert")?.disabled).toBe(true);
  await tap("Alerts on this phone");
  expect(button("Send a test alert")?.disabled).toBe(false);
  await act(async () => newest().relay({ t: "pcOffline" }));
  expect(button("Send a test alert")?.disabled).toBe(true);
});

test("a phone that can't get alerts has no switch for them", async () => {
  bePhone("old iphone");
  await openSettings();
  expect(screen.queryByRole("switch", { name: "Alerts on this phone" })).toBeNull();
  expect(button("Send a test alert")).toBeNull();
  expect(text()).toContain("This phone can't get alerts");
});

test("an iPhone has a switch for the background, which asks for the tilt", async () => {
  bePhone("iphone", { installed: true });
  let answer = "denied";
  vi.stubGlobal("DeviceOrientationEvent", { requestPermission: async () => answer });
  const canvas = HTMLCanvasElement.prototype as { transferControlToOffscreen?: () => void };
  canvas.transferControlToOffscreen = () => {};
  const follow = () => screen.getByRole("switch", { name: "Move with my phone" });
  try {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("standalone") }));
    await openSettings();
    expect(follow().getAttribute("aria-checked")).toBe("false");
    await tap("Move with my phone");
    expect(follow().getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("Your phone said no");
    answer = "granted";
    await tap("Move with my phone");
    expect(follow().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tiltIsOn()).toBe(true);
    await tap("Move with my phone");
    expect(follow().getAttribute("aria-checked")).toBe("false");
    expect(tiltIsOn()).toBe(false);
  } finally {
    delete canvas.transferControlToOffscreen;
  }
});

/** What a phone with a live valley can do. */
async function withValley(what: () => Promise<void>) {
  const canvas = HTMLCanvasElement.prototype as { transferControlToOffscreen?: () => void };
  canvas.transferControlToOffscreen = () => {};
  try {
    await what();
  } finally {
    delete canvas.transferControlToOffscreen;
    document.documentElement.removeAttribute("data-calm");
  }
}
const toggle = (name: string) => screen.getByRole<HTMLButtonElement>("switch", { name });
const isOn = (name: string) => toggle(name).getAttribute("aria-checked") === "true";

test("an Android phone follows the tilt until the player turns that off", () =>
  withValley(async () => {
    await openSettings();
    expect(isOn("Move with my phone")).toBe(true);
    await tap("Move with my phone");
    expect(isOn("Move with my phone")).toBe(false);
    expect(tiltIsOn()).toBe(false);
    await tap("Move with my phone");
    expect(isOn("Move with my phone")).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  }));

test("a phone without a live valley has nothing to move", async () => {
  await openSettings();
  expect(screen.queryByRole("switch", { name: "Move with my phone" })).toBeNull();
  expect(isOn("Animations")).toBe(true);
});

test("turning the animations off stops everything, and the phone remembers it", () =>
  withValley(async () => {
    await openSettings();
    const still = () => document.documentElement.hasAttribute("data-calm");
    await tap("Animations");
    expect(isOn("Animations")).toBe(false);
    expect(still()).toBe(true);
    expect(animationsAreOn()).toBe(false);
    // The background stands still, so there's nothing to follow the phone.
    expect(toggle("Move with my phone").disabled).toBe(true);
    expect(isOn("Move with my phone")).toBe(false);
    await tap("Animations");
    expect(still()).toBe(false);
    expect(animationsAreOn()).toBe(true);
    expect(isOn("Move with my phone")).toBe(true);
  }));

test("a phone that shows less motion everywhere decides that for Varsel too", async () => {
  await openSettings();
  await tap("Back");
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") }));
  await tap("Settings");
  expect(toggle("Animations").disabled).toBe(true);
  expect(isOn("Animations")).toBe(false);
  expect(text()).toContain("Turned off in your phone's settings");
});

test("settings lists paired PCs, switches between them, and forgets one after asking", async () => {
  await openSettings(false, [desk.pc, laptop.pc]);
  expect(row("Desk PC").getByText("Connected")).toBeTruthy();
  expect(row("Laptop").getByText("Not connected")).toBeTruthy();

  await tap("Switch to Laptop");
  expect(lines).toHaveLength(2);
  expect(lines[0]?.closed).toBe(true);
  newest().relay({ t: "challenge", nonce: "bm9uY2U" });
  expect(newest().toRelay.at(-1)).toMatchObject({ t: "phone", pc: laptop.pc.id });
  // It stays the one to use after the app was closed.
  expect(localStorage.getItem("pc")).toBe(laptop.pc.id);
  await act(async () => void laptop.open(lobby));
  expect(row("Laptop").getByText("Connected")).toBeTruthy();

  await tap("Forget Laptop");
  expect(sheet()).toBe("Forget Laptop?");
  expect(text()).toContain("You'd have to pair again to use it here.");
  await tap("Keep");
  expect(sheet()).toBeUndefined();
  expect(document.activeElement).toBe(button("Forget Laptop"));
  expect(await names()).toEqual(["Desk PC", "Laptop"]);
  await tap("Forget Laptop");
  await tap("Forget");
  await waitFor(async () => expect(await names()).toEqual(["Desk PC"]));
  await waitFor(() => expect(lines).toHaveLength(3));
  newest().relay({ t: "challenge", nonce: "bm9uY2U" });
  expect(newest().toRelay.at(-1)).toMatchObject({ pc: desk.pc.id });
});

test("a PC that was forgotten doesn't send alerts anymore", async () => {
  await openSettings(true);
  const line = newest();
  await tap("Forget Desk PC");
  await tap("Forget");
  await waitFor(() => expect(heading()).toBe("Scan the code on your PC"));
  expect(line.toPc.at(-1)).toEqual({
    type: "alerts",
    address: null,
    matchFound: false,
    invites: false,
    turns: false,
  });
  // The screen changes just before the connection closes.
  await waitFor(() => expect(line.closed).toBe(true));
});

test("a PC that is away when it's forgotten loses the address", async () => {
  await openSettings(true, [desk.pc, laptop.pc]);
  await act(async () => newest().relay({ t: "pcOffline" }));
  await tap("Forget Desk PC");
  await tap("Forget");
  // The other PC gets the new one when the phone connects to it.
  await waitFor(() => expect(push.address).toBe("https://alerts.test/1"));
});

test("any PC can be forgotten without switching to it first", async () => {
  await openSettings(true, [desk.pc, laptop.pc]);
  const before = told("alerts").length;
  await tap("Forget Laptop");
  expect(sheet()).toBe("Forget Laptop?");
  await tap("Keep");
  expect(document.activeElement).toBe(button("Forget Laptop"));
  await tap("Forget Laptop");
  await tap("Forget");
  expect(screen.queryByRole("listitem", { name: "Laptop" })).toBeNull();
  expect(document.activeElement?.textContent).toBe("Settings");
  await waitFor(async () => expect(await names()).toEqual(["Desk PC"]));
  // The connected PC doesn't notice. The other one never had the address, so that stays as well.
  expect(row("Desk PC").getByText("Connected")).toBeTruthy();
  expect(lines).toHaveLength(1);
  expect(told("alerts")).toHaveLength(before);
  expect(push.address).toBe("https://alerts.test/0");
});

test("a PC that's forgotten while another is connected loses the address", async () => {
  const work = new Desk("Work");
  await openSettings(true, [desk.pc, laptop.pc, work.pc]);
  for (const [name, one] of [
    ["Laptop", laptop],
    ["Work", work],
  ] as const) {
    await tap(`Switch to ${name}`);
    await act(async () => void one.open(lobby));
  }
  await tap("Forget Desk PC");
  await tap("Forget");
  await waitFor(async () => expect(await names()).toEqual(["Laptop", "Work"]));
  expect(push.address).toBe("https://alerts.test/1");
  // The connected one keeps its alerts, and the third has to hear about the new address.
  expect(told("alerts").at(-1)).toMatchObject({ address: { endpoint: push.address } });
  expect(row("Work").getByText("Connected")).toBeTruthy();
  expect(await row("Laptop").findByText("Switch to it once to get its alerts")).toBeTruthy();
});

test("two PCs forgotten right after each other both stay gone", async () => {
  const work = new Desk("Work");
  await openSettings(true, [desk.pc, laptop.pc, work.pc]);
  for (const name of ["Laptop", "Work"]) {
    await tap(`Forget ${name}`);
    await tap("Forget");
  }
  await waitFor(async () => expect(await names()).toEqual(["Desk PC"]));
  expect(screen.queryByRole("listitem", { name: "Laptop" })).toBeNull();
  expect(screen.queryByRole("listitem", { name: "Work" })).toBeNull();
});

test("a PC can be forgotten without a connection", async () => {
  await openSettings(true);
  await act(async () => newest().relay({ t: "pcOffline" }));
  push.letsGo = false;
  await tap("Forget Desk PC");
  await tap("Forget");
  await waitFor(() => expect(heading()).toBe("Scan the code on your PC"));
});

test("alerts are back after the only PC was forgotten while it was away", async () => {
  await openSettings(true);
  localStorage.setItem("alertsOn", "yes");
  await act(async () => newest().relay({ t: "pcOffline" }));
  await tap("Forget Desk PC");
  await tap("Forget");
  await waitFor(() => expect(heading()).toBe("Scan the code on your PC"));
  expect(push.address).toBeNull();
  // This is what every new connection does, including the one after pairing again.
  await tellAlerts();
  expect(push.address).toBe("https://alerts.test/1");
});

test("settings open after a match when the PC went away during it", async () => {
  await open({ pcs: [desk.pc], asked: true });
  await act(async () => {
    const readyCheck = { remainingMs: 0, answer: "none" as const };
    desk.open({ ...match, readyCheck });
    newest().relay({ t: "pcOffline" });
  });
  expect(heading()).toBe("Can't reach your PC");
  await tap("Settings");
  expect(heading()).toBe("Settings");
});

test("another PC can be paired from settings, or not", async () => {
  await openSettings();
  await tap("Pair another PC");
  expect(heading()).toBe("Scan the code on your PC");
  await tap("Back");
  expect(heading()).toBe("Settings");
  await tap("Back");
  expect(heading()).toBe("Ranked Solo/Duo");
});

test("a match that is found comes before settings", async () => {
  await openSettings();
  await act(async () => newest().say({ type: "snapshot", seq: 1, state: match }));
  expect(button("Accept")).not.toBeNull();
  await act(async () => newest().say({ type: "snapshot", seq: 2, state: queue }));
  expect(heading()).not.toBe("Settings");
});

test("a phone that was removed can pair again or open settings", async () => {
  await open({ pcs: [desk.pc], asked: true });
  await act(async () => newest().relay({ t: "refused", why: "auth" }));
  expect(heading()).toBe("This phone was removed");
  await tap("Settings");
  expect(heading()).toBe("Settings");
  await tap("Back");
  await tap("Pair again");
  await waitFor(() => expect(heading()).toBe("Scan the code on your PC"));
  expect(await names()).toEqual([]);
});

test("About says what Varsel can't do and who sees what", async () => {
  await openSettings();
  const title = () => document.querySelector("h1");
  expect(document.activeElement).toBe(title());
  await tap("About Varsel");
  expect(heading()).toBe("About Varsel");
  expect(document.activeElement).toBe(title());
  expect(text()).toContain("Version 0.1.0");
  expect(text()).toContain("In Arena and other special modes, you pick on your PC.");
  expect(text()).toContain("the server in between can't read it");
  expect(text()).toContain("free, even on a stream that earns you money");
  expect(text()).toContain("can't change it, share copies of it or make money from it");
  expect(text().toLowerCase()).not.toMatch(/open source|free software/);
  const source = screen.getByRole<HTMLAnchorElement>("link", { name: "Source code" });
  expect(source.href).toBe("https://github.com/T7SEN/varsel");
  // Varsel stays open behind it, so a match that's found meanwhile isn't missed.
  expect(source.target).toBe("_blank");
  await tap("Licenses");
  expect(sheet()).toBe("Licenses");
  const links = within(screen.getByRole("dialog")).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/licenses/varsel.txt",
    "/licenses/packages.txt",
    "/licenses/league.txt",
  ]);
  await tap("Close");
  expect(document.activeElement).toBe(button("Licenses"));
  await tap("What's new");
  expect(sheet()).toBe("What's new");
  expect(text()).toContain("The first version.");
  await tap("Close");
  await tap("Back");
  expect(heading()).toBe("Settings");
  expect(document.activeElement).toBe(button("About Varsel"));
  await tap("Back");
  expect(heading()).not.toBe("Settings");
});

test("About shows Riot's notice", async () => {
  await openSettings();
  await tap("About Varsel");
  expect(text()).toContain(
    "Varsel isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games " +
      "or anyone officially involved in producing or managing Riot Games properties. Riot Games, " +
      "and all associated properties are trademarks or registered trademarks of Riot Games, Inc.",
  );
});

test("champion select on an unchecked patch is turned on after a warning", async () => {
  await openSettings();
  expect(text()).not.toContain("Use it on this patch");
  await act(async () => void desk.open({ ...lobby, early: false }));
  await tap("Use it on this patch");
  expect(sheet()).toBe("Use it on this patch?");
  expect(text()).toContain("Picks or bans may fail, and you could get a dodge penalty.");
  await tap("Keep off");
  expect(sheet()).toBeUndefined();
  expect(told("pickEarly")).toEqual([]);
  await tap("Use it on this patch");
  await tap("Turn on");
  expect(told("pickEarly")).toEqual([{ type: "pickEarly", on: true }]);
  // It shows as on once the PC says so.
  const early = () =>
    screen.getByRole("switch", { name: "Use it on this patch" }).getAttribute("aria-checked");
  expect(early()).toBe("false");
  await act(async () => void desk.open({ ...lobby, early: true }));
  expect(early()).toBe("true");
  await tap("Use it on this patch");
  expect(told("pickEarly").at(-1)).toEqual({ type: "pickEarly", on: false });
});

test("a turn in champion select closes the settings", async () => {
  await openSettings();
  await act(async () => void desk.open(inSelect({ turn: "ban" })));
  expect(heading()).toBe("Ban a champion!");
});
