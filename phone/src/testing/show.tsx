import { act, cleanup, render, screen } from "@testing-library/react";
import { App } from "../App";
import { forgetCommands, lineUp, stateShown } from "../connection/commands";
import { type VarselStore, resetVarsel, setVarsel } from "../connection/store";
import { forgetKept } from "../kept";
import type { PhoneMsg } from "../protocol/generated/PhoneMsg";
import type { RemoteState } from "../protocol/generated/RemoteState";

/** What the phone sent to the PC. */
export const said: PhoneMsg[] = [];

/** Opens the app with this on the PC. */
export function show(state: RemoteState | null, rest: Partial<VarselStore> = {}, onPair = () => {}) {
  said.length = 0;
  setVarsel({ status: "live", state, receivedAt: performance.now() });
  if (state) stateShown(state);
  setVarsel(rest);
  lineUp((message) => said.push(message));
  return render(<App pc={{ name: "Desk PC" }} onPair={onPair} />);
}

/** Leaves nothing for the next test. */
export function close() {
  cleanup();
  forgetCommands();
  forgetKept();
  resetVarsel();
}

/** Something new from the PC, the way the connection takes it in. */
export const change = (varsel: Partial<VarselStore>) =>
  act(() => {
    setVarsel(varsel);
    if (varsel.state) stateShown(varsel.state);
  });

/** All text on screen, in order. */
export const text = () => document.body.textContent ?? "";

export const button = (name: string) => screen.queryByRole<HTMLButtonElement>("button", { name });

/** The name of the sheet that is open. */
export const sheet = () => screen.queryByRole("dialog")?.getAttribute("aria-label");

export const titles = () => screen.getAllByRole("heading").map((title) => title.textContent);
