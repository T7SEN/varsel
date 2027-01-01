import { useEffect, useRef, useState } from "react";
import { animationsAreOn, turnAnimations } from "../animations";
import {
  type AlertChoice,
  alertsAreOn,
  canAlert,
  missesAlerts,
  turnOffAlerts,
  turnOnAlerts,
  wantAlert,
  wantedAlerts,
} from "../connection/alerts";
import { tellPc } from "../connection/commands";
import type { PairedPc } from "../connection/keys";
import { useVarsel } from "../connection/store";
import { leaves, lessMotion } from "../motion";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { LinkRow, Section, SwitchRow } from "../parts/Rows";
import { Scene } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { opens } from "../parts/guard";
import { Add, Bell, Swap, Trash, Warning } from "../parts/icons";
import { useGlide } from "../parts/useGlide";
import { onIphone } from "../setup/platform";
import { useTestAlert } from "../setup/useTestAlert";
import { hasLive } from "../valley/live";
import { allowTilt, tiltIsOn, turnOffTilt } from "../valley/tilt";
import { About } from "./About";
import { Report } from "./Report";

interface Props {
  pcs: PairedPc[];
  /** The one this phone is connected to. */
  pc: PairedPc;
  onSwitch: (pc: PairedPc) => void;
  /** Resolves once its alerts have stopped too. */
  onForget: (pc: PairedPc) => Promise<void>;
  onAdd: () => void;
  onBack: () => void;
}

export function Settings(props: Props) {
  const [page, setPage] = useState<Page>();
  const [open, setOpen] = useState(false);
  const back = () => setOpen(false);
  if (open && page === "about") return <About onBack={back} />;
  if (open && page === "report") return <Report onBack={back} />;
  const show = (page: Page) => {
    setPage(page);
    setOpen(true);
  };
  return <Everything {...props} onOpen={show} cameFrom={page} />;
}

/** What opens from here. */
type Page = "about" | "report";

interface EverythingProps extends Props {
  onOpen: (page: Page) => void;
  /** The page that was open before, so the focus belongs on the button that opens it. */
  cameFrom: Page | undefined;
}

function Everything(props: EverythingProps) {
  const { pcs, pc, onSwitch, onForget, onAdd, onBack, onOpen, cameFrom } = props;
  /** How many times the alerts were turned on or off here. */
  const [changes, setChanges] = useState(0);
  /** The one the player may want to forget. */
  const [asks, setAsks] = useState<PairedPc>();
  const list = useGlide();
  const title = useRef<HTMLHeadingElement>(null);
  const comesBack = useRef(cameFrom !== undefined);
  useEffect(() => {
    if (!comesBack.current) title.current?.focus();
  }, []);
  const forget = async (one: PairedPc) => {
    // Its button is about to go, and the page shouldn't jump.
    title.current?.focus({ preventScroll: true });
    await onForget(one);
    // The others may not know the address the alerts go to now.
    setChanges((before) => before + 1);
  };
  return (
    <Scene art="night" dense gear={false} onBack={onBack} opened full>
      <h1 ref={title} tabIndex={-1} className="title outline-none">
        Settings
      </h1>
      <div className="settings">
        {canAlert() ? (
          <Alerts onChange={() => setChanges((before) => before + 1)} />
        ) : (
          <>
            <Section>Alerts</Section>
            <Card icon={<Warning />} title="This phone can't get alerts">
              Keep Varsel open while you're in queue.
            </Card>
          </>
        )}
        <Early />
        <Section
          end={
            <button
              type="button"
              className="icon-button text-teal"
              aria-label="Pair another PC"
              onClick={onAdd}
            >
              <Add size={21} />
            </button>
          }
        >
          Your PCs
        </Section>
        <ul ref={list} className="list">
          {pcs.map((one) => (
            <Pc
              key={one.id}
              pc={one}
              current={one.id === pc.id}
              changes={changes}
              onSwitch={onSwitch}
              onForget={setAsks}
            />
          ))}
        </ul>
        <Background />
        <div className="list last">
          <LinkRow
            name="Report a problem"
            autoFocus={cameFrom === "report"}
            onClick={() => onOpen("report")}
          />
          <LinkRow
            name="About Varsel"
            text={`Version ${__VERSION__}`}
            autoFocus={cameFrom === "about"}
            onClick={() => onOpen("about")}
          />
        </div>
      </div>
      {asks && (
        <Sheet title={`Forget ${asks.name}?`} onClose={() => setAsks(undefined)}>
          {(close) => (
            <>
              <p className="sheet-text">You'd have to pair again to use it here.</p>
              <div className="two-buttons">
                <Button look="quiet" onClick={close}>
                  Keep
                </Button>
                <button
                  type="button"
                  className="action action-quiet action-danger"
                  onClick={() => {
                    close();
                    void forget(asks);
                  }}
                >
                  Forget
                </button>
              </div>
            </>
          )}
        </Sheet>
      )}
    </Scene>
  );
}

/** For a League version that nobody has checked. The PC remembers it, for that version only. */
function Early() {
  const on = useVarsel(({ status, state }) =>
    status === "live" && state?.phase !== "champSelect" ? (state?.early ?? null) : null,
  );
  const [asks, setAsks] = useState(false);
  if (on === null) return null;
  const turn = (on: boolean) => tellPc({ type: "pickEarly", on });
  return (
    <>
      <Section>Champion select</Section>
      <div className="list">
        <SwitchRow
          name="Use it on this patch"
          text="Not checked yet, so it may fail"
          on={on}
          opensSheet={!on}
          onClick={() => (on ? turn(false) : setAsks(true))}
        />
      </div>
      {asks && (
        <Sheet title="Use it on this patch?" onClose={() => setAsks(false)}>
          {(close) => (
            <>
              <p className="sheet-text">
                This League patch hasn't been checked yet. Picks or bans may fail, and you could get
                a dodge penalty. Stay near your PC.
              </p>
              <div className="two-buttons">
                <Button look="quiet" onClick={close}>
                  Keep off
                </Button>
                <Button
                  onClick={() => {
                    turn(true);
                    close();
                  }}
                >
                  Turn on
                </Button>
              </div>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

function Background() {
  const [moves, setMoves] = useState(animationsAreOn);
  const [follows, setFollows] = useState(tiltIsOn);
  const [refused, setRefused] = useState(false);
  const [canFollow] = useState(hasLive);
  const less = lessMotion();
  const alive = moves && !less;
  const follow = async () => {
    if (follows) turnOffTilt();
    // An iPhone asks the player first.
    const yes = !follows && (await allowTilt());
    setRefused(!follows && !yes);
    setFollows(yes);
  };
  return (
    <>
      <Section>Background</Section>
      <div className="list">
        <SwitchRow
          name="Animations"
          text={less ? "Turned off in your phone's settings" : undefined}
          on={alive}
          disabled={less}
          onClick={() => {
            turnAnimations(!moves);
            setMoves(!moves);
          }}
        />
        {canFollow && (
          <SwitchRow
            name="Move with my phone"
            on={alive && follows}
            disabled={!alive}
            onClick={() => void follow()}
          />
        )}
      </div>
      {refused && (
        <Card role="alert" icon={<Warning />} title="Your phone said no">
          Close Varsel, open it again, and allow it when your phone asks.
        </Card>
      )}
    </>
  );
}

interface PcProps {
  pc: PairedPc;
  /** The one this phone is connected to. */
  current: boolean;
  /** Changes when another address may be the right one. */
  changes: number;
  onSwitch: (pc: PairedPc) => void;
  onForget: (pc: PairedPc) => void;
}

const Pc = ({ pc, current, changes, onSwitch, onForget }: PcProps) => (
  <li ref={leaves} className="row row-pc" aria-label={pc.name}>
    <span className="row-words">
      <b>{pc.name}</b>
      {current ? <Here /> : <Away pc={pc} changes={changes} />}
    </span>
    <span className="row-icons">
      {!current && (
        <button
          type="button"
          className="icon-button"
          aria-label={`Switch to ${pc.name}`}
          onClick={() => onSwitch(pc)}
        >
          <Swap size={21} />
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={`Forget ${pc.name}`}
        aria-haspopup="dialog"
        onClick={opens(() => onForget(pc))}
      >
        <Trash size={20} />
      </button>
    </span>
  </li>
);

function Here() {
  const live = useVarsel(({ status }) => status === "live");
  return (
    <small className={live ? "text-teal" : undefined}>{live ? "Connected" : "Not connected"}</small>
  );
}

/** A PC only hears about a new address for alerts while the phone is connected to it. */
function Away({ pc, changes }: { pc: PairedPc; changes: number }) {
  const [misses, setMisses] = useState(false);
  useEffect(() => {
    missesAlerts(pc.id).then(setMisses, () => {});
  }, [pc, changes]);
  return <small>{misses ? "Switch to it once to get its alerts" : "Not connected"}</small>;
}

const WHY = {
  blocked: [
    "Alerts are blocked",
    "Allow notifications for Varsel in your phone's settings, then try again.",
  ],
  failed: [
    "Alerts couldn't be turned on",
    "Check this phone's internet connection and try again.",
  ],
  stuck: [
    "Alerts couldn't be turned off",
    "Check this phone's internet connection and try again.",
  ],
} as const;

/** What the alerts can be about. */
const CHOICES: [AlertChoice, string][] = [
  ["matchFound", "Match found"],
  ["invites", "Lobby invites"],
  ["turns", "Your turn to ban or pick"],
];

function Alerts({ onChange }: { onChange: () => void }) {
  const [on, setOn] = useState(false);
  const [wanted, setWanted] = useState(wantedAlerts);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<keyof typeof WHY | null>(null);
  const { live, onItsWay, send } = useTestAlert();
  useEffect(() => {
    alertsAreOn()
      .then(setOn, () => {})
      .finally(() => setBusy(false));
  }, []);
  const change = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const answer = on ? await turnOffAlerts() : await turnOnAlerts();
      if (answer === "blocked" || answer === "failed") setProblem(answer);
    } catch {
      setProblem(on ? "stuck" : "failed");
    }
    setOn(await alertsAreOn().catch(() => on));
    setBusy(false);
    onChange();
  };
  return (
    <>
      <Section
        end={
          <button
            type="button"
            className="section-button"
            aria-label={onItsWay ? "Test alert on its way" : "Send a test alert"}
            disabled={!on || !live || onItsWay}
            onClick={send}
          >
            <Bell size={18} />
            <span key={String(onItsWay)} className="words">
              {onItsWay ? "On its way" : "Send a test"}
            </span>
          </button>
        }
      >
        Alerts
      </Section>
      <div className="list">
        <SwitchRow
          name="Alerts on this phone"
          on={on}
          disabled={busy}
          onClick={() => void change()}
        />
        {CHOICES.map(([kind, name]) => (
          <SwitchRow
            key={kind}
            name={name}
            sub
            on={on && wanted[kind]}
            disabled={busy || !on}
            onClick={() => {
              void wantAlert(kind, !wanted[kind]);
              setWanted(wantedAlerts());
            }}
          />
        ))}
      </div>
      {/* Android waits with them until the phone is cooler or unlocked. */}
      {!onIphone() && (
        <p className="alert-note">
          A very warm phone can hold alerts back. Keep Varsel open until it cools down.
        </p>
      )}
      {problem && (
        <Card role="alert" icon={<Warning />} title={WHY[problem][0]}>
          {WHY[problem][1]}
        </Card>
      )}
      {onItsWay && (
        <div className="toast">
          <Card role="status" icon={<Bell className="text-teal" />} title="Test alert on its way">
            Lock your phone to hear it the way you will in queue.
          </Card>
        </div>
      )}
    </>
  );
}
