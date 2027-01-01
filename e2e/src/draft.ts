// Champion select, the way League tells it. The player is the second one on their team.

import type { League } from "./programs";

const SESSION = "/lol-champ-select/v1/session";
const spell = (id: number, name: string, cooldown: number) => ({
  id,
  name,
  cooldown,
  description: `About ${name}.`,
  gameModes: ["CLASSIC", "SWIFTPLAY"],
  summonerLevel: 1,
});
const LISTS = {
  "/system/v1/builds": { version: "16.24.848.5056" },
  "/lol-game-data/assets/v1/champion-summary.json": [
    { id: -1, name: "None", alias: "None" },
    { id: 29, name: "Twitch", alias: "Twitch" },
    { id: 39, name: "Irelia", alias: "Irelia" },
    { id: 84, name: "Akali", alias: "Akali" },
    { id: 222, name: "Jinx", alias: "Jinx" },
    { id: 60_029, name: "Twitch", alias: "Jade_Twitch" },
  ],
  "/lol-champ-select/v1/all-grid-champions": [
    { id: 29, disabled: false, masteryPoints: 1200 },
    { id: 39, disabled: false, masteryPoints: 0 },
    { id: 84, disabled: false, masteryPoints: 0 },
    { id: 222, disabled: false, masteryPoints: 0 },
    // League has copies for another mode in here. They must not show up in a draft.
    { id: 60_029, disabled: false, masteryPoints: 0 },
  ],
  "/lol-perks/v1/recommended-champion-positions": {
    29: { recommendedPositions: ["BOTTOM"] },
    39: { recommendedPositions: ["TOP", "MIDDLE"] },
    84: { recommendedPositions: ["MIDDLE"] },
    222: { recommendedPositions: ["BOTTOM"] },
  },
  "/lol-champ-select/v1/pickable-champion-ids": [29, 39, 84, 222],
  "/lol-game-data/assets/v1/summoner-spells.json": [
    spell(4, "Flash", 300),
    spell(7, "Heal", 240),
    spell(14, "Ignite", 180),
  ],
  "/lol-summoner/v1/current-summoner": { summonerLevel: 30 },
};
const SKINS = "/lol-champ-select/v1/skin-carousel-skins";

const ME = 1;
const MY_BAN = 1;
const MY_PICK = 11;

const skin = (championId: number, number: number, name: string, colors: string[]) => ({
  championId,
  childSkins: colors.map((color, place) => ({
    colors: [color, color],
    disabled: false,
    id: championId * 1000 + number + 1 + place,
    name: `${name} (Ruby)`,
    unlocked: true,
  })),
  disabled: false,
  id: championId * 1000 + number,
  name,
  unlocked: true,
});

type Step = ReturnType<typeof step>;
const step = (id: number, cell: number, type: "ban" | "pick") => ({
  actorCellId: cell,
  championId: 0,
  completed: false,
  id,
  isAllyAction: cell < 5,
  isInProgress: type === "ban",
  type,
});

const player = (cell: number, lane: string, gameName: string) => ({
  assignedPosition: lane,
  cellId: cell,
  championId: 0,
  championPickIntent: 0,
  gameName,
  nameVisibilityType: gameName ? "VISIBLE" : "HIDDEN",
  selectedSkinId: 0,
  spell1Id: 4,
  spell2Id: 7,
});

/** What League needs before champion select can open on the phone. */
export function knowChampions(league: League) {
  for (const [path, body] of Object.entries(LISTS)) league.push(path, body);
}

export class Draft {
  private readonly steps: Step[] = [
    ...[step(0, 0, "ban"), step(MY_BAN, ME, "ban"), step(2, 5, "ban")],
    ...[step(10, 0, "pick"), step(MY_PICK, ME, "pick"), step(12, 5, "pick")],
  ];
  private readonly mine = [player(0, "jungle", "Sable"), player(ME, "bottom", "Kestrel")];
  private readonly theirs = [player(5, "", "")];
  /** What the other player on the team can swap. A new swap gets a new number. */
  private swaps = {
    pickOrderSwaps: [{ cellId: 0, id: 4, state: "AVAILABLE" }],
    positionSwaps: [{ cellId: 0, id: 5, state: "AVAILABLE" }],
  };
  private phase = "PLANNING";
  private readings = 0;
  /** League answers 204 to a choice, and then doesn't make it. */
  ignores = false;

  constructor(
    private readonly league: League,
    reaction = 120,
  ) {
    league.onCall = ({ call, body }) => {
      if (this.ignores) return;
      const id = /^PATCH .*\/session\/actions\/(\d+)$/.exec(call)?.[1];
      const swap = /^POST .*\/session\/position-swaps\/5\/(\w+)$/.exec(call)?.[1];
      setTimeout(() => {
        if (id !== undefined) this.choose(Number(id), body as Partial<Step>);
        else if (call.endsWith("/session/my-selection")) this.wear(body as object);
        else if (swap) this.swapLanes(swap);
      }, reaction);
    };
    this.tell(12_000);
  }

  private choose(id: number, { championId = 0, completed = false }: Partial<Step>) {
    const chosen = this.steps.find((one) => one.id === id);
    if (!chosen || chosen.completed) return;
    chosen.championId = championId;
    const me = this.mine[ME];
    if (chosen.type === "pick" && me) me.championPickIntent = championId;
    if (completed && chosen.isInProgress && this.phase === "BAN_PICK") {
      chosen.completed = true;
      chosen.isInProgress = false;
      if (chosen.type === "pick" && me) {
        Object.assign(me, { championId, selectedSkinId: championId * 1000 });
        this.league.push(SKINS, [
          skin(championId, 0, "Jinx", []),
          skin(championId, 1, "Crime City Jinx", ["#D33528"]),
        ]);
      }
    }
    this.tell();
  }

  private wear(body: object) {
    Object.assign(this.mine[ME] ?? {}, body);
    this.tell();
  }

  private swapLanes(step: string) {
    const [other, me] = this.mine;
    const [swap] = this.swaps.positionSwaps;
    if (!other || !me || !swap) return;
    if (step === "request") swap.state = "SENT";
    if (step === "cancel" || step === "decline") swap.state = "AVAILABLE";
    if (step === "accept") {
      [other.assignedPosition, me.assignedPosition] = [me.assignedPosition, other.assignedPosition];
      Object.assign(swap, { id: 6, state: "AVAILABLE" });
    }
    this.tell();
  }

  /** What the player wears now. */
  get skin() {
    return this.mine[ME]?.selectedSkinId;
  }

  /** The other player on the team asks for the player's lane. */
  offerLane() {
    for (const swap of this.swaps.positionSwaps) swap.state = "RECEIVED";
    this.tell();
  }

  /** Everyone bans at once. */
  bans(left = 25_000) {
    this.phase = "BAN_PICK";
    this.tell(left);
  }

  /** The bans are over, and the first player picks. */
  othersPick() {
    for (const one of this.steps) {
      if (one.type === "ban") Object.assign(one, { completed: true, isInProgress: false });
    }
    this.go(10);
  }

  myPick(left = 25_000) {
    this.finish(10, 39);
    this.go(MY_PICK, left);
  }

  private finish(id: number, championId: number) {
    const one = this.steps.find((step) => step.id === id);
    if (one) Object.assign(one, { championId, completed: true, isInProgress: false });
    const who = this.mine.find(({ cellId }) => cellId === one?.actorCellId);
    if (who) who.championId = championId;
  }

  private go(id: number, left = 25_000) {
    const one = this.steps.find((step) => step.id === id);
    if (one) one.isInProgress = true;
    this.tell(left);
  }

  private left = 0;
  private since = 0;

  /** Without a new time, the clock just goes on. */
  private tell(left = this.left - (Date.now() - this.since)) {
    this.left = left;
    this.since = Date.now();
    this.readings += 1;
    const kinds = ["ban", "pick"] as const;
    this.league.push(SESSION, {
      ...this.swaps,
      trades: [],
      allowSkinSelection: true,
      actions: kinds.map((kind) => this.steps.filter(({ type }) => type === kind)),
      disallowBanningTeammateHoveredChampions: true,
      localPlayerCellId: ME,
      myTeam: this.mine,
      queueId: 420,
      theirTeam: this.theirs,
      timer: {
        adjustedTimeLeftInPhase: Math.max(0, left),
        internalNowInEpochMs: this.readings,
        isInfinite: false,
        phase: this.phase,
        totalTimeInPhase: 30_000,
      },
    });
  }
}

const PATCH = "PATCH /lol-champ-select/v1/session/actions";
export const BAN = `${PATCH}/${MY_BAN}`;
export const PICK = `${PATCH}/${MY_PICK}`;
export const WEAR = "PATCH /lol-champ-select/v1/session/my-selection";
export const LANE_SWAP = "POST /lol-champ-select/v1/session/position-swaps/5";
