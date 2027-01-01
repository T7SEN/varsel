// The valley behind every screen. There's one for the whole app, so it goes on while the screens
// in front of it change. It starts as a picture. A phone that can draws the live one over it.

import alert from "./pictures/alert.webp";
import closed from "./pictures/closed.webp";
import lost from "./pictures/lost.webp";
import match from "./pictures/match.webp";
import night from "./pictures/night.webp";
import pairing from "./pictures/pairing.webp";
import queue from "./pictures/queue.webp";
import { asGradient, coverFor, coverName, forShader } from "./covers";
import { type LiveValley, addLiveValley } from "./live";
import type { Art } from "./looks";
import { allowTiltAgain, watchTilt } from "./tilt";

const PICTURES: Record<Art, string> = {
  night,
  queue,
  match,
  lost,
  closed,
  pairing,
  alert,
  welcome: night,
};

/** Kept for as long as the page is open, so the browser doesn't let go of them. */
const loaded: HTMLImageElement[] = [];

/**
 * A new scene has to be there at once. The one for a lost connection couldn't be loaded when it's
 * needed.
 */
export function loadPictures() {
  for (const url of Object.values(PICTURES)) {
    const picture = new Image();
    picture.src = url;
    loaded.push(picture);
  }
}

let host: HTMLElement | undefined;
let art: Art = "night";
let dense = false;
const layers = new Map<string, HTMLElement>();
let live: LiveValley | undefined;

/** Changes the background. `full` is darker, for a screen full of text. */
export function showValley(next: Art, full = false) {
  if (!host) {
    host = document.createElement("div");
    host.className = "valley";
    host.dataset.valley = "";
    host.setAttribute("aria-hidden", "true");
    addEventListener("resize", update);
  }
  if (!host.isConnected) document.body.prepend(host);
  art = next;
  dense = full;
  live ??= addLiveValley(host, {
    where: "phone",
    shown: () => ({ art, cover: forShader(coverFor(art, dense, innerHeight)) }),
    follow: followTilt,
    canWait: () => !isUrgent(),
  });
  update();
}

/** Puts everything on what's shown now. The cover depends on how the phone is held, too. */
function update() {
  turnOn("art", art, `url("${PICTURES[art]}")`);
  const cover = coverFor(art, dense, innerHeight);
  turnOn("cover", `${coverName(art, dense, innerHeight)} cover`, asGradient(cover));
  live?.update();
}

/** After the player turned the animations on or off. */
export const refreshValley = () => host && update();

/** Shows one layer of its kind, and hides the others. */
function turnOn(kind: "art" | "cover", name: string, image: string) {
  let layer = layers.get(name);
  if (!layer) {
    layer = document.createElement("div");
    layer.className = kind;
    layer.dataset.layer = name;
    layer.style.backgroundImage = image;
    layers.set(name, layer);
    host?.append(layer);
    // Without a first look at it hidden, the browser wouldn't fade it in.
    if (host?.querySelector(`.${kind}.on`)) void layer.offsetWidth;
  }
  for (const other of layers.values()) {
    if (other.classList.contains(kind)) other.classList.toggle("on", other === layer);
  }
}

/** There are only seconds to accept a match. A lost connection can come in the middle of one. */
const isUrgent = () => art === "match" || art === "lost";

/** Leans it the way the phone is held. */
function followTilt(lean: (x: number, y: number) => void) {
  const unfollow = watchTilt(lean);
  const forget = allowTiltAgain(() => !isUrgent());
  return () => {
    unfollow();
    forget();
  };
}
