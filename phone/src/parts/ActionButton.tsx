import { type Ask, sendCommand } from "../connection/commands";
import { useVarsel } from "../connection/store";
import { Card, Spinner } from "./Card";
import { useStill } from "./guard";
import { OFF, Problem, useTap } from "./Problem";
import { Warning } from "./icons";

interface Props {
  /** One that needs nothing else from the player. */
  action: Exclude<Ask, { value: unknown }>["action"];
  label: string;
  look?: "main" | "accept" | "quiet";
  /** False when the screen says somewhere else what went wrong. */
  explains?: boolean;
}

/** What the button says until League answers. */
const BUSY: Partial<Record<Props["action"], string>> = {
  queueStart: "Starting",
  queueCancel: "Canceling",
  readyAccept: "Accepting",
  readyDecline: "Declining",
};

/** Shows whether the action can be used, and what became of the tap. */
export function ActionButton({ action, label, look = "main", explains = true }: Props) {
  const status = useVarsel(({ state }) => state?.actions[action]);
  const tap = useTap();
  const still = useStill(useVarsel(({ state }) => state?.moment));
  if (status === "offThisPatch") return <Card look="warning" icon={<Warning />} title={OFF} />;

  const sending = tap?.phase === "sending";
  const mine = tap?.action === action ? tap : null;
  return (
    <>
      {explains && <Problem tap={mine} />}
      <button
        type="button"
        className={`action action-${look}`}
        disabled={status !== "ready" || sending}
        data-sending={(sending && mine) || undefined}
        // There are only seconds for Accept, and it never hurts.
        onClickCapture={look === "accept" ? undefined : still}
        onClick={() => sendCommand({ action })}
      >
        {sending && mine ? (
          <>
            <Spinner /> {BUSY[action] ?? "Sending"}
          </>
        ) : (
          label
        )}
      </button>
    </>
  );
}
