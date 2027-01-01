// The whole app: setup, settings, and the screens for the PC in between.

import { useEffect, useLayoutEffect, useState } from "react";
import { App } from "./App";
import { stayAwake } from "./awake";
import { leaveAlerts, leaveAlertsOf } from "./connection/alerts";
import { answerMatch, lanesWait } from "./connection/commands";
import { type PairedPc, forgetPc, lastPc, rememberPc, savePc } from "./connection/keys";
import { retryLink, startLink, stopLink } from "./connection/link";
import { type MatchLink, onMatchLink, takeMatchLink } from "./connection/matchLink";
import { type VarselStore, setVarsel, useVarsel } from "./connection/store";
import { passLog } from "./log";
import { Paired } from "./parts/Paired";
import { OpenSettings } from "./parts/StatusBar";
import { Settings } from "./screens/Settings";
import { Install } from "./setup/Install";
import { Pair } from "./setup/Pair";
import { TestAlert } from "./setup/TestAlert";
import { Welcome } from "./setup/Welcome";
import { PairError } from "./setup/handshake";
import { takeInvite } from "./setup/invite";
import { rememberAsked, setupStep, thisDevice, wasAsked } from "./setup/platform";
import { ring } from "./sound";
import { allowUpdate } from "./updates";
import type { Identity } from "./wasm/varsel_wasm";

interface Props {
  me: Identity;
  saved: PairedPc[];
  /** The one-time key from the address the app was opened with. */
  link: string | null;
  /** The alert it was opened with. */
  alert: MatchLink | null;
}

/** The phases where a restart doesn't get in the way. */
const CALM = new Set<string | undefined>([
  "leagueClosed",
  "noLobby",
  "lobby",
  "honor",
  "afterGame",
]);

const isCalm = ({ status, state, pending, update }: VarselStore) =>
  status === "updateNeeded"
    ? update === "phone"
    : status === "live" &&
      CALM.has(state?.phase) &&
      pending?.phase !== "sending" &&
      !lanesWait();

/** What has to be answered in seconds: a match, or a turn in champion select. */
const urgent = ({ state }: VarselStore) =>
  state?.phase === "matchFound" || state?.champSelect ? state.moment : null;

/** The match to ring for. Null once it's answered. */
const unanswered = ({ state }: VarselStore) =>
  state?.phase === "matchFound" && state.readyCheck?.answer === "none" ? state.moment : null;

export function Varsel({ me, saved, link, alert }: Props) {
  const [pcs, setPcs] = useState(saved);
  const [pc, setPc] = useState(() => saved.find(({ id }) => id === alert?.pc) ?? lastPc(saved));
  const [invite, setInvite] = useState(link);
  const [tapped, setTapped] = useState(alert);
  const [adding, setAdding] = useState(false);
  const [inSettings, setInSettings] = useState(false);
  const [pairings, setPairings] = useState(0);
  const [asked, setAsked] = useState(wasAsked);
  const [device] = useState(thisDevice);
  // Whoever installed the app or had a PC on this phone knows what it is.
  const [isNew] = useState(() => !device.installed && !wasAsked() && saved.length === 0);
  const [answered, setAnswered] = useState<"yes" | "back" | null>(null);
  const turn = useVarsel(urgent);

  useEffect(() => {
    if (!pc) return setVarsel({ status: "unpaired" });
    rememberPc(pc.id);
    startLink({ site: location.origin, me, pc });
    const stop = passLog(pc.id);
    return () => {
      stop();
      stopLink();
    };
  }, [me, pc]);
  // After the connection's own effect, which forgets every tap meant for another PC.
  useEffect(() => {
    if (tapped?.moment && tapped.pc === pc?.id) {
      answerMatch(tapped.moment, tapped.answer);
    }
    setTapped(null);
  }, [tapped, pc]);
  useEffect(() => {
    const follow = (alert: MatchLink) => {
      setPc((before) => pcs.find(({ id }) => id === alert.pc) ?? before);
      setTapped(alert);
      // What the alert is about is on the PC's own screens.
      setInSettings(false);
      retryLink();
    };
    const opened = () => {
      const alert = takeMatchLink();
      if (alert) follow(alert);
      setInvite((before) => takeInvite() ?? before);
    };
    addEventListener("hashchange", opened);
    // An alert that was tapped while the app was open already.
    const stop = onMatchLink(follow);
    return () => {
      removeEventListener("hashchange", opened);
      stop();
    };
  }, [pcs]);
  useEffect(stayAwake, []);
  const rings = useVarsel(unanswered);
  useEffect(() => (rings ? ring(rings) : undefined), [rings]);
  useLayoutEffect(() => {
    if (!turn) return;
    setInSettings(false);
    // Its check would only be in the way now, and old news later.
    setPairings(0);
  }, [turn, pairings]);

  const drop = async ({ id }: PairedPc) => {
    // If this phone can't save that, the PC is back the next time the app opens.
    await forgetPc(id).catch(() => {});
    const without = (all: PairedPc[]) => all.filter((one) => one.id !== id);
    setPcs(without);
    return without(pcs);
  };
  const forget = async (one: PairedPc) => {
    if (one.id !== pc?.id) {
      setPcs((before) => before.filter(({ id }) => id !== one.id));
      await leaveAlertsOf(one.id).catch(() => {});
      await drop(one);
      return;
    }
    // Without a connection, some of it can fail. The PC still has to go.
    await leaveAlerts(pcs.length > 1).catch(() => {});
    const [next] = await drop(one);
    setPc(next ?? null);
    if (!next) setInSettings(false);
  };
  const pairAgain = async () => {
    if (pc) await drop(pc);
    setPc(null);
  };
  const paired = async (one: PairedPc) => {
    // An ID is only what a PC says about itself, and the key is what it proved.
    const known = pcs.find(({ id }) => id === one.id);
    if (known && String(known.noisePublic) !== String(one.noisePublic)) {
      throw new PairError("badCode");
    }
    await savePc(one).catch(() => {
      throw new PairError("notSaved");
    });
    setPcs((before) => [...before.filter(({ id }) => id !== one.id), one]);
    setPc(one);
    setInvite(null);
    setAdding(false);
    setInSettings(false);
    setPairings((before) => before + 1);
  };
  const stopPairing = () => {
    setInvite(null);
    setAdding(false);
    setPc((before) => before ?? pcs[0] ?? null);
  };

  const wantsPc = !pc || adding || invite !== null;
  const welcomed = !isNew || asked || answered === "yes" || invite !== null || pcs.length > 0;
  const step = setupStep({ ...device, paired: !wantsPc, asked, welcomed });
  const toWelcome = answered === "yes" && invite === null ? () => setAnswered("back") : undefined;
  const calm = useVarsel(isCalm) && step === "done" && !inSettings;
  useEffect(() => allowUpdate(calm), [calm]);

  const app = pc && (
    <OpenSettings value={() => setInSettings(true)}>
      <App pc={pc} onPair={() => void pairAgain()} />
    </OpenSettings>
  );
  const screen = () => {
    // There are only seconds to accept or to pick, so everything else has to wait. Settings opened
    // after that, while the PC was gone, can stay.
    if (turn && app && !inSettings) return app;

    switch (step) {
      case "welcome":
        return <Welcome onPair={() => setAnswered("yes")} back={answered === "back"} />;
      case "install":
        return <Install invited={invite !== null} onBack={toWelcome} />;
      case "pair":
        return (
          <Pair
            key={invite}
            me={me}
            link={invite}
            tooOld={device.tooOld}
            onPaired={paired}
            onBack={pcs.length > 0 ? stopPairing : toWelcome}
          />
        );
      case "alerts":
        return (
          <TestAlert
            onDone={() => {
              rememberAsked();
              setAsked(true);
            }}
          />
        );
      case "done":
        return inSettings && pc ? (
          <Settings
            pcs={pcs}
            pc={pc}
            onSwitch={setPc}
            onForget={forget}
            onAdd={() => setAdding(true)}
            onBack={() => setInSettings(false)}
          />
        ) : (
          app
        );
    }
  };
  return (
    <>
      {screen()}
      {pairings > 0 && !turn && <Paired key={pairings} />}
    </>
  );
}
