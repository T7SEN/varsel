// What the player reads before they send a report. The PC's window shows it too.

import type { ReactNode } from "react";
import { LOG_OF, NOTHING, OLDER, type Report, filesOf, newest } from "../report";

interface Row {
  what: string;
  text: ReactNode;
  bad?: boolean;
}

const Rows = ({ rows }: { rows: Row[] }) => (
  <dl>
    {rows.map(({ what, text, bad }, place) => (
      <div key={place} className="contents">
        <dt>{what}</dt>
        <dd data-bad={bad || undefined}>{text}</dd>
      </div>
    ))}
  </dl>
);

export function ReportText({ report }: { report: Report }) {
  const { said, versions, when } = report;
  const { lines, older } = newest(report);
  return (
    <>
      <h2>What happened</h2>
      <p data-empty={!said || undefined}>{said || "Your words go here."}</p>
      <h2>Versions</h2>
      <Rows rows={versions.map(([what, text]) => ({ what, text }))} />
      <h2>{LOG_OF[when]}</h2>
      {older && <p className="pb-2">{OLDER}</p>}
      {lines.length > 0 ? (
        <Rows rows={lines.map(({ time, text, bad }) => ({ what: time, text, bad }))} />
      ) : (
        <p>{NOTHING}</p>
      )}
      <h2>Files</h2>
      <Rows rows={filesOf(report).map(([what, text]) => ({ what, text }))} />
    </>
  );
}
