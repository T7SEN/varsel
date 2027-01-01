// Every screen without something to decide about a queue or a match.

import { type ReactNode, useContext, useSyncExternalStore } from "react";
import { retryLink } from "../connection/link";
import { useVarsel } from "../connection/store";
import { ActionButton } from "../parts/ActionButton";
import { AlertsOff } from "../parts/AlertsOff";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { Problem, useTap } from "../parts/Problem";
import { Removed } from "../parts/Removed";
import { useGuard } from "../parts/guard";
import { UpdateNow } from "../parts/UpdateNow";
import { WatchOnly } from "../parts/WatchOnly";
import { Clock, NoWifi, Warning } from "../parts/icons";
import { LANES } from "../parts/lanes";
import { Scene, Space, Title } from "../parts/Scene";
import { Pc, Ring, Status } from "../parts/Status";
import { OpenSettings } from "../parts/StatusBar";
import { Ticking } from "../parts/Ticking";
import { timeLeft, timePassed, useLeft, useSeconds } from "../parts/time";
import type { GameView } from "../protocol/generated/GameView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import type { Art } from "../valley/looks";
import { Home } from "./Home";
import { Invites, idsOf, useInvites } from "./Invites";
import { Modes, useModes } from "./Modes";

interface WaitProps {
  art?: Art;
  title: string;
  text?: string;
  gear?: boolean;
  /** At the bottom. */
  children?: ReactNode;
}

const Wait = ({ art = "closed", title, text, gear, children }: WaitProps) => (
  <Scene art={art} gear={gear}>
    <Title text={text}>{title}</Title>
    <Space />
    {children}
  </Scene>
);

/** The game that's running or just over. Varsel knows little about it if it opened later. */
function Playing({ game, pc }: { game: GameView | null; pc: string }) {
  const text = game?.over ? "Game over" : "In a game";
  if (!game?.champion && !game?.mode) return <Pc name={pc}>{text}</Pc>;
  const { champion, lane, mode, elapsedMs, over } = game;
  const end =
    elapsedMs !== null &&
    (over ? (
      <span role="img" aria-label="Game length" className="numbers status-length">
        {timePassed(elapsedMs)}
      </span>
    ) : (
      <GameTime elapsedMs={elapsedMs} />
    ));
  if (!champion) return <Pc name={mode ?? pc} end={end}>{pc}</Pc>;
  return (
    <Status
      picture={<ChampionPicture champion={champion} />}
      title={champion.name}
      text={[lane && LANES[lane].name, mode].filter(Boolean).join(", ")}
      end={end}
    />
  );
}

function GameTime({ elapsedMs }: { elapsedMs: number }) {
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const passed = () => elapsedMs + performance.now() - receivedAt;
  useSeconds(passed);
  return (
    <span role="timer" aria-label="Game time" className="numbers status-time">
      <Ticking text={timePassed(passed())} />
    </span>
  );
}

function selectText({ champSelectOnPhone, early, actions }: RemoteState): string | undefined {
  if (champSelectOnPhone) return undefined;
  const there = "Ban, pick and lock in there.";
  if (early === false) return `This patch isn't checked yet. ${there}`;
  const off = actions.champSelectLock === "offThisPatch";
  return off ? `Picking isn't working on this patch. ${there}` : there;
}

/** League has nothing for the phone to do now. */
export function Waiting({ state, pc }: { state: RemoteState; pc: string }) {
  switch (state.phase) {
    case "leagueClosed":
      return (
        <Wait title="League is closed" text="Open it on your PC and your lobby shows up here.">
          <Pc name={pc} end={<Spinner />}>
            Waiting for League
          </Pc>
        </Wait>
      );
    case "noLobby":
      return <NoLobby state={state} pc={pc} />;
    case "champSelect":
      if (state.lobby?.picks) {
        return (
          <Wait
            art="queue"
            gear={false}
            title="Getting your game ready"
            text="Your picks are set. The game starts in a moment."
          >
            <Pc name={pc} end={<Spinner />}>
              Starting the game
            </Pc>
          </Wait>
        );
      }
      return (
        <Wait
          art="queue"
          title={`Champion select${state.champSelectOnPhone ? "" : " is on your PC"}`}
          text={selectText(state)}
        >
          <Pc name={pc}>In champion select</Pc>
        </Wait>
      );
    case "inGame":
      return (
        <Wait
          art="night"
          title="In a game"
          text="Your lobby comes back here after the game."
        >
          <Playing game={state.game} pc={pc} />
        </Wait>
      );
    case "honor":
      return (
        <Wait
          art="night"
          title="Game over"
          text="Honor a teammate on your PC first if you want to."
        >
          <div className="grid gap-2.5">
            <Playing game={state.game} pc={pc} />
            <Card icon={<Warning />} title="Going back skips honoring">
              You can't honor anyone after that.
            </Card>
            <ActionButton action="lobbyReturn" label="Back to lobby" />
          </div>
        </Wait>
      );
    case "afterGame":
      return (
        <Wait art="night" title="Game over" text="Your results are on your PC.">
          <div className="grid gap-2.5">
            <Playing game={state.game} pc={pc} />
            <ActionButton action="lobbyReturn" label="Back to lobby" />
          </div>
        </Wait>
      );
    default:
      return (
        <Wait
          title="Not supported here, use your PC"
          text="This part of League only works on your PC."
        >
          <Pc name={pc}>League is open</Pc>
        </Wait>
      );
  }
}

function NoLobby({ state, pc }: { state: RemoteState; pc: string }) {
  const modes = useModes();
  const tap = useTap();
  const invites = useInvites(state);
  const guard = useGuard(modes.choosing ? "" : idsOf(invites));
  // What's open stays open when an invite comes in.
  const list = modes.choosing && (
    <Modes state={state} onChoose={modes.choose} onClose={modes.close} />
  );
  if (invites.length > 0) {
    return (
      <>
        <Invites
          state={state}
          invites={invites}
          canChoose={modes.status === "ready"}
          onModes={modes.open}
          guard={guard}
        />
        {list}
      </>
    );
  }
  if (modes.status === "ready") {
    return (
      <>
        <Home state={state} onModes={modes.open} guard={guard} />
        {list}
      </>
    );
  }
  return (
    <Wait art="night" title="No lobby yet" text="Make one on your PC and it shows up here.">
      <div className="grid gap-2.5">
        <WatchOnly state={state} />
        <Removed state={state} />
        <Problem tap={tap} />
        {modes.status === "offThisPatch" && (
          <Card
            look="warning"
            icon={<Warning />}
            title="Changing the mode doesn't work on this patch"
          />
        )}
        <AlertsOff />
        <Pc name={pc} end={<Spinner />}>
          League is open
        </Pc>
      </div>
    </Wait>
  );
}

function onOnline(listener: () => void) {
  addEventListener("online", listener);
  addEventListener("offline", listener);
  return () => {
    removeEventListener("online", listener);
    removeEventListener("offline", listener);
  };
}

/** There's no session with the PC. */
export function NoPc({ pc, onPair }: { pc: string; onPair?: () => void }) {
  const openSettings = useContext(OpenSettings);
  const status = useVarsel((varsel) => varsel.status);
  const update = useVarsel((varsel) => varsel.update);
  const online = useSyncExternalStore(onOnline, () => navigator.onLine);
  if (!online && (status === "connecting" || status === "lost")) {
    return (
      <Wait
        art="lost"
        title="This phone is offline"
        text="If you're in queue, stay near your PC and accept there."
      >
        <Status
          picture={
            <Ring>
              <NoWifi size={21} />
            </Ring>
          }
          title="No internet connection"
          text="Varsel connects by itself when it's back"
          end={<Spinner />}
        />
      </Wait>
    );
  }
  switch (status) {
    case "pcOffline":
      return (
        <Wait
          title="Can't reach your PC"
          text="It may be off, asleep or offline, or Varsel isn't running on it."
        >
          <Pc name={pc} end={<Spinner />}>
            Waiting for it to come back
          </Pc>
        </Wait>
      );
    case "lost":
      return (
        <Wait
          art="lost"
          title="Lost connection to your PC"
          text="If you're in queue, stay near your PC and accept there."
        >
          <Pc name={pc} end={<Spinner />}>
            Trying to reconnect
          </Pc>
        </Wait>
      );
    case "replaced":
      return (
        <Wait
          title="Varsel is open somewhere else"
          text="Another page on this phone is connected to your PC now."
        >
          <Button onClick={retryLink}>Use it here</Button>
        </Wait>
      );
    case "unpaired":
      return (
        <Wait
          title="This phone was removed"
          text={`Someone removed it in Varsel on ${pc}. Pair it again to use it.`}
          gear={false}
        >
          <div className="grid gap-2.5">
            {onPair && <Button onClick={onPair}>Pair again</Button>}
            {openSettings && (
              <Button look="quiet" onClick={openSettings}>
                Settings
              </Button>
            )}
          </div>
        </Wait>
      );
    case "relayFull":
      return (
        <Wait
          title="Varsel is full right now"
          text="Too many people are using it today. Use your PC until there's room again."
        >
          <NextTry />
        </Wait>
      );
    case "updateNeeded":
      return update === "phone" ? (
        <Wait
          title="Update Varsel on this phone"
          text="Your PC has a newer version, and the two have to match."
        >
          <UpdateNow />
        </Wait>
      ) : (
        <Wait
          title="Update Varsel on your PC"
          text="This phone has a newer version, and the two have to match."
        >
          <Pc name={pc} end={<Spinner />}>
            Waiting for the update
          </Pc>
        </Wait>
      );
    default:
      return (
        <Wait title="Connecting to your PC">
          <Pc name={pc} end={<Spinner />}>
            Connecting
          </Pc>
        </Wait>
      );
  }
}

function NextTry() {
  const retryAt = useVarsel((varsel) => varsel.retryAt);
  const left = useLeft(0, retryAt);
  return (
    <Status
      picture={
        <Ring>
          <Clock size={21} />
        </Ring>
      }
      title="Next try"
      text="Keep this open and it connects by itself"
      end={
        <span role="timer" className="numbers status-time">
          <Ticking text={timeLeft(left)} />
        </span>
      }
    />
  );
}
