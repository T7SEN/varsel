import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered, stateShown } from "../connection/commands";
import { applyChange, getVarsel } from "../connection/store";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { ReceivedView } from "../protocol/generated/ReceivedView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby, modes } from "../testing/desk";
import { button, change, close, said, sheet, show, text, titles } from "../testing/show";

const from = (name: string, queue = 420, mode = "Ranked Solo/Duo"): ReceivedView => ({
  id: `from-${name}`,
  player: name.length.toString(),
  name,
  icon: null,
  queue,
  mode,
  canAccept: true,
});
const canAnswer = { inviteAccept: "ready", inviteDecline: "ready", lobbyMode: "ready" } as const;
const home = (...received: ReceivedView[]): RemoteState => ({
  ...inPhase("noLobby"),
  league: { version: "", modes },
  actions: canAnswer,
  received,
});
const inLobby = (...received: ReceivedView[]): RemoteState => ({
  ...lobby,
  actions: { ...lobby.actions, ...canAnswer },
  received,
});

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const answer = (outcome: Parameters<typeof answered>[1]) =>
  act(() => answered(getVarsel().pending?.id ?? "", outcome));
const settle = () => act(() => vi.advanceTimersByTime(500));
const alert = () => screen.queryByRole("alert")?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  close();
  localStorage.clear();
  vi.useRealTimers();
});

test("an invite takes the whole screen when there's no lobby", () => {
  show(home(from("Kestrel")));
  expect(titles()).toEqual(["Kestrel invited you"]);
  expect(text()).toContain("Ranked Solo/Duo, Summoner's Rift");
  settle();
  tap(/^Accept/);
  expect(said).toMatchObject([
    { type: "command", action: "inviteAccept", value: "from-Kestrel", moment: "noLobby-1" },
  ]);
  expect(button("Accepting")?.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Decline/ }).disabled).toBe(true);
});

test("a tap meant for what was there before the invite does nothing", () => {
  show(home());
  act(() => applyChange({ type: "received", value: [from("Kestrel")] }));
  act(() => vi.advanceTimersByTime(499));
  tap(/^Accept/);
  tap(/^Decline/);
  expect(said).toEqual([]);
  act(() => vi.advanceTimersByTime(1));
  tap(/^Decline/);
  expect(said).toMatchObject([{ action: "inviteDecline", value: "from-Kestrel" }]);
});

test("a tap meant for an invite does nothing on what comes after it", () => {
  localStorage.setItem(
    "favorites",
    JSON.stringify([{ queue: 450, name: "ARAM", section: "aram", lanes: null }]),
  );
  show(home(from("Kestrel")));
  settle();
  act(() => applyChange({ type: "received", value: [] }));
  tap(/^ARAM/);
  tap("Choose a mode");
  expect(said).toEqual([]);
  expect(titles()[0]).toBe("What are you playing?");
  settle();
  tap(/^ARAM/);
  expect(said).toMatchObject([{ action: "lobbyMode", value: 450 }]);
});

test("another invite moves the others, so the buttons wait again", () => {
  show(home(from("Kestrel"), from("Pip")));
  settle();
  act(() => applyChange({ type: "received", value: [from("Pip"), from("Juniper")] }));
  tap(/^Accept, Pip/);
  expect(said).toEqual([]);
  settle();
  tap(/^Accept, Pip/);
  expect(said).toMatchObject([{ action: "inviteAccept", value: "from-Pip" }]);
});

test("the invite stays on screen until their lobby is open", () => {
  show(home(from("Kestrel")));
  settle();
  tap(/^Accept/);
  // League takes it off its list as soon as it's accepted.
  act(() => applyChange({ type: "received", value: [] }));
  expect(titles()).toEqual(["Kestrel invited you"]);
  // That can take as long as opening a lobby.
  act(() => vi.advanceTimersByTime(9_900));
  expect(titles()).toEqual(["Kestrel invited you"]);
  act(() => vi.advanceTimersByTime(100));
  expect(titles()).toEqual(["What are you playing?"]);
  expect(alert()).toBe("League hasn't opened their lobby. Check your PC.");
});

test("a declined invite goes away without a word", () => {
  show(home(from("Kestrel")));
  settle();
  tap(/^Decline/);
  act(() => applyChange({ type: "received", value: [] }));
  answer({ type: "confirmed" });
  expect(titles()).toEqual(["What are you playing?"]);
  expect(alert()).toBeUndefined();
});

test("a decline that didn't work can be tried again", () => {
  show(home(from("Kestrel")));
  settle();
  tap(/^Decline/);
  act(() => vi.advanceTimersByTime(2_000));
  expect(titles()).toEqual(["Kestrel invited you"]);
  expect(alert()).toBe("League hasn't declined the invite. Check your PC.");
  tap(/^Decline/);
  expect(said).toHaveLength(2);
});

test("an invite that League took back says whom to ask", () => {
  show(home(from("Kestrel")));
  settle();
  tap(/^Accept/);
  act(() => applyChange({ type: "received", value: [] }));
  answer({ type: "refused", reason: "inviteGone" });
  expect(titles()).toEqual(["What are you playing?"]);
  expect(alert()).toBe("That invite is goneAsk Kestrel for a new one.");
  // Nobody needs to know that about one they didn't want.
  close();
  show(home(from("Kestrel")));
  settle();
  tap(/^Decline/);
  answer({ type: "refused", reason: "inviteGone" });
  expect(alert()).toBeUndefined();
});

test("several invites are listed, and the player can choose a mode instead", () => {
  show(home(from("Kestrel"), from("Juniper", 450, "ARAM"), from("Pip", 1, "Something new")));
  expect(titles()).toEqual(["3 invites"]);
  const cards = screen.getAllByRole("listitem").map((card) => card.textContent);
  expect(cards).toEqual([
    "KestrelRanked Solo/Duo",
    "JuniperARAM",
    "PipSomething new",
  ]);
  settle();
  tap(/^Accept, Juniper/);
  expect(said).toMatchObject([{ action: "inviteAccept", value: "from-Juniper" }]);
  answer({ type: "refused", reason: "clientError" });
  expect(alert()).toBe("League didn't allow this. Check your PC.");
  tap("Choose a mode instead");
  expect(sheet()).toBe("Choose a mode");
});

test("an invite that comes in later doesn't close the list of modes", () => {
  show(home());
  tap("Choose a mode");
  act(() => applyChange({ type: "received", value: [from("Kestrel")] }));
  expect(sheet()).toBe("Choose a mode");
  tap("Close");
  expect(sheet()).toBeUndefined();
  expect(titles()).toEqual(["Kestrel invited you"]);
});

test("in a lobby, an invite is a card that says what accepting does", () => {
  show(inLobby(from("Kestrel", 450, "ARAM"), from("Pip")));
  expect(titles()[0]).toBe("Ranked Solo/Duo");
  expect(text()).toContain("Kestrel invited youARAM");
  expect(text()).toContain("Accepting takes you out of this lobby.");
  // More of them would push Find match off the screen.
  expect(text()).toContain("1 more invite after this one.");
  expect(text()).not.toContain("Pip");
  settle();
  tap(/^Decline/);
  act(() => applyChange({ type: "received", value: [from("Pip")] }));
  expect(text()).toContain("Pip invited you");
  expect(text()).not.toContain("more invite");
});

test("an invite in a lobby is seen going away, even with another one behind it", async () => {
  Element.prototype.animate = vi.fn<Element["animate"]>();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const leaving = async () => {
    await act(async () => {});
    return [...document.querySelectorAll("[data-ghost]")].map((copy) => copy.textContent);
  };
  try {
    show(inLobby(from("Kestrel"), from("Sable")));
    change({ state: inLobby(from("Sable")) });
    expect(await leaving()).toEqual([expect.stringContaining("Kestrel invited you")]);
    settle();
    change({ state: inLobby() });
    expect(await leaving()).toEqual([expect.stringContaining("Sable invited you")]);
  } finally {
    Reflect.deleteProperty(Element.prototype, "animate");
    vi.unstubAllGlobals();
  }
});

test("in a lobby, their lobby replaces this one", () => {
  show(inLobby(from("Kestrel")));
  settle();
  tap(/^Accept/);
  const theirs = { ...(lobby.lobby as LobbyView), queue: 450, mode: "ARAM", isLeader: false };
  change({ state: { ...lobby, moment: "lobby-2", lobby: theirs } });
  answer({ type: "confirmed" });
  expect(titles()[0]).toBe("ARAM");
  expect(text()).not.toContain("invited you");
});

test("an invite that can't be accepted says why, and can still be declined", () => {
  const locked = { ...from("Kestrel"), canAccept: false };
  show({ ...home(locked), actions: { ...canAnswer, inviteAccept: "notNow" } });
  settle();
  expect(text()).toContain("League doesn't let you join this lobby.");
  expect(button("Accept")?.disabled).toBe(true);
  tap(/^Decline/);
  expect(said).toMatchObject([{ action: "inviteDecline" }]);
  close();

  const off = { ...canAnswer, inviteAccept: "offThisPatch" } as const;
  for (const state of [home(from("Kestrel")), inLobby(from("Kestrel"))]) {
    show({ ...state, actions: off });
    expect(text()).toContain("Not working on this patch, use your PC.");
    const accept = screen.queryByRole<HTMLButtonElement>("button", { name: /^Accept/ });
    // Two small buttons have no room for one that does nothing.
    expect(accept?.disabled ?? true).toBe(true);
    close();
  }
});

test("a player without a name yet still gets a title", () => {
  show(home({ ...from("Kestrel"), name: "" }));
  expect(titles()).toEqual(["Someone invited you"]);
});

const receive = (...received: ReceivedView[]) =>
  act(() => {
    applyChange({ type: "received", value: received });
    const { state } = getVarsel();
    if (state) stateShown(state);
  });

test("an invite that was waiting behind another screen can't be answered by the same tap", () => {
  // The list of modes closes by itself when League refuses one.
  show(home());
  tap("Choose a mode");
  receive(from("Kestrel"));
  settle();
  tap(/ARAM/);
  answer({ type: "refused", reason: "clientError" });
  tap(/^Accept/);
  expect(said).toMatchObject([{ action: "lobbyMode" }]);
  close();

  // The friends list closes by itself when the lobby is full.
  const { actions, ...rest } = inLobby();
  show({ ...rest, actions: { ...actions, lobbyInvite: "ready" } });
  tap("Invite friends");
  receive(from("Kestrel"));
  settle();
  act(() => applyChange({ type: "actions", value: { ...actions, lobbyInvite: "notNow" } }));
  tap(/^Accept/);
  expect(said).toEqual([]);
});

test("a new invite takes the place of the news that the last one is gone", () => {
  show(home(from("Kestrel"), from("Pip")));
  receive(from("Kestrel"), from("Pip"));
  settle();
  tap(/^Accept, Kestrel/);
  receive(from("Pip"));
  answer({ type: "refused", reason: "inviteGone" });
  receive(from("Pip"));
  expect(alert()).toContain("That invite is gone");
  receive(from("Pip"), { ...from("Kestrel"), id: "second" });
  expect(alert()).toBeUndefined();
});

test("one invite doesn't keep the player from choosing a mode", () => {
  show(home(from("Kestrel")));
  settle();
  tap("Choose a mode instead");
  expect(sheet()).toBe("Choose a mode");
  close();
  for (const state of [home(from("Kestrel")), inLobby(from("Kestrel"))]) {
    show({ ...state, actions: { ...state.actions, inviteDecline: "offThisPatch" } });
    const answer = (name: RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
    expect(answer(/^Accept/).disabled).toBe(false);
    expect(answer(/^Decline/).disabled).toBe(true);
    expect(text()).toContain("Declining doesn't work on this patch, use your PC.");
    close();
  }
});

test("on the way from one lobby to the next, there can be none for a moment", () => {
  show(inLobby(from("Kestrel")));
  settle();
  tap(/^Accept/);
  change({ state: { ...home(), moment: "noLobby-2" } });
  expect(titles()).toEqual(["Kestrel invited you"]);
  act(() => vi.advanceTimersByTime(10_000));
  expect(titles()).toEqual(["What are you playing?"]);
  expect(alert()).toBe("League hasn't opened their lobby. Check your PC.");
  // It's old news in the lobby after that.
  change({ state: { ...lobby, moment: "lobby-3" } });
  expect(alert()).toBeUndefined();
});
