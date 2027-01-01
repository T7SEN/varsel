import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { forgetDraft } from "./Report";

const { calls, answers } = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  answers: new Map<string, () => unknown>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: unknown) => {
    calls.push([name, args]);
    return answers.get(name)?.();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));

const ALERTS = { matchFound: true, invites: true, turns: true };
const phone = { varsel: "0.1.0", browser: "Chrome", system: "Android" };
const named = (name: string) => calls.filter(([call]) => call === name).map(([, args]) => args);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const heading = () => screen.queryAllByRole("heading", { level: 2 })[0]?.textContent;
const ready = () => waitFor(() => expect(button("Save zip").disabled).toBe(false));

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  forgetDraft();
  location.hash = "";
  const status = { phase: "lobby", relay: "connected", phonesConnected: 0, awake: false };
  const paired = { id: "id-1", name: "My phone", connected: false, alerts: ALERTS, lastSeen: null };
  answers.set("get_view", () => ({ status, phones: [paired], pairing: null }));
  answers.set("get_settings", () => ({
    autostart: false,
    switches: { hardware: true, animations: true, performance: true },
    version: "0.1.0",
    update: { state: "never" },
    survey: false,
  }));
  answers.set("get_log", () => {
    const now = Date.now();
    const versions = { varsel: "0.1.0", system: "Windows 11", league: "16.25.1" };
    const about = { ...versions, mode: null, phone, now };
    const lines = [
      about,
      { at: now - 60_000, kind: "league", text: "Match found" },
      { at: now - 50_000, kind: "tap", text: "Accept tapped on the phone", from: "phone", id: "a" },
    ];
    const bytes = gzipSync(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    return Uint8Array.from(bytes).buffer;
  });
  answers.set("save_report", () => "varsel-report (2).zip");
});
afterEach(cleanup);

const open = async () => {
  render(<App />);
  await screen.findByRole("navigation");
};

const openReport = async () => {
  await open();
  await press("Settings");
  await press("Report a problem");
  await ready();
};

test("the report grows with every word, and has what the phone did too", async () => {
  await openReport();
  const [tab] = screen.getAllByRole("button", { name: "Settings" });
  expect(tab?.getAttribute("aria-current")).toBe("page");
  expect(button("Send on GitHub").disabled).toBe(true);
  const report = () => screen.getByRole("region", { name: "Your report" }).textContent;
  await press(/^What's in the zip/);
  expect(report()).toContain("Your words go here.");
  await press(/^Describe it/);
  await userEvent.type(screen.getByLabelText("What happened?"), "It beeped.");
  await press(/^What's in the zip/);
  expect(report()).toContain("It beeped.");
  expect(report()).toContain("Varsel 0.1.0, Chrome on Android");
  expect(report()).toContain("Accept tapped on the phone");
  expect(button("Send on GitHub").disabled).toBe(false);
});

test("another time gets another part of the log", async () => {
  await openReport();
  expect(named("get_log")).toEqual([{ backMs: 30 * 60_000 }]);
  await press("Before today");
  await waitFor(() => expect(named("get_log")).toHaveLength(2));
  expect(named("get_log")[1]).toEqual({ backMs: 7 * 24 * 60 * 60_000 });
  await press(/^What's in the zip/);
  expect(await screen.findByText("The log of the last 7 days")).toBeTruthy();
});

test("nothing can be saved while the log is for another time", async () => {
  await openReport();
  const log = answers.get("get_log");
  let arrive = () => {};
  const waits = new Promise<void>((resolve) => void (arrive = resolve));
  answers.set("get_log", () => waits.then(() => log?.()));
  await press("Before today");
  expect(button("Save zip").disabled).toBe(true);
  arrive();
  await ready();
});

test("sending saves the zip and opens the form, after a warning", async () => {
  await openReport();
  await userEvent.type(screen.getByLabelText("What happened?"), "It beeped.");
  await press("Send on GitHub");
  expect(heading()).toBe("Send it on GitHub");
  expect(named("open_form")).toEqual([]);
  await press("Save and open");
  await waitFor(() => expect(heading()).toBe("What happened?"));
  const [zip] = named("save_report") as Uint8Array[];
  expect(String.fromCharCode(...(zip ?? []).slice(0, 2))).toBe("PK");
  const [{ fields }] = named("open_form") as [{ fields: string }];
  expect(fields).toContain("template=problem.yml&when=Just+now");
  expect(fields).not.toContain("beeped");
  const where = () => screen.getByRole("status").textContent;
  expect(where()).toBe("Saved in your Downloads foldervarsel-report (2).zip");
  // The same report doesn't have to be there twice.
  await press("Save zip");
  expect(await screen.findByRole("button", { name: "Saved" })).toBeTruthy();
  expect(named("save_report")).toHaveLength(1);
  // Another word makes it another report.
  await userEvent.type(screen.getByLabelText("What happened?"), " Twice.");
  expect(where()).toBe("Only on your PCNobody gets it until you send it.");
});

test("a full disk is no surprise", async () => {
  answers.set("save_report", () => Promise.reject("Varsel couldn't save the report."));
  await openReport();
  await press("Save zip");
  expect((await screen.findByRole("alert")).textContent).toBe("Varsel couldn't save the report.");
  expect(button("Save zip")).toBeTruthy();
});

test("after a crash, Home offers a report until it's answered", async () => {
  answers.set("get_crash", () => Date.now() - 1000);
  await open();
  expect((await screen.findByText(/^Varsel had to restart at \d\d:\d\d$/)).tagName).toBe("B");
  await press("Not now");
  expect(screen.queryByText(/had to restart/)).toBeNull();
  expect(named("forget_crash")).toHaveLength(1);
});

test("a report about a crash starts with the right time", async () => {
  answers.set("get_crash", () => Date.now() - 3 * 24 * 60 * 60_000);
  await open();
  expect(await screen.findByText(/^Varsel had to restart on \w+ \d+ at \d\d:\d\d$/)).toBeTruthy();
  await press("See the report");
  await ready();
  expect(button("Before today").getAttribute("aria-pressed")).toBe("true");
  const box = screen.getByLabelText<HTMLTextAreaElement>("What happened?");
  expect(box.value).toBe("Varsel closed by itself and had to restart.");
  expect(button("Send on GitHub").disabled).toBe(false);
});
