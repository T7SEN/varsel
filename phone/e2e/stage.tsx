// The app without a PC. The tests put it in any state with `stage`, or open a part of setup with
// `stageSetup`. It isn't part of the build.

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../src/App";
import { type VarselStore, setVarsel } from "../src/connection/store";
import { OpenSettings } from "../src/parts/StatusBar";
import { watchCamera } from "../src/setup/camera";
import { coverFor, forShader } from "../src/valley/covers";
import type { Where } from "../src/valley/lean";
import { type Art, LOOKS } from "../src/valley/looks";
import { buildValley } from "../src/valley/scene";
import { showValley } from "../src/valley/valley";
import { setups } from "./setups";
import "../src/styles.css";

declare global {
  interface Window {
    stage: (varsel: Partial<VarselStore>) => void;
    stageSetup: (name: string) => void;
    setups: string[];
    looks: Art[];
    showValley: typeof showValley;
    watchCamera: typeof watchCamera;
    /** Draws the live valley once and gives back the picture, without a cover if it has no name. */
    drawValley: (art: Art, cover?: "dense" | "plain", where?: Where) => Promise<string>;
  }
}

window.stage = (varsel) =>
  flushSync(() => setVarsel({ receivedAt: performance.now(), ...varsel }));

window.looks = Object.keys(LOOKS) as Art[];
const SIZES = { phone: [390, 844], pc: [900, 560] } as const;
const drawing = (where: Where) => {
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("webgl2", { alpha: false, preserveDrawingBuffer: true });
  if (!g) throw new Error("no WebGL");
  return { canvas, g, valley: buildValley(g, where) };
};
const drawings: Partial<Record<Where, ReturnType<typeof drawing>>> = {};
window.showValley = showValley;
window.watchCamera = watchCamera;
window.drawValley = async (art, cover, where = "phone") => {
  const { canvas, g, valley } = (drawings[where] ??= drawing(where));
  const [width, height] = SIZES[where];
  canvas.width = width;
  canvas.height = height;
  const live = await valley;
  live.jump(art, forShader(cover ? coverFor(art, cover === "dense", height) : []), 8);
  live.draw(0, width, height);
  if (g.getError()) throw new Error("the graphics reported an error");
  return canvas.toDataURL();
};

const root = createRoot(document.getElementById("root") as HTMLElement);
window.setups = Object.keys(setups);
window.stageSetup = (name) => flushSync(() => root.render(<div key={name}>{setups[name]}</div>));
root.render(
  <OpenSettings value={() => {}}>
    <App pc={{ name: "Desk PC" }} onPair={() => {}} />
  </OpenSettings>,
);
