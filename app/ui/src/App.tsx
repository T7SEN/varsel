import { useEffect, useLayoutEffect, useState } from "react";
import { leaves, setCalm } from "../../../phone/src/motion";
import { About, type Part } from "./About";
import { Frame } from "./Frame";
import { Home } from "./Home";
import { Logo } from "./Logo";
import { useOpener } from "./opener";
import { Pair } from "./Pair";
import { endSurvey, forgetCrash, getCrash, getHome, getSettings, getView, on } from "./pc";
import type { League, Settings as Saved, View } from "./pc";
import { Phones } from "./Phones";
import { Report, startAfterCrash } from "./Report";
import { Scene } from "./Scene";
import { Settings } from "./Settings";

export type Page = "home" | "phones" | "pair" | "settings" | "about" | "report";

/** The others start from one of these, so they have no place here. */
const PAGES: [Page, string][] = [
  ["home", "Home"],
  ["phones", "Phones"],
  ["settings", "Settings"],
];

/** From left to right, so a page comes in from the side its name is on. */
const ORDER: Page[] = ["home", "phones", "pair", "settings", "about", "report"];

interface Place {
  page?: Page;
  from?: "left" | "right";
}

function moveTo(page: Page, before: Place): Place {
  if (!before.page) return { page };
  if (before.page === page) return before;
  const after = ORDER.indexOf(page) > ORDER.indexOf(before.page);
  return { page, from: after ? "right" : "left" };
}

/** Without a phone, or with one waiting for an answer, pairing is what the player came for. */
function firstPage({ phones, pairing }: View): Page {
  // The window opens again if the player changes what draws it.
  if (location.hash === "#settings") return "settings";
  const pair = location.hash === "#pair" || phones.length === 0 || pairing?.stage === "compare";
  return pair ? "pair" : "home";
}

/** Which name in the menu a page belongs to. */
const PARENTS: Partial<Record<Page, Page>> = {
  pair: "phones",
  about: "settings",
  report: "settings",
};

/** With the moment it came, because its times go on from there. */
export type LeagueNow = League & { receivedAt: number };

export function App() {
  const [view, setView] = useState<View>();
  const [saved, setSaved] = useState<Saved>();
  const [league, setLeague] = useState<LeagueNow>();
  const [crash, setCrash] = useState<number | null>(null);
  const [covered, setCovered] = useState(false);
  const [part, setPart] = useState<Part>("about");
  const [{ page, from }, setPlace] = useState<Place>({});
  const setPage = (page: Page) => setPlace((before) => moveTo(page, before));
  const comparing = view?.pairing?.stage === "compare";
  const opener = useOpener(view?.status.phase === "leagueClosed");

  useEffect(() => {
    const show = (view: View) => {
      setView(view);
      setPlace((before) => (before.page ? before : { page: firstPage(view) }));
    };
    const showLeague = (league: League) =>
      setLeague({ ...league, receivedAt: performance.now() });
    // A change that came in the meantime is newer than the answers.
    const newer = { view: false, home: false };
    const stops = [
      on("view", (view) => {
        newer.view = true;
        show(view);
      }),
      on("home", (league) => {
        newer.home = true;
        showLeague(league);
      }),
      on("update", (update) => setSaved((saved) => saved && { ...saved, update })),
      on("pair", () => setPage("pair")),
      on("covered", setCovered),
    ];
    void Promise.all(stops).then(() => {
      // The first page shouldn't move if the player doesn't want that.
      void getSettings().then(setSaved);
      void getView().then((view) => newer.view || show(view));
      void getHome().then((league) => newer.home || (league && showLeague(league)));
    });
    return () => stops.forEach((stop) => void stop.then((stop) => stop()));
  }, []);

  useEffect(() => void getCrash().then((at) => setCrash(at ?? null)), []);

  useEffect(() => {
    if (comparing) setPage("pair");
  }, [comparing]);

  const animations = saved?.switches.animations ?? true;
  useLayoutEffect(() => {
    setCalm(!animations);
  }, [animations]);

  if (!view || !page || !saved) return null;
  const { switches } = saved;
  const open = PARENTS[page] ?? page;
  // Nobody can see it, or the graphics belong to a game.
  const still = covered || (view.status.playing && switches.performance);
  const answerCrash = (at: number, report: boolean) => {
    setCrash(null);
    void forgetCrash();
    if (!report) return;
    startAfterCrash(at);
    setPage("report");
  };
  const answerSurvey = (answer: boolean) => {
    setSaved({ ...saved, survey: false });
    void endSurvey(answer);
  };
  return (
    <>
      <Scene
        page={page}
        status={view.status}
        paired={view.pairing?.stage === "paired"}
        live={switches.hardware && animations}
        still={still}
      />
      <header data-tauri-drag-region="deep">
        <span className="brand">
          <Logo status={view.status} />
          Varsel
        </span>
        <nav aria-label="Varsel" data-from={from}>
          {PAGES.map(([name, title]) => (
            <button
              key={name}
              type="button"
              aria-current={open === name ? "page" : undefined}
              onClick={() => setPage(name)}
            >
              {title}
            </button>
          ))}
        </nav>
        <Frame />
      </header>
      <main
        key={page}
        ref={leaves}
        data-page={page}
        data-from={from}
        data-still={still || undefined}
      >
        {page === "home" && (
          <Home
            view={view}
            league={league}
            crash={crash}
            survey={saved.survey}
            opener={opener}
            onCrash={answerCrash}
            onSurvey={answerSurvey}
            onPhones={() => setPage("phones")}
            onPair={() => setPage("pair")}
          />
        )}
        {page === "phones" && <Phones phones={view.phones} onPair={() => setPage("pair")} />}
        {page === "pair" && (
          <Pair
            stage={view.pairing}
            phones={view.phones}
            onDone={() => setPage("home")}
            onPhones={() => setPage("phones")}
          />
        )}
        {page === "settings" && (
          <Settings
            saved={saved}
            phase={view.status.phase}
            onChange={(change) => setSaved((saved) => saved && { ...saved, ...change })}
            onReport={() => setPage("report")}
            onAbout={(part) => {
              setPart(part);
              setPage("about");
            }}
          />
        )}
        {page === "about" && (
          <About
            part={part}
            version={saved.version}
            onPart={setPart}
            onUp={() => setPage("settings")}
          />
        )}
        {page === "report" && <Report onUp={() => setPage("settings")} />}
      </main>
    </>
  );
}
