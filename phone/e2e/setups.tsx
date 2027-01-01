// Every part of setup, each on its own.

import type { ReactNode } from "react";
import { About } from "../src/screens/About";
import { Report } from "../src/screens/Report";
import { Settings } from "../src/screens/Settings";
import { Code, Digits } from "../src/setup/Code";
import { Install } from "../src/setup/Install";
import { AskFirst, Failed, Pairing, TooOld } from "../src/setup/Pair";
import { Scan } from "../src/setup/Scan";
import { AllSet, Ask, Help, Test } from "../src/setup/TestAlert";
import { Welcome } from "../src/setup/Welcome";
import type { Identity } from "../src/wasm/varsel_wasm";

const nothing = () => {};
const me = {} as Identity;
const pc = (name: string) => ({ id: name, name, noisePublic: new Uint8Array() });
const pcs = [pc("Desk PC"), pc("Laptop"), pc("W".repeat(40))];

export const setups: Record<string, ReactNode> = {
  welcome: <Welcome onPair={nothing} />,
  install: <Install invited />,
  "too old": <TooOld onGo={nothing} />,
  scan: <Scan onScan={nothing} onType={nothing} />,
  "scan for another PC": <Scan onScan={nothing} onType={nothing} onBack={nothing} />,
  "ask first": <AskFirst onYes={nothing} onNo={nothing} />,
  code: <Code me={me} onPaired={async () => {}} onBack={nothing} />,
  digits: <Digits digits="4827" onCancel={nothing} />,
  pairing: <Pairing />,
  "ran out": <Failed why="badCode" onRetry={nothing} onScan={nothing} onType={nothing} />,
  stopped: <Failed why="stopped" onRetry={nothing} onScan={nothing} onType={nothing} />,
  ask: <Ask blocked={false} go={nothing} />,
  blocked: <Ask blocked go={nothing} />,
  test: <Test go={nothing} />,
  help: <Help go={nothing} />,
  "all set": <AllSet onDone={nothing} />,
  about: <About onBack={nothing} />,
  "report a problem": <Report onBack={nothing} />,
  settings: (
    <Settings
      pcs={pcs}
      pc={pcs[0] ?? pc("Desk PC")}
      onSwitch={nothing}
      onForget={async () => {}}
      onAdd={nothing}
      onBack={nothing}
    />
  ),
};
