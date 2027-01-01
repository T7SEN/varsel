// Reporting a problem: the player says what happened, can read everything that would be sent, and
// sends it on GitHub themselves. Varsel sends nothing.

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { askLog } from "../connection/pcLog";
import { useVarsel } from "../connection/store";
import { aboutPhone, phoneLog } from "../log";
import { Button } from "../parts/Button";
import { Card, Spinner } from "../parts/Card";
import { ReportText } from "../parts/ReportText";
import { LinkRow, Section } from "../parts/Rows";
import { Scene, Space } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { Check, Copy, Cross, Page, Save, Warning } from "../parts/icons";
import {
  type AboutPhone,
  FORM,
  MOST_LETTERS,
  type PcPart,
  type PhoneEntry,
  REPORT_NAME,
  type Report as Whole,
  WHENS,
  type When,
  backMs,
  formFields,
  makeReport,
  readPcLog,
  reportText,
  reportZip,
} from "../report";

const EMPTY = { said: "", when: "now" as When };

/** Settings close by themselves when a match is found, and the player's words mustn't get lost. */
let draft = EMPTY;

export const forgetDraft = () => void (draft = EMPTY);

/** Everything but the player's words. Picking another time reads the log again. */
interface Log {
  pc: PcPart | null;
  phone: { about: AboutPhone; entries: PhoneEntry[] };
}

/** Undefined until it's there. */
function useLog(when: When, live: boolean): Log | undefined {
  const [log, setLog] = useState<Log & { when: When }>();
  useEffect(() => {
    let wanted = true;
    const gather = async () => {
      const [packed, about] = await Promise.all([askLog(backMs(when)), aboutPhone()]);
      const pc = packed && (await readPcLog(packed).catch(() => null));
      if (wanted) setLog({ when, pc, phone: { about, entries: phoneLog() } });
    };
    void gather();
    return () => void (wanted = false);
  }, [when, live]);
  return log?.when === when ? log : undefined;
}

const zipOf = async (report: Whole) => {
  const bytes = await reportZip(report);
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/zip" });
};

export function Report({ onBack }: { onBack: () => void }) {
  const [{ said, when }, setDraft] = useState(draft);
  const [sheet, setSheet] = useState<"zip" | "send">();
  const live = useVarsel(({ status }) => status === "live");
  const log = useLog(when, live);
  const report = useMemo(() => log && makeReport({ said, when, ...log }), [said, when, log]);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const change = (more: Partial<typeof draft>) => {
    draft = { said, when, ...more };
    setDraft(draft);
  };
  const buttons = (
    <div className="decide send-report">
      <Button disabled={!said.trim()} opensSheet onClick={() => setSheet("send")}>
        Send on GitHub
      </Button>
      <Quick
        icon={<Copy size={21} />}
        name="Copy the report"
        done="Copied"
        disabled={!report}
        onClick={async () => report && navigator.clipboard.writeText(reportText(report))}
      />
      <Quick
        icon={<Save size={21} />}
        name="Save the zip"
        done="Saved"
        disabled={!report}
        onClick={async () => report && download(await zipOf(report))}
      />
    </div>
  );
  return (
    <Scene art="night" dense gear={false} onBack={onBack} opened full>
      <h1 ref={title} tabIndex={-1} className="title outline-none">
        Report a problem
      </h1>
      <div className="settings">
        <Section>
          <label htmlFor="said">What happened?</label>
        </Section>
        <textarea
          id="said"
          className="words-box"
          placeholder="What did you tap, and what went wrong?"
          maxLength={MOST_LETTERS}
          value={said}
          onChange={({ target }) => change({ said: target.value })}
        />
        <Section>When?</Section>
        <div className="when" role="group" aria-label="When did it happen?">
          {WHENS.map(([one, name]) => (
            <button
              key={one}
              type="button"
              aria-pressed={one === when}
              onClick={() => change({ when: one })}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="list last">
          <LinkRow
            icon={<Page size={22} className="text-teal" />}
            name="What's in the zip"
            text="See all of it before you send"
            opensSheet
            onClick={() => setSheet("zip")}
          />
        </div>
        {log && !log.pc && (
          <Card
            icon={<Warning />}
            title={live ? "Your PC didn't answer" : "Your PC isn't connected"}
          >
            The report only has this phone's part of the log.
          </Card>
        )}
      </div>
      <Space />
      {buttons}
      {sheet === "zip" && (
        <Sheet key="zip" title="What's in the zip" tall onClose={() => setSheet(undefined)}>
          {() => (
            <div className="level">
              <div className="roll report" tabIndex={0} role="region" aria-label="Your report">
                {report ? <ReportText report={report} /> : <Spinner />}
              </div>
              {buttons}
            </div>
          )}
        </Sheet>
      )}
      {sheet === "send" && (
        <Sheet key="send" title="Send it on GitHub" onClose={() => setSheet(undefined)}>
          {(close) => <Send report={report} close={close} />}
        </Sheet>
      )}
    </Scene>
  );
}

function download(zip: Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(zip);
  link.download = REPORT_NAME;
  link.click();
  // Some browsers only start to read it after a question.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function Send({ report, close }: { report: Whole | undefined; close: () => void }) {
  const [zip, setZip] = useState<Blob>();
  // Made before it's wanted, because the tap also opens another page.
  useEffect(() => {
    let wanted = true;
    if (report) void zipOf(report).then((zip) => wanted && setZip(zip));
    return () => void (wanted = false);
  }, [report]);
  return (
    <>
      <p className="sheet-text">
        You need a GitHub account, and anyone can read what you post there.
      </p>
      <ol className="steps">
        <li>
          <b>1</b> Varsel saves the zip and opens the form.
        </li>
        <li>
          <b>2</b> Add the zip to the form and send it.
        </li>
      </ol>
      {report && zip ? (
        <a
          className="action action-main"
          href={`${FORM}?${formFields(report)}`}
          target="_blank"
          rel="noreferrer"
          onClick={() => {
            download(zip);
            forgetDraft();
            // The link has to be there until the browser has followed it.
            setTimeout(close);
          }}
        >
          Save and open
        </a>
      ) : (
        <button type="button" className="action action-main" disabled data-sending>
          <Spinner /> Getting the log
        </button>
      )}
    </>
  );
}

interface QuickProps {
  icon: ReactNode;
  name: string;
  /** What a screen reader says after that worked. */
  done: string;
  disabled: boolean;
  onClick: () => Promise<unknown>;
}

function Quick({ icon, name, done, disabled, onClick }: QuickProps) {
  const [worked, setWorked] = useState<boolean>();
  useEffect(() => {
    if (worked === undefined) return;
    const timer = setTimeout(() => setWorked(undefined), 2500);
    return () => clearTimeout(timer);
  }, [worked]);
  return (
    <>
      <button
        type="button"
        className="save save-quick"
        aria-label={name}
        data-worked={worked}
        disabled={disabled}
        onClick={() => void onClick().then(() => setWorked(true), () => setWorked(false))}
      >
        {worked === undefined && icon}
        {worked === true && <Check size={21} />}
        {worked === false && <Cross size={21} />}
      </button>
      <span role="status" className="sr-only">
        {worked !== undefined && (worked ? done : "Didn't work")}
      </span>
    </>
  );
}
