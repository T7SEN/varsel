import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ChampSelectView } from "../../../phone/src/protocol/generated/ChampSelectView";
import type { GameView } from "../../../phone/src/protocol/generated/GameView";
import type { LobbyView } from "../../../phone/src/protocol/generated/LobbyView";
import type { PlayedView } from "../../../phone/src/protocol/generated/PlayedView";
import type { QueueView } from "../../../phone/src/protocol/generated/QueueView";
import type { ReadyCheckView } from "../../../phone/src/protocol/generated/ReadyCheckView";
import type { Entry } from "./generated/Entry";
import type { Offer } from "./generated/Offer";
import type { Switch } from "./generated/Switch";
import type { Switches } from "./generated/Switches";
import type { UpdateView } from "./generated/UpdateView";
import type { View } from "./generated/View";

export type { Entry, Offer, Switch, Switches, UpdateView, View };
export type Phone = View["phones"][number];

export interface Settings {
  autostart: boolean;
  switches: Switches;
  version: string;
  update: UpdateView;
  /** Whether it's time to ask the player how it's going. */
  survey: boolean;
}

/** What Home shows of League. `Home` in background.rs is the same. */
export interface League {
  version: string;
  lobby: LobbyView | null;
  queue: QueueView | null;
  readyCheck: ReadyCheckView | null;
  champSelect: ChampSelectView | null;
  champions: PlayedView[];
  game: GameView | null;
  /** The newest first. */
  activity: Entry[];
}

export const getView = () => invoke<View>("get_view");
export const getHome = () => invoke<League | null>("get_home");
export const openLeague = () => invoke<void>("open_league");
export const startPairing = () => invoke<Offer>("start_pairing");
export const approvePairing = (id: number, same: boolean) =>
  invoke<void>("approve_pairing", { id, same });
export const removePhone = (id: string) => invoke<void>("remove_phone", { id });
export const renamePhone = (id: string, name: string) =>
  invoke<void>("rename_phone", { id, name });
/** Done as soon as one alert is on its way. */
export const tryAlerts = () => invoke<void>("try_alerts");

export const getSettings = () => invoke<Settings>("get_settings");
export const setAutostart = (on: boolean) => invoke<boolean>("set_autostart", { on });
export const setSwitch = (name: Switch, on: boolean) =>
  invoke<Switches>("set_switch", { switch: name, on });
export const checkUpdate = () => invoke<void>("check_update");
/** Restarts into the new version. */
export const installUpdate = () => invoke<void>("install_update");
export const endSurvey = (answer: boolean) => invoke<void>("end_survey", { answer });

/** The PC's log from this long ago until now, as a gzip file. */
export const getLog = async (backMs: number) =>
  new Uint8Array(await invoke<ArrayBuffer>("get_log", { backMs }));
/** Saves it in the Downloads folder, and returns its name. */
export const saveReport = (zip: Uint8Array) => invoke<string>("save_report", zip);
/** Opens the form on GitHub in the player's browser. The zip shows in its folder. */
export const openForm = (fields: string) => invoke<void>("open_form", { fields });
/** Opens Varsel's page on GitHub in the player's browser. */
export const openSource = () => invoke<void>("open_source");
/** When Varsel crashed, until that's answered. */
export const getCrash = () => invoke<number | null>("get_crash");
export const forgetCrash = () => invoke<void>("forget_crash");

interface Events {
  view: View;
  /** Whether other windows are in front of all of this one. */
  covered: boolean;
  home: League;
  update: UpdateView;
  pair: null;
}

/** Calls back until the returned function is called. Nothing is heard before the promise is done. */
export const on = <Name extends keyof Events>(
  event: Name,
  listener: (payload: Events[Name]) => void,
) => listen<Events[Name]>(event, ({ payload }) => listener(payload));

/** The window around the page. */
export const frame = {
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  /** Varsel goes on in the tray, unless the player doesn't want that. */
  close: () => getCurrentWindow().close(),
  isMaximized: () => getCurrentWindow().isMaximized(),
  onResized: (listener: () => void) => getCurrentWindow().onResized(listener),
};
