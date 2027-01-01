// League's own lane icons. public/licenses/league.txt says where they come from.

import bottom from "../lanes/bottom.png";
import fill from "../lanes/fill.png";
import jungle from "../lanes/jungle.png";
import middle from "../lanes/middle.png";
import none from "../lanes/none.png";
import top from "../lanes/top.png";
import utility from "../lanes/utility.png";
import type { Lane } from "../protocol/generated/Lane";

/** Every lane in League's order, with the word players use. */
export const LANES: Record<Lane, { name: string; icon: string }> = {
  TOP: { name: "Top", icon: top },
  JUNGLE: { name: "Jungle", icon: jungle },
  MIDDLE: { name: "Mid", icon: middle },
  BOTTOM: { name: "Bot", icon: bottom },
  UTILITY: { name: "Support", icon: utility },
  FILL: { name: "Fill", icon: fill },
};

/** For a lane that isn't picked yet. */
export const NO_LANE = none;
