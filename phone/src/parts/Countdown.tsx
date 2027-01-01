import type { LobbyView } from "../protocol/generated/LobbyView";
import { ModeIcon } from "./ModeIcon";
import { Ticking } from "./Ticking";
import { lobbyIcon, lobbyTitle } from "./modes";
import { timeLeft } from "./time";

/** How long League waits for an answer. */
const WINDOW = 12_000;

/** The time left to answer a match, with a bar that empties. */
export function Countdown({ left, lobby }: { left: number; lobby: LobbyView | null }) {
  return (
    <div className="mb-4">
      <div className="countdown-line">
        <span className="countdown-mode">
          {lobby && (
            <>
              <ModeIcon art={lobbyIcon(lobby)} chosen={false} size={26} />
              {lobbyTitle(lobby)}
            </>
          )}
        </span>
        <span role="timer" className="numbers countdown flex-none">
          <Ticking text={timeLeft(left)} />
        </span>
      </div>
      <div className="bar">
        <div style={{ transform: `scaleX(${Math.min(1, left / WINDOW)})` }} />
      </div>
    </div>
  );
}
