import { type ReactNode, useEffect, useState } from "react";
import { leaves } from "../../../phone/src/motion";
import { Check, Code, Gamepad, Info, Out, Paper, Shield, Stack, Star } from "./icons";
import { type License, flow, readLicenses } from "./licenses";
import { Mark } from "./Logo";
import { NEWS } from "./news";
import { Alert, Title } from "./parts";
import { openSource } from "./pc";

export type Part = "about" | "news" | "licenses";

const PARTS: [Part, string, ReactNode][] = [
  ["about", "About", <Info key="" />],
  ["news", "What's new", <Star key="" />],
  ["licenses", "Licenses", <Stack key="" />],
];

const TEXTS: [icon: ReactNode, title: string, text: string][] = [
  [
    <Shield key="" />,
    "Privacy",
    "Varsel has no accounts, ads or tracking. What your PC and your phone say to each other is encrypted, so the server in between can't read it. Pictures from the game come from Riot, so Riot can see your IP address. The log for reports stays on your PC.",
  ],
  [
    <Paper key="" />,
    "License",
    "You can use Varsel for free, even on a stream that earns you money. You can't change it, share copies of it or make money from it in other ways.",
  ],
  [
    <Gamepad key="" />,
    "Riot Games",
    "Varsel isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.",
  ],
];

interface Props {
  part: Part;
  version: string;
  onPart: (part: Part) => void;
  onUp: () => void;
}

export function About({ part, version, onPart, onUp }: Props) {
  const [error, setError] = useState<string>();
  const source = () =>
    openSource().then(
      () => setError(undefined),
      (problem: unknown) => setError(String(problem)),
    );
  return (
    <>
      <Title up="Settings" onUp={onUp}>
        About Varsel
      </Title>
      <div className="panes">
        <div className="glass pane">
          <div key={part} ref={leaves} className="part-in">
            {part === "about" && <Texts />}
            {part === "news" && <News version={version} />}
            {part === "licenses" && <Licenses />}
          </div>
        </div>
        <section className="who glass">
          <div className="mark">
            <Mark size={46} />
            <b>Varsel</b>
            <small>Version {version}</small>
          </div>
          <nav className="tabs" aria-label="About Varsel">
            {PARTS.map(([name, title, icon]) => (
              <button
                key={name}
                type="button"
                aria-current={part === name ? "page" : undefined}
                onClick={() => onPart(name)}
              >
                {icon}
                {title}
              </button>
            ))}
            <button type="button" onClick={source}>
              <Code />
              Source code
              <Out size={15} className="ml-auto" />
            </button>
          </nav>
        </section>
      </div>
      <Alert>{error}</Alert>
    </>
  );
}

const Texts = () => (
  <div className="texts">
    {TEXTS.map(([icon, title, text]) => (
      <section key={title}>
        <span className="round">{icon}</span>
        <div>
          <h2>{title}</h2>
          <p>{text}</p>
        </div>
      </section>
    ))}
  </div>
);

const News = ({ version }: { version: string }) => (
  <div className="scroll news-list" tabIndex={0} role="region" aria-label="What's new">
    {NEWS.map((one) => (
      <section key={one.version}>
        <h2>
          Version {one.version}
          {one.version === version && <span>You have this</span>}
        </h2>
        <ul>
          {one.items.map((item) => (
            <li key={item}>
              <Check size={16} />
              {item}
            </li>
          ))}
        </ul>
      </section>
    ))}
  </div>
);

/** They're long, so they only load when wanted. */
function Licenses() {
  const [file, setFile] = useState<{ intro: string; licenses: License[]; league: string[] }>();
  useEffect(() => {
    const texts = [
      import("./licenses.txt?raw"),
      import("../../../phone/public/licenses/league.txt?raw"),
    ];
    void Promise.all(texts).then(([packages, league]) =>
      setFile({
        ...readLicenses(packages?.default ?? ""),
        league: (league?.default ?? "").replaceAll("\r\n", "\n").split(/\n\s*\n/).map(flow),
      }),
    );
  }, []);
  return (
    // The keyboard can only scroll what can have the focus.
    <div className="scroll licenses" tabIndex={0} role="region" aria-label="Licenses">
      {file && (
        <>
          <p>{file.intro}</p>
          {file.licenses.map(({ packages, paragraphs }) => (
            <section key={packages[0]?.name}>
              {packages.map(({ name, address }) => (
                <h2 key={name}>
                  {name}
                  <small>{address}</small>
                </h2>
              ))}
              {paragraphs.map((text, place) => (
                <p key={place}>{text}</p>
              ))}
            </section>
          ))}
          <section>
            <h2>Pictures from League</h2>
            {file.league.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
