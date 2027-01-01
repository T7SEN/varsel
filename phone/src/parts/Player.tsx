import type { ReactNode } from "react";
import type { FriendStatus } from "../protocol/generated/FriendStatus";
import type { Lane } from "../protocol/generated/Lane";
import type { MemberView } from "../protocol/generated/MemberView";
import { Spinner } from "./Card";
import { Picture } from "./Picture";
import { Crown } from "./icons";
import { LANES } from "./lanes";

type Light = "on" | "away" | "off";

export const STATUS: Record<FriendStatus, { words: string; light: Light }> = {
  online: { words: "Online", light: "on" },
  away: { words: "Away", light: "away" },
  busy: { words: "Busy", light: "off" },
  inQueue: { words: "In queue", light: "off" },
  champSelect: { words: "In champion select", light: "off" },
  inGame: { words: "In game", light: "off" },
  mobile: { words: "On their phone", light: "off" },
  otherGame: { words: "Not in League", light: "off" },
};

interface Props {
  name: string;
  icon: number | null;
  /** Below the name. */
  note?: ReactNode;
  light?: Light | undefined;
  /** On the right side. */
  end?: ReactNode;
}

/** What a row says about a player. The row around it is a `player`. */
export const Player = ({ name, icon, note, light, end }: Props) => (
  <>
    <Picture icon={icon} />
    <span className="row-words">
      <b dir="auto">{name || "Player"}</b>
      {note && (
        <small>
          {light && <i className={`light light-${light}`} />}
          {note}
        </small>
      )}
    </span>
    {end}
  </>
);

/** Only the pictures of the lanes, for where their names wouldn't fit. */
export const LaneIcons = ({ lanes }: { lanes: Lane[] }) =>
  lanes.length > 0 && (
    <span className="lane-icons">
      {lanes.map((lane) => (
        <img key={lane} src={LANES[lane].icon} alt={LANES[lane].name} />
      ))}
    </span>
  );

/** Such as "Mid, Top", with a picture in front of each. */
export const LaneWords = ({ lanes }: { lanes: (Lane | null)[] }) =>
  lanes
    .filter((lane) => lane !== null)
    .map((lane, place, all) => (
      <span key={lane} className="lane-word">
        <img src={LANES[lane].icon} alt="" />
        {LANES[lane].name}
        {place < all.length - 1 && ", "}
      </span>
    ));

/** What a seat in the lobby or in the queue shows about someone. */
export const Member = ({ member, lanes }: { member: MemberView; lanes: boolean }) => (
  <>
    <span className="relative">
      <Picture icon={member.icon} />
      {member.isLeader && (
        <span className="crown">
          <Crown size={14} />
        </span>
      )}
    </span>
    <b dir="auto">{member.name || "Player"}</b>
    {member.isLeader && <span className="sr-only">Party leader</span>}
    {lanes && <LaneIcons lanes={member.lanes} />}
  </>
);

/** For someone who hasn't answered their invite. */
export const Waiting = () => (
  <span className="waits" role="img" aria-label="Waiting">
    <Spinner />
  </span>
);
