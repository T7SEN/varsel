// Champion select in ARAM, the way League tells it. The player is the first one on their team.

import { knowChampions } from "./draft";
import type { League } from "./programs";

const SELECT = "/lol-champ-select/v1/session";
const CARDS = "/lol-lobby-team-builder/champ-select/v1/subset-champion-list";
const MY_CARD = 5;
/** What the first card of each player turns into, in the order of the team. */
const TEAM = [
  { gameName: "Kestrel", championId: 0 },
  { gameName: "Sable", championId: 222 },
  { gameName: "Juniper", championId: 84 },
];

const spell = (id: number, name: string, gameModes: string[]) => ({
  id,
  name,
  gameModes,
  cooldown: 240,
  description: `About ${name}.`,
  summonerLevel: 1,
});

/** The lobby and everything that League knows before champion select. */
export function openAram(league: League) {
  knowChampions(league);
  league.push("/lol-game-data/assets/v1/summoner-spells.json", [
    spell(4, "Flash", ["CLASSIC", "ARAM"]),
    spell(12, "Teleport", ["CLASSIC"]),
    spell(14, "Ignite", ["CLASSIC", "ARAM"]),
    spell(32, "Mark", ["ARAM"]),
  ]);
  league.push("/lol-gameflow/v1/session", {
    map: { properties: { suppressRunesMasteriesPerks: false } },
  });
  const me = { allowedStartActivity: true, isLeader: true, puuid: "me" };
  league.push("/lol-lobby/v2/lobby", {
    canStartActivity: true,
    gameConfig: { gameMode: "ARAM", isCustom: false, queueId: 450, showPositionSelector: false },
    localMember: me,
    members: [{ ...me, summonerId: 1, summonerName: "" }],
    partyType: "closed",
    restrictions: [],
  });
}

type State = "AVAILABLE" | "SENT" | "RECEIVED" | "INVALID";

export class Aram {
  private phase = "BAN_PICK";
  private bench: number[] = [];
  private readonly team = TEAM.map(({ gameName, championId }, place) => ({
    assignedPosition: "",
    cellId: MY_CARD + place,
    championId,
    championPickIntent: 0,
    gameName,
    nameVisibilityType: "VISIBLE",
    selectedSkinId: championId * 1000,
    spell1Id: 4,
    spell2Id: 32,
  }));
  private trades = [6, 7].map((cellId) => ({ cellId, id: cellId + 14, state: "INVALID" as State }));
  private readings = 0;
  private left = 0;
  private since = 0;

  constructor(
    private readonly league: League,
    reaction = 120,
  ) {
    league.onCall = ({ call, body }) => {
      setTimeout(() => this.hear(call, body), reaction);
    };
    league.push(CARDS, [29, 39]);
    this.tell(15_000);
  }

  private hear(call: string, body: unknown) {
    const taken = Number(/^POST .*\/session\/bench\/swap\/(\d+)$/.exec(call)?.[1]);
    const [, trade, step] = /^POST .*\/champion-swaps\/(\d+)\/(\w+)$/.exec(call) ?? [];
    if (call === CARD) this.choose((body as { championId: number }).championId);
    else if (call.endsWith("/session/my-selection")) Object.assign(this.me, body);
    else if (taken) this.take(taken);
    else if (trade) this.trade(Number(trade), step);
    else return;
    this.tell();
  }

  private get me() {
    const [me] = this.team;
    if (!me) throw new Error("nobody is on the team");
    return me;
  }

  /** The champion that the player has now. */
  get champion() {
    return this.me.championId;
  }

  private have(championId: number) {
    Object.assign(this.me, { championId, selectedSkinId: championId * 1000 });
  }

  private choose(championId: number) {
    if (this.me.championId !== 0) return;
    this.have(championId);
    this.bench = [29, 39].filter((card) => card !== championId);
    this.league.push(CARDS, []);
  }

  /** The player's old champion comes to the same place. */
  private take(championId: number) {
    const place = this.bench.indexOf(championId);
    if (place < 0 || this.phase !== "FINALIZATION") return;
    this.bench[place] = this.me.championId;
    this.have(championId);
  }

  private trade(id: number, step: string | undefined) {
    const trade = this.trades.find((one) => one.id === id);
    if (!trade) return;
    if (step === "request") this.others(trade.cellId, "SENT", "INVALID");
    if (step === "cancel" || step === "decline") this.others(0, "AVAILABLE", "AVAILABLE");
    if (step === "accept") this.swapWith(trade.cellId);
  }

  private others(cellId: number, state: State, rest: State) {
    this.trades = this.trades.map((one) => ({
      ...one,
      state: one.cellId === cellId ? state : rest,
    }));
  }

  /** Every trade gets a new number after one goes through. */
  private swapWith(cellId: number) {
    const other = this.team.find((one) => one.cellId === cellId);
    if (!other) return;
    const theirs = other.championId;
    other.championId = this.me.championId;
    this.have(theirs);
    this.trades = this.trades.map((one) => ({ ...one, id: one.id + 10, state: "AVAILABLE" }));
  }

  /** Everyone has a champion, and there's time to swap. */
  finish() {
    this.phase = "FINALIZATION";
    this.others(0, "AVAILABLE", "AVAILABLE");
    this.tell(45_000);
  }

  /** Someone else on the team was faster. League doesn't answer that with an error. */
  loseBench(championId: number, instead: number) {
    this.bench = this.bench.map((one) => (one === championId ? instead : one));
    this.tell();
  }

  /** A teammate says yes or no to the player, or asks for a trade. */
  answer(cellId: number, yes: boolean) {
    if (yes) this.swapWith(cellId);
    else this.others(cellId, "INVALID", "AVAILABLE");
    this.tell();
  }

  ask(cellId: number) {
    this.others(cellId, "RECEIVED", "INVALID");
    this.tell();
  }

  /** Without a new time, the clock just goes on. */
  private tell(left = this.left - (Date.now() - this.since)) {
    this.left = left;
    this.since = Date.now();
    this.readings += 1;
    const cells = [0, 1, 2, ...this.team.map(({ cellId }) => cellId)];
    this.league.push(SELECT, {
      actions: [
        cells.map((cell) => {
          const championId = this.team.find(({ cellId }) => cellId === cell)?.championId ?? 0;
          const completed = championId !== 0;
          return {
            actorCellId: cell,
            championId,
            completed,
            id: cell,
            isAllyAction: cell >= MY_CARD,
            isInProgress: !completed && this.phase === "BAN_PICK",
            type: "pick",
          };
        }),
      ],
      allowSkinSelection: true,
      allowSubsetChampionPicks: true,
      benchChampions: this.bench.map((championId) => ({ championId, isPriority: false })),
      benchEnabled: true,
      localPlayerCellId: MY_CARD,
      myTeam: this.team,
      pickOrderSwaps: [],
      positionSwaps: [],
      queueId: 450,
      theirTeam: [],
      timer: {
        adjustedTimeLeftInPhase: Math.max(0, left),
        internalNowInEpochMs: this.readings,
        isInfinite: false,
        phase: this.phase,
        totalTimeInPhase: this.phase === "BAN_PICK" ? 15_000 : 45_000,
      },
      trades: this.trades,
    });
  }
}

export const CARD = `PATCH ${SELECT}/actions/${MY_CARD}`;
export const TAKE = `POST ${SELECT}/bench/swap`;
export const TRADE = `POST ${SELECT}/champion-swaps`;
