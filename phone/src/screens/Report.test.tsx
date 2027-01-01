import { act, fireEvent, screen, within } from "@testing-library/react";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lineDown, lineUp } from "../connection/commands";
import { logPiece } from "../connection/pcLog";
import { setVarsel } from "../connection/store";
import { forgetLog, note } from "../log";
import { backMs } from "../report";
import { Desk, lobby } from "../testing/desk";
import { heading, open, shut, tap } from "../testing/open";
import { button, sheet, text } from "../testing/show";
import { forgetDraft } from "./Report";

const desk = new Desk("Desk PC");
const about = {
  varsel: "0.1.0",
  system: "Windows 11",
  league: "16.25.1.1",
  mode: "Ranked Flex",
  phone: null,
  now: Date.now(),
};

/** The PC answers with this log. */
const answering = (asked = (_backMs: number) => {}) =>
  lineUp((message) => {
    if (message.type !== "log") return;
    asked(message.backMs);
    const now = Date.now();
    const found = { at: now - 60_000, kind: "league", text: "Match found" };
    const pack = gzipSync(`${JSON.stringify({ ...about, now })}\n${JSON.stringify(found)}\n`);
    const bytes = pack.toString("base64");
    setTimeout(() => logPiece({ type: "log", piece: 0, pieces: 1, bytes }));
  });

beforeEach(async () => {
  forgetDraft();
  await open({ pcs: [desk.pc], asked: true });
  forgetLog();
  note("app", { text: "Varsel opened on the phone" });
  act(() => setVarsel({ status: "live", state: lobby }));
  await tap("Settings");
  // Without an answer from the PC, it waits for a while.
  lineDown();
  await tap("Report a problem");
});

afterEach(() => {
  lineDown();
  shut();
});

const box = () => screen.getByLabelText<HTMLTextAreaElement>("What happened?");
const write = (said: string) => fireEvent.change(box(), { target: { value: said } });

/** Once the log is there. Not `waitFor`, which can't wait for what the browser unpacks. */
const settled = () =>
  vi.waitFor(async () => {
    await act(async () => {});
    expect(button("Copy the report")?.disabled).toBe(false);
  });

/** Opens it again, now with a PC that answers. */
async function answered() {
  await tap("Back");
  answering();
  await tap("Report a problem");
  await settled();
}

const zipSheet = async () => {
  await tap("What's in the zip");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(text()).toContain("The last 30 minutes of the log");
  });
};

test("the report has the player's words, the PC's part and the phone's part", async () => {
  await answered();
  write("Accept did nothing.");
  await zipSheet();
  expect(sheet()).toBe("What's in the zip");
  for (const part of [
    "Accept did nothing.",
    "Varsel 0.1.0, Windows 11",
    "Patch 26.25, Ranked Flex",
    "Match found",
    "Varsel opened on the phone",
    "log.jsonl",
  ]) {
    expect(screen.getByRole("region", { name: "Your report" }).textContent).toContain(part);
  }
});

test("it can be sent without a look at the zip, but not without words", async () => {
  await answered();
  expect(button("Send on GitHub")?.disabled).toBe(true);
  write("  ");
  expect(button("Send on GitHub")?.disabled).toBe(true);
  write("Accept did nothing.");
  expect(button("Send on GitHub")?.disabled).toBe(false);
});

test("without the PC, the phone's part is enough", async () => {
  act(() => setVarsel({ status: "lost" }));
  lineDown();
  await settled();
  expect(text()).toContain("Your PC isn't connected");
  expect(text()).toContain("The report only has this phone's part of the log.");
  write("It's gone.");
  expect(button("Send on GitHub")?.disabled).toBe(false);
  await zipSheet();
  expect(text()).toContain("Varsel opened on the phone");
});

test("the PC's part comes along once the PC is back", async () => {
  act(() => setVarsel({ status: "lost" }));
  await settled();
  answering();
  act(() => setVarsel({ status: "live" }));
  await settled();
  expect(text()).not.toContain("Your PC isn't connected");
  await zipSheet();
  expect(text()).toContain("Varsel 0.1.0, Windows 11");
});

test("when it happened is up to the player", async () => {
  await answered();
  const asked = vi.fn();
  answering(asked);
  await tap("Earlier today");
  expect(button("Earlier today")?.getAttribute("aria-pressed")).toBe("true");
  await tap("Before today");
  expect(asked).toHaveBeenCalledTimes(2);
  expect(asked).toHaveBeenLastCalledWith(backMs("before"));
  await tap("What's in the zip");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(text()).toContain("The log of the last 7 days");
  });
});

test("the player's words outlive a match that closes Settings", async () => {
  write("Half a sen");
  await tap("Back");
  expect(heading()).toBe("Settings");
  expect(document.activeElement).toBe(button("Report a problem"));
  await tap("Report a problem");
  expect(box().value).toBe("Half a sen");
});

test("GitHub only opens after a warning, with nothing of the report in its address", async () => {
  URL.createObjectURL = () => "blob:zip";
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await answered();
  write("Accept did nothing.");
  await tap("Send on GitHub");
  expect(sheet()).toBe("Send it on GitHub");
  expect(text()).toContain("anyone can read what you post there");
  const link = await screen.findByRole<HTMLAnchorElement>("link", { name: "Save and open" });
  expect(link.href).toContain("https://github.com/T7SEN/varsel/issues/new?template=problem.yml");
  expect(link.href).not.toContain("Accept");
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link);
  expect(saved).toHaveBeenCalledOnce();
});

test("it can be sent from the look at the zip, too", async () => {
  await answered();
  write("Accept did nothing.");
  await zipSheet();
  const inSheet = within(screen.getByRole("dialog"));
  await act(async () => inSheet.getByRole("button", { name: "Send on GitHub" }).click());
  expect(sheet()).toBe("Send it on GitHub");
});

test("the zip can be saved without GitHub", async () => {
  URL.createObjectURL = () => "blob:zip";
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await answered();
  await tap("Save the zip");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(saved).toHaveBeenCalledOnce();
    expect(screen.getByText("Saved")).toBeTruthy();
  });
});

test("Copy says that it worked, or that it didn't", async () => {
  await answered();
  write("Accept did nothing.");
  const writeText = vi.fn(async (_: string) => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  await tap("Copy the report");
  expect(writeText.mock.calls[0]?.[0]).toContain("Match found");
  expect(screen.getByText("Copied")).toBeTruthy();
  writeText.mockRejectedValue(new Error("no"));
  await tap("Copy the report");
  expect(screen.getByText("Didn't work")).toBeTruthy();
});
