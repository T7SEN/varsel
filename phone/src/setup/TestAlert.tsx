// The last part of setup: alerts, whether they can be heard, and what they can't do.

import { useEffect, useRef, useState } from "react";
import appIcon from "../app-icon.svg";
import { canAlert, turnOnAlerts } from "../connection/alerts";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Guide } from "../parts/Guide";
import { Scene, Space, Title } from "../parts/Scene";
import { Again, Check, Warning } from "../parts/icons";
import { onIphone } from "./platform";
import { useTestAlert } from "./useTestAlert";

type At = "ask" | "blocked" | "test" | "help" | "allSet";

export function TestAlert({ onDone }: { onDone: () => void }) {
  const [at, go] = useState<At>(canAlert() ? "ask" : "allSet");
  switch (at) {
    case "ask":
    case "blocked":
      return <Ask blocked={at === "blocked"} go={go} />;
    case "test":
      return <Test go={go} />;
    case "help":
      return <Help go={go} />;
    case "allSet":
      return <AllSet onDone={onDone} />;
  }
}

interface Props {
  go: (to: At) => void;
}

export function Ask({ blocked, go }: Props & { blocked: boolean }) {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    const answer = await turnOnAlerts().catch(() => "failed" as const);
    setBusy(false);
    setFailed(answer === "failed");
    if (answer === "on") go("test");
    if (answer === "blocked") go("blocked");
  };
  return (
    <Scene art="alert">
      {blocked ? (
        <Title text="Allow notifications for Varsel in your phone's settings, then try again.">
          Alerts are blocked
        </Title>
      ) : (
        <>
          <Title text="Also for lobby invites and your turn to pick. When your phone asks, choose Allow.">
            Get an alert when your match is found
          </Title>
          <Sample />
        </>
      )}
      <Space />
      <div className="grid gap-3">
        {failed && (
          <Card
            role="alert"
            icon={<Warning />}
            title="Alerts couldn't be turned on"
          >
            Check this phone's internet connection and try again.
          </Card>
        )}
        <Button onClick={() => void turnOn()} disabled={busy}>
          {blocked ? "Try again" : "Turn on alerts"}
        </Button>
        <Button look="quiet" onClick={() => go("allSet")}>
          Not now
        </Button>
      </div>
    </Scene>
  );
}

/** The words come from the PC in a real one. */
const Sample = () => (
  <div className="sample">
    <img src={appIcon} alt="" />
    <span>
      <small>Varsel, now</small>
      <b>Match found</b>
      <span>Tap to accept. You have a few seconds.</span>
    </span>
  </div>
);

export function Test({ go }: Props) {
  const { live, onItsWay, send } = useTestAlert();
  const sent = useRef(false);
  useEffect(() => {
    if (!live || sent.current) return;
    sent.current = true;
    send();
  });
  return (
    <Scene art="alert">
      <Title text="Lock your phone and wait a few seconds for the sound.">
        Did you hear the test alert?
      </Title>
      <Space />
      <div className="grid gap-3">
        <Button onClick={() => go("allSet")}>
          Yes, I heard it
        </Button>
        <div className="flex gap-2.5">
          <Button look="quiet" onClick={() => go("help")}>
            No, help me fix it
          </Button>
          <button
            type="button"
            className="save save-quick"
            aria-label="Send it again"
            disabled={!live || onItsWay}
            onClick={send}
          >
            <Again size={21} />
          </button>
        </div>
      </div>
    </Scene>
  );
}

const HELP = {
  iphone: [
    "Turn off silent mode",
    "Turn off Focus, or allow Varsel in it",
    "In Settings, Notifications, Varsel, turn on Sounds",
  ],
  // Without an app of its own, Varsel's alerts belong to the browser.
  android: [
    "Turn off silent mode",
    "Turn off Do Not Disturb",
    "In your phone's settings, turn on sound for your browser's notifications",
  ],
};

export const Help = ({ go }: Props) => (
  <Scene art="night" dense>
    <Title>No sound? Check these</Title>
    <Guide steps={HELP[onIphone() ? "iphone" : "android"].map((text) => ({ text }))} />
    <Space />
    <div className="grid gap-3">
      <Button onClick={() => go("test")}>Send it again</Button>
      <Button look="quiet" onClick={() => go("allSet")}>
        Skip for now
      </Button>
    </div>
  </Scene>
);

export const AllSet = ({ onDone }: { onDone: () => void }) => (
  <Scene art="night">
    <Title text="Start the queue at your desk or from here.">You're all set</Title>
    <Space />
    <span className="all-set">
      <Check size={46} />
    </span>
    <Space />
    <div className="grid gap-3">
      <Card icon={<Warning />} title="Lost your signal?">
        Accept and pick on your PC until it's back.
      </Card>
      <Button onClick={onDone}>Go to your lobby</Button>
    </div>
  </Scene>
);
