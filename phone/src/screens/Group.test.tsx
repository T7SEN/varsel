import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answered } from "../connection/commands";
import { applyChange, getVarsel } from "../connection/store";
import type { Action } from "../protocol/generated/Action";
import type { ActionStatus } from "../protocol/generated/ActionStatus";
import type { FriendStatus } from "../protocol/generated/FriendStatus";
import type { FriendView } from "../protocol/generated/FriendView";
import type { InviteView } from "../protocol/generated/InviteView";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { MemberView } from "../protocol/generated/MemberView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { inPhase, lobby } from "../testing/desk";
import { button, change, close, said, sheet, show, text } from "../testing/show";

const me: MemberView = {
  player: "1",
  name: "T7SEN",
  icon: 29,
  lanes: [],
  isLeader: true,
  isMe: true,
  canInvite: true,
};
const kestrel: MemberView = {
  player: "2",
  name: "Kestrel",
  icon: null,
  lanes: ["BOTTOM", "UTILITY"],
  isLeader: false,
  isMe: false,
  canInvite: true,
};
const friend = (player: string, name: string, status: FriendStatus): FriendView => ({
  player,
  name,
  icon: null,
  status,
});
const invite = (player: string, name: string, declined = false): InviteView => ({
  player,
  name,
  icon: null,
  declined,
});

const all = (status: ActionStatus): Partial<Record<Action, ActionStatus>> => ({
  queueStart: "ready",
  lobbyLeave: status,
  lobbyOpen: status,
  lobbyInvite: status,
  lobbyKick: status,
  lobbyPromote: status,
  lobbyPermit: status,
});

/** A group of two, where the player on the PC can do everything. */
const group = (
  change: Partial<LobbyView> = {},
  actions: Partial<Record<Action, ActionStatus>> = {},
  friends: FriendView[] = [],
): RemoteState => ({
  ...lobby,
  lobby: { ...(lobby.lobby as LobbyView), members: [me, kestrel], ...change },
  actions: { ...all("ready"), ...actions },
  friends,
});

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const answer = (type: "confirmed" | "notConfirmed") =>
  act(() => answered(getVarsel().pending?.id ?? "", { type }));
const row = (name: string) => {
  const found = screen.getAllByRole("listitem").find((one) => one.textContent?.includes(name));
  if (!found) throw new Error(`${name} isn't listed`);
  return found;
};
const alert = () => screen.queryByRole("alert")?.textContent;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  close();
  vi.useRealTimers();
});

// Leaving

test("leaving asks first", () => {
  show(group());
  tap("Leave");
  const sheet = screen.getByRole("dialog", { name: "Leave this lobby?" });
  expect(sheet.textContent).toContain("Your group stays without you.");
  fireEvent.click(within(sheet).getByRole("button", { name: "Stay" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(said).toEqual([]);
  tap("Leave");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Leave" }));
  expect(said).toMatchObject([{ action: "lobbyLeave", moment: "lobby-1" }]);
  expect(button("Sending")?.disabled).toBe(true);
  change({ state: inPhase("noLobby") });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a player who is alone isn't told about a group", () => {
  show(group({ members: [me] }));
  tap("Leave");
  expect(screen.getByRole("dialog").textContent).not.toContain("group");
});

test("a lobby League didn't leave says so", () => {
  show(group());
  tap("Leave");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Leave" }));
  answer("notConfirmed");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(alert()).toBe("League hasn't left the lobby. Check your PC.");
});

// Someone in the group

test("the leader can tap the others, but not themselves", () => {
  show(group({ members: [me, kestrel, { ...kestrel, player: null, name: "A bot" }] }));
  expect(within(row("T7SEN")).queryByRole("button")).toBeNull();
  expect(within(row("A bot")).queryByRole("button")).toBeNull();
  tap(/^Kestrel/);
  const sheet = within(screen.getByRole("dialog", { name: "Kestrel" }));
  expect(sheet.getByRole("button", { name: "Make party leader" })).not.toBeNull();
  expect(sheet.getByRole("button", { name: "Kick from lobby" })).not.toBeNull();
  expect(sheet.getByRole("switch", { name: "Can invite others" })).not.toBeNull();
  fireEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the switch for inviting others shows that it's on its way", () => {
  show(group());
  tap(/^Kestrel/);
  const permit = () => screen.getByRole("switch", { name: "Can invite others" });
  expect(permit().hasAttribute("data-sending")).toBe(false);
  fireEvent.click(permit());
  expect(permit().getAttribute("data-sending")).toBe("true");
});

test("a player who isn't leader can only leave and invite", () => {
  const no = "notNow" as const;
  const members = [{ ...kestrel, isLeader: true }, { ...me, isLeader: false }];
  const actions = { lobbyOpen: no, lobbyKick: no, lobbyPromote: no, lobbyPermit: no };
  show(group({ members, isLeader: false }, actions));
  expect(within(row("Kestrel")).queryByRole("button")).toBeNull();
  expect(button("Leave")).not.toBeNull();
  tap("Invite friends");
  expect(sheet()).toBe("Invite friends");
  expect(screen.queryByRole("switch")).toBeNull();
});

test("kicking asks first, and names the player", () => {
  show(group());
  tap(/^Kestrel/);
  tap("Kick from lobby");
  const sheet = screen.getByRole("dialog", { name: "Kick Kestrel from the lobby?" });
  expect(sheet.textContent).toContain("You can invite them again after.");
  expect(said).toEqual([]);
  tap("Kick");
  expect(said).toMatchObject([{ action: "lobbyKick", value: "2", moment: "lobby-1" }]);
  answer("confirmed");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("making someone else the leader asks first", () => {
  show(group());
  tap(/^Kestrel/);
  tap("Make party leader");
  const sheet = screen.getByRole("dialog", { name: "Make Kestrel party leader?" });
  expect(sheet.textContent).toContain("Only Kestrel can hand it back.");
  tap("Stay leader");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(said).toEqual([]);
  tap(/^Kestrel/);
  tap("Make party leader");
  tap("Make leader");
  expect(said).toMatchObject([{ action: "lobbyPromote", value: "2" }]);
});

test("whether someone can invite others is a switch that follows League", () => {
  const kestrelIs = (canInvite: boolean) => group({ members: [me, { ...kestrel, canInvite }] });
  show(kestrelIs(true));
  tap(/^Kestrel/);
  const permit = () => screen.getByRole<HTMLButtonElement>("switch");
  expect(permit().ariaChecked ?? permit().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(permit());
  expect(said).toMatchObject([
    { action: "lobbyPermit", value: { player: "2", allowed: false } },
  ]);
  // Not before League says so.
  expect(permit().getAttribute("aria-checked")).toBe("true");
  expect(permit().disabled).toBe(true);
  change({ state: kestrelIs(false) });
  answer("confirmed");
  expect(permit().getAttribute("aria-checked")).toBe("false");
  expect(permit().disabled).toBe(false);
  fireEvent.click(permit());
  answer("notConfirmed");
  // The lobby is behind the sheet, so the sheet says it.
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toBe(
    "League hasn't changed who can invite. Check your PC.",
  );
});

test("a switch that didn't work is only about its own player", () => {
  const juniper = { ...kestrel, player: "3", name: "Juniper" };
  show(group({ members: [me, kestrel, juniper] }));
  tap(/^Kestrel/);
  fireEvent.click(screen.getByRole("switch"));
  answer("notConfirmed");
  tap("Close");
  tap(/^Juniper/);
  expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
  // Once they've left, it doesn't matter anymore.
  change({ state: group({ members: [me, juniper] }) });
  expect(alert()).toBeUndefined();
});

test("a player without a name can still be made leader", () => {
  show(group({ members: [me, { ...kestrel, name: "" }] }));
  tap(/^Player/);
  tap("Make party leader");
  const sheet = screen.getByRole("dialog", { name: "Make this player party leader?" });
  expect(sheet.textContent).toContain("They start the queue");
});

test("the sheet closes when the player leaves, and stays with the right one when others do", () => {
  const juniper = { ...kestrel, player: "3", name: "Juniper" };
  show(group({ members: [me, kestrel, juniper] }));
  tap(/^Juniper/);
  tap("Kick from lobby");
  change({ state: group({ members: [me, juniper] }) });
  expect(screen.getByRole("dialog", { name: "Kick Juniper from the lobby?" })).not.toBeNull();
  change({ state: group({ members: [me] }) });
  expect(screen.queryByRole("dialog")).toBeNull();
  change({ state: group({ members: [me, juniper] }) });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a kick League didn't confirm says so in the lobby, until the player is gone", () => {
  show(group());
  tap(/^Kestrel/);
  tap("Kick from lobby");
  tap("Kick");
  answer("notConfirmed");
  expect(alert()).toBe("League hasn't kicked them. Check your PC.");
  change({ state: group({ members: [me] }) });
  expect(alert()).toBeUndefined();
});

// Inviting

test("an invited player waits in the lobby, and one who said no doesn't", () => {
  show(group({ invites: [invite("3", "Juniper"), invite("4", "Pip", true)] }));
  expect(row("Juniper").textContent).toBe("JuniperInvited");
  expect(text()).not.toContain("Pip");
});

test("the group says how many seats are taken, and the free ones can't be tapped", () => {
  show(group());
  const seats = () => [...document.querySelectorAll(".members > li")];
  expect(screen.getByRole("region", { name: "Your group" }).textContent).toContain("2 of 2");
  change({ state: group({ queue: 440 }) });
  expect(text()).toContain("2 of 5");
  expect(seats()).toHaveLength(5);
  expect(seats().filter((seat) => seat.ariaHidden || seat.getAttribute("aria-hidden"))).toHaveLength(2);
});

test("a full lobby has no Invite friends", () => {
  show(group({}, { lobbyInvite: "notNow" }));
  expect(button("Invite friends")).toBeNull();
});

test("Invite friends doesn't take the focus when there's room again", () => {
  show(group());
  tap("Invite friends");
  tap("Close");
  expect(document.activeElement).toBe(button("Invite friends"));
  button("Leave")?.focus();
  change({ state: group({}, { lobbyInvite: "notNow" }) });
  change({ state: group() });
  expect(document.activeElement).toBe(button("Leave"));
});

const people = [
  friend("5", "Sable", "online"),
  friend("6", "Wren", "away"),
  friend("2", "Kestrel", "online"),
  friend("3", "Juniper", "online"),
  friend("4", "Pip", "inGame"),
  friend("7", "Harrow", "inGame"),
  friend("8", "Fern", "mobile"),
];
const inviting = (change: Partial<LobbyView> = {}, friends = people) => {
  const invites = [invite("3", "Juniper"), invite("4", "Pip", true)];
  show(group({ invites, ...change }, {}, friends));
  tap("Invite friends");
};
/** The people in a part of the list, with what's next to their names. */
const part = (name: string) => {
  const section = screen.queryByRole("region", { name });
  if (!section) return null;
  return within(section)
    .getAllByRole("listitem")
    .map((one) => one.textContent);
};

test("friends are grouped by whether they can join", () => {
  inviting();
  // Someone who is busy can't be asked again yet.
  expect(part("Invited")).toEqual(["JuniperWaiting for an answer", "PipSaid no. In game"]);
  expect(part("Online")).toEqual(["SableOnline", "WrenAway"]);
  expect(part("Can't join now")).toEqual(["HarrowIn game", "FernOn their phone"]);
  // Already in the lobby.
  expect(screen.getByRole("dialog").textContent).not.toContain("Kestrel");
});

test("Invite sends one invite, and the friend moves up once League has it", () => {
  inviting();
  tap("Invite Sable");
  expect(said).toMatchObject([{ action: "lobbyInvite", value: "5", moment: "lobby-1" }]);
  expect(button("Invite Wren")?.disabled).toBe(true);
  const invites = [invite("5", "Sable")];
  change({ state: group({ invites }, {}, people) });
  answer("confirmed");
  expect(part("Invited")).toEqual(["SableWaiting for an answer"]);
  expect(button("Invite Wren")?.disabled).toBe(false);
});

test("someone who said no can be asked again", () => {
  inviting({}, [friend("4", "Pip", "online")]);
  expect(part("Invited")).toContain("PipSaid no");
  tap("Ask again Pip");
  expect(said).toMatchObject([{ action: "lobbyInvite", value: "4" }]);
});

test("an invite League didn't confirm says so next to the list", () => {
  inviting();
  tap("Invite Sable");
  answer("notConfirmed");
  expect(sheet()).toBe("Invite friends");
  expect(alert()).toBe("League hasn't sent your invite. Check your PC.");
});

test("another tap's problem isn't shown next to the friends", () => {
  show(group({}, {}, people));
  tap(/^Kestrel/);
  tap("Kick from lobby");
  tap("Kick");
  answer("notConfirmed");
  tap("Invite friends");
  expect(alert()).toBeUndefined();
});

test("a friend who comes online is added at the end, away from the player's finger", () => {
  inviting();
  const online = [friend("9", "Birch", "online"), ...people];
  change({ state: group({}, {}, online) });
  expect(part("Online")).toEqual([
    "SableOnline",
    "WrenAway",
    "JuniperOnline",
    "BirchOnline",
  ]);
  // Someone who was away for a while counts as new.
  const without = online.filter(({ name }) => name !== "Sable");
  change({ state: group({}, {}, without) });
  change({ state: group({}, {}, online) });
  expect(part("Online")?.at(-1)).toBe("SableOnline");
  tap("Close");
  tap("Invite friends");
  expect(part("Online")?.[0]).toBe("BirchOnline");
});

test("with every friend in the lobby, nobody else can be invited", () => {
  inviting({ invites: [] }, [friend("2", "Kestrel", "online")]);
  expect(text()).toContain("Nobody else to invite");
  expect(text()).not.toContain("None of your friends");
  expect(text()).not.toContain("once they are");
});

test("the search looks through every friend", () => {
  inviting();
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search friends" });
  fireEvent.change(search, { target: { value: " RR " } });
  expect(part("Invited")).toBeNull();
  expect(part("Online")).toBeNull();
  expect(part("Can't join now")).toEqual(["HarrowIn game"]);
  fireEvent.change(search, { target: { value: "nobody" } });
  expect(text()).toContain("No friend found");
  tap("Clear");
  expect(search.value).toBe("");
  expect(part("Online")).toHaveLength(2);
});

test("without anyone to invite, the list says so", () => {
  inviting({ invites: [] }, []);
  expect(text()).toContain("None of your friends are online");
  expect(text()).not.toContain("Riot ID");
});

/** Types into the friends list's search, on a patch that can also invite by Riot ID. */
const byName = (friends = people, more: Partial<LobbyView> = {}) => {
  show(group(more, { lobbyInviteName: "ready" }, friends));
  tap("Invite friends");
  const name = "Search friends or type a Riot ID";
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name });
  return (value: string) => void fireEvent.change(search, { target: { value } });
};

test("a Riot ID invites someone who isn't a friend", () => {
  const type = byName();
  type("Thistle");
  expect(text()).toContain("No friend found");
  expect(text()).toContain("Type the whole Riot ID, such as Fern#EUW");
  expect(button("Invite Thistle")).toBeNull();
  type(" Thistle # EUW ");
  expect(part("Not on your friends list")).toEqual(["Thistle#EUWRiot ID"]);
  expect(text()).not.toContain("No friend found");
  tap("Invite Thistle#EUW");
  const value = { name: "Thistle", tag: "EUW" };
  expect(said).toMatchObject([{ action: "lobbyInviteName", value }]);
  expect(button("Invite Thistle#EUW")?.disabled).toBe(true);
  answer("confirmed");
  // The search makes room for the invite.
  change({ state: group({ invites: [invite("9", "Thistle")] }, { lobbyInviteName: "ready" }, people) });
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  expect(part("Invited")).toEqual(["ThistleWaiting for an answer"]);
});

test("a name typed while an invite is on its way stays", () => {
  const type = byName();
  type("Thistle#EUW");
  tap("Invite Thistle#EUW");
  type("Birch");
  answer("confirmed");
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("Birch");
});

test("a Riot ID nobody has says so and stays to be fixed", () => {
  const type = byName();
  type("Thistle#EUW");
  tap("Invite Thistle#EUW");
  act(() =>
    answered(getVarsel().pending?.id ?? "", { type: "refused", reason: "noSuchPlayer" }),
  );
  expect(alert()).toBe("Nobody is called Thistle#EUWCheck the name and the part after the #.");
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("Thistle#EUW");
});

test("a friend with the same name is shown above the Riot ID", () => {
  const type = byName();
  type("sable#euw");
  expect(part("Online")).toEqual(["SableOnline"]);
  expect(part("Someone else")).toEqual(["sable#euwRiot ID"]);
});

test("without friends online, a Riot ID can still be typed", () => {
  byName([], { invites: [] });
  expect(text()).toContain("You can still type someone's Riot ID above.");
});

test("Open lobby is a switch that follows League", () => {
  inviting({ open: false });
  const open = () => screen.getByRole<HTMLButtonElement>("switch", { name: "Open lobby" });
  expect(open().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(open());
  expect(said).toMatchObject([{ action: "lobbyOpen", value: true }]);
  expect(open().getAttribute("aria-checked")).toBe("false");
  expect(open().getAttribute("data-sending")).toBe("true");
  change({ state: group({ open: true }) });
  expect(open().getAttribute("aria-checked")).toBe("true");
});

test("the friends close when nobody can be invited anymore", () => {
  inviting();
  change({ state: group({}, { lobbyInvite: "notNow" }) });
  expect(sheet()).toBeUndefined();
  // It doesn't open by itself later.
  change({ state: group() });
  expect(sheet()).toBeUndefined();
});

test("the friends list can change on its own", () => {
  inviting();
  act(() => applyChange({ type: "friends", value: [friend("9", "Thistle", "online")] }));
  expect(part("Online")).toEqual(["ThistleOnline"]);
});

// What doesn't work on this patch

test.each<[Action, string]>([
  ["lobbyLeave", "Leaving the lobby doesn't work on this patch"],
  ["lobbyInvite", "Inviting friends doesn't work on this patch"],
  ["lobbyOpen", "Changing who can join doesn't work on this patch"],
  ["lobbyKick", "Kicking players doesn't work on this patch"],
  ["lobbyPromote", "Changing the leader doesn't work on this patch"],
  ["lobbyPermit", "Changing who can invite doesn't work on this patch"],
])("what's off is named: %s", (action, words) => {
  show(group({}, { [action]: "offThisPatch" }));
  expect(text()).toContain(words);
});

test("several things that are off share one line", () => {
  show(group({}, { lobbyKick: "offThisPatch", lobbyInvite: "offThisPatch" }));
  expect(text()).toContain("Some lobby changes don't work on this patch");
  expect(button("Invite friends")).toBeNull();
});

test("what the player couldn't do anyway isn't named", () => {
  const members = [{ ...kestrel, isLeader: true }, { ...me, isLeader: false }];
  show(group({ members, isLeader: false }, { lobbyKick: "offThisPatch" }));
  expect(text()).not.toContain("on this patch");
  close();
  show(group({ members: [me] }, { lobbyPromote: "offThisPatch" }));
  expect(text()).not.toContain("on this patch");
});
