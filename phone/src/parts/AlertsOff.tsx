import { useEffect, useState } from "react";
import {
  type LostAlerts,
  lostAlerts,
  tellAlerts,
  turnOffAlerts,
  turnOnAgain,
  wantedAlerts,
} from "../connection/alerts";
import { useKept } from "../kept";
import { currentTitle } from "../motion";
import { Card, Spinner } from "./Card";
import { useStill } from "./guard";
import { BellOff, Check, Cross } from "./icons";

/** How long the good news stays. */
const READ_TIME = 5000;

type Now = Exclude<LostAlerts, "on"> | "failed" | "back";

const WORDS: Record<Now, [title: string, text: string]> = {
  off: ["Alerts are off", "You could miss a match."],
  blocked: ["Alerts are blocked", "Allow notifications for Varsel in your phone's settings."],
  failed: ["Alerts couldn't be turned on", "Check this phone's internet connection."],
  back: ["Alerts are on again", "You'll hear when a match is found."],
};
/** What these say is only true for a player who wants to hear about matches. */
const ABOUT_MATCHES: Now[] = ["off", "back"];

/**
 * The phone can take the permission away, for example when the app gets installed. Without this,
 * the player would only find out by missing a match.
 */
export function AlertsOff() {
  // Coming back from the phone's settings, the connection is gone for a moment.
  const [now, setNow] = useKept<Now | null>("alerts off", null);
  const [asking, setAsking] = useState(false);
  const still = useStill(now ?? "");

  useEffect(() => {
    let gone = false;
    const look = async () => {
      const lost = await lostAlerts();
      if (gone) return;
      setNow((before) => {
        if (lost === "on") return before && "back";
        return lost && before === "failed" ? before : lost;
      });
    };
    void look();
    // The player may have been in the phone's settings.
    const seen = () => {
      if (document.visibilityState === "visible") void look();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", seen);
    };
  }, [setNow]);

  useEffect(() => {
    if (now !== "back") return;
    void tellAlerts();
    const timer = setTimeout(() => setNow(null), READ_TIME);
    return () => clearTimeout(timer);
  }, [now, setNow]);

  if (!now) return null;
  const turnOn = async () => {
    setAsking(true);
    const answer = await turnOnAgain().catch(() => "failed" as const);
    setAsking(false);
    setNow(answer === "on" ? "back" : answer === "closed" ? "off" : answer);
  };
  const leaveOff = () => {
    setNow(null);
    void turnOffAlerts();
    currentTitle()?.focus({ preventScroll: true });
  };
  const [title, text] = WORDS[now];
  const icon = now === "back" ? <Check className="text-teal!" /> : <BellOff />;
  return (
    <div onClickCapture={still}>
      <Card
        look="alerts"
        role={now === "blocked" || now === "failed" ? "alert" : "status"}
        icon={asking ? <Spinner /> : icon}
        title={
          <span key={now} className="words">
            {title}
          </span>
        }
        end={
          now !== "back" && (
            <span className="card-buttons">
              {now !== "blocked" && (
                <button
                  type="button"
                  className="small-button"
                  disabled={asking}
                  onClick={() => void turnOn()}
                >
                  <span>Turn on</span>
                </button>
              )}
              <button
                type="button"
                className="icon-button text-soft"
                aria-label="Leave alerts off"
                onClick={leaveOff}
              >
                <Cross size={18} />
              </button>
            </span>
          )
        }
      >
        {(wantedAlerts().matchFound || !ABOUT_MATCHES.includes(now)) && (
          <span key={now} className="words">
            {text}
          </span>
        )}
      </Card>
    </div>
  );
}
