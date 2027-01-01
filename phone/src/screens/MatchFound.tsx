import { type PendingCommand, useVarsel } from "../connection/store";
import { ActionButton } from "../parts/ActionButton";
import { Reconnecting } from "../parts/Card";
import { Countdown } from "../parts/Countdown";
import { LostBar } from "../parts/LostBar";
import { Check, Cross } from "../parts/icons";
import { Scene, Space } from "../parts/Scene";
import { useLeft } from "../parts/time";
import type { Answer } from "../protocol/generated/Answer";
import type { RemoteState } from "../protocol/generated/RemoteState";
import { NoPc } from "./Waiting";

/** League's word counts first. The tap only says something once League has confirmed it. */
function answerFor({ readyCheck, moment }: RemoteState, tap: PendingCommand | null): Answer {
  if (readyCheck && readyCheck.answer !== "none") return readyCheck.answer;
  if (tap?.phase !== "confirmed" || tap.moment !== moment) return "none";
  return tap.action === "readyDecline" ? "declined" : "accepted";
}

export function MatchFound({ state, pc }: { state: RemoteState; pc: string }) {
  const connected = useVarsel((varsel) => varsel.status === "live");
  const pending = useVarsel((varsel) => varsel.pending);
  const receivedAt = useVarsel((varsel) => varsel.receivedAt);
  const left = useLeft(state.readyCheck?.remainingMs ?? 0, receivedAt);
  // By now the match has started or is gone, and only the PC knows which.
  if (!connected && left === 0) return <NoPc pc={pc} />;

  const answer = answerFor(state, pending);
  const elsewhere = pending?.reason === "alreadyAnswered" && pending.moment === state.moment;
  const answered = answer !== "none" || elsewhere;
  return (
    <Scene art={connected ? "match" : "lost"} gear={false}>
      <div role="alert">
        <h1 className="title title-match">Match found</h1>
      </div>
      <Space />
      <div className="flex flex-col">
        {state.readyCheck && <Countdown left={left} lobby={state.lobby} />}
        {/* Everything in here is the same size, so nothing moves when it changes. */}
        <div className="zone">
          {answered && <Answered answer={answer} elsewhere={elsewhere} />}
          {!answered && !connected && <LostBar advice="Accept there if you can." />}
          {!answered && connected && <Buttons state={state} />}
        </div>
        <div className="under">
          {!connected && <Reconnecting />}
          {connected && answer !== "declined" && !state.champSelectOnPhone && (
            <p className="note">You'll need your PC for champion select.</p>
          )}
        </div>
      </div>
    </Scene>
  );
}

function Buttons({ state }: { state: RemoteState }) {
  const { readyAccept, readyDecline } = state.actions;
  const allOff = readyAccept === "offThisPatch" && readyDecline === "offThisPatch";
  return (
    <>
      <ActionButton action="readyAccept" label="Accept" look="accept" />
      {!allOff && <ActionButton action="readyDecline" label="Decline" look="quiet" />}
    </>
  );
}

const ELSEWHERE = "This match was already answered.";

function Answered({ answer, elsewhere }: { answer: Answer; elsewhere: boolean }) {
  const words = { none: ELSEWHERE, accepted: "Accepted", declined: "Declined" }[answer];
  const more = elsewhere ? ELSEWHERE : answer === "accepted" && "Waiting for the other players";
  const no = answer === "declined";
  return (
    <div role="status" className={`answered ${no ? "answered-no" : ""}`}>
      <span className="answered-icon">{no ? <Cross size={24} /> : <Check size={24} />}</span>
      <b>{words}</b>
      {answer !== "none" && more && <small>{more}</small>}
    </div>
  );
}
