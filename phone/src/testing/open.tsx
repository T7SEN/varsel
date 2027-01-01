import { act, fireEvent, render, screen } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import { Varsel } from "../Varsel";
import { type PairedPc, savePc } from "../connection/keys";
import { stopLink } from "../connection/link";
import { listenForAlerts, takeMatchLink } from "../connection/matchLink";
import { takeInvite } from "../setup/invite";
import { Identity } from "../wasm/varsel_wasm";
import { Line, lines } from "./desk";
import { button, close } from "./show";

/** Opens the whole app at this address, as `main.tsx` does. */
export async function open({ hash = "", pcs = [] as PairedPc[], asked = false } = {}) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("WebSocket", Line);
  lines.length = 0;
  localStorage.clear();
  if (asked) localStorage.setItem("asked", "yes");
  for (const pc of pcs) await savePc(pc);
  history.replaceState(null, "", `/${hash}`);
  const me = Identity.generate();
  listenForAlerts();
  const alert = takeMatchLink();
  render(<Varsel me={me} saved={pcs} link={takeInvite()} alert={alert} />);
  return me;
}

export function shut() {
  close();
  stopLink();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export async function tap(name: string) {
  const found = button(name) ?? screen.queryByRole("switch", { name });
  if (!found) throw new Error(`there's no "${name}" button on: ${document.body.textContent}`);
  await act(async () => void fireEvent.click(found));
}

export const heading = () => screen.queryByRole("heading", { level: 1 })?.textContent;

/** A new phone, once it says that Varsel is on the PC. */
export async function openScanner() {
  const me = await open();
  await choose("Yes, pair this phone");
  return me;
}

/** Taps one of the large answers, by its first line. */
export async function choose(name: string) {
  const answer = screen.getByRole("button", { name: new RegExp(`^${name}`) });
  await act(async () => void fireEvent.click(answer));
}
