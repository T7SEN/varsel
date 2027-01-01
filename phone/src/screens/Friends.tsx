import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type Ask, sendCommand } from "../connection/commands";
import { Spinner, Toggle } from "../parts/Card";
import { Player, STATUS, Waiting } from "../parts/Player";
import { Problem, useTap } from "../parts/Problem";
import { Sheet } from "../parts/Sheet";
import { Add, AddPerson, Again, Cross, Lock, OpenLock, People, Search } from "../parts/icons";
import type { FriendStatus } from "../protocol/generated/FriendStatus";
import type { FriendView } from "../protocol/generated/FriendView";
import type { InviteView } from "../protocol/generated/InviteView";
import type { PlayerId } from "../protocol/generated/PlayerId";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { RiotId } from "../protocol/generated/RiotId";

const canJoin = ({ status }: { status: FriendStatus }) =>
  status === "online" || status === "away";

/** Such as Fern#EUW, with any spaces the keyboard put in. */
function readRiotId(text: string): RiotId | undefined {
  const [name = "", tag = "", ...more] = text.split("#").map((part) => part.trim());
  return name && tag && more.length === 0 ? { name, tag } : undefined;
}

/** Who can be invited, and how the invites are going. */
export function Friends({ state, onClose }: { state: RemoteState; onClose: () => void }) {
  const { lobby, actions, friends } = state;
  const [wanted, setWanted] = useState("");
  const tap = useTap();
  const search = useRef<HTMLInputElement>(null);
  const invitesTitle = useRef<HTMLHeadingElement>(null);
  /** Whether the button that was tapped had the focus. It's gone once the friend is invited. */
  const hadFocus = useRef(false);
  useEffect(() => {
    if (!hadFocus.current || document.activeElement !== document.body) return;
    hadFocus.current = false;
    invitesTitle.current?.focus({ preventScroll: true });
  });
  const online = useSteady(friends.filter(canJoin));

  const anyone = actions.lobbyInviteName === "ready";
  const riotId = anyone ? readRiotId(wanted) : undefined;
  // A friend's name is listed without the part after the #.
  const words = (anyone ? (wanted.split("#")[0] ?? "") : wanted).trim().toLocaleLowerCase();
  const found = ({ name }: { name: string }) => name.toLocaleLowerCase().includes(words);
  const invites = (lobby?.invites ?? []).filter(found);
  const taken = new Set([
    ...(lobby?.members ?? []).map((member) => member.player),
    ...(lobby?.invites ?? []).map((invite) => invite.player),
  ]);
  const listed = (friend: FriendView) => !taken.has(friend.player) && found(friend);
  const free = online.filter(listed);
  const busy = friends.filter((friend) => !canJoin(friend) && listed(friend));
  const nobody = invites.length + free.length + busy.length === 0;
  const send = (ask: Ask, button: HTMLButtonElement) => {
    hadFocus.current = document.activeElement === button;
    sendCommand(ask);
  };
  // They're under Invited now, and the search would only be in the way.
  const asked = tap?.action === "lobbyInviteName" && tap.phase === "confirmed" && tap;
  const [cleared, setCleared] = useState(asked && asked.id);
  if (asked && asked.id !== cleared) {
    setCleared(asked.id);
    // Unless the player is typing the next one already.
    const now = readRiotId(wanted);
    if (now?.name === asked.value.name && now.tag === asked.value.tag) setWanted("");
  }

  const invited = ({ player, name, icon, declined }: InviteView) => {
    const friend = friends.find((one) => one.player === player);
    const about = friend && STATUS[friend.status];
    const free = friend && canJoin(friend);
    const no = free || !about ? "Said no" : `Said no. ${about.words}`;
    return (
      <li key={player} className="player">
        <Player
          name={name}
          icon={icon}
          note={declined ? no : "Waiting for an answer"}
          end={
            declined ? (
              free && <Invite ask={toFriend(player)} name={name} again onSend={send} />
            ) : (
              <Waiting />
            )
          }
        />
      </li>
    );
  };

  return (
    <Sheet title="Invite friends" tall onClose={onClose}>
      {() => (
        <>
          <div className="search">
            <Search size={19} className="text-teal-soft" />
            <input
              ref={search}
              type="search"
              aria-label={anyone ? "Search friends or type a Riot ID" : "Search friends"}
              placeholder={anyone ? "Name or Riot ID" : "Search friends"}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={wanted}
              onChange={(typed) => setWanted(typed.target.value)}
            />
            {wanted && (
              <button
                type="button"
                className="icon-button"
                aria-label="Clear"
                onClick={() => {
                  setWanted("");
                  search.current?.focus();
                }}
              >
                <Cross size={17} />
              </button>
            )}
          </div>
          <div className="roll">
            <div className="grid grid-cols-1 gap-2.5 pt-2.5">
              <Problem tap={tap && HERE.has(tap.action) ? tap : null} />
              {lobby && actions.lobbyOpen === "ready" && <OpenLobby open={lobby.open} />}
              {nobody && !riotId && (
                <div className="empty">
                  <People size={24} className="text-teal-soft" />
                  <b>
                    {words
                      ? "No friend found"
                      : friends.length > 0
                        ? "Nobody else to invite"
                        : "None of your friends are online"}
                  </b>
                  <small>
                    {words
                      ? anyone
                        ? "Type the whole Riot ID, such as Fern#EUW, to invite someone else."
                        : "Only friends who are online are listed here."
                      : friends.length > 0
                        ? "Every friend who can join is here or invited."
                        : anyone
                          ? "You can still type someone's Riot ID above."
                          : "They show up here once they are."}
                  </small>
                </div>
              )}
            </div>
            <Part name="Invited" title={invitesTitle}>
              {invites.map(invited)}
            </Part>
            <Part name="Online">
              {free.map(({ player, name, icon, status }) => (
                <li key={player} className="player">
                  <Player
                    name={name}
                    icon={icon}
                    note={STATUS[status].words}
                    light={STATUS[status].light}
                    end={<Invite ask={toFriend(player)} name={name} onSend={send} />}
                  />
                </li>
              ))}
            </Part>
            <Part name={nobody ? "Not on your friends list" : "Someone else"}>
              {riotId
                ? [
                    <li key="riot id" className="player">
                      <span className="tile-icon">
                        <AddPerson size={20} />
                      </span>
                      <span className="row-words">
                        <b dir="auto" className="whole">
                          {`${riotId.name}#${riotId.tag}`}
                        </b>
                        <small>Riot ID</small>
                      </span>
                      <Invite
                        ask={{ action: "lobbyInviteName", value: riotId }}
                        name={`${riotId.name}#${riotId.tag}`}
                        onSend={send}
                      />
                    </li>,
                  ]
                : []}
            </Part>
            <Part name="Can't join now">
              {busy.map(({ player, name, icon, status }) => (
                <li key={player} className="player player-gray">
                  <Player
                    name={name}
                    icon={icon}
                    note={STATUS[status].words}
                    light={STATUS[status].light}
                  />
                </li>
              ))}
            </Part>
          </div>
        </>
      )}
    </Sheet>
  );
}

/** The same friends, new ones last, so no row moves away from under the player's finger. */
function useSteady(friends: FriendView[]): FriendView[] {
  const [order, setOrder] = useState<PlayerId[]>([]);
  const byPlayer = new Map(friends.map((friend) => [friend.player, friend]));
  const known = order.filter((player) => byPlayer.has(player));
  const steady = [...new Set([...known, ...byPlayer.keys()])];
  if (steady.join() !== order.join()) setOrder(steady);
  return steady.flatMap((player) => byPlayer.get(player) ?? []);
}

interface PartProps {
  name: string;
  title?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode[];
}

const Part = ({ name, title, children }: PartProps) =>
  children.length > 0 && (
    <section aria-label={name}>
      <h3 ref={title} tabIndex={title && -1} className="section-title">
        {name}
      </h3>
      <ul className="list">{children}</ul>
    </section>
  );

const toFriend = (player: PlayerId): Ask => ({ action: "lobbyInvite", value: player });

const sameValue = (one: Ask, other: Ask) =>
  "value" in one && "value" in other && JSON.stringify(one.value) === JSON.stringify(other.value);

/** The taps whose problems belong on this screen. */
const HERE = new Set<Ask["action"]>(["lobbyInvite", "lobbyInviteName", "lobbyOpen"]);

interface InviteProps {
  ask: Ask;
  name: string;
  /** They said no before. */
  again?: boolean;
  onSend: (ask: Ask, button: HTMLButtonElement) => void;
}

function Invite({ ask, name, again, onSend }: InviteProps) {
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = sending && tap.action === ask.action && sameValue(tap, ask);
  return (
    <button
      type="button"
      className="round round-teal"
      aria-label={`${again ? "Ask again" : "Invite"} ${name || "Player"}`}
      disabled={sending}
      data-sending={mine || undefined}
      onClick={(tapped) => onSend(ask, tapped.currentTarget)}
    >
      {mine ? <Spinner /> : again ? <Again size={18} /> : <Add size={18} />}
    </button>
  );
}

function OpenLobby({ open }: { open: boolean }) {
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = sending && tap.action === "lobbyOpen";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={open}
      aria-label="Open lobby"
      className="open-lobby"
      disabled={sending}
      data-sending={mine || undefined}
      onClick={() => sendCommand({ action: "lobbyOpen", value: !open })}
    >
      <span className="tile-icon">{open ? <OpenLock size={20} /> : <Lock size={20} />}</span>
      <span className="row-words">
        <b>Open lobby</b>
        <small className="whole">Friends can join without an invite</small>
      </span>
      <Toggle sending={mine} />
    </button>
  );
}
