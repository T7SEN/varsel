import type { RemoteState } from "../protocol/generated/RemoteState";
import { Card } from "./Card";
import { Warning } from "./icons";

/** Someone kicked the player. The PC says so until they're in a lobby again, or for a few minutes. */
export const Removed = ({ state }: { state: RemoteState }) =>
  state.removed && (
    <Card
      role="alert"
      look="warning"
      icon={<Warning />}
      title="You were removed from the lobby"
    />
  );
