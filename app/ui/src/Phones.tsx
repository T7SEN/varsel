import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { glide, leaves } from "../../../phone/src/motion";
import { Bell, BellOff, Bin, Check, Dash, Plus } from "./icons";
import { Alert, Device, Fact, IconButton, Light, Spinner, useName } from "./parts";
import { removePhone, tryAlerts } from "./pc";
import type { Phone } from "./pc";

/** What a phone can be told about. */
const KINDS: [keyof NonNullable<Phone["alerts"]>, string][] = [
  ["matchFound", "Match found"],
  ["invites", "Lobby invites"],
  ["turns", "Your turn to ban or pick"],
];

const wanted = (phone: Phone) => KINDS.filter(([kind]) => phone.alerts?.[kind]);

export function Phones({ phones, onPair }: { phones: Phone[]; onPair: () => void }) {
  const [error, setError] = useState<string>();
  const now = useNow();
  const list = useRef<HTMLUListElement>(null);
  const seen = useRef(new Map());
  useLayoutEffect(() => {
    if (list.current) glide(list.current, seen.current);
  }, [phones]);
  const [only, second] = phones;
  const pair = (text: string, small?: string) => (
    <button type="button" className="pair-new" onClick={onPair}>
      <i>
        <Plus size={small ? 22 : 16} />
      </i>
      <b>{text}</b>
      {small && <small>{small}</small>}
    </button>
  );

  return (
    <>
      <h1>Your phones</h1>
      <div className="stage phones">
        {!only && <div className="one">{pair("Pair your first phone", "It takes a minute.")}</div>}
        {only && !second && (
          <>
            <div className="one">
              <Only key={only.id} phone={only} now={now} onError={setError} />
              {pair("Pair another phone", "Up to 20 can be paired.")}
            </div>
            <TestAlert phones={phones} />
          </>
        )}
        {second && (
          <>
            <ul ref={list}>
              {phones.map((phone) => (
                <Row key={phone.id} phone={phone} now={now} onError={setError} />
              ))}
            </ul>
            <div className="under">
              {pair("Pair another phone")}
              <TestAlert phones={phones} />
            </div>
          </>
        )}
      </div>
      <Alert>{error}</Alert>
    </>
  );
}

interface PhoneProps {
  phone: Phone;
  now: number;
  onError: (why: string | undefined) => void;
}

/** Asks before it removes a phone. The keyboard starts on the button that changes nothing. */
function useRemoving({ id, name }: Phone, onError: PhoneProps["onError"]) {
  const [asks, setAsks] = useState(false);
  const [cameBack, setCameBack] = useState(false);
  const keep = () => {
    setAsks(false);
    setCameBack(true);
  };
  const remove = async () => {
    onError(undefined);
    try {
      await removePhone(id);
    } catch (why) {
      onError(String(why));
      keep();
    }
  };
  return {
    asks,
    button: (
      <IconButton
        name={`Remove ${name}`}
        icon={<Bin />}
        autoFocus={cameBack}
        onClick={() => setAsks(true)}
      />
    ),
    answers: (
      <div className="answers">
        <button type="button" className="button" autoFocus onClick={keep}>
          Keep
        </button>
        <button type="button" className="button button-warn" onClick={() => void remove()}>
          Remove
        </button>
      </div>
    ),
  };
}

const PAIR_AGAIN = "To use it again, you'd have to pair it again.";

const whenHere = ({ connected, lastSeen }: Phone, now: number) =>
  connected ? "Connected" : lastSeenText(lastSeen, now);

/** The only phone gets a big card with its alerts. */
function Only({ phone, now, onError }: PhoneProps) {
  const removing = useRemoving(phone, onError);
  const naming = useName(phone, onError, removing.button);
  const some = wanted(phone).length > 0;
  return (
    <div className="phone glass">
      <Device on={phone.connected} />
      {removing.asks ? (
        <div key="asks" className="info ask">
          <b>Remove {phone.name}?</b>
          <small>{PAIR_AGAIN}</small>
          {removing.answers}
        </div>
      ) : (
        <div key="info" className="info">
          <div className="named">
            {naming.name}
            {naming.buttons}
          </div>
          <Light on={phone.connected}>{whenHere(phone, now)}</Light>
          <h2 key={String(some)} className="words">
            {some ? "Alerts" : "Alerts are off"}
          </h2>
          <ul>
            {KINDS.map(([kind, name]) => {
              const on = phone.alerts?.[kind] ?? false;
              return (
                <li key={kind} data-off={!on || undefined}>
                  {on ? <Check key="on" size={16} /> : <Dash key="off" size={16} />}
                  {name}
                  {!on && <span className="sr-only">, off</span>}
                </li>
              );
            })}
          </ul>
          <small>{some ? "Change these on your phone." : "Turn them on from your phone."}</small>
        </div>
      )}
    </div>
  );
}

/** One of several. */
function Row({ phone, now, onError }: PhoneProps) {
  const removing = useRemoving(phone, onError);
  const naming = useName(phone, onError, removing.button);
  const kinds = wanted(phone).map(([, name]) => name);
  const alerts =
    kinds.length === KINDS.length ? "All alerts" : kinds.join(", ") || "Alerts are off";
  return (
    <li ref={leaves} className="glass">
      <Device on={phone.connected} />
      {removing.asks ? (
        <>
          <Fact title={`Remove ${phone.name}?`} text={PAIR_AGAIN} />
          {removing.answers}
        </>
      ) : (
        <>
          <span className="called">
            {naming.name}
            <Light on={phone.connected}>{whenHere(phone, now)}</Light>
          </span>
          {!naming.typing && (
            <span className="kinds" data-off={kinds.length === 0 || undefined}>
              {kinds.length > 0 ? <Bell size={17} /> : <BellOff size={17} />}
              {alerts}
            </span>
          )}
          {naming.buttons}
        </>
      )}
    </li>
  );
}

/** How long it says that the alert is on its way. */
const SENT_TIME = 6000;

function TestAlert({ phones }: { phones: Phone[] }) {
  const [state, setState] = useState<"sending" | "sent" | { failed: string }>();
  useEffect(() => {
    if (state !== "sent") return;
    const timer = setTimeout(() => setState(undefined), SENT_TIME);
    return () => clearTimeout(timer);
  }, [state]);
  const able = phones.some((phone) => phone.alerts);
  const failed = typeof state === "object";
  const several = phones.length > 1;
  const text = failed
    ? state.failed
    : state === "sent"
      ? several
        ? "It's on its way."
        : "It's on its way to your phone."
      : able
        ? several
          ? "Every phone with alerts gets one."
          : "Varsel sends one to your phone right now."
        : "Turn them on first, then try one.";
  const send = async () => {
    setState("sending");
    try {
      await tryAlerts();
      setState("sent");
    } catch (why) {
      setState({ failed: String(why) });
    }
  };
  return (
    <Offer title="Do your alerts work?" text={text} warns={failed}>
      <button
        type="button"
        className="button"
        disabled={!able || state === "sending"}
        data-done={state === "sent" || undefined}
        onClick={() => void send()}
      >
        {state === "sending" && <Spinner />}
        {state === "sent" && <Check size={15} />}
        {state === "sent" ? "Sent" : "Send a test alert"}
      </button>
    </Offer>
  );
}

interface OfferProps {
  title: string;
  text: string;
  warns?: boolean;
  children: ReactNode;
}

/** Something Varsel can do, with the button for it. */
export const Offer = ({ title, text, warns = false, children }: OfferProps) => (
  <div className="offer glass">
    <span role="status">
      <Fact title={title} text={text} warns={warns} />
    </span>
    {children}
  </div>
);

/** Seconds since 1970, new every half minute. */
function useNow(): number {
  const read = () => Math.floor(Date.now() / 1000);
  const [now, setNow] = useState(read);
  useEffect(() => {
    const timer = setInterval(() => setNow(read()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const AGO = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function lastSeenText(at: number | null, now: number): string {
  if (at === null) return "Never connected";
  const minutes = Math.round((now - at) / 60);
  if (minutes < 1) return "Last seen just now";
  if (minutes < 60) return `Last seen ${AGO.format(-minutes, "minute")}`;
  if (minutes < 24 * 60) return `Last seen ${AGO.format(-Math.round(minutes / 60), "hour")}`;
  return `Last seen ${AGO.format(-Math.round(minutes / 60 / 24), "day")}`;
}
