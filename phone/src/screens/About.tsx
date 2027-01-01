import { useEffect, useRef, useState } from "react";
import { NEWS } from "../news";
import { NOTICE } from "../parts/Notice";
import { LinkRow } from "../parts/Rows";
import { Scene } from "../parts/Scene";
import { Sheet } from "../parts/Sheet";
import { Arrow } from "../parts/icons";

const PARTS = {
  "What it can't do":
    "In Arena and other special modes, you pick on your PC. Riot can change League in any " +
    "patch, and then a button can be off until Varsel is fixed.",
  Privacy:
    "There are no accounts, ads or tracking. What your phone and your PC say to each other is " +
    "encrypted, so the server in between can't read it. Alerts go through your browser's alert " +
    "service, encrypted too. Pictures come from Riot's servers, so Riot can see your phone's IP " +
    "address. The log for reports stays with you until you send it.",
  License:
    "You can use Varsel for free, even on a stream that earns you money. You can't change it, " +
    "share copies of it or make money from it in other ways.",
  "Riot Games": NOTICE,
};

const SOURCE = "https://github.com/T7SEN/varsel";

const LICENSES = [
  ["Varsel's license", "/licenses/varsel.txt"],
  ["Packages inside Varsel", "/licenses/packages.txt"],
  ["Pictures from League", "/licenses/league.txt"],
] as const;

export function About({ onBack }: { onBack: () => void }) {
  const [sheet, setSheet] = useState<"news" | "licenses">();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const close = () => setSheet(undefined);
  return (
    <Scene art="night" dense gear={false} onBack={onBack} opened full>
      <h1 ref={title} tabIndex={-1} className="title outline-none">
        About Varsel
      </h1>
      <p className="lead">Version {__VERSION__}</p>
      <div className="settings">
        <div className="list about">
          {Object.entries(PARTS).map(([title, text]) => (
            <section key={title}>
              <h2>{title}</h2>
              <p>{text}</p>
            </section>
          ))}
        </div>
        <div className="list">
          <LinkRow name="What's new" opensSheet onClick={() => setSheet("news")} />
          <LinkRow name="Licenses" opensSheet onClick={() => setSheet("licenses")} />
          <a href={SOURCE} target="_blank" rel="noreferrer" className="row">
            <b>Source code</b>
            <Arrow size={18} />
          </a>
        </div>
      </div>
      {sheet === "news" && (
        <Sheet title="What's new" onClose={close}>
          {() =>
            NEWS.map(({ version, items }) => (
              <section key={version} className="news">
                <h3>Version {version}</h3>
                <ul>
                  {items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            ))
          }
        </Sheet>
      )}
      {sheet === "licenses" && (
        <Sheet title="Licenses" onClose={close}>
          {() => (
            <div className="settings">
              <div className="list">
                {LICENSES.map(([name, address]) => (
                  <a key={address} href={address} target="_blank" rel="noreferrer" className="row">
                    <b>{name}</b>
                    <Arrow size={18} />
                  </a>
                ))}
              </div>
            </div>
          )}
        </Sheet>
      )}
    </Scene>
  );
}
