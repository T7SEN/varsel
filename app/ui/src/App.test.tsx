import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { League, Settings, View } from "./pc";

const { calls, answers, listeners, frame } = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  answers: new Map<string, () => unknown>(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  frame: { did: [] as string[], large: false, resized: () => {} },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: unknown) => {
    calls.push([name, args]);
    return answers.get(name)?.();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: (event: { payload: unknown }) => void) => {
    // Tauri needs a moment, and drops what happens before that.
    await new Promise((done) => setTimeout(done, 5));
    listeners.set(name, listener);
    return () => listeners.delete(name);
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: async () => void frame.did.push("minimize"),
    toggleMaximize: async () => {
      frame.large = !frame.large;
      frame.resized();
    },
    close: async () => void frame.did.push("close"),
    isMaximized: async () => frame.large,
    onResized: async (listener: () => void) => {
      frame.resized = listener;
      return () => {};
    },
  }),
}));

const ALL = { matchFound: true, invites: true, turns: true };
const phone = { id: "id-1", name: "My phone", connected: true, alerts: ALL, lastSeen: null };
const SWITCHES = {
  startInTray: true,
  closeToTray: true,
  phoneControl: true,
  hardware: true,
  animations: true,
  performance: true,
  surveys: true,
};
let view: View;
let settings: Settings;
let league: League;

function send(change: Partial<View>) {
  view = { ...view, ...change };
  act(() => listeners.get("view")?.({ payload: view }));
}

function sendHome(change: Partial<League>) {
  league = { ...league, ...change };
  act(() => listeners.get("home")?.({ payload: league }));
}

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

const named = (name: string) => calls.filter(([call]) => call === name);

beforeEach(() => {
  calls.length = 0;
  frame.did.length = 0;
  frame.large = false;
  answers.clear();
  location.hash = "";
  view = {
    status: {
      phase: "lobby",
      relay: "connected",
      phonesConnected: 1,
      awake: false,
      playing: false,
      summary: "In a lobby, 1 phone connected",
    },
    phones: [phone],
    pairing: null,
  };
  answers.set("get_view", () => view);
  settings = {
    autostart: false,
    switches: SWITCHES,
    version: "0.1.0",
    update: { state: "current" },
    survey: false,
  };
  answers.set("get_settings", () => settings);
  league = {
    version: "16.25.1",
    lobby: null,
    queue: null,
    readyCheck: null,
    champSelect: null,
    champions: [],
    game: null,
    activity: [],
  };
  answers.set("get_home", () => league);
  answers.set("start_pairing", () => {
    view = { ...view, pairing: { stage: "open" } };
    return { qrSvg: "<svg xmlns='http://www.w3.org/2000/svg'/>", code: "ABCD-2345", expiresInMs: 120_000 };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = async (page?: string) => {
  render(<App />);
  await screen.findByRole("navigation");
  if (page) await userEvent.click(screen.getByRole("button", { name: page }));
};

const openPairing = async () => {
  location.hash = "#pair";
  await open();
};

/** The code to type, which takes two lines. */
const typed = () => screen.queryByText("ABCD")?.parentElement?.textContent;
const codeIsThere = () => waitFor(() => expect(typed()).toBe("ABCD-2345"));

// The window

test("Varsel has its own buttons for the window", async () => {
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Minimize" }));
  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(frame.did).toEqual(["minimize", "close"]);
  await userEvent.click(screen.getByRole("button", { name: "Maximize" }));
  await userEvent.click(await screen.findByRole("button", { name: "Restore" }));
  expect(await screen.findByRole("button", { name: "Maximize" })).toBeTruthy();
});

test("the window moves with its top", async () => {
  await open();
  expect(screen.getByRole("banner").dataset.tauriDragRegion).toBe("deep");
});

// Home

const cards = () => screen.getByRole("main").textContent;

test("the window opens on what is going on, with the phone and its alerts", async () => {
  await open();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("In a lobby");
  expect(cards()).toContain("My phoneConnected");
  expect(cards()).toContain("AlertsOn for My phone");
  await press(/^My phone/);
  expect(screen.getByRole("heading", { name: "Your phones" })).toBeTruthy();
});

test.each([
  ["leagueClosed", "League is closed"],
  ["noLobby", "League is open"],
  ["lobby", "In a lobby"],
  ["inQueue", "In queue"],
  ["matchFound", "Match found"],
  ["champSelect", "Champion select"],
  ["inGame", "In a game"],
  ["honor", "Game over"],
  ["afterGame", "Game over"],
  ["unsupported", "Not supported yet"],
])("home follows League: %s", async (phase, title) => {
  await open();
  send({ status: { ...view.status, phase } });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(title);
});

test("without the server, home says so and doesn't ask for the phone", async () => {
  view.phones = [{ ...phone, connected: false }];
  view.status = { ...view.status, relay: "connecting", phonesConnected: 0 };
  await open();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Connecting");
  expect(cards()).toContain("No phone connectedWaiting for Varsel's server");
  send({ status: { ...view.status, relay: "full" } });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Varsel is full");
});

test("in queue, home only promises what the phone can do", async () => {
  view.status = { ...view.status, phase: "inQueue", awake: true };
  await open();
  expect(cards()).toContain("Your phone tells you when a match is found. Your PC stays awake");
  const away = { ...phone, connected: false };
  send({ phones: [away], status: { ...view.status, phonesConnected: 0, awake: false } });
  expect(cards()).toContain("Your phone tells you when a match is found.");
  expect(cards()).not.toContain("stays awake");
  send({ phones: [{ ...away, alerts: null }] });
  expect(cards()).toContain("Open Varsel on your phone so you don't miss the match.");
  expect(cards()).toContain("AlertsOff. Turn them on from your phone");
});

test("home counts the phones when there are more", async () => {
  view.phones = [phone, { ...phone, id: "id-2", name: "Old tablet" }];
  view.status = { ...view.status, phonesConnected: 2 };
  await open();
  expect(cards()).toContain("2 phones connectedMy phone, Old tablet");
  expect(cards()).toContain("On for 2 phones");
});

test("without a phone, home doesn't talk about one that's there", async () => {
  view.phones = [];
  view.status = { ...view.status, phonesConnected: 0 };
  await open("Home");
  expect(cards()).toContain("Pair a phone, and this page shows what League is doing.");
  expect(cards()).toContain("Pair your phone");
  expect(cards()).not.toContain("Recent activity");
});

test("without a phone, home helps to pair one", async () => {
  view.phones = [];
  await open("Home");
  expect(cards()).toContain("No phone is paired yet");
  expect(cards()).not.toContain("Alerts");
  await userEvent.click(screen.getByRole("button", { name: "Pair a phone" }));
  await codeIsThere();
});

test("home follows a match that somebody else answers", async () => {
  view.status = { ...view.status, phase: "matchFound" };
  await open();
  expect(cards()).toContain("Accept it on your phone or in League.");
  sendHome({ readyCheck: { answer: "accepted", remainingMs: 5000 } as League["readyCheck"] });
  expect(cards()).toContain("You accepted it. Now the others have to.");
});

// Phones

const two = () => {
  view.phones = [phone, { ...phone, id: "id-2", name: "Old tablet" }];
};
const page = () => screen.getByRole("main").textContent;

test("a new phone starts next to the ones there are", async () => {
  await open("Phones");
  await press(/^Pair another phone/);
  await codeIsThere();
});

test("the only phone shows how it is and each of its alerts", async () => {
  view.phones = [{ ...phone, alerts: { ...ALL, invites: false } }];
  await open("Phones");
  expect(page()).toContain("My phone");
  expect(page()).toContain("Connected");
  const alerts = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(alerts).toEqual(["Match found", "Lobby invites, off", "Your turn to ban or pick"]);
});

test("each of several phones says how it is and which alerts it gets", async () => {
  two();
  view.phones.push({ ...phone, id: "id-3", alerts: { ...ALL, turns: false } });
  view.phones.push({ ...phone, id: "id-4", alerts: null as never });
  await open("Phones");
  const [first, , some, none] = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(first).toBe("My phoneConnectedAll alerts");
  expect(some).toContain("Match found, Lobby invites");
  expect(none).toContain("Alerts are off");
});

test("a phone can get another name", async () => {
  await open("Phones");
  await press("Rename My phone");
  const box = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe("My phone");
  // All of it is selected, so typing starts over.
  await userEvent.keyboard("Kitchen{Enter}");
  expect(named("rename_phone")).toEqual([["rename_phone", { id: "id-1", name: "Kitchen" }]]);
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Rename My phone");
});

test("a name that stays the same or gets lost changes nothing", async () => {
  await open("Phones");
  await press("Rename My phone");
  await press("Save");
  await press("Rename My phone");
  await userEvent.keyboard("Kitchen{Escape}");
  await press("Rename My phone");
  await userEvent.clear(screen.getByRole("textbox"));
  await userEvent.keyboard("{Enter}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(named("rename_phone")).toEqual([]);
});

test("a name that could not be saved can be tried again", async () => {
  answers.set("rename_phone", () => Promise.reject("Varsel couldn't save this."));
  await open("Phones");
  await press("Rename My phone");
  await userEvent.keyboard("Kitchen{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("Varsel couldn't save this.");
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("Kitchen");
});

test("the alerts can be tried from the PC", async () => {
  let arrive = () => {};
  answers.set("try_alerts", () => new Promise<void>((done) => (arrive = done)));
  await open("Phones");
  await press("Send a test alert");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Send a test alert" });
  expect(button.disabled).toBe(true);
  await act(async () => arrive());
  expect(screen.getByRole("status").textContent).toContain("It's on its way to your phone.");
  expect(screen.getByRole("button", { name: "Sent" })).toBeTruthy();
});

test("a test alert that didn't go out says why", async () => {
  answers.set("try_alerts", () => Promise.reject("Your phone can't be reached."));
  await open("Phones");
  await press("Send a test alert");
  expect((await screen.findByRole("status")).textContent).toContain("Your phone can't be reached.");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send a test alert" }).disabled).toBe(
    false,
  );
});

test("without alerts there's nothing to try", async () => {
  view.phones = [{ ...phone, alerts: null as never }];
  await open("Phones");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send a test alert" }).disabled).toBe(
    true,
  );
  expect(page()).toContain("Turn them on first, then try one.");
});

test("the tabs say which page is open", async () => {
  await open();
  const tabs = () => within(screen.getByRole("navigation")).getAllByRole("button");
  expect(tabs().map((tab) => tab.textContent)).toEqual(["Home", "Phones", "Settings"]);
  const current = () => tabs().find((tab) => tab.getAttribute("aria-current"))?.textContent;
  expect(current()).toBe("Home");
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(current()).toBe("Settings");
  // Pairing belongs to the phones.
  act(() => listeners.get("pair")?.({ payload: null }));
  expect(current()).toBe("Phones");
});

test.each([
  ["leagueClosed", "connected", "none"],
  ["lobby", "connected", "teal"],
  ["matchFound", "connected", "gold"],
  ["matchFound", "connecting", "red"],
  ["inQueue", "full", "red"],
] as const)("the light in the logo is the same as in the tray: %s, %s", async (phase, relay, light) => {
  view.status = { ...view.status, phase, relay };
  await open();
  expect(document.querySelector("[data-light]")?.getAttribute("data-light")).toBe(light);
});

test("changes show up by themselves", async () => {
  await open("Phones");
  const lastSeen = Math.floor(Date.now() / 1000) - 3 * 60;
  send({ phones: [{ ...phone, connected: false, alerts: null, lastSeen }] });
  expect(page()).toContain("Last seen 3 minutes ago");
  expect(page()).toContain("Alerts are off");
});

test("removing a phone asks first", async () => {
  await open("Phones");
  await userEvent.click(screen.getByRole("button", { name: "Remove My phone" }));
  expect(named("remove_phone")).toEqual([]);
  expect(document.activeElement?.textContent).toBe("Keep");
  await userEvent.click(screen.getByRole("button", { name: "Keep" }));
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  // The keyboard carries on where it was.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove My phone");

  await userEvent.click(screen.getByRole("button", { name: "Remove My phone" }));
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(named("remove_phone")).toEqual([["remove_phone", { id: "id-1" }]]);
});

test("a phone that could not be removed says why", async () => {
  answers.set("remove_phone", () => {
    throw "Varsel couldn't save this.";
  });
  await open("Phones");
  await userEvent.click(screen.getByRole("button", { name: "Remove My phone" }));
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Varsel couldn't save this.");
});

test("without phones, the window opens on pairing", async () => {
  view.phones = [];
  await open();
  await codeIsThere();
});

test("the first phone's pairing stays on the screen until the player moves on", async () => {
  view.phones = [];
  await open();
  await codeIsThere();
  send({ pairing: { stage: "paired", phone: "id-1", name: "My phone" }, phones: [phone] });
  expect(screen.getByRole("status").textContent).toBe("Paired and connected");
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("In a lobby");
});

test("a phone can get its name right after pairing", async () => {
  await openPairing();
  await codeIsThere();
  send({ pairing: { stage: "paired", phone: "id-1", name: "My phone" } });
  await press("Rename My phone");
  await userEvent.keyboard("Kitchen{Enter}");
  expect(named("rename_phone")).toEqual([["rename_phone", { id: "id-1", name: "Kitchen" }]]);
  send({ pairing: { stage: "paired", phone: "id-1", name: "Kitchen" } });
  expect(await screen.findByText("Kitchen")).toBeTruthy();
});

test("pairing leads back to the phones", async () => {
  await openPairing();
  await userEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Phones" }));
  expect(title()).toBe("Your phones");
});

test("digits to compare come to the front from any page", async () => {
  await open("Settings");
  send({ pairing: { stage: "compare", id: 7, name: "Typed", digits: "0428" } });
  expect(digits()).toBe("0428");
  await userEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Phones" }));
  expect(digits()).toBeUndefined();
});

test("the tray can open the window on pairing", async () => {
  location.hash = "#pair";
  await open();
  await codeIsThere();
});

test("the tray can move an open window to pairing", async () => {
  await open();
  act(() => listeners.get("pair")?.({ payload: null }));
  await codeIsThere();
});

/** The ones to compare. */
function digits() {
  return document.querySelector(".box .numbers")?.textContent ?? undefined;
}

// Pairing

test("pairing shows a QR code, a code to type and the time left", async () => {
  await openPairing();
  await codeIsThere();
  const picture = screen.getByRole("img", { name: "QR code" });
  expect(picture.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  expect(screen.getByRole("timer").textContent).toBe("2:00");
  expect(named("start_pairing")).toHaveLength(1);
});

test("the time left counts down", async () => {
  await openPairing();
  const timer = await screen.findByRole("timer");
  expect(timer.textContent).toBe("2:00");
  await waitFor(() => expect(timer.textContent).toBe("1:59"), { timeout: 2000 });
});

test("the digits wait for an answer", async () => {
  await openPairing();
  await codeIsThere();
  send({ pairing: { stage: "compare", id: 7, name: "Typed", digits: "0428" } });
  expect(digits()).toBe("0428");
  expect(typed()).toBeUndefined();
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(named("approve_pairing")).toEqual([["approve_pairing", { id: 7, same: true }]]);
});

test("a screen reader hears about the digits, and Enter doesn't approve them", async () => {
  await open();
  send({ pairing: { stage: "compare", id: 7, name: "Typed", digits: "0428" } });
  expect(document.activeElement?.textContent).toBe("Same digits on your phone?");
  await userEvent.keyboard("{Enter}");
  expect(named("approve_pairing")).toEqual([]);
});

test("in champion select, home sends the player to the phone or League", async () => {
  await open();
  send({ status: { ...view.status, phase: "champSelect" } });
  expect(screen.getByText("Follow it on your phone or in League.")).toBeTruthy();
});

test("digits that differ are refused", async () => {
  await openPairing();
  send({ pairing: { stage: "compare", id: 7, name: "Typed", digits: "0428" } });
  await userEvent.click(screen.getByRole("button", { name: "Refuse" }));
  expect(named("approve_pairing")).toEqual([["approve_pairing", { id: 7, same: false }]]);
});

test("a window opened to compare the digits doesn't start over", async () => {
  view.pairing = { stage: "compare", id: 7, name: "Typed", digits: "0428" };
  await open();
  expect(digits()).toBe("0428");
  expect(named("start_pairing")).toEqual([]);
});

test("a window opened to compare shows how it ended", async () => {
  view.pairing = { stage: "compare", id: 7, name: "Typed", digits: "0428" };
  await open();
  send({ pairing: { stage: "paired", phone: "id-9", name: "Typed" } });
  expect(screen.getByText("Typed")).toBeTruthy();
  // It hasn't come back by itself yet.
  expect(screen.getByRole("status").textContent).toBe("Paired");
});

test("a window opened to compare can go on with a new code", async () => {
  view.pairing = { stage: "compare", id: 7, name: "Typed", digits: "0428" };
  await open();
  send({ pairing: { stage: "refused" } });
  expect(screen.getByText("The phone wasn't paired")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Make a new code" }));
  send({});
  await codeIsThere();
});

test("a window opened to compare gets a new code if the phone goes away", async () => {
  view.pairing = { stage: "compare", id: 7, name: "Typed", digits: "0428" };
  await open();
  send({ pairing: { stage: "open" } });
  await codeIsThere();
});

test("another phone's digits get buttons of their own", async () => {
  await openPairing();
  send({ pairing: { stage: "compare", id: 7, name: "Typed", digits: "0428" } });
  const approve = screen.getByRole("button", { name: "Approve" });
  send({ pairing: { stage: "compare", id: 8, name: "Typed", digits: "1177" } });
  await userEvent.click(approve);
  expect(named("approve_pairing")).toEqual([]);
});

test.each([
  [{ stage: "expired" }, "This code has expired"],
  [{ stage: "refused" }, "The phone wasn't paired"],
  [{ stage: "tooManyTries" }, "Too many wrong tries"],
  [{ stage: "notSaved" }, "Varsel couldn't save the phone"],
] as const)("the end of a pairing is explained: %o", async (pairing, title) => {
  await openPairing();
  await codeIsThere();
  send({ pairing });
  expect(within(screen.getByRole("status")).getByText(title)).toBeTruthy();
  expect(typed()).toBeUndefined();
  await userEvent.click(screen.getByRole("button", { name: "Make a new code" }));
  expect(named("start_pairing")).toHaveLength(2);
});

test("with too many phones, the next step is the list of phones", async () => {
  await openPairing();
  await codeIsThere();
  send({ pairing: { stage: "tooManyPhones" } });
  const status = within(screen.getByRole("status"));
  expect(status.getByText("You already have 20 phones")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Show my phones" }));
  expect(screen.getByRole("heading", { name: "Your phones" })).toBeTruthy();
});

test("a code that could not be made says why", async () => {
  answers.set("start_pairing", () => {
    throw "Varsel isn't connected.";
  });
  await openPairing();
  expect((await screen.findByRole("alert")).textContent).toBe("Varsel isn't connected.");
  expect(screen.getByRole("button", { name: "Make a new code" })).toBeTruthy();
});

// Settings

const box = (name: string) => screen.getByRole<HTMLInputElement>("switch", { name });

test("starting with Windows can be switched", async () => {
  answers.set("set_autostart", () => true);
  await open("Settings");
  expect(box("Start with Windows").checked).toBe(false);
  await userEvent.click(box("Start with Windows"));
  expect(named("set_autostart")).toEqual([["set_autostart", { on: true }]]);
  expect(box("Start with Windows").checked).toBe(true);
});

test.each([
  ["Start minimized in tray", "startInTray"],
  ["Minimize to tray", "closeToTray"],
  ["Phone control", "phoneControl"],
  ["Hardware acceleration", "hardware"],
  ["Animations", "animations"],
  ["Performance tweaks", "performance"],
  ["Surveys", "surveys"],
] as const)("%s can be switched off", async (name, key) => {
  answers.set("set_switch", () => ({ ...SWITCHES, [key]: false }));
  await open("Settings");
  expect(box(name).checked).toBe(true);
  const before = box(name).closest("label")?.textContent;
  await userEvent.click(box(name));
  expect(named("set_switch")).toEqual([["set_switch", { switch: key, on: false }]]);
  expect(box(name).checked).toBe(false);
  // The line under the name says what that means.
  expect(box(name).closest("label")?.textContent).not.toBe(before);
});

test("a switch that didn't work stays where it was", async () => {
  answers.set("set_autostart", () => {
    throw "Windows didn't allow this.";
  });
  await open("Settings");
  await userEvent.click(box("Start with Windows"));
  expect((await screen.findByRole("alert")).textContent).toBe("Windows didn't allow this.");
  expect(box("Start with Windows").checked).toBe(false);
});

const news = (update: Settings["update"]) =>
  act(() => listeners.get("update")?.({ payload: update }));

test("the line about updates says how it's going", async () => {
  await open("Settings");
  const line = () => screen.getByRole("status").textContent;
  expect(line()).toBe("Up to date");
  await press("Check for updates");
  expect(named("check_update")).toHaveLength(1);
  news({ state: "checking" });
  expect(line()).toBe("Checking");
  expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
  news({ state: "waiting", version: "0.2.0" });
  expect(line()).toBe("Version 0.2.0 comes after your game");
  news({ state: "loading", version: "0.2.0" });
  expect(line()).toBe("Getting version 0.2.0");
  news({ state: "failed" });
  expect(line()).toBe("Couldn't check for updates");
  expect(screen.getByRole("button", { name: "Check for updates" })).toBeTruthy();
  news({ state: "never" });
  expect(line()).toBe("This is a test build");
  expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
});

test("a new version waits for the player, and never gets in the way of a match", async () => {
  settings.update = { state: "ready", version: "0.2.0" };
  view.status = { ...view.status, phase: "inQueue" };
  await open("Settings");
  const restart = () => screen.getByRole<HTMLButtonElement>("button", { name: "Restart" });
  expect(restart().disabled).toBe(true);
  send({ status: { ...view.status, phase: "lobby" } });
  await userEvent.click(restart());
  expect(named("install_update")).toHaveLength(1);
});

test("the window comes back to the settings after it had to open again", async () => {
  location.hash = "#settings";
  await open();
  expect(title()).toBe("Settings");
});

// About

const openAbout = async () => {
  await open("Settings");
  await press("About");
};

test("about shows the license and how private Varsel is", async () => {
  await openAbout();
  expect(title()).toBe("About Varsel");
  const terms = "can't change it, share copies of it or make money from it";
  const note = await screen.findByText(terms, { exact: false });
  expect(note.textContent).toContain("free, even on a stream that earns you money");
  expect(screen.queryByText(/open source|free software/i)).toBeNull();
  expect(screen.getByText(/no accounts, ads or tracking/)).toBeTruthy();
  await userEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Settings" }));
  expect(title()).toBe("Settings");
});

test("about shows Riot's notice and the version", async () => {
  await openAbout();
  expect(screen.getByText("Version 0.1.0")).toBeTruthy();
  expect(
    screen.getByText(
      "Varsel isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot " +
        "Games or anyone officially involved in producing or managing Riot Games properties. " +
        "Riot Games, and all associated properties are trademarks or registered trademarks of " +
        "Riot Games, Inc.",
    ),
  ).toBeTruthy();
});

test("what's new has its own way in, and marks the version that runs", async () => {
  await open("Settings");
  await press("What's new");
  const list = screen.getByRole("region", { name: "What's new" });
  expect(list.textContent).toContain("Version 0.1.0You have this");
});

test("the source code opens in the browser, and About stays where it is", async () => {
  await openAbout();
  await press("Source code");
  expect(named("open_source")).toHaveLength(1);
  expect(screen.getByText("Version 0.1.0")).toBeTruthy();
  expect(screen.getByText(/no accounts, ads or tracking/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("about says so when the browser doesn't open", async () => {
  answers.set("open_source", () => {
    throw "Varsel couldn't open your browser.";
  });
  await openAbout();
  await press("Source code");
  expect((await screen.findByRole("alert")).textContent).toBe("Varsel couldn't open your browser.");
  // It's gone after the next try works.
  answers.delete("open_source");
  await press("Source code");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("the licenses of the packages inside are all there", async () => {
  await openAbout();
  await press("Licenses");
  const list = within(screen.getByRole("region", { name: "Licenses" }));
  expect(await list.findByText(/^Varsel is made with/)).toBeTruthy();
  expect(list.getByText(/^tauri 2\./)).toBeTruthy();
  expect(list.getByRole("heading", { name: "Pictures from League" })).toBeTruthy();
  expect(list.getByText(/^The lane icons/)).toBeTruthy();
});

// Movement

test("a page comes in from the side its name is on", async () => {
  await open();
  const from = () => document.querySelector("main")?.dataset.from;
  expect(from()).toBeUndefined();
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(from()).toBe("right");
  await userEvent.click(screen.getByRole("button", { name: "Phones" }));
  expect(from()).toBe("left");
  await press(/^Pair another phone/);
  expect(from()).toBe("right");
});

test("nothing keeps moving during a game", async () => {
  await open();
  const still = () => document.querySelector("main")?.dataset.still;
  expect(still()).toBeUndefined();
  send({ status: { ...view.status, phase: "inGame", playing: true } });
  expect(still()).toBe("true");
  // League can close its client while the game runs.
  send({ status: { ...view.status, phase: "leagueClosed", playing: true } });
  expect(still()).toBe("true");
});

test("nothing keeps moving while other windows cover this one", async () => {
  await open();
  const still = () => document.querySelector("main")?.dataset.still;
  const cover = (payload: boolean) => act(() => listeners.get("covered")?.({ payload }));
  cover(true);
  expect(still()).toBe("true");
  cover(false);
  expect(still()).toBeUndefined();
});

test("it goes on moving during a game without the performance tweaks", async () => {
  settings.switches = { ...SWITCHES, performance: false };
  view.status = { ...view.status, phase: "inGame", playing: true };
  await open();
  expect(document.querySelector("main")?.dataset.still).toBeUndefined();
});

test("without animations everything stands still, and with them it moves again", async () => {
  settings.switches = { ...SWITCHES, animations: false };
  answers.set("set_switch", () => SWITCHES);
  await open("Settings");
  const calm = () => document.documentElement.hasAttribute("data-calm");
  expect(calm()).toBe(true);
  await userEvent.click(box("Animations"));
  expect(calm()).toBe(false);
});

const opener = () => screen.getByRole<HTMLButtonElement>("button", { name: "Open League" });

const openClosed = async () => {
  view.status = { ...view.status, phase: "leagueClosed" };
  await open();
};

test("the Riot Client opens from Home, and the player clicks Play there", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await openClosed();
  expect(screen.getByText("Opens League's page in the Riot Client.")).toBeTruthy();
  await press("Open League");
  expect(named("open_league")).toHaveLength(1);
  expect(screen.getByText("Click Play in the Riot Client")).toBeTruthy();
  expect(opener().disabled).toBe(true);
  // If League never comes, the player can try again.
  act(() => void vi.advanceTimersByTime(91_000));
  expect(opener().disabled).toBe(false);
});

test("another page doesn't make Home forget that League was asked for", async () => {
  await openClosed();
  await press("Open League");
  await press("Phones");
  await press("Home");
  expect(screen.getByText("Click Play in the Riot Client")).toBeTruthy();
  expect(opener().disabled).toBe(true);
});

test("League can be opened again right after it closes", async () => {
  await openClosed();
  await press("Open League");
  send({ status: { ...view.status, phase: "noLobby" } });
  send({ status: { ...view.status, phase: "leagueClosed" } });
  expect(opener().disabled).toBe(false);
});

test("League that can't be opened says why", async () => {
  answers.set("open_league", () => Promise.reject("Varsel couldn't find League on this PC."));
  await openClosed();
  await press("Open League");
  expect(await screen.findByText("Varsel couldn't find League on this PC.")).toBeTruthy();
  expect(opener().disabled).toBe(false);
});
