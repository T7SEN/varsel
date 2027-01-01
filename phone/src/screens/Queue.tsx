import { useVarsel } from "../connection/store";
import { ActionButton } from "../parts/ActionButton";
import { AlertsOff } from "../parts/AlertsOff";
import { Card } from "../parts/Card";
import { ChampionPicture } from "../parts/ChampionPicture";
import { ModeIcon } from "../parts/ModeIcon";
import { LaneWords, Member, Player } from "../parts/Player";
import { Ticking } from "../parts/Ticking";
import { TooLate } from "../parts/TooLate";
import { WatchOnly } from "../parts/WatchOnly";
import { WhoLeft } from "../parts/WhoLeft";
import { Bell } from "../parts/icons";
import { Scene, Space } from "../parts/Scene";
import { lobbyIcon, lobbyTitle } from "../parts/modes";
import { timePassed, useSeconds } from "../parts/time";
import type { LobbyView } from "../protocol/generated/LobbyView";
import type { QueueView } from "../protocol/generated/QueueView";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { onIphone } from "../setup/platform";

export function Queue({ state }: { state: RemoteState }) {
  return (
    <Scene art="queue" gear={false}>
      <h1 className="title title-line">Finding match</h1>
      {state.queue && <Timer {...state.queue} />}
      <Space />
      <div className="grid gap-2.5">
        <WatchOnly state={state} />
        <WhoLeft dodged={state.dodged}>You're back in the queue.</WhoLeft>
        <TooLate>You're back in the queue.</TooLate>
        <AlertsOff />
        {onIphone() && (
          <Card icon={<Bell />} title="Keep Varsel open">
            That's the most reliable way to get your alert.
          </Card>
        )}
        {state.lobby && <Group state={state} lobby={state.lobby} />}
        <ActionButton action="queueCancel" label="Cancel queue" look="quiet" />
      </div>
    </Scene>
  );
}

/** Who's in the queue together, and for what. */
function Group({ state, lobby }: { state: RemoteState; lobby: LobbyView }) {
  const { members, picks } = lobby;
  const [only, ...more] = members;
  const count = more.length > 0 ? `${members.length} players` : picks && "Your two picks";
  return (
    <section aria-label={lobbyTitle(lobby)} className="glass">
      <div className="glass-head queue-head">
        <ModeIcon art={lobbyIcon(lobby)} chosen={false} size={24} />
        <h2>{lobbyTitle(lobby)}</h2>
        {count && <small>{count}</small>}
      </div>
      {more.length > 0 && (
        <ul className="members queue-members">
          {members.map((member, place) => (
            <li key={member.player ?? place}>
              <div className="member">
                <Member member={member} lanes={!picks} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {only && more.length === 0 && !picks && (
        <div className="invite">
          <Player
            name={only.name}
            icon={only.icon}
            note={only.lanes.length > 0 && <LaneWords lanes={only.lanes} />}
          />
        </div>
      )}
      {picks && (
        <ul className="queue-picks">
          {picks.map(({ champion, lane }, place) => {
            const picked = state.champions.find(({ id }) => id === champion);
            return (
              <li key={place} className="queue-pick">
                <ChampionPicture champion={picked} />
                <span className="row-words">
                  <b>{picked?.name ?? "Champion"}</b>
                  <small>
                    <LaneWords lanes={[lane]} />
                  </small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Timer({ elapsedMs, estimateMs }: QueueView) {
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const passed = () => elapsedMs + performance.now() - receivedAt;
  useSeconds(passed);
  const time = timePassed(passed());
  return (
    <>
      <p role="timer" className="numbers queue-timer" data-long={time.length > 5 || undefined}>
        <Ticking text={time} />
      </p>
      {estimateMs !== null && (
        // Bold, because the end of it can be right in front of the beam.
        <p className="estimate">
          Estimated: {timePassed(estimateMs)}
        </p>
      )}
    </>
  );
}
