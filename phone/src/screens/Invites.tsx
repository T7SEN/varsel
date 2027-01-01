import { useEffect, useRef } from "react";
import { sendCommand } from "../connection/commands";
import { currentTitle, leaves } from "../motion";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { ModeIcon } from "../parts/ModeIcon";
import { Picture } from "../parts/Picture";
import { Player } from "../parts/Player";
import { OFF, Problem, useTap } from "../parts/Problem";
import { Removed } from "../parts/Removed";
import { Scene, Space, Title } from "../parts/Scene";
import { type Guard, opens } from "../parts/guard";
import { Check, Cross, Warning } from "../parts/icons";
import { aboutMode } from "../parts/modes";
import { useGlide } from "../parts/useGlide";
import type { ReceivedView } from "../protocol/generated/ReceivedView";
import type { RemoteState } from "../protocol/generated/RemoteState";

/** The invites to show, with the one that was just accepted. League drops it before its lobby opens. */
export function useInvites({ received }: RemoteState): ReceivedView[] {
  const tap = useTap();
  const accepted = tap?.phase === "sending" && tap.action === "inviteAccept" && tap.invite;
  if (!accepted || received.some(({ id }) => id === accepted.id)) return received;
  return [accepted, ...received];
}

export const idsOf = (invites: ReceivedView[]) => invites.map(({ id }) => id).join();

const titleOf = ({ name }: ReceivedView) => `${name || "Someone"} invited you`;

function modeOf(invite: ReceivedView, { league }: RemoteState) {
  const queue = invite.queue ?? -1;
  const known = league.modes.find((mode) => mode.queue === queue);
  const mode = aboutMode(known ?? { queue, name: invite.mode, section: "other" });
  const place = known?.section === "summonersRift" ? ", Summoner's Rift" : "";
  return { ...mode, withPlace: `${mode.name}${place}` };
}

interface Props {
  state: RemoteState;
  invites: ReceivedView[];
  /** Whether there's a list of modes to open instead. */
  canChoose: boolean;
  onModes: () => void;
  guard: Guard;
}

/** Without a lobby, invites have the whole screen. */
export function Invites({ state, invites, canChoose, onModes, guard }: Props) {
  const tap = useTap();
  const list = useGlide();
  const [invite, ...more] = invites;
  if (!invite) return null;
  if (more.length > 0) {
    return (
      <Scene key="several" art="night" dense>
        <Title text="Pick the lobby you want to join.">{`${invites.length} invites`}</Title>
        <div className="news">
          <Removed state={state} />
          <Problem tap={tap} />
        </div>
        <Space />
        <div className="grid grid-cols-1 gap-3">
          <ul ref={list} className="glass">
            {invites.map((one) => (
              <li key={one.id} ref={leaves} className="invite">
                <InviteRow state={state} invite={one} guard={guard} />
              </li>
            ))}
          </ul>
          {canChoose && (
            <Button look="quiet" onClick={guard(onModes)} opensSheet>
              Choose a mode instead
            </Button>
          )}
        </div>
      </Scene>
    );
  }
  const mode = modeOf(invite, state);
  const { why, ...can } = answersTo(invite, state);
  return (
    <Scene key={invite.id} art="night">
      <Title text={`To a ${mode.name} lobby.`}>{titleOf(invite)}</Title>
      <div className="news">
        <Removed state={state} />
        <Problem tap={tap} />
        {why && <Card look="warning" icon={<Warning />} title={why} />}
      </div>
      <Space />
      <div className="grid grid-cols-1 gap-3">
        <div className="glass invite invite-only">
          <Player
            name={invite.name}
            icon={invite.icon}
            note={mode.withPlace}
            end={<ModeIcon art={mode.icon} chosen={false} size={34} />}
          />
        </div>
        <div className="two-buttons two-buttons-yes">
          <Answers key={invite.id} invite={invite} {...can} guard={guard} />
        </div>
      </div>
      {canChoose && (
        <button
          type="button"
          className="link-button"
          aria-haspopup="dialog"
          onClick={opens(guard(onModes))}
        >
          Choose a mode instead
        </button>
      )}
    </Scene>
  );
}

/** What the player can answer, and why not something else. */
function answersTo(invite: ReceivedView, { actions }: RemoteState) {
  const noAccept = actions.inviteAccept === "offThisPatch";
  const noDecline = actions.inviteDecline === "offThisPatch";
  let why: string | undefined;
  if (noDecline) why = "Declining doesn't work on this patch, use your PC.";
  if (!invite.canAccept) why = "League doesn't let you join this lobby.";
  if (noAccept) why = OFF;
  return { canAccept: invite.canAccept && !noAccept, canDecline: !noDecline, why };
}

interface RowProps {
  state: RemoteState;
  invite: ReceivedView;
  guard: Guard;
  /** Whether nothing but this row says that someone sent an invite. */
  alone?: boolean;
}

function InviteRow({ state, invite, guard, alone = false }: RowProps) {
  const mode = modeOf(invite, state);
  const { why, ...can } = answersTo(invite, state);
  return (
    <>
      <Picture icon={invite.icon} />
      <span className="row-words" role={alone ? "status" : undefined}>
        <b dir="auto">{alone ? titleOf(invite) : invite.name || "Player"}</b>
        {!alone && why ? (
          <small className="whole">{why}</small>
        ) : (
          <small>
            <ModeIcon art={mode.icon} chosen={false} size={15} />
            {mode.name}
          </small>
        )}
      </span>
      <span className="flex">
        <Answers key={invite.id} invite={invite} {...can} guard={guard} small />
      </span>
    </>
  );
}

/** An invite that comes in while the player has a lobby. */
export function InviteCard({ note, ...props }: Omit<RowProps, "alone"> & { note: string }) {
  const { why } = answersTo(props.invite, props.state);
  return (
    <div className="glass">
      <div className="invite">
        <InviteRow {...props} alone />
      </div>
      <p className="invite-note">{why ?? note}</p>
    </div>
  );
}

interface AnswersProps {
  invite: ReceivedView;
  canAccept: boolean;
  canDecline: boolean;
  guard: Guard;
  /** Two round buttons, which have to say whose invite it is. */
  small?: boolean;
}

function Answers(props: AnswersProps) {
  const { invite, canAccept, canDecline, guard, small } = props;
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = (action: string) =>
    sending && tap.action === action && "value" in tap && tap.value === invite.id;
  /** The buttons go away with the invite, and one of them can have the focus. */
  const tapped = useRef(false);
  useEffect(
    () => () => {
      if (!tapped.current || document.activeElement !== document.body) return;
      currentTitle()?.focus({ preventScroll: true });
    },
    [],
  );
  const answer = (action: "inviteAccept" | "inviteDecline") =>
    guard(() => {
      tapped.current = true;
      sendCommand({ action, value: invite.id });
    });
  const button = (action: "inviteAccept" | "inviteDecline", words: string, busy: string) => {
    const yes = action === "inviteAccept";
    const answering = mine(action);
    const says = answering ? busy : words;
    const look = small
      ? `round ${yes ? "round-yes" : ""}`
      : `action action-${yes ? "main" : "quiet"}`;
    return (
      <button
        type="button"
        className={look}
        aria-label={small ? `${says}, ${invite.name || "Player"}` : undefined}
        disabled={sending || !(yes ? canAccept : canDecline)}
        data-sending={answering || undefined}
        onClick={answer(action)}
      >
        {answering && <Spinner />}
        {small ? !answering && (yes ? <Check size={18} /> : <Cross size={18} />) : says}
      </button>
    );
  };
  return (
    <>
      {button("inviteDecline", "Decline", "Declining")}
      {(canAccept || !small) && button("inviteAccept", "Accept", "Accepting")}
    </>
  );
}
