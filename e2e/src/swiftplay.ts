// A Swiftplay lobby, the way League tells it. The player picks two champions before the queue.

import { type League } from "./programs";
import { CRIT } from "./runes";

const LOBBY = "/lol-lobby/v2/lobby";
const PICKS = "/lol-lobby/v1/lobby/members/localMember/player-slots";
const MINE = "/lol-champions/v1/inventories/1";
const HAS = { owned: true, rental: { rented: false } };
const HAS_NOT = { owned: false, rental: { rented: false } };

/** What League writes into a pick. The runes are a text. */
const perks = JSON.stringify({ perkIds: CRIT, perkStyle: 8000, perkSubStyle: 8200 });

interface Slot {
  championId: number;
  perks: string;
  positionPreference: string;
  skinId: number;
  spell1: number;
  spell2: number;
}

const NOBODY: Slot = {
  championId: 0,
  perks: "",
  positionPreference: "",
  skinId: 0,
  spell1: 0,
  spell2: 0,
};
const TWITCH: Slot = {
  championId: 29,
  perks,
  positionPreference: "BOTTOM",
  skinId: 29_000,
  spell1: 7,
  spell2: 4,
};

export class Swiftplay {
  slots: Slot[] = [TWITCH, NOBODY];
  private invited: number[] = [];

  constructor(
    private readonly league: League,
    reaction = 120,
  ) {
    league.push("/lol-summoner/v1/current-summoner", { summonerId: 1, summonerLevel: 30 });
    league.push(`${MINE}/480/champions-minimal-per-queue`, [
      { id: 29, freeToPlay: false, ownership: HAS },
      { id: 39, freeToPlay: false, ownership: HAS_NOT },
      { id: 84, freeToPlay: true, ownership: HAS_NOT },
      { id: 222, freeToPlay: false, ownership: HAS },
    ]);
    const skin = (id: number, name: string, ownership: object) => ({
      championId: 84,
      chromas: [],
      disabled: false,
      id,
      name,
      ownership,
    });
    league.push(`${MINE}/champions/84/skins`, [
      skin(84_000, "Akali", HAS),
      skin(84_001, "Stinger Akali", HAS),
      skin(84_002, "Infernal Akali", HAS_NOT),
    ]);
    league.push("/lol-perks/v1/quick-play-selections/champion/84/position/MIDDLE", perks);
    const next = league.onCall;
    league.onCall = (call) => {
      next(call);
      setTimeout(() => this.hear(call.call, call.body), reaction);
    };
    this.tell();
  }

  /** Someone who isn't on the friends list. */
  knows(name: string, tag: string, player: number) {
    const puuid = `00000000-0000-4000-8000-${String(player).padStart(12, "0")}`;
    const lookup = `/lol-summoner/v1/alias/lookup?gameName=${name}&tagLine=${tag}`;
    this.league.push(lookup, { puuid });
    const summoner = { gameName: name, puuid, summonerId: player, tagLine: tag };
    this.league.push(`/lol-summoner/v2/summoners/puuid/${puuid}`, summoner);
  }

  private hear(call: string, body: unknown) {
    if (call === `PUT ${PICKS}`) this.slots = body as Slot[];
    else if (call === `POST ${LOBBY}/invitations`) {
      this.invited.push(...(body as { toSummonerId: number }[]).map((one) => one.toSummonerId));
    } else return;
    this.tell();
  }

  private tell() {
    const nothing = { firstPositionPreference: "", secondPositionPreference: "" };
    const me = { ...nothing, isLeader: true, playerSlots: this.slots, puuid: "me", summonerId: 1 };
    this.league.push(PICKS, this.slots);
    this.league.push(LOBBY, {
      canStartActivity: true,
      gameConfig: {
        gameMode: "SWIFTPLAY",
        isCustom: false,
        queueId: 480,
        showPositionSelector: false,
        showQuickPlaySlotSelection: true,
      },
      invitations: this.invited.map((player) => ({
        state: "Pending",
        toSummonerId: player,
        toSummonerName: "Thistle",
      })),
      localMember: {
        ...me,
        allowedChangeActivity: true,
        allowedInviteOthers: true,
        allowedStartActivity: true,
      },
      members: [{ ...me, allowedInviteOthers: true, summonerName: "" }],
      partyId: "party",
      partyType: "closed",
      restrictions: [],
      scarcePositions: [],
    });
  }
}
