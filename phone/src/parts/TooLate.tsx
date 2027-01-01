import { useVarsel } from "../connection/store";
import { Card } from "./Card";
import { Warning } from "./icons";

/** For a player who tapped after the match was gone, on the screen that comes next. */
export function TooLate({ children }: { children?: string }) {
  const pending = useVarsel((varsel) => varsel.pending);
  const missed = useVarsel((varsel) => varsel.missed);
  const answer = pending?.action === "readyAccept" || pending?.action === "readyDecline";
  if (!missed && (!answer || pending.reason !== "momentPassed")) return null;
  return (
    <Card role="alert" look="warning" icon={<Warning />} title="Too late, that match is gone.">
      {children}
    </Card>
  );
}
