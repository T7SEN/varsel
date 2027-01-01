// The runes for the browser tests, with the names and the pictures League had on patch 16.24.

import type { RemoteState } from "../src/protocol/generated/RemoteState";
import type { RuneBook } from "../src/protocol/generated/RuneBook";
import type { RunePageView } from "../src/protocol/generated/RunePageView";
import type { Runes } from "../src/protocol/generated/Runes";

const NAMES: [id: number, name: string, icon: string][] = [
  [8437, "Grasp of the Undying", "Styles/Resolve/GraspOfTheUndying/GraspOfTheUndying.png"],
  [8439, "Aftershock", "Styles/Resolve/VeteranAftershock/VeteranAftershock.png"],
  [8465, "Guardian", "Styles/Resolve/Guardian/Guardian.png"],
  [8446, "Demolish", "Styles/Resolve/Demolish/Demolish.png"],
  [8463, "Font of Life", "Styles/Resolve/FontOfLife/FontOfLife.png"],
  [8401, "Shield Bash", "Styles/Resolve/MirrorShell/MirrorShell.png"],
  [8429, "Conditioning", "Styles/Resolve/Conditioning/Conditioning.png"],
  [8444, "Second Wind", "Styles/Resolve/SecondWind/SecondWind.png"],
  [8473, "Bone Plating", "Styles/Resolve/BonePlating/BonePlating.png"],
  [8451, "Overgrowth", "Styles/Resolve/Overgrowth/Overgrowth.png"],
  [8453, "Revitalize", "Styles/Resolve/Revitalize/Revitalize.png"],
  [8242, "Unflinching", "Styles/Sorcery/Unflinching/Unflinching.png"],
  [5008, "Adaptive Force", "StatMods/StatModsAdaptiveForceIcon.png"],
  [5005, "Attack Speed", "StatMods/StatModsAttackSpeedIcon.png"],
  [5007, "Ability Haste", "StatMods/StatModsCDRScalingIcon.png"],
  [5010, "Move Speed", "StatMods/StatModsMovementSpeedIcon.png"],
  [5001, "Health Scaling", "StatMods/StatModsHealthPlusIcon.png"],
  [5011, "Health", "StatMods/StatModsHealthScalingIcon.png"],
  [5013, "Tenacity and Slow Resist", "StatMods/StatModsTenacityIcon.png"],
  [8112, "Electrocute", "Styles/Domination/Electrocute/Electrocute.png"],
  [8128, "Dark Harvest", "Styles/Domination/DarkHarvest/DarkHarvest.png"],
  [9923, "Hail of Blades", "Styles/Domination/HailOfBlades/HailOfBlades.png"],
  [8126, "Cheap Shot", "Styles/Domination/CheapShot/CheapShot.png"],
  [8139, "Taste of Blood", "Styles/Domination/TasteOfBlood/GreenTerror_TasteOfBlood.png"],
  [8143, "Sudden Impact", "Styles/Domination/SuddenImpact/SuddenImpact.png"],
  [8137, "Sixth Sense", "Styles/Domination/SixthSense/SixthSense.png"],
  [8140, "Grisly Mementos", "Styles/Domination/GrislyMementos/GrislyMementos.png"],
  [8141, "Deep Ward", "Styles/Domination/DeepWard/DeepWard.png"],
  [8135, "Treasure Hunter", "Styles/Domination/TreasureHunter/TreasureHunter.png"],
  [8105, "Relentless Hunter", "Styles/Domination/RelentlessHunter/RelentlessHunter.png"],
  [8106, "Ultimate Hunter", "Styles/Domination/UltimateHunter/UltimateHunter.png"],
  [8005, "Press the Attack", "Styles/Precision/PressTheAttack/PressTheAttack.png"],
  [8008, "Lethal Tempo", "Styles/Precision/LethalTempo/LethalTempoTemp.png"],
  [8021, "Fleet Footwork", "Styles/Precision/FleetFootwork/FleetFootwork.png"],
  [8010, "Conqueror", "Styles/Precision/Conqueror/Conqueror.png"],
  [9101, "Absorb Life", "Styles/Precision/AbsorbLife/AbsorbLife.png"],
  [9111, "Triumph", "Styles/Precision/Triumph.png"],
  [8009, "Presence of Mind", "Styles/Precision/PresenceOfMind/PresenceOfMind.png"],
  [9104, "Legend: Alacrity", "Styles/Precision/LegendAlacrity/LegendAlacrity.png"],
  [9105, "Legend: Haste", "Styles/Precision/LegendHaste/LegendHaste.png"],
  [9103, "Legend: Bloodline", "Styles/Precision/LegendBloodline/LegendBloodline.png"],
  [8014, "Coup de Grace", "Styles/Precision/CoupDeGrace/CoupDeGrace.png"],
  [8017, "Cut Down", "Styles/Precision/CutDown/CutDown.png"],
  [8299, "Last Stand", "Styles/Sorcery/LastStand/LastStand.png"],
  [8214, "Summon Aery", "Styles/Sorcery/SummonAery/SummonAery.png"],
  [8229, "Arcane Comet", "Styles/Sorcery/ArcaneComet/ArcaneComet.png"],
  [8230, "Stormraider's Surge", "Styles/Sorcery/PhaseRush/StormraidersSurgeRuneIcon2.png"],
  [8992, "Deathfire Touch", "Styles/Sorcery/DeathfireTouch/DEATHFIRE_TOUCH_KEYSTONE.png"],
  [8224, "Axiom Arcanist", "Styles/Sorcery/NullifyingOrb/Axiom_Arcanist.png"],
  [8226, "Manaflow Band", "Styles/Sorcery/ManaflowBand/ManaflowBand.png"],
  [8275, "Nimbus Cloak", "Styles/Sorcery/NimbusCloak/6361.png"],
  [8210, "Transcendence", "Styles/Sorcery/Transcendence/Transcendence.png"],
  [8234, "Celerity", "Styles/Sorcery/Celerity/CelerityTemp.png"],
  [8233, "Absolute Focus", "Styles/Sorcery/AbsoluteFocus/AbsoluteFocus.png"],
  [8237, "Scorch", "Styles/Sorcery/Scorch/Scorch.png"],
  [8232, "Waterwalking", "Styles/Sorcery/Waterwalking/Waterwalking.png"],
  [8236, "Gathering Storm", "Styles/Sorcery/GatheringStorm/GatheringStorm.png"],
  [8351, "Glacial Augment", "Styles/Inspiration/GlacialAugment/GlacialAugment.png"],
  [8360, "Unsealed Spellbook", "Styles/Inspiration/UnsealedSpellbook/UnsealedSpellbook.png"],
  [8369, "First Strike", "Styles/Inspiration/FirstStrike/FirstStrike.png"],
  [
    8306,
    "Hextech Flashtraption",
    "Styles/Inspiration/HextechFlashtraption/HextechFlashtraption.png",
  ],
  [8304, "Magical Footwear", "Styles/Inspiration/MagicalFootwear/MagicalFootwear.png"],
  [8321, "Cash Back", "Styles/Inspiration/CashBack/CashBack2.png"],
  [8313, "Triple Tonic", "Styles/Inspiration/PerfectTiming/AlchemistCabinet.png"],
  [8352, "Time Warp Tonic", "Styles/Inspiration/TimeWarpTonic/TimeWarpTonic.png"],
  [8345, "Biscuit Delivery", "Styles/Inspiration/BiscuitDelivery/BiscuitDelivery.png"],
  [8347, "Cosmic Insight", "Styles/Inspiration/CosmicInsight/CosmicInsight.png"],
  [8410, "Approach Velocity", "Styles/Resolve/ApproachVelocity/ApproachVelocity.png"],
  [8316, "Jack Of All Trades", "Styles/Inspiration/JackOfAllTrades/JackofAllTrades2.png"],
];

type Tree = [id: number, name: string, text: string, icon: string, rows: number[][]];
const TREES: Tree[] = [
  [
    8400,
    "Resolve",
    "Durability and crowd control",
    "Styles/7204_Resolve.png",
    [
      [8437, 8439, 8465],
      [8446, 8463, 8401],
      [8429, 8444, 8473],
      [8451, 8453, 8242],
    ],
  ],
  [
    8100,
    "Domination",
    "Burst damage and target access ",
    "Styles/7200_Domination.png",
    [
      [8112, 8128, 9923],
      [8126, 8139, 8143],
      [8137, 8140, 8141],
      [8135, 8105, 8106],
    ],
  ],
  [
    8000,
    "Precision",
    "Improved attacks and sustained damage",
    "Styles/7201_Precision.png",
    [
      [8005, 8008, 8021, 8010],
      [9101, 9111, 8009],
      [9104, 9105, 9103],
      [8014, 8017, 8299],
    ],
  ],
  [
    8200,
    "Sorcery",
    "Empowered abilities and resource manipulation",
    "Styles/7202_Sorcery.png",
    [
      [8214, 8229, 8230, 8992],
      [8224, 8226, 8275],
      [8210, 8234, 8233],
      [8237, 8232, 8236],
    ],
  ],
  [
    8300,
    "Inspiration",
    "Creative tools and rule bending ",
    "Styles/7203_Whimsy.png",
    [
      [8351, 8360, 8369],
      [8306, 8304, 8321],
      [8313, 8352, 8345],
      [8347, 8410, 8316],
    ],
  ],
];
const STATS = [
  [5008, 5005, 5007],
  [5008, 5010, 5001],
  [5011, 5013, 5001],
];

/** As long as League's longest one. */
const TEXT =
  "Gain bonuses when you reach these levels. Each bonus stays for the rest of the match, and the " +
  "last one gives back part of the time your basic abilities need, whenever you hit a champion.";
export const runeBook: RuneBook = {
  runes: NAMES.map(([id, name, icon]) => ({ id, name, text: TEXT, icon })),
  trees: TREES.map(([id, name, text, icon, rows]) => ({
    id,
    name,
    text: text.trim(),
    icon,
    seconds: TREES.flatMap(([other]) => (other === id ? [] : [other])),
    rows: [...rows, ...STATS],
  })),
};

const FLEET: Runes = {
  tree: 8000,
  second: 8100,
  picks: [8021, 8009, 9104, 8017, 8139, 8135, 5005, 5008, 5011],
};
const PRESS: Runes = {
  tree: 8000,
  second: 8200,
  picks: [8005, 9111, 9104, 8014, 8233, 8236, 5005, 5008, 5001],
};
const HAIL: Runes = {
  tree: 8100,
  second: 8300,
  picks: [9923, 8139, 8140, 8135, 8304, 8345, 5005, 5008, 5011],
};
const page = (id: number, name: string, runes: Runes): RunePageView => ({
  id,
  name,
  runes,
  valid: true,
  canEdit: true,
  canDelete: true,
  recommended: false,
});

/** The longest name League takes, and one page for each thing that can be wrong with one. */
export const withRunes = (state: RemoteState): RemoteState => ({
  ...state,
  runeBook,
  runes: {
    current: 1,
    pages: [
      page(1, "Fleet crit", FLEET),
      page(2, "WWWWWWWWWWWWWWWWWWWWWWWWW", PRESS),
      { ...page(3, "From an old patch", HAIL), valid: false },
      { ...page(4, "Precision: Attack Damage", PRESS), canEdit: false, canDelete: false },
    ],
    hasRoom: false,
    recommended: [PRESS, FLEET, HAIL],
    recommendedLane: "BOTTOM",
    usual: null,
  },
});
