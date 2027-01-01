import { useEffect } from "react";
import { useVarsel } from "./connection/store";
import { ChampSelect } from "./screens/ChampSelect";
import { Lobby } from "./screens/Lobby";
import { MatchFound } from "./screens/MatchFound";
import { Queue } from "./screens/Queue";
import { NoPc, Waiting } from "./screens/Waiting";
import { loadPictures } from "./valley/valley";

interface Props {
  /** The PC this phone is paired with. */
  pc: { name: string };
  /** The player wants to pair this phone again. */
  onPair: () => void;
}

export function App({ pc, onPair }: Props) {
  const status = useVarsel((varsel) => varsel.status);
  const state = useVarsel((varsel) => varsel.state);
  useEffect(loadPictures, []);
  // These stay on screen when the connection is lost, so they come first.
  if (state?.phase === "matchFound") return <MatchFound state={state} pc={pc.name} />;
  if (state?.champSelect) return <ChampSelect state={state} select={state.champSelect} pc={pc.name} />;
  if (!state || status !== "live") return <NoPc pc={pc.name} onPair={onPair} />;
  // What was open in the last lobby, such as the lanes, has to be closed in the next one.
  if (state.phase === "lobby") return <Lobby key={state.moment} state={state} />;
  if (state.phase === "inQueue") return <Queue state={state} />;
  return <Waiting key={state.moment} state={state} pc={pc.name} />;
}
