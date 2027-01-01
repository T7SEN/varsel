import { useEffect, useRef, useState } from "react";
import type { PairedPc } from "../connection/keys";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { Scene, Space, Title } from "../parts/Scene";
import { UpdateNow } from "../parts/UpdateNow";
import { Pc } from "../parts/Status";
import { Warning } from "../parts/icons";
import type { Identity } from "../wasm/varsel_wasm";
import { Code } from "./Code";
import { Scan } from "./Scan";
import { PairError, type Why, pairByLink } from "./handshake";
import { phoneName } from "./platform";
import { PROBLEMS } from "./problems";

interface Props {
  me: Identity;
  /** From the opened link, if there was one. */
  link: string | null;
  /** Alerts can't work on this iPhone, and the player should know before pairing. */
  tooOld: boolean;
  /** Fails when it can't be saved. */
  onPaired: (pc: PairedPc) => Promise<void>;
  /** To what was there before. With a link, that's the PC this phone has already. */
  onBack?: (() => void) | undefined;
}

type At =
  | { is: "ask"; link: string }
  | { is: "tooOld" | "scan" | "code" }
  | { is: "pairing"; link: string }
  | { is: "failed"; link: string; why: Why };

export function Pair({ me, link, tooOld, onPaired, onBack }: Props) {
  // Anyone can send a link. On a phone that's in use already, the player decides first.
  const start: At = link ? { is: onBack ? "ask" : "pairing", link } : { is: "scan" };
  const [at, go] = useState<At>(tooOld ? { is: "tooOld" } : start);
  const use = (link: string) => go({ is: "pairing", link });
  const scan = () => go({ is: "scan" });
  const type = () => go({ is: "code" });
  switch (at.is) {
    case "tooOld":
      return <TooOld onGo={() => go(start)} onBack={onBack} />;
    case "ask":
      return <AskFirst onYes={() => use(at.link)} onNo={onBack} />;
    case "scan":
      return <Scan onScan={use} onType={type} onBack={onBack} />;
    case "code":
      return <Code me={me} onPaired={onPaired} onBack={scan} />;
    case "pairing": {
      const { link } = at;
      const failed = (why: Why) => go({ is: "failed", link, why });
      return <ByLink me={me} link={link} onPaired={onPaired} onFail={failed} />;
    }
    case "failed": {
      const retry = () => use(at.link);
      return (
        <Failed why={at.why} onRetry={retry} onScan={scan} onType={type} onBack={onBack} />
      );
    }
  }
}

interface ByLinkProps {
  me: Identity;
  link: string;
  onPaired: (pc: PairedPc) => Promise<void>;
  onFail: (why: Why) => void;
}

function ByLink({ me, link, onPaired, onFail }: ByLinkProps) {
  const over = useRef({ onPaired, onFail });
  over.current = { onPaired, onFail };
  useEffect(() => {
    const stop = new AbortController();
    const pair = async () => {
      const phone = { site: location.origin, me, name: await phoneName() };
      await over.current.onPaired(await pairByLink(phone, link, stop.signal));
    };
    pair().catch((error) => {
      if (stop.signal.aborted) return;
      over.current.onFail(error instanceof PairError ? error.why : "noConnection");
    });
    return () => stop.abort();
  }, [me, link]);
  return <Pairing />;
}

export const Pairing = () => (
  <Scene art="pairing" status="unpaired">
    <Title text="This only takes a moment.">Pairing with your PC</Title>
    <Space />
    <Pc name="Your PC" end={<Spinner />}>
      Pairing
    </Pc>
  </Scene>
);

type Go = () => void;

export const AskFirst = ({ onYes, onNo }: { onYes: Go; onNo: Go | undefined }) => (
  <Scene art="closed" gear={false} onBack={onNo}>
    <Title text="Only go on if you just scanned the code on a PC you trust. It learns your phone's name and can send you alerts.">
      Pair with another PC?
    </Title>
    <Space />
    <div className="grid gap-3">
      <Button onClick={onYes}>Pair</Button>
      <Button look="quiet" onClick={onNo}>
        Not now
      </Button>
    </div>
  </Scene>
);

export const TooOld = ({ onGo, onBack }: { onGo: Go; onBack?: Go | undefined }) => (
  <Scene art="closed" status="unpaired" onBack={onBack}>
    <Title text="They need iOS 16.4 or later. Everything else works while Varsel is open.">
      No match alerts on this iPhone
    </Title>
    <Space />
    <div className="grid gap-3">
      <Card icon={<Warning />} title="Want alerts? Update your iPhone">
        Settings, General, Software Update
      </Card>
      <Button onClick={onGo}>Pair without alerts</Button>
    </div>
  </Scene>
);

interface FailedProps {
  why: Why;
  onRetry: Go;
  onScan: Go;
  onType: Go;
  onBack?: Go | undefined;
}

export function Failed({ why, onRetry, onScan, onType, onBack }: FailedProps) {
  const [title, text] = PROBLEMS[why];
  return (
    <Scene art="closed" status="unpaired" onBack={onBack}>
      <Title text={text}>{title}</Title>
      <Space />
      {why === "newer" ? (
        <UpdateNow />
      ) : (
        <div className="grid gap-3">
          {why === "noConnection" || why === "full" ? (
            <Button onClick={onRetry}>Try again</Button>
          ) : (
            <Button onClick={onScan}>Scan the new code</Button>
          )}
          <Button look="quiet" onClick={onType}>
            Type it instead
          </Button>
        </div>
      )}
    </Scene>
  );
}
