import { type ReactNode, useState } from "react";
import type { Part } from "./About";
import { Check, Down, Turn, Warning } from "./icons";
import { Mark } from "./Logo";
import { Alert, Fact, IconButton, Spinner } from "./parts";
import { checkUpdate, installUpdate, setAutostart, setSwitch } from "./pc";
import type { Settings as Saved, Switch, UpdateView } from "./pc";

interface Row {
  switch: Switch | "autostart";
  name: string;
  /** What it does while it's on. */
  on: string;
  off: string;
  /** Being off is something to know about. */
  warns?: boolean;
}

const ROWS: Row[] = [
  {
    switch: "autostart",
    name: "Start with Windows",
    on: "So it's ready before League is.",
    off: "So it's ready before League is.",
  },
  {
    switch: "startInTray",
    name: "Start minimized in tray",
    on: "No window opens when Varsel starts.",
    off: "The window opens when Varsel starts.",
  },
  {
    switch: "closeToTray",
    name: "Minimize to tray",
    on: "Closing the window keeps Varsel running.",
    off: "Closing the window quits Varsel and disconnects your phone.",
    warns: true,
  },
  {
    switch: "phoneControl",
    name: "Phone control",
    on: "Your phones can tap things in League.",
    off: "Your phones can watch, but not tap anything.",
  },
  {
    switch: "hardware",
    name: "Hardware acceleration",
    on: "Your graphics card draws the window.",
    off: "Can fix a flickering window. The background stands still.",
  },
  {
    switch: "animations",
    name: "Animations",
    on: "Pages slide, buttons react and the valley moves.",
    off: "Everything changes at once and the valley stands still.",
  },
  {
    switch: "performance",
    name: "Performance tweaks",
    on: "Less power and memory during a game.",
    off: "Varsel runs the same during a game.",
  },
  {
    switch: "surveys",
    name: "Surveys",
    on: "A short question on Home now and then.",
    off: "Varsel never asks you anything.",
  },
];

interface Props {
  saved: Saved;
  /** What League is doing. */
  phase: string;
  onChange: (change: Partial<Saved>) => void;
  onReport: () => void;
  onAbout: (part: Part) => void;
}

export function Settings({ saved, phase, onChange, onReport, onAbout }: Props) {
  const [error, setError] = useState<string>();
  const isOn = (row: Row) =>
    row.switch === "autostart" ? saved.autostart : saved.switches[row.switch];

  const change = async (row: Row, on: boolean) => {
    setError(undefined);
    try {
      onChange(
        row.switch === "autostart"
          ? { autostart: await setAutostart(on) }
          : { switches: await setSwitch(row.switch, on) },
      );
    } catch (why) {
      setError(String(why));
    }
  };

  return (
    <>
      <h1>Settings</h1>
      <div className="panes">
        <div className="options glass">
          {ROWS.map((row) => {
            const on = isOn(row);
            return (
              <label key={row.switch}>
                <Fact
                  title={row.name}
                  text={on ? row.on : row.off}
                  warns={!on && row.warns === true}
                />
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={row.name}
                  className="switch"
                  checked={on}
                  onChange={(event) => void change(row, event.target.checked)}
                />
              </label>
            );
          })}
        </div>
        <div className="side">
          <section className="card glass">
            <div className="top">
              <span className="round">
                <Warning size={19} />
              </span>
              <h2>Something went wrong?</h2>
            </div>
            <p>Varsel's log can show why. Nothing leaves your PC until you send it.</p>
            <div className="go">
              <button type="button" className="button" onClick={onReport}>
                Report a problem
              </button>
            </div>
          </section>
          <section className="card glass">
            <div className="top">
              <Mark size={30} />
              <Fact title="Varsel" text={`Version ${saved.version}`} />
            </div>
            <Update update={saved.update} phase={phase} />
            <div className="go">
              <button type="button" className="button" onClick={() => onAbout("news")}>
                What's new
              </button>
              <button type="button" className="button" onClick={() => onAbout("about")}>
                About
              </button>
            </div>
          </section>
        </div>
      </div>
      <Alert>{error}</Alert>
    </>
  );
}

/** While nobody waits for a match or plays one. `is_free` in updates.rs is the same. */
const FREE = ["leagueClosed", "noLobby", "lobby", "honor", "afterGame"];

function Update({ update, phase }: { update: UpdateView; phase: string }) {
  const [icon, text] = news(update);
  return (
    <div className="update" data-state={update.state}>
      <span key={update.state} className="flex-none">
        {icon}
      </span>
      <span role="status" key={text} className="words">
        {text}
      </span>
      {update.state === "ready" ? (
        <button
          type="button"
          className="button-main"
          disabled={!FREE.includes(phase)}
          title={FREE.includes(phase) ? undefined : "After your game"}
          onClick={() => void installUpdate()}
        >
          Restart
        </button>
      ) : (
        ["idle", "current", "failed"].includes(update.state) && (
          <IconButton name="Check for updates" icon={<Turn />} onClick={() => void checkUpdate()} />
        )
      )}
    </div>
  );
}

function news(update: UpdateView): [icon: ReactNode, text: string] {
  switch (update.state) {
    case "never":
      return [<Check key="" size={17} />, "This is a test build"];
    case "idle":
      return [<Down key="" size={17} />, "Not checked yet"];
    case "checking":
      return [<Spinner key="" />, "Checking"];
    case "current":
      return [<Check key="" size={17} />, "Up to date"];
    case "waiting":
      return [<Down key="" size={17} />, `Version ${update.version} comes after your game`];
    case "loading":
      return [<Spinner key="" />, `Getting version ${update.version}`];
    case "ready":
      return [<Down key="" size={17} />, `Version ${update.version} is ready`];
    case "failed":
      return [<Warning key="" size={17} />, "Couldn't check for updates"];
  }
}
