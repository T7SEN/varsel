import { useCallback, useEffect, useRef, useState } from "react";
import { leaves } from "../../../phone/src/motion";
import { Clock, Cross, PhoneIcon, Warning } from "./icons";
import { Alert, Device, Fact, Light, Title, useName } from "./parts";
import { approvePairing, startPairing } from "./pc";
import type { Offer, Phone, View } from "./pc";

type Stage = NonNullable<View["pairing"]>;

type Paired = Stage & { stage: "paired" };

/** Why a pairing came to nothing. */
function failure(stage: Stage): [title: string, text: string] | undefined {
  switch (stage.stage) {
    case "expired":
      return ["This code has expired", "Codes last 2 minutes."];
    case "refused":
      return ["The phone wasn't paired", "It needs a new code to try again."];
    case "tooManyTries":
      return ["Too many wrong tries", "A new code is safer."];
    case "tooManyPhones":
      return ["You already have 20 phones", "Remove one first."];
    case "notSaved":
      return ["Varsel couldn't save the phone", "Check that your disk isn't full."];
    default:
      return undefined;
  }
}

interface PairProps {
  stage: Stage | null;
  phones: Phone[];
  onDone: () => void;
  onPhones: () => void;
}

export const Pair = (props: PairProps) => (
  <>
    <Title up="Phones" onUp={props.onPhones}>
      Pair a phone
    </Title>
    <div className="stage pairing">
      <Now {...props} />
    </div>
  </>
);

/** What this pairing needs now. */
function Now({ stage, phones, onDone, onPhones }: PairProps) {
  const [offer, setOffer] = useState<Offer & { until: number }>();
  const [error, setError] = useState<string>();
  // The window opened while the digits waited for an answer. A new code would end that pairing.
  const [joined, setJoined] = useState(stage?.stage === "compare");

  const start = useCallback(async () => {
    setOffer(undefined);
    setError(undefined);
    try {
      const made = await startPairing();
      setOffer({ ...made, until: performance.now() + made.expiresInMs });
    } catch (why) {
      setError(String(why));
    }
  }, []);

  // The phone went away, and this window never had the code that still works.
  if (joined && stage?.stage === "open") setJoined(false);

  useEffect(() => {
    if (!joined) void start();
  }, [joined, start]);

  if (stage?.stage === "compare") {
    // The key gives every phone its own buttons, so a late click can't hit the next one's.
    return <Compare key={stage.id} {...stage} />;
  }
  const again = () => (joined ? setJoined(false) : void start());
  if (error) {
    return (
      <div key="problem" ref={leaves} className="box glass">
        <span className="ring">
          <Warning size={26} />
        </span>
        <h2 role="alert">{error}</h2>
        <button type="button" className="button-main" onClick={again}>
          Make a new code
        </button>
      </div>
    );
  }
  const over = (offer || joined) && stage;
  if (over && stage.stage === "paired") {
    return (
      <Done
        paired={stage}
        connected={phones.some(({ id, connected }) => id === stage.phone && connected)}
        onDone={onDone}
      />
    );
  }
  const failed = over ? failure(stage) : undefined;
  if (failed) {
    const [title, text] = failed;
    const [next, go] =
      stage?.stage === "tooManyPhones"
        ? ["Show my phones", onPhones]
        : ["Make a new code", again];
    return (
      <div key={title} ref={leaves} className="box glass">
        <span className="ring">
          {stage?.stage === "expired" ? <Clock size={26} /> : <Cross size={26} />}
        </span>
        <div role="status">
          <h2>{title}</h2>
          <p>{text}</p>
        </div>
        <button type="button" className="button-main" onClick={go}>
          {next}
        </button>
      </div>
    );
  }
  return offer && <Codes offer={offer} />;
}

interface DoneProps {
  paired: Paired;
  connected: boolean;
  onDone: () => void;
}

/** The phone lights up, and can get another name right away. */
function Done({ paired: { phone, name }, connected, onDone }: DoneProps) {
  const [error, setError] = useState<string>();
  const naming = useName({ id: phone, name }, setError);
  return (
    <div ref={leaves} className="box box-wide glass">
      <Device on />
      <div className="info">
        <div className="named">
          {naming.name}
          {naming.buttons}
        </div>
        <span role="status">
          <Light on>{connected ? "Paired and connected" : "Paired"}</Light>
        </span>
        <p>
          It connects by itself from now on. Next, turn on alerts on your phone so you don't miss a
          match.
        </p>
        <button type="button" className="button-main" onClick={onDone}>
          Done
        </button>
      </div>
      <Alert>{error}</Alert>
    </div>
  );
}

/** The two ways to pair. */
function Codes({ offer }: { offer: Offer & { until: number } }) {
  const [first, second] = offer.code.split("-");
  return (
    <div ref={leaves} className="codes">
      <section className="glass">
        <h2>Scan it</h2>
        <img
          alt="QR code"
          className="qr"
          src={`data:image/svg+xml,${encodeURIComponent(offer.qrSvg)}`}
        />
        <TimeLeft until={offer.until} whole={offer.expiresInMs} />
      </section>
      <section className="glass">
        <h2>Or type it</h2>
        <p className="numbers">
          <span>{first}</span>
          <span className="sr-only">-</span>
          <span>{second}</span>
        </p>
        <small>
          Open Varsel on your phone
          <br />
          and type this code.
        </small>
      </section>
      <div className="tip glass">
        <PhoneIcon size={22} />
        <Fact
          title="On an iPhone?"
          text="Add Varsel to your Home Screen first, then scan from there."
        />
      </div>
    </div>
  );
}

function TimeLeft({ until, whole }: { until: number; whole: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, until - now);
  const seconds = Math.ceil(left / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <div className="time" data-late={seconds <= 15 || undefined}>
      <span className="track">
        <span style={{ width: `${(left / whole) * 100}%` }} />
      </span>
      <b role="timer">
        {[...time].map((digit, place) => (
          <i key={`${place} ${digit}`} className="tick">
            {digit}
          </i>
        ))}
      </b>
    </div>
  );
}

function Compare({ id, name, digits }: Stage & { stage: "compare" }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <div ref={leaves} className="box glass">
      <h2 ref={title} tabIndex={-1} className="outline-none">
        Same digits on your phone?
      </h2>
      <p className="numbers">
        {[...digits].map((digit, place) => (
          // They stay the same as long as this is open.
          <span key={place}>{digit}</span>
        ))}
      </p>
      <p>{name} wants to pair. If the digits differ, someone else may be trying to get in.</p>
      <div className="answers">
        <button type="button" className="button" onClick={() => void approvePairing(id, false)}>
          Refuse
        </button>
        <button type="button" className="button-main" onClick={() => void approvePairing(id, true)}>
          Approve
        </button>
      </div>
    </div>
  );
}
