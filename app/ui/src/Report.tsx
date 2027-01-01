// Reporting a problem: the player says what happened, sees everything that would be sent, and
// sends it on GitHub themselves. Varsel sends nothing.

import { type ReactNode, useEffect, useMemo, useState } from "react";
import { leaves } from "../../../phone/src/motion";
import { ReportText } from "../../../phone/src/parts/ReportText";
import {
  MOST_LETTERS,
  type PcPart,
  type Report as Whole,
  WHENS,
  type When,
  backMs,
  formFields,
  makeReport,
  readPcLog,
  reportText,
  reportZip,
} from "../../../phone/src/report";
import { Check, Copy, Lock, Pen, Save, Zip } from "./icons";
import { Alert, Title } from "./parts";
import { getLog, openForm, saveReport } from "./pc";

const EMPTY = { said: "", when: "now" as When };

/** Keeps what was written while the player looks at another page. */
let draft = EMPTY;

export const forgetDraft = () => void (draft = EMPTY);

/** The player can change these words, and keeps any they had already written. */
export function startAfterCrash(at: number) {
  const whens: When[] = ["now", "today"];
  const when = whens.find((when) => Date.now() - at < backMs(when)) ?? "before";
  draft = { said: draft.said || "Varsel closed by itself and had to restart.", when };
}

/** Picking another time reads the log again. Null if that failed, and undefined before that. */
function usePcLog(when: When) {
  const [read, setRead] = useState<{ when: When; log: PcPart | null }>();
  useEffect(() => {
    let wanted = true;
    void getLog(backMs(when))
      .then(readPcLog)
      .catch(() => null)
      .then((log) => wanted && setRead({ when, log }));
    return () => void (wanted = false);
  }, [when]);
  return read?.when === when ? read.log : undefined;
}

type Part = "words" | "zip" | "asks";

const PARTS: [Part, title: string, text: string, icon: ReactNode][] = [
  ["words", "Describe it", "In your own words", <Pen key="" size={19} />],
  ["zip", "What's in the zip", "See all of it before you send", <Zip key="" size={19} />],
];

export function Report({ onUp }: { onUp: () => void }) {
  const [{ said, when }, setDraft] = useState(draft);
  const [part, setPart] = useState<Part>("words");
  const [saved, setSaved] = useState<{ report: Whole; name: string }>();
  const [error, setError] = useState<string>();
  const pc = usePcLog(when);
  const ready = pc !== undefined;
  const report = useMemo(
    () => makeReport({ said, when, pc: pc ?? null, phone: null }),
    [said, when, pc],
  );
  const change = (more: Partial<typeof draft>) => {
    draft = { said, when, ...more };
    setDraft(draft);
    setError(undefined);
  };
  const save = async () => {
    if (saved?.report === report) return;
    const name = await saveReport(await reportZip(report));
    setSaved({ report, name });
  };
  /** Says what went wrong where the buttons are. */
  const attempt = async (what: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await what();
      return true;
    } catch (why) {
      setError(typeof why === "string" ? why : "That didn't work. Try again.");
      return false;
    }
  };

  const send = async () => {
    const sent = await attempt(async () => {
      await save();
      await openForm(formFields(report));
    });
    if (sent) setPart("words");
  };
  const inFolder = saved?.report === report;
  return (
    <>
      <Title up="Settings" onUp={onUp}>
        Report a problem
      </Title>
      <div className="panes">
        <div className="glass pane">
          <div key={part} ref={leaves} className="part-in">
            {part === "words" && <Words said={said} when={when} onChange={change} />}
            {part === "zip" && (
              <div className="scroll report" tabIndex={0} role="region" aria-label="Your report">
                {ready && <ReportText report={report} />}
              </div>
            )}
            {part === "asks" && <Asks onBack={() => setPart("words")} onSend={send} />}
          </div>
        </div>
        <section className="sending glass">
          <nav className="tabs" aria-label="Your report">
            {PARTS.map(([name, title, text, icon]) => (
              <button
                key={name}
                type="button"
                aria-current={part === name ? "page" : undefined}
                onClick={() => setPart(name)}
              >
                {icon}
                <span>
                  <b>{title}</b>
                  <small>{text}</small>
                </span>
              </button>
            ))}
          </nav>
          <div role="status" className="where">
            {inFolder ? <Check key="in" size={17} /> : <Lock key="not" size={17} />}
            <span key={String(inFolder)} className="words">
              <b>{inFolder ? "Saved in your Downloads folder" : "Only on your PC"}</b>
              <small>{inFolder ? saved?.name : "Nobody gets it until you send it."}</small>
            </span>
          </div>
          <div className="quick">
            <Quick
              icon={<Copy size={15} />}
              name="Copy"
              done="Copied"
              disabled={!ready}
              onClick={() => attempt(() => navigator.clipboard.writeText(reportText(report)))}
            />
            <Quick
              icon={<Save size={15} />}
              name="Save zip"
              done="Saved"
              disabled={!ready}
              onClick={() => attempt(save)}
            />
          </div>
          <button
            type="button"
            className="button-main"
            disabled={!ready || !said.trim() || part === "asks"}
            onClick={() => setPart("asks")}
          >
            Send on GitHub
          </button>
        </section>
      </div>
      <Alert>{error}</Alert>
    </>
  );
}

interface WordsProps {
  said: string;
  when: When;
  onChange: (more: Partial<typeof draft>) => void;
}

const Words = ({ said, when, onChange }: WordsProps) => (
  <div className="written">
    <h2>
      <label htmlFor="said">What happened?</label>
    </h2>
    <textarea
      id="said"
      placeholder="What did you do, and what went wrong?"
      maxLength={MOST_LETTERS}
      value={said}
      onChange={({ target }) => onChange({ said: target.value })}
    />
    <h2 id="when">When?</h2>
    <div className="when" role="group" aria-labelledby="when">
      {WHENS.map(([one, name]) => (
        <button
          key={one}
          type="button"
          aria-pressed={one === when}
          onClick={() => onChange({ when: one })}
        >
          {name}
        </button>
      ))}
    </div>
  </div>
);

const STEPS = [
  "Varsel saves the zip and opens the form.",
  "Add the zip to the form and send it.",
];

const Asks = ({ onBack, onSend }: { onBack: () => void; onSend: () => Promise<void> }) => (
  <div className="asks">
    <h2>Send it on GitHub</h2>
    <p>You need a GitHub account, and anyone can read what you post there.</p>
    <ol>
      {STEPS.map((step, place) => (
        <li key={step}>
          <i>{place + 1}</i>
          {step}
        </li>
      ))}
    </ol>
    <div className="answers">
      <button type="button" className="button" onClick={onBack}>
        Back
      </button>
      <button type="button" className="button-main" autoFocus onClick={() => void onSend()}>
        Save and open
      </button>
    </div>
  </div>
);

interface QuickProps {
  icon: ReactNode;
  name: string;
  /** What it says for a while after that worked. */
  done: string;
  disabled: boolean;
  onClick: () => Promise<boolean>;
}

function Quick({ icon, name, done, disabled, onClick }: QuickProps) {
  const [worked, setWorked] = useState(false);
  useEffect(() => {
    if (!worked) return;
    const timer = setTimeout(() => setWorked(false), 2500);
    return () => clearTimeout(timer);
  }, [worked]);
  return (
    <button
      type="button"
      className="button"
      data-done={worked || undefined}
      disabled={disabled}
      onClick={() => void onClick().then(setWorked)}
    >
      {worked ? <Check size={15} /> : icon}
      {worked ? done : name}
    </button>
  );
}
