import { type ReactNode, useEffect, useState } from "react";
import { useVarsel } from "../connection/store";
import { useKept } from "../kept";
import { leaves } from "../motion";
import { ActionButton } from "../parts/ActionButton";
import { AlertsOff } from "../parts/AlertsOff";
import { Card } from "../parts/Card";
import { Problem, useTap } from "../parts/Problem";
import { Scene, Space } from "../parts/Scene";
import { Question, Sheet } from "../parts/Sheet";
import { TooLate } from "../parts/TooLate";
import { Unsaved } from "../parts/Unsaved";
import { WatchOnly } from "../parts/WatchOnly";
import { WhoLeft } from "../parts/WhoLeft";
import {
  type Favorite,
  asFavorite,
  lanesText,
  sameFavorite,
  toggleFavorite,
  useFavorites,
} from "../parts/favorites";
import { opens, useGuard } from "../parts/guard";
import { Clock, Down, FullStar, Leave, Star, Warning } from "../parts/icons";
import { aboutMode, lobbyTitle } from "../parts/modes";
import { Ticking } from "../parts/Ticking";
import { timeLeft, useLeft } from "../parts/time";
import { useGlide } from "../parts/useGlide";
import type { Place } from "../picks";
import type { Action } from "../protocol/generated/Action";
import type { BlockView } from "../protocol/generated/BlockView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { Friends } from "./Friends";
import { Group } from "./Group";
import { InviteCard, useInvites } from "./Invites";
import { Lanes, missingLane } from "./Lanes";
import { Modes, useModes } from "./Modes";
import { Pick, Picks, missingPick } from "./Picks";

/** How long the screen says that a favorite was saved. */
const STAR_TIME = 4000;
/** League can need a moment after a change. After this, it isn't going to say why. */
const REASON_TIME = 3000;

export function Lobby({ state }: { state: RemoteState }) {
  const modes = useModes();
  const tap = useTap();
  const [inviting, setInviting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [picking, setPicking] = useKept<Place | null>("pick", null, state.moment);
  /** The pick that was open last, which gets the focus when it closes. */
  const [opened, setOpened] = useState<Place>();
  /** What the star was tapped for last, for as long as the screen says how it went. */
  const [starred, setStarred] = useState<{ favorite: Favorite; saved: boolean }>();
  const favorites = useFavorites();
  const { lobby, actions } = state;
  const favorite = asFavorite(lobby, state.league.modes);
  const [invite, ...later] = useInvites(state);
  const news = useGlide<HTMLDivElement>();
  const rest = useGlide<HTMLDivElement>(invite?.id, starred, tap);
  useEffect(() => {
    const timer = starred && setTimeout(() => setStarred(undefined), STAR_TIME);
    return () => clearTimeout(timer);
  }, [starred]);
  const canInvite = actions.lobbyInvite === "ready";
  const canPick = lobby?.picks != null && actions.lobbyPicks === "ready";
  const covered = inviting || modes.choosing || picking !== null;
  const guard = useGuard(covered ? "" : (invite?.id ?? ""));
  useEffect(() => {
    // It got the focus. The button can go away and come back later, when it shouldn't.
    if (!covered) setOpened(undefined);
  }, [covered]);
  // The lobby is full, or the player can't invite anymore.
  if (inviting && !canInvite) setInviting(false);
  if (picking !== null && !canPick) setPicking(null);
  if (picking !== null && canPick && lobby.picks) {
    return (
      <Pick
        key={picking}
        state={state}
        picks={lobby.picks}
        place={picking}
        onBack={() => setPicking(null)}
      />
    );
  }

  const members = lobby?.members ?? [];
  const blocks = lobby?.blocks ?? [];
  const leader = members.find((member) => member.isLeader)?.name;
  const stopped = actions.queueStart === "notNow" && blocks.length > 0;
  const lanes = lobby?.lanes ? missingLane(lobby.lanes) : [];
  /** What the player has to choose before they can queue. */
  const missing =
    (lobby?.picks && missingPick(lobby.picks)) ??
    (lanes.length > 1 ? "Pick your lanes" : lanes[0] && `Pick a ${lanes[0]} lane`);
  const waits = actions.queueStart === "notNow" && blocks.length === 0 && !missing;
  const block = (one: BlockView) => <Block key={JSON.stringify(one)} block={one} leader={leader} />;
  const inGroup = lobby?.isLeader && members.length > 1;
  const title = lobbyTitle(lobby);
  return (
    <Scene art="night">
      <div className="head">
        <h1 tabIndex={-1} className="title outline-none">
          {modes.status === "ready" ? (
            <button
              type="button"
              className="title-button"
              aria-label={`${title}, change mode`}
              aria-haspopup="dialog"
              onClick={opens(modes.open)}
            >
              <span key={title} className="words">
                {title}
              </span>
              <Down size={24} className="text-teal-soft" />
            </button>
          ) : (
            <span key={title} className="words">
              {title}
            </span>
          )}
        </h1>
        {favorite && (
          <StarButton
            on={favorites.some((one) => sameFavorite(one, favorite))}
            onClick={(on) => {
              const done = toggleFavorite(favorite);
              setStarred(on && done ? undefined : { favorite, saved: done });
            }}
          />
        )}
        {actions.lobbyLeave === "ready" && (
          <button
            type="button"
            className="round"
            aria-label="Leave"
            aria-haspopup="dialog"
            onClick={opens(() => setLeaving(true))}
          >
            <Leave size={20} />
          </button>
        )}
      </div>
      <div ref={news} className="news">
        {modes.status === "notNow" && inGroup && (
          <p className="text-sm text-balance text-soft">
            Change the mode on your PC while you're in a group.
          </p>
        )}
        {starred && favorite && sameFavorite(starred.favorite, favorite) && (
          <Starred {...starred} />
        )}
        <WatchOnly state={state} />
        <WhoLeft dodged={state.dodged}>Your group is out of the queue.</WhoLeft>
        {/* The friends list says it by itself while it's open. */}
        <Problem tap={inviting ? null : tap} />
        <TooLate />
        {invite && (
          <div key={invite.id} ref={leaves}>
            <InviteCard
              state={state}
              invite={invite}
              guard={guard}
              note={[
                "Accepting takes you out of this lobby.",
                later.length > 0 &&
                  `${later.length} more ${later.length > 1 ? "invites" : "invite"} after this one.`,
              ]
                .filter(Boolean)
                .join(" ")}
            />
          </div>
        )}
        <Off state={state} canQueue={!missing} />
        {(stopped ? blocks.slice(1) : blocks).map(block)}
      </div>
      <Space />
      <div ref={rest} className="grid grid-cols-1 gap-3">
        <AlertsOff />
        {lobby && (
          <Group lobby={lobby} actions={actions} onInvite={() => setInviting(true)}>
            {lobby.lanes && (
              <Lanes
                key={actions.lobbyLanes}
                lanes={lobby.lanes}
                canChange={actions.lobbyLanes === "ready"}
              />
            )}
            {lobby.picks && (
              <Picks
                state={state}
                picks={lobby.picks}
                cameBack={opened}
                onOpen={(place) => {
                  setOpened(place);
                  setPicking(place);
                }}
              />
            )}
          </Group>
        )}
        {!state.champSelectOnPhone && !lobby?.picks && (
          <Card
            look="warning"
            icon={<Warning />}
            title="You'll need your PC for champion select."
          />
        )}
        {/* Everything in here is the same size, so nothing moves when it changes. */}
        <div data-slot className="slot">
          {stopped ? (
            blocks.slice(0, 1).map(block)
          ) : missing ? (
            <button type="button" className="action action-main" disabled>
              {missing}
            </button>
          ) : (
            <FindMatch waits={waits} />
          )}
        </div>
      </div>
      {inviting && canInvite && <Friends state={state} onClose={() => setInviting(false)} />}
      {modes.choosing && <Modes state={state} onChoose={modes.choose} onClose={modes.close} />}
      {leaving && (
        <Sheet title="Leave this lobby?" onClose={() => setLeaving(false)}>
          {(close) => (
            <Question
              text={
                members.length > 1
                  ? "Your group stays without you."
                  : "You can open a new one from here."
              }
              ask={{ action: "lobbyLeave" }}
              yes="Leave"
              no="Stay"
              danger
              close={close}
            />
          )}
        </Sheet>
      )}
    </Scene>
  );
}

function FindMatch({ waits }: { waits: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = waits && setTimeout(() => setLate(true), REASON_TIME);
    return () => {
      clearTimeout(timer || undefined);
      setLate(false);
    };
  }, [waits]);
  if (!late) return <ActionButton action="queueStart" label="Find match" explains={false} />;
  return (
    <Card
      look="warning"
      icon={<Warning />}
      title="League can't start this queue. Look at your PC to see why."
    />
  );
}

const StarButton = ({ on, onClick }: { on: boolean; onClick: (on: boolean) => void }) => (
  <button
    type="button"
    className="round star"
    aria-label="Favorite"
    aria-pressed={on}
    onClick={() => onClick(on)}
  >
    {on ? <FullStar size={20} /> : <Star size={20} />}
  </button>
);

function Starred({ favorite, saved }: { favorite: Favorite; saved: boolean }) {
  const lanes = lanesText(favorite, " and ");
  return saved ? (
    <Card role="status" icon={<FullStar />} title="Saved as a favorite">
      {`${aboutMode(favorite).name}${lanes && `, ${lanes}`}`}
    </Card>
  ) : (
    <Unsaved />
  );
}

type Needs = "leader" | "group" | "lanes" | "picks";
/** What can be changed here, and when it matters to the player. */
const CHANGES: [Action, string, Needs?][] = [
  ["lobbyMode", "Changing the mode", "leader"],
  ["lobbyLanes", "Changing lanes", "lanes"],
  ["lobbyPicks", "Changing your picks", "picks"],
  ["lobbyLeave", "Leaving the lobby"],
  ["lobbyInvite", "Inviting friends"],
  ["lobbyOpen", "Changing who can join", "leader"],
  ["lobbyKick", "Kicking players", "group"],
  ["lobbyPromote", "Changing the leader", "group"],
  ["lobbyPermit", "Changing who can invite", "group"],
];

/** What doesn't work here since the last patch. */
function Off({ state, canQueue }: { state: RemoteState; canQueue: boolean }) {
  const { lobby, actions } = state;
  if (!lobby) return null;
  const leads = lobby.isLeader;
  const has = {
    leader: leads,
    group: leads && lobby.members.length > 1,
    lanes: lobby.lanes,
    picks: lobby.picks,
  };
  const here = CHANGES.filter(([action, , needs]) => actions[action] && (!needs || has[needs]));
  const off = here.filter(([action]) => actions[action] === "offThisPatch");
  const [first, ...more] = off;
  if (!first) return null;
  const all = off.length === here.length ? "Lobby changes" : "Some lobby changes";
  const what = more.length > 0 ? `${all} don't` : `${first[1]} doesn't`;
  const queue =
    canQueue && actions.queueStart !== "offThisPatch" ? " You can still queue here." : "";
  return (
    <Card role="status" look="warning" icon={<Warning />} title={`${what} work on this patch`}>
      {`Use your PC for that.${queue}`}
    </Card>
  );
}

function Block({ block, leader }: { block: BlockView; leader: string | undefined }): ReactNode {
  switch (block.type) {
    case "penalty":
      return <Penalty ms={block.remainingMs} />;
    case "notLeader":
      return (
        <Card
          icon={<Clock className="text-teal!" />}
          title={`Waiting for ${leader || "the party leader"}`}
        >
          Only the leader can start
        </Card>
      );
    case "other":
      return <Card look="warning" icon={<Warning />} title={block.text} />;
  }
}

function Penalty({ ms }: { ms: number }) {
  const left = useLeft(
    ms,
    useVarsel((varsel) => varsel.receivedAt),
  );
  return (
    <Card
      look="warning"
      icon={<Clock />}
      title="Queue penalty"
      end={
        <span role="timer" className="numbers">
          <Ticking text={timeLeft(left)} />
        </span>
      }
    >
      Until you can queue
    </Card>
  );
}
