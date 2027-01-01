// Whether anything in Varsel moves on this phone.

import { setCalm } from "./motion";
import { readSaved, save } from "./saved";
import { refreshValley } from "./valley/valley";

const KEY = "animations";

/** What the player chose. */
export const animationsAreOn = () => readSaved(KEY) !== "off";

export function turnAnimations(on: boolean) {
  save(KEY, on ? "on" : "off");
  setCalm(!on);
  refreshValley();
}
