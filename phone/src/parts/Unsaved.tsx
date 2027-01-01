import { Card } from "./Card";
import { Warning } from "./icons";

/** After a tap on a star that did nothing. */
export const Unsaved = () => (
  <Card role="alert" look="warning" icon={<Warning />} title="This phone couldn't save it">
    Its browser doesn't let Varsel keep anything.
  </Card>
);
