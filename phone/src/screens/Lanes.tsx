import { useEffect, useState } from "react";
import { sendCommand } from "../connection/commands";
import { Spinner } from "../parts/Card";
import { useTap } from "../parts/Problem";
import { Sheet } from "../parts/Sheet";
import { opens } from "../parts/guard";
import { Down } from "../parts/icons";
import { LANES, NO_LANE } from "../parts/lanes";
import type { Lane } from "../protocol/generated/Lane";
import type { LanesView } from "../protocol/generated/LanesView";

type Box = keyof LanesView;
const BOXES: Box[] = ["first", "second"];
const ORDER = Object.keys(LANES) as Lane[];

/** With Fill first, League picks the lane, so the second one doesn't count. */
export const missingLane = ({ first, second }: LanesView) =>
  first === "FILL" ? [] : BOXES.filter((box) => !{ first, second }[box]);

const same = (a: LanesView, b: LanesView) =>
  a.first === b.first && (a.first === "FILL" || a.second === b.second);

const lane = (box: Box, { first, second }: LanesView) => {
  const picked = box === "first" ? first : second;
  if (box === "second" && first === "FILL") return { name: "Not needed", icon: NO_LANE };
  return picked && LANES[picked];
};

/** The player's two lanes. Each opens the sheet when lanes can be changed. */
export function Lanes({ lanes, canChange }: { lanes: LanesView; canChange: boolean }) {
  const [open, setOpen] = useState<Box | null>(null);
  return (
    <div className="lane-cards">
      {BOXES.map((box) => {
        const picked = lane(box, lanes);
        const name = picked && picked.icon !== NO_LANE ? picked.name : "None";
        const inside = (
          <>
            <img key={name} src={picked?.icon ?? NO_LANE} alt="" />
            <span className="min-w-0 flex-1">
              <small>{box === "first" ? "First" : "Second"}</small>
              <b key={name} className="words block truncate">
                {name}
              </b>
            </span>
          </>
        );
        if (!canChange) {
          return (
            <div key={box} className="lane-card">
              {inside}
            </div>
          );
        }
        return (
          <button
            key={box}
            type="button"
            className="lane-card"
            aria-haspopup="dialog"
            aria-label={`${title(box)}: ${picked?.name ?? "not picked"}. Change`}
            onClick={opens(() => setOpen(box))}
          >
            {inside}
            <Down size={18} />
          </button>
        );
      })}
      {open && (
        <Sheet title="Your lanes" onClose={() => setOpen(null)}>
          {(close) => <Picker lanes={lanes} from={open} close={close} />}
        </Sheet>
      )}
    </div>
  );
}

const title = (box: Box) => (box === "first" ? "First lane" : "Second lane");

function Picker({ lanes, from, close }: { lanes: LanesView; from: Box; close: () => void }) {
  const [draft, setDraft] = useState(lanes);
  // What the player saw. The lanes can change on the PC while the sheet is open.
  const [opened] = useState(lanes);
  // With Fill first, only the first lane can be picked.
  const [box, setBox] = useState(lanes.first === "FILL" ? "first" : from);
  const [sent, setSent] = useState(false);
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = sending && tap.action === "lobbyLanes";
  useEffect(() => {
    // The lobby shows how it went.
    if (sent && !mine) close();
  }, [sent, mine]);

  const fill = draft.first === "FILL";
  const badge = (one: Lane) =>
    one === draft.first ? "first" : one === draft.second && !fill ? "second" : null;

  const pick = (one: Lane) => {
    const other = box === "first" ? "second" : "first";
    const next = { ...draft, [box]: one };
    // The lane from the other box and this one change places. Fill gives nothing back.
    if (draft[other] === one) next[other] = fill ? null : draft[box];
    setDraft(next);
    if (missingLane(next).includes(other)) setBox(other);
    else if (next.first === "FILL") setBox("first");
  };

  const done = () => {
    const { first, second } = draft;
    if (!first || same(draft, opened)) return close();
    sendCommand({
      action: "lobbyLanes",
      value: { first, second: fill ? null : second },
    });
    setSent(true);
  };

  return (
    <>
      <div className="lane-boxes">
        {BOXES.map((one) => {
          const picked = lane(one, draft);
          return (
            <button
              key={one}
              type="button"
              className="lane-box"
              aria-pressed={one === box}
              disabled={sending || (one === "second" && fill)}
              onClick={() => setBox(one)}
            >
              <img key={picked?.name} src={picked?.icon ?? NO_LANE} alt="" />
              <span className="min-w-0 flex-1">
                <small>{title(one)}</small>
                <b className="block truncate">{picked?.name ?? "Pick one"}</b>
              </span>
            </button>
          );
        })}
      </div>
      <div className="lanes">
        {ORDER.map((one) => {
          const place = badge(one);
          return (
            <button
              key={one}
              type="button"
              className="lane"
              aria-pressed={place !== null}
              disabled={sending}
              onClick={() => pick(one)}
            >
              <img src={LANES[one].icon} alt="" />
              {LANES[one].name}
              {place && <em>{place === "first" ? 1 : 2}</em>}
            </button>
          );
        })}
      </div>
      {fill && <p className="sheet-note">With Fill, League picks your lane for you.</p>}
      <button
        type="button"
        className="action action-main mt-3"
        disabled={sending || missingLane(draft).length > 0}
        data-sending={mine || undefined}
        onClick={done}
      >
        {mine ? (
          <>
            <Spinner /> Sending
          </>
        ) : (
          "Done"
        )}
      </button>
    </>
  );
}
