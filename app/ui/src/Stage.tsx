// The middle of Home: what League is doing now, and what happened lately.

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { glide, leaves } from "../../../phone/src/motion";
import { ModeIcon } from "../../../phone/src/parts/ModeIcon";
import { Ticking } from "../../../phone/src/parts/Ticking";
import { seatName } from "../../../phone/src/parts/champions";
import { championPicture, dataDragon, profilePicture } from "../../../phone/src/parts/dragon";
import { Crown } from "../../../phone/src/parts/icons";
import { LANES } from "../../../phone/src/parts/lanes";
import { lobbyIcon, lobbySize, lobbyTitle } from "../../../phone/src/parts/modes";
import {
  timeLeft,
  timePassed,
  turnLeft,
  useLeft,
  useSeconds,
} from "../../../phone/src/parts/time";
import type { ChampSelectView } from "../../../phone/src/protocol/generated/ChampSelectView";
import type { Lane } from "../../../phone/src/protocol/generated/Lane";
import type { LobbyView } from "../../../phone/src/protocol/generated/LobbyView";
import type { PlayedView } from "../../../phone/src/protocol/generated/PlayedView";
import type { SeatView } from "../../../phone/src/protocol/generated/SeatView";
import type { LeagueNow } from "./App";
import { Bell, Check, PhoneIcon, Seat } from "./icons";
import { Fact, Spinner } from "./parts";
import type { Opener } from "./opener";
import type { Entry } from "./pc";

/** As many as fit under a card, under the line for opening League, and alone. */
const UNDER_CARD = 3;
const UNDER_LINE = 7;
const ALONE = 9;

interface StageProps {
  phase: string;
  /** Whether there's a phone at all. */
  paired: boolean;
  league: LeagueNow | undefined;
  opener: Opener;
}

export function Stage({ phase, paired, league, opener }: StageProps) {
  if (!paired) {
    return (
      <div className="stage home">
        <Steps />
      </div>
    );
  }
  const card = league && cardFor(phase, league);
  const room = phase === "leagueClosed" ? UNDER_LINE : card ? UNDER_CARD : ALONE;
  return (
    <div className="stage home">
      {phase === "leagueClosed" && <OpenLeague {...opener} />}
      {card && (
        <div key={phase} ref={leaves} className="now glass" data-phase={phase}>
          {card}
        </div>
      )}
      <Lately entries={league?.activity.slice(0, room) ?? []} room={room} />
    </div>
  );
}

/** Nothing for a part of League that has nothing to show here. */
function cardFor(phase: string, league: LeagueNow): ReactNode {
  const { lobby, queue, readyCheck, champSelect, game } = league;
  switch (phase) {
    case "lobby":
      return lobby && lobby.members.length > 0 && <Party lobby={lobby} league={league} />;
    case "inQueue":
      return (
        queue && (
          <Halves
            clock={<Passed ms={queue.elapsedMs} receivedAt={league.receivedAt} />}
            text={
              queue.estimateMs === null ? "in queue" : `Estimated: ${timePassed(queue.estimateMs)}`
            }
          >
            <Group league={league} />
          </Halves>
        )
      );
    case "matchFound":
      return readyCheck && <Found league={league} ms={readyCheck.remainingMs} />;
    case "champSelect":
      return (
        champSelect &&
        champSelect.mine.length > 0 && <Draft select={champSelect} league={league} />
      );
    case "inGame":
      return (
        game &&
        game.elapsedMs !== null && (
          <Halves
            clock={<Passed ms={game.elapsedMs} receivedAt={league.receivedAt} />}
            text="in this game"
          >
            {game.champion ? (
              <div className="playing">
                <Champion champion={game.champion} league={league} />
                <Fact
                  title={game.champion.name}
                  text={[game.lane && LANES[game.lane].name, game.mode].filter(Boolean).join(", ")}
                />
              </div>
            ) : (
              game.mode && <b>{game.mode}</b>
            )}
          </Halves>
        )
      );
    default:
      return null;
  }
}

// Pictures

interface PictureProps {
  url: string | undefined;
  className: string;
  children?: ReactNode;
}

/** What's inside shows until there is a picture, and if there isn't any. */
function Picture({ url, className, children }: PictureProps) {
  const [missing, setMissing] = useState<string>();
  return (
    <span className={`picture ${className}`} aria-hidden="true">
      {url && url !== missing ? (
        <img
          key={url}
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setMissing(url)}
        />
      ) : (
        children
      )}
    </span>
  );
}

function Face({ icon, league }: { icon: number | null; league: LeagueNow }) {
  const dragon = dataDragon(league.version);
  const url = dragon && icon !== null ? profilePicture(dragon, icon) : undefined;
  return (
    <Picture url={url} className="profile">
      <Seat size={20} />
    </Picture>
  );
}

interface ChampionProps {
  champion: PlayedView | undefined;
  league: LeagueNow;
  className?: string;
  children?: ReactNode;
}

function Champion({ champion, league, className = "", children }: ChampionProps) {
  const dragon = dataDragon(league.version);
  const url = dragon && champion && championPicture(dragon, champion.alias);
  return (
    <Picture url={url} className={`champion ${className}`}>
      {champion ? <b>{champion.name.slice(0, 1)}</b> : children}
    </Picture>
  );
}

const LaneIcon = ({ lane }: { lane: Lane }) => (
  <img src={LANES[lane].icon} alt="" className="lane" />
);

// The cards

function Party({ lobby, league }: { lobby: LobbyView; league: LeagueNow }) {
  const { members } = lobby;
  const size = lobbySize(lobby);
  const shown = members.slice(0, 5);
  const free = Math.max(0, Math.min(5, size ?? 0) - shown.length);
  return (
    <>
      <div className="head">
        <Mode lobby={lobby} />
        <small key={members.length} className="words">
          {size
            ? `${members.length} of ${size} players`
            : `${members.length} player${members.length === 1 ? "" : "s"}`}
        </small>
      </div>
      <ul className="five">
        {shown.map(({ player, name, icon, lanes, isLeader }, place) => (
          <li key={player ?? `place ${place}`} ref={leaves}>
            <span className="with-lanes">
              <Face icon={icon} league={league} />
              <span className="lanes">
                {lanes.slice(0, 2).map((lane) => (
                  <LaneIcon key={lane} lane={lane} />
                ))}
              </span>
            </span>
            <b>
              <span dir="auto">{name || "Player"}</span>
              {isLeader && (
                <>
                  <Crown size={15} className="text-gold" />
                  <span className="sr-only">Party leader</span>
                </>
              )}
            </b>
            <small>{lanes.map((lane) => LANES[lane].name).join(", ")}</small>
          </li>
        ))}
        {Array.from({ length: free }, (_, place) => (
          <li key={`free ${place}`}>
            <span className="picture profile free" aria-hidden="true">
              <Seat size={20} />
            </span>
            <b>Open spot</b>
            <small />
          </li>
        ))}
      </ul>
    </>
  );
}

const Mode = ({ lobby }: { lobby: LobbyView }) => (
  <span key={lobbyTitle(lobby)} className="mode words">
    <ModeIcon art={lobbyIcon(lobby)} chosen={false} size={26} />
    <b>{lobbyTitle(lobby)}</b>
  </span>
);

/** Who waits together, and for what. */
const Group = ({ league }: { league: LeagueNow }) =>
  league.lobby && (
    <>
      <Mode lobby={league.lobby} />
      <div className="faces">
        {league.lobby.members.slice(0, 5).map(({ player, icon }, place) => (
          <Face key={player ?? place} icon={icon} league={league} />
        ))}
      </div>
    </>
  );

interface HalvesProps {
  clock: ReactNode;
  /** Below the clock. */
  text: string;
  children: ReactNode;
}

const Halves = ({ clock, text, children }: HalvesProps) => (
  <div className="halves">
    <div>
      <p className="clock" role="timer">
        {clock}
      </p>
      <small key={text} className="words">
        {text}
      </small>
    </div>
    <div>{children}</div>
  </div>
);

interface Time {
  ms: number;
  receivedAt: number;
}

function Passed({ ms, receivedAt }: Time) {
  const passed = () => ms + performance.now() - receivedAt;
  useSeconds(passed);
  return <Ticking text={timePassed(passed())} />;
}

const Left = ({ ms, receivedAt }: Time) => <Ticking text={timeLeft(useLeft(ms, receivedAt))} />;

/** How long League waits for an answer. */
const ANSWER_TIME = 12_000;

function Found({ league, ms }: { league: LeagueNow; ms: number }) {
  return (
    <>
      <Halves
        clock={<Left ms={ms} receivedAt={league.receivedAt} />}
        text={league.readyCheck?.answer === "none" ? "left to accept" : "until it starts"}
      >
        <Group league={league} />
      </Halves>
      <Meter ms={ms} receivedAt={league.receivedAt} whole={ANSWER_TIME} />
    </>
  );
}

function Meter({ ms, receivedAt, whole }: Time & { whole: number }) {
  const left = useLeft(ms, receivedAt);
  return (
    <div className="meter">
      <i style={{ transform: `scaleX(${whole > 0 ? Math.min(1, left / whole) : 0})` }} />
    </div>
  );
}

const WORDS = { banning: "banning", picking: "picking" };

/** Whose turn it is. */
function whoActs({ turn, mine, theirs }: ChampSelectView): string {
  const acting = mine.map((seat, place) => ({ seat, place })).filter(({ seat }) => seat.doing);
  const [first, second] = acting;
  if (first?.seat.doing) {
    const what = WORDS[first.seat.doing];
    if (acting.some(({ seat }) => seat.isMe)) return `You're ${what}`;
    if (!second) return `${seatName(first.seat, first.place, "mine")} is ${what}`;
    return acting.length === mine.length
      ? `Your team is ${what}`
      : `${acting.length} players are ${what}`;
  }
  const other = theirs.find((seat) => seat.doing);
  if (other?.doing) return `The enemy team is ${WORDS[other.doing]}`;
  if (turn === "plan") return "Everyone shows what they'd like to play";
  return turn === "finish" ? "The game starts soon" : "Wait for the next turn";
}

function Draft({ select, league }: { select: ChampSelectView; league: LeagueNow }) {
  const { mine, remainingMs, totalMs } = select;
  const names = new Map(league.champions.map((one) => [one.id, one]));
  const title = whoActs(select);
  return (
    <>
      <div className="head">
        <b key={title} className="words">
          {title}
        </b>
        {remainingMs !== null && (
          <b className="time-left" role="timer">
            <TurnLeft ms={remainingMs} receivedAt={league.receivedAt} />
          </b>
        )}
      </div>
      <ul className="five">
        {mine.slice(0, 5).map((seat, place) => (
          <Picker
            key={place}
            seat={seat}
            name={seatName(seat, place, "mine")}
            champion={names.get(seat.champion ?? 0)}
            league={league}
          />
        ))}
      </ul>
      {remainingMs === null ? (
        <div className="meter" />
      ) : (
        <Meter ms={remainingMs} receivedAt={league.receivedAt} whole={totalMs} />
      )}
    </>
  );
}

const TurnLeft = ({ ms, receivedAt }: Time) => <Ticking text={turnLeft(useLeft(ms, receivedAt))} />;

interface PickerProps {
  seat: SeatView;
  name: string;
  champion: PlayedView | undefined;
  league: LeagueNow;
}

function Picker({ seat, name, champion, league }: PickerProps) {
  const { lane, locked, isMe, doing } = seat;
  const looks = [isMe && "mine", champion && !locked && "wish", doing && "acts"];
  const text = doing
    ? doing === "banning"
      ? "Banning..."
      : "Picking..."
    : lane
      ? LANES[lane].name
      : "";
  return (
    <li>
      <Champion
        key={champion?.id}
        champion={champion}
        league={league}
        className={looks.filter(Boolean).join(" ")}
      >
        {lane ? <LaneIcon lane={lane} /> : <Seat size={20} />}
      </Champion>
      <b>
        <span key={champion?.name ?? name} dir="auto" className="words">
          {champion?.name ?? name}
        </span>
      </b>
      <small key={text} className="words">
        {text}
      </small>
    </li>
  );
}

function OpenLeague({ opening, error, open }: Opener) {
  return (
    <div ref={leaves} className="offer glass">
      <span role="status">
        <Fact
          title={opening ? "Click Play in the Riot Client" : "Ready to play?"}
          text={
            error ??
            (opening
              ? "Then League takes a moment to open."
              : "Opens League's page in the Riot Client.")
          }
          warns={error !== undefined}
        />
      </span>
      <button
        type="button"
        className="button-main"
        disabled={opening}
        onClick={open}
      >
        {opening && <Spinner />}
        Open League
      </button>
    </div>
  );
}

const two = (number: number) => String(number).padStart(2, "0");

function timeOf(at: number): string {
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

function Lately({ entries, room }: { entries: Entry[]; room: number }) {
  const list = useRef<HTMLUListElement>(null);
  const seen = useRef(new Map());
  useLayoutEffect(() => {
    if (list.current) glide(list.current, seen.current);
  }, [entries]);
  return (
    <section className="lately glass">
      <h2>Recent activity</h2>
      <ul ref={list} style={{ gridTemplateRows: `repeat(${room}, minmax(0, 1fr))` }}>
        {entries.map(({ id, at, text, fromPhone }) => (
          <li key={id}>
            <time>{timeOf(at)}</time>
            <span key={text} className="words">
              {text}
            </span>
            {fromPhone && (
              <em>
                <PhoneIcon size={14} />
                From your phone
              </em>
            )}
          </li>
        ))}
        {entries.length === 0 && <li>What you do in League shows up here.</li>}
      </ul>
    </section>
  );
}

const STEPS: [icon: ReactNode, title: string, text: string][] = [
  [
    <PhoneIcon key="" size={34} />,
    "Pair your phone",
    "Scan a code once. After that it connects by itself.",
  ],
  [<Bell key="" size={34} />, "Turn on alerts", "Your phone tells you when a match is found."],
  [
    <Check key="" size={34} />,
    "Play from anywhere",
    "Queue, accept, ban and pick without sitting at your PC.",
  ],
];

const Steps = () => (
  <ol className="steps">
    {STEPS.map(([icon, title, text]) => (
      <li key={title} className="glass">
        {icon}
        <b>{title}</b>
        <small>{text}</small>
      </li>
    ))}
  </ol>
);
