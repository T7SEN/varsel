import { leaves } from "../../../phone/src/motion";
import type { LeagueNow } from "./App";
import { Bell, Warning } from "./icons";
import type { Opener } from "./opener";
import { Fact } from "./parts";
import type { View } from "./pc";
import { Stage } from "./Stage";

/** What's going on, and what the player can do about it. */
function news({ status, phones }: View, league: LeagueNow | undefined): [title: string, text: string] {
  if (status.relay === "full") return ["Varsel is full", "It tries again by itself soon."];
  if (status.relay !== "connected" && status.phase !== "leagueClosed") {
    return ["Connecting", "Varsel can't reach its server yet. It keeps trying by itself."];
  }
  const [title, text] = about(status, phones, league);
  // Without one, it's the first thing to do, whatever League is doing.
  if (phones.length === 0 && text) {
    return [title, "Pair a phone, and this page shows what League is doing."];
  }
  return [title, text];
}

function about(
  status: View["status"],
  phones: View["phones"],
  league: LeagueNow | undefined,
): [title: string, text: string] {
  const connected = status.phonesConnected > 0;
  switch (status.phase) {
    case "leagueClosed":
      return ["League is closed", "Open it, and your lobby shows up on your phone."];
    case "noLobby":
      return ["League is open", "Open a lobby in League or on your phone."];
    case "lobby":
      return [
        "In a lobby",
        connected ? "It's on your phone too." : "Open Varsel on your phone to see it there.",
      ];
    case "inQueue": {
      const hears = connected || phones.some((phone) => phone.alerts);
      const phone = hears
        ? "Your phone tells you when a match is found."
        : "Open Varsel on your phone so you don't miss the match.";
      return ["In queue", status.awake ? `${phone} Your PC stays awake until then.` : phone];
    }
    case "matchFound":
      switch (league?.readyCheck?.answer) {
        case "accepted":
          return ["Match found", "You accepted it. Now the others have to."];
        case "declined":
          return ["Match found", "You declined it."];
        default:
          return ["Match found", "Accept it on your phone or in League."];
      }
    case "champSelect":
      return ["Champion select", "Follow it on your phone or in League."];
    case "inGame":
      return ["In a game", "Your lobby is back on your phone after the game."];
    case "honor":
    case "afterGame":
      return ["Game over", "You can go back to the lobby from your phone."];
    default:
      return ["Not supported yet", "This part of League isn't on your phone yet."];
  }
}

interface HomeProps {
  view: View;
  league: LeagueNow | undefined;
  /** When Varsel crashed, until the player has answered that. */
  crash: number | null;
  /** Whether to ask how it's going. */
  survey: boolean;
  opener: Opener;
  onCrash: (at: number, report: boolean) => void;
  onSurvey: (answer: boolean) => void;
  onPhones: () => void;
  onPair: () => void;
}

/** With the day, unless it was today. */
function whenWas(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  if (date.toDateString() === new Date().toDateString()) return `at ${time}`;
  return `on ${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })} at ${time}`;
}

/** Nobody has time for questions in any other moment. */
const CALM = ["leagueClosed", "noLobby", "lobby", "honor", "afterGame"];

export function Home(props: HomeProps) {
  const { view, league, crash, survey, opener, onCrash, onSurvey } = props;
  const [title, text] = news(view, league);
  const { status, phones } = view;
  const found = status.phase === "matchFound" && status.relay === "connected";
  return (
    <>
      <div key={title} ref={leaves} className="news">
        <h1 className={found ? "text-match" : undefined}>{title}</h1>
        <p key={text} className="words">
          {text}
        </p>
      </div>
      <Stage phase={status.phase} paired={phones.length > 0} league={league} opener={opener} />
      {crash !== null ? (
        <div key="crash" ref={leaves} role="status" className="strip strip-asks glass">
          <Warning size={22} className="text-gold" />
          <Fact
            title={`Varsel had to restart ${whenWas(crash)}`}
            text="A report helps get it fixed."
          />
          <button type="button" className="button" onClick={() => onCrash(crash, false)}>
            Not now
          </button>
          <button type="button" className="button-main" onClick={() => onCrash(crash, true)}>
            See the report
          </button>
        </div>
      ) : survey && CALM.includes(status.phase) && phones.length > 0 ? (
        <div key="survey" ref={leaves} role="status" className="strip strip-asks glass">
          <Fact
            title="How is Varsel working for you?"
            text="A few questions, in your browser."
          />
          <button type="button" className="button" onClick={() => onSurvey(false)}>
            Not now
          </button>
          <button type="button" className="button-main" onClick={() => onSurvey(true)}>
            Answer
          </button>
        </div>
      ) : (
        <Strip {...props} found={found} />
      )}
    </>
  );
}

function Strip({ view, onPhones, onPair, found }: HomeProps & { found: boolean }) {
  if (view.phones.length === 0) {
    return (
      <div key="none" ref={leaves} className="strip strip-asks glass">
        <Fact title="No phone is paired yet" text="Pair one to run your lobby and queue from it." />
        <button type="button" className="button-main" onClick={onPair}>
          Pair a phone
        </button>
      </div>
    );
  }
  return (
    <div key="phones" ref={leaves} className="strip glass" data-found={found || undefined}>
      <button type="button" onClick={onPhones}>
        <Connected view={view} />
      </button>
      <button type="button" onClick={onPhones}>
        <Bell />
        <Alerts phones={view.phones} />
      </button>
    </div>
  );
}

function Connected({ view: { phones, status } }: { view: View }) {
  const here = phones.filter((phone) => phone.connected).map((phone) => phone.name);
  const [first] = here;
  if (!first) {
    const text =
      status.relay === "connected" ? "Open Varsel on your phone" : "Waiting for Varsel's server";
    return (
      <>
        <span className="dot-off" />
        <Fact title="No phone connected" text={text} />
      </>
    );
  }
  return (
    <>
      <span className="dot-on" />
      {here.length === 1 ? (
        <Fact title={first} text="Connected" />
      ) : (
        <Fact title={`${here.length} phones connected`} text={here.join(", ")} />
      )}
    </>
  );
}

function Alerts({ phones }: Pick<View, "phones">) {
  const [first, ...others] = phones.filter((phone) => phone.alerts);
  const who = others.length > 0 ? `${others.length + 1} phones` : first?.name;
  const text = who === undefined ? "Off. Turn them on from your phone" : `On for ${who}`;
  return <Fact title="Alerts" text={text} />;
}
