import { type ReactNode, useState } from "react";
import { sendCommand } from "../connection/commands";
import { leaves } from "../motion";
import { Toggle } from "../parts/Card";
import { LaneIcons, Member } from "../parts/Player";
import { Picture } from "../parts/Picture";
import { Problem, useTap } from "../parts/Problem";
import { Question, Sheet } from "../parts/Sheet";
import { opens } from "../parts/guard";
import { Add, Crown, KickPerson, PersonInvites } from "../parts/icons";
import { lobbySize } from "../parts/modes";
import { useGlide } from "../parts/useGlide";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { MemberView } from "../protocol/generated/MemberView";
import type { PlayerId } from "../protocol/generated/PlayerId";
import type { RemoteState } from "../protocol/generated/RemoteState";

type Actions = RemoteState["actions"];

interface Props {
  lobby: LobbyView;
  actions: Actions;
  onInvite: () => void;
  /** Below everyone's seats. */
  children?: ReactNode;
}

/** Everyone in the lobby, who was invited, and the seats that are left. */
export function Group({ lobby, actions, onInvite, children }: Props) {
  const list = useGlide();
  const [chosen, setChosen] = useState<PlayerId | null>(null);
  const { members } = lobby;
  const waiting = lobby.invites.filter((invite) => !invite.declined);
  const canAct = [actions.lobbyKick, actions.lobbyPromote, actions.lobbyPermit].includes("ready");
  const canTap = ({ player, isMe }: MemberView) => canAct && player !== null && !isMe;
  const person = members.find((member) => member.player === chosen && canTap(member));
  // They left, or someone else leads now. The sheet doesn't come back by itself.
  if (chosen !== null && !person) setChosen(null);

  const canInvite = actions.lobbyInvite === "ready";
  const size = lobbySize(lobby);
  const free = (size ?? 0) - members.length - waiting.length - (canInvite ? 1 : 0);
  // With Swiftplay's picks below, the lanes are there.
  const lanes = !lobby.picks;
  return (
    <section aria-label="Your group" className="glass">
      <div className="glass-head">
        <h2>Your group</h2>
        {members.length > 0 && (
          <small key={members.length} className="words">
            {size ? `${members.length} of ${size}` : members.length}
          </small>
        )}
      </div>
      <ul ref={list} className="members" data-lanes={lanes || undefined}>
        {members.map((member, place) => {
          if (!canTap(member)) {
            return (
              <li key={member.player ?? `place ${place}`} ref={leaves}>
                <div className="member">
                  <Member member={member} lanes={lanes} />
                </div>
              </li>
            );
          }
          return (
            <li key={member.player} ref={leaves}>
              <button
                type="button"
                className="member"
                aria-haspopup="dialog"
                onClick={opens(() => setChosen(member.player))}
              >
                <Member member={member} lanes={lanes} />
              </button>
            </li>
          );
        })}
        {waiting.map(({ player, name, icon }) => (
          <li key={player} ref={leaves}>
            <div className="member member-waits">
              <Picture icon={icon} />
              <b dir="auto">{name || "Player"}</b>
              <small>Invited</small>
            </div>
          </li>
        ))}
        {canInvite && (
          <li key="invite">
            <button
              type="button"
              className="member member-add"
              aria-label="Invite friends"
              aria-haspopup="dialog"
              onClick={opens(onInvite)}
            >
              <span className="picture">
                <Add size={22} />
              </span>
              <b>Invite</b>
            </button>
          </li>
        )}
        {Array.from({ length: Math.max(0, free) }, (_, place) => (
          <li key={`free ${place}`} aria-hidden="true">
            <div className="member">
              <span className="picture member-free" />
            </div>
          </li>
        ))}
      </ul>
      {children}
      {person && (
        <Person key={chosen} member={person} actions={actions} onClose={() => setChosen(null)} />
      )}
    </section>
  );
}

interface PersonProps {
  member: MemberView;
  actions: Actions;
  onClose: () => void;
}

/** What the leader can do with someone in the lobby. */
function Person({ member, actions, onClose }: PersonProps) {
  const [asks, setAsks] = useState<"promote" | "kick" | null>(null);
  const tap = useTap();
  const player = member.player ?? "";
  const name = member.name || "this player";
  const sending = tap?.phase === "sending";
  const permit = tap?.action === "lobbyPermit" && tap.value.player === player ? tap : null;

  const questions = {
    promote: {
      title: `Make ${name} party leader?`,
      text: member.name
        ? `${name} starts the queue and changes the mode from then on. ` +
          `Only ${name} can hand it back.`
        : "They start the queue and change the mode from then on. Only they can hand it back.",
      ask: { action: "lobbyPromote", value: player },
      yes: "Make leader",
      no: "Stay leader",
    },
    kick: {
      title: `Kick ${name} from the lobby?`,
      text: "You can invite them again after.",
      ask: { action: "lobbyKick", value: player },
      yes: "Kick",
      no: "Cancel",
      danger: true,
    },
  } as const;
  if (asks) {
    const { title, ...question } = questions[asks];
    return (
      <Sheet title={title} onClose={onClose}>
        {(close) => <Question key={asks} {...question} close={close} />}
      </Sheet>
    );
  }
  return (
    <Sheet
      title={member.name || "Player"}
      picture={<Picture icon={member.icon} />}
      under={<LaneIcons lanes={member.lanes} />}
      onClose={onClose}
    >
      {() => (
        <>
          <Problem tap={permit} />
          <div className="list">
            {actions.lobbyPromote === "ready" && (
              <button type="button" className="row" onClick={() => setAsks("promote")}>
                <Crown size={21} className="text-gold" />
                <b>Make party leader</b>
              </button>
            )}
            {actions.lobbyPermit === "ready" && (
              <button
                type="button"
                role="switch"
                aria-checked={member.canInvite}
                className="row"
                disabled={sending}
                data-sending={permit?.phase === "sending" || undefined}
                onClick={() =>
                  sendCommand({
                    action: "lobbyPermit",
                    value: { player, allowed: !member.canInvite },
                  })
                }
              >
                <PersonInvites size={21} className="text-teal" />
                <b>Can invite others</b>
                <Toggle sending={permit?.phase === "sending"} />
              </button>
            )}
            {actions.lobbyKick === "ready" && (
              <button type="button" className="row text-danger" onClick={() => setAsks("kick")}>
                <KickPerson size={21} />
                <b>Kick from lobby</b>
              </button>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
