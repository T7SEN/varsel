import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import { getVarsel } from "../connection/store";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby, modes } from "../testing/desk";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

const open: RemoteState = {
  ...inPhase("noLobby"),
  league: { version: "", modes },
  actions: { lobbyMode: "ready" },
};

const chooser = () => fireEvent.click(button("Choose a mode") as HTMLElement);
const mode = (name: RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

test("without a lobby, the player can choose a mode", () => {
  show(open);
  expect(titles()).toEqual(["What are you playing?"]);
  chooser();
  expect(sheet()).toBe("Choose a mode");
  fireEvent.click(button("Close") as HTMLElement);
  expect(sheet()).toBeUndefined();
});

test("each section lists its modes, and an unknown mode keeps League's name", () => {
  show(open);
  chooser();
  const sections = screen.getAllByRole("region").map((section) => [
    section.getAttribute("aria-label"),
    ...within(section)
      .getAllByRole("button")
      .map((mode) => mode.textContent),
  ]);
  expect(sections).toEqual([
    ["Summoner's Rift", "SwiftplayPick early", "Draft PickNormal", "Ranked Solo/DuoUp to 2"],
    ["ARAM", "ARAMAll random"],
    ["More modes", "ArenaTeams of 3", "Nexus Rush"],
  ]);
});

test("choosing a mode sends it once and shows it opening", () => {
  show(open);
  chooser();
  fireEvent.click(mode(/^Swiftplay/));
  expect(mode(/^Swiftplay/).textContent).toBe("SwiftplayOpening");
  fireEvent.click(mode(/^ARAM/));
  expect(mode(/^ARAM/).disabled).toBe(true);
  expect(said).toMatchObject([
    { type: "command", action: "lobbyMode", value: 480, moment: "noLobby-1" },
  ]);
  // The lobby can be there before the PC says that it worked.
  change({ state: lobby });
  act(() => answered(getVarsel().pending?.id ?? "", { type: "confirmed" }));
  expect(titles()[0]).toBe("Ranked Solo/Duo");
  expect(sheet()).toBeUndefined();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a mode that didn't open says so and can be tried again", () => {
  show(open);
  chooser();
  fireEvent.click(mode(/^ARAM/));
  act(() => vi.advanceTimersByTime(10_000));
  expect(titles()).toEqual(["What are you playing?"]);
  expect(text()).toContain("League hasn't changed the mode. Check your PC.");
  chooser();
  expect(sheet()).toBe("Choose a mode");
  expect(mode(/^ARAM/).disabled).toBe(false);
});

test("without modes to choose from, the lobby has to be made on the PC", () => {
  show({ ...open, actions: { lobbyMode: "notNow" } });
  expect(titles()).toEqual(["No lobby yet"]);
  expect(button("Choose a mode")).toBeNull();
  close();
  show({ ...open, actions: { lobbyMode: "offThisPatch" } });
  expect(titles()).toEqual(["No lobby yet"]);
  expect(text()).toContain("Changing the mode doesn't work on this patch");
});
