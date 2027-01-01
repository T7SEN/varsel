import type { RemoteState } from "../protocol/generated/RemoteState";
import { Card } from "./Card";
import { Eye } from "./icons";

/** The player turned the buttons off on the PC. Without this, they'd only look broken. */
export const WatchOnly = ({ state }: { state: RemoteState }) =>
  state.watchOnly && (
    <Card icon={<Eye />} title="This phone can only watch">
      Turn on Phone control in Varsel on your PC to use the buttons.
    </Card>
  );
