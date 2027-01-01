import type { Dodged } from "../protocol/generated/Dodged";
import { Card } from "./Card";
import { Warning } from "./icons";

const nameOf = (dodged: Dodged) =>
  dodged.type === "stranger" ? "Someone" : dodged.name || "Someone in your group";

/** Why champion select ended without a match. The PC says so for a minute. */
export const WhoLeft = ({ dodged, children }: { dodged: Dodged | null; children: string }) =>
  dodged && (
    <Card
      role="status"
      look="warning"
      icon={<Warning />}
      title={`${nameOf(dodged)} left champion select`}
    >
      {children}
    </Card>
  );
