import { useEffect, useRef, useState } from "react";
import type { PairedPc } from "../connection/keys";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { Scene, Space, Title } from "../parts/Scene";
import { Pc } from "../parts/Status";
import { Warning } from "../parts/icons";
import type { Identity } from "../wasm/varsel_wasm";
import { PairError, pairByCode } from "./handshake";
import { phoneName } from "./platform";
import { PROBLEMS } from "./problems";

const LENGTH = 8;

interface Props {
  me: Identity;
  /** Fails when it can't be saved. */
  onPaired: (pc: PairedPc) => Promise<void>;
  /** To the camera. */
  onBack: () => void;
}

/** Only what can be in a code, however it was typed or pasted. */
const lettersOf = (typed: string) =>
  typed
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, LENGTH);

export function Code({ me, onPaired, onBack }: Props) {
  const [code, setCode] = useState("");
  const [digits, setDigits] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<[title: string, text: string] | null>(null);
  const pairing = useRef<AbortController>(null);
  const whole = code.length === LENGTH;

  useEffect(() => () => pairing.current?.abort(), []);

  const pair = async () => {
    const stop = new AbortController();
    pairing.current = stop;
    setBusy(true);
    setProblem(null);
    try {
      const phone = { site: location.origin, me, name: await phoneName() };
      await onPaired(await pairByCode(phone, code, stop.signal, setDigits));
    } catch (error) {
      if (stop.signal.aborted) return;
      const why = error instanceof PairError ? error.why : "noConnection";
      setProblem(
        why === "badCode"
          ? ["That code didn't work", "Check it, or make a new one on your PC."]
          : PROBLEMS[why],
      );
      setDigits(null);
      setBusy(false);
    }
  };
  const cancel = () => {
    pairing.current?.abort();
    setDigits(null);
    setBusy(false);
  };

  if (digits) return <Digits digits={digits} onCancel={cancel} />;
  return (
    <Scene art="closed" dense status="unpaired" onBack={onBack}>
      <Title text="It's under the QR code and lasts 2 minutes.">Type the code from your PC</Title>
      <form
        className="grid gap-3 pt-5.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (whole && !busy) void pair();
        }}
      >
        <div className="code">
          {Array.from({ length: LENGTH }, (_, place) => (
            <span
              key={place}
              aria-hidden="true"
              className={place === code.length && !busy ? "next" : undefined}
            >
              {code[place]}
            </span>
          ))}
          <input
            aria-label="Code"
            value={code}
            onChange={({ target }) => setCode(lettersOf(target.value))}
            // The boxes can only show the cursor at the end.
            onSelect={({ currentTarget: { value }, currentTarget }) =>
              currentTarget.selectionStart !== value.length &&
              currentTarget.setSelectionRange(value.length, value.length)
            }
            autoFocus
            readOnly={busy}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
          />
        </div>
        {problem && (
          <Card role="alert" icon={<Warning />} title={problem[0]}>
            {problem[1]}
          </Card>
        )}
        <Button disabled={!whole || busy} icon={busy && <Spinner />}>
          {busy ? "Checking" : "Continue"}
        </Button>
      </form>
    </Scene>
  );
}

/** The player compares these, so nobody else can be in between. */
export const Digits = ({ digits, onCancel }: { digits: string; onCancel: () => void }) => (
  <Scene art="pairing" status="unpaired">
    <Title text="If they match, choose Approve on your PC.">Same digits on your PC?</Title>
    <Space />
    <p className="numbers digits">
      {[...digits].map((digit, place) => (
        <i key={`${place} ${digit}`}>{digit}</i>
      ))}
    </p>
    <Space />
    <div className="grid gap-3">
      <Pc name="Your PC" end={<Spinner />}>
        Waiting for Approve
      </Pc>
      <Button look="quiet" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  </Scene>
);
