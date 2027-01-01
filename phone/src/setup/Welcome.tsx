import { type ReactNode, useState } from "react";
import { Scene, Space, Title } from "../parts/Scene";
import { Next, ScanCode, Share } from "../parts/icons";

/** Where the player gets the PC app, and what they open there. */
const page = () => `${location.origin}/`;

/** What became of the link. */
type Sent = "copied" | "byHand";

/** The phone's own way to send it, or a copy of it where there's none. */
async function sendLink(): Promise<Sent | null> {
  try {
    await navigator.share({ title: "Varsel", url: page() });
    return null;
  } catch (error) {
    const why = error instanceof DOMException ? error.name : "";
    // The player closed the menu, or it's still open from the last tap.
    if (why === "AbortError" || why === "InvalidStateError") return null;
  }
  try {
    await navigator.clipboard.writeText(page());
    return "copied";
  } catch {
    return "byHand";
  }
}

interface Props {
  /** Varsel is on the PC, and this phone can be paired. */
  onPair: () => void;
  /** The player came back to it. */
  back?: boolean;
}

/** The first screen on a new phone. */
export function Welcome({ onPair, back }: Props) {
  const [sent, setSent] = useState<Sent | null>(null);
  const news =
    sent === "copied"
      ? "Link copied. Open it on your PC."
      : sent && `Open ${location.host} on your PC.`;
  return (
    <Scene
      art="welcome"
      gear={false}
      opened={back && "back"}
      corner={
        <a className="corner-link" href="/#does">
          What it does
        </a>
      }
    >
      <Title text="Start the queue, walk away from the PC, and get an alert here when a match is found.">
        Accept your League match from your phone
      </Title>
      <Space />
      <h2 className="ask">Is Varsel on your PC?</h2>
      <div className="grid gap-3">
        <Answer yes icon={<ScanCode size={24} />} title="Yes, pair this phone" onClick={onPair}>
          Scan the code it shows.
        </Answer>
        <Answer
          icon={<Share size={24} />}
          title="Not yet, send me the link"
          onClick={async () => setSent(await sendLink())}
        >
          {/* Both have their place, so nothing moves when one takes over. */}
          <span className={news ? "invisible" : undefined}>
            Open it on your PC to install Varsel. It's free.
          </span>
          {news && <span>{news}</span>}
        </Answer>
      </div>
      <p role="status" className="sr-only">
        {news}
      </p>
    </Scene>
  );
}

interface AnswerProps {
  icon: ReactNode;
  title: string;
  yes?: boolean;
  onClick: () => void;
  children: ReactNode;
}

const Answer = ({ icon, title, yes, onClick, children }: AnswerProps) => (
  <button type="button" className={`answer ${yes ? "answer-yes" : ""}`} onClick={onClick}>
    {icon}
    <span className="answer-words">
      <b>{title}</b>
      <small>{children}</small>
    </span>
    <Next size={22} />
  </button>
);
