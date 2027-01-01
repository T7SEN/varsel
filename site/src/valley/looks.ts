// What the valley looks like in each state. The colors are light, so they can go above 1.

export type Art = "night" | "queue" | "match" | "lost" | "closed" | "pairing" | "alert" | "dusk";

const NIGHT = {
  beam: [0.249, 0.831, 0.844],
  power: [0.62],
  wide: [1],
  /** How far the sky has turned. */
  swirl: [0],
  gold: [0],
  broken: [0],
  /** Two beams, one for the phone and one for the PC. */
  twin: [0],
  rings: [0],
  top: [0.003, 0.01, 0.034],
  horizon: [0.018, 0.1, 0.15],
  fog: [0.01, 0.065, 0.095],
  /** The fog in the light of the beam, and how much of it there is. */
  litFog: [0.0132, 0.1628, 0.1672],
  lit: [0.42],
  moon: [1.045, 1.805, 2.375],
  cloud: [0.02, 0.07, 0.12],
  litCloud: [0.07, 0.22, 0.25],
};

export type Look = typeof NIGHT;

export const LOOKS: Record<Art, Look> = {
  night: NIGHT,
  /** Between gold and teal, which would be gray if one went straight into the other. */
  dusk: {
    ...NIGHT,
    beam: [0.5, 0.49, 0.98],
    power: [1.5],
    wide: [1.4],
    swirl: [1.7],
    gold: [0.3],
    top: [0.01, 0.01, 0.05],
    horizon: [0.085, 0.075, 0.2],
    fog: [0.05, 0.04, 0.1],
    litFog: [0.17, 0.14, 0.36],
    lit: [0.9],
    moon: [1, 1.15, 1.95],
    cloud: [0.07, 0.05, 0.15],
    litCloud: [0.32, 0.26, 0.58],
  },
  queue: {
    ...NIGHT,
    power: [1.35],
    wide: [1.15],
    swirl: [1.1],
    horizon: [0.02, 0.15, 0.19],
    lit: [1],
    litCloud: [0.156, 0.52, 0.53],
  },
  match: {
    ...NIGHT,
    beam: [1, 0.74, 0.38],
    power: [3],
    wide: [1.9],
    swirl: [2.4],
    gold: [1],
    top: [0.02, 0.012, 0.05],
    horizon: [0.42, 0.17, 0.09],
    fog: [0.13, 0.05, 0.06],
    litFog: [0.8, 0.34, 0.1],
    lit: [1],
    moon: [0.84, 0.6, 0.9],
    cloud: [0.14, 0.05, 0.13],
    litCloud: [1.4, 0.62, 0.22],
  },
  lost: {
    ...NIGHT,
    beam: [1, 0.2, 0.13],
    power: [0.9],
    broken: [1],
    top: [0.01, 0.008, 0.026],
    horizon: [0.085, 0.03, 0.045],
    fog: [0.045, 0.03, 0.055],
    litFog: [0.165, 0.035, 0.029],
    lit: [0.62],
    cloud: [0.05, 0.035, 0.07],
    litCloud: [0.31, 0.07, 0.06],
  },
  closed: {
    ...NIGHT,
    power: [0],
    wide: [0.3],
    horizon: [0.022, 0.06, 0.105],
    fog: [0.012, 0.042, 0.075],
    lit: [0],
    litCloud: [0.02, 0.07, 0.12],
  },
  pairing: { ...NIGHT, power: [0.75], twin: [1] },
  alert: { ...NIGHT, power: [0.8], rings: [1], lit: [0.7], litCloud: [0.12, 0.4, 0.42] },
};
