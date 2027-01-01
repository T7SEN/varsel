// Rune pages, the way League keeps them. There are two trees with two runes in each row.

import type { League } from "./programs";

const PAGES = "/lol-perks/v1/pages";
const CURRENT = "/lol-perks/v1/currentpage";
const PICTURES = "/lol-game-data/assets/v1/perk-images";
const STATS = [
  [5008, 5005, 5007],
  [5008, 5010, 5001],
  [5011, 5013, 5001],
];
const TREES = [
  { id: 8000, name: "Precision", rows: [[8005, 8008], [8009, 9101], [9104, 9105], [8014, 8017]] },
  { id: 8200, name: "Sorcery", rows: [[8214, 8229], [8224, 8226], [8210, 8233], [8232, 8236]] },
];
const NAMES: Record<number, string> = {
  8005: "Press the Attack",
  8008: "Lethal Tempo",
  8214: "Summon Aery",
};

/** Precision with two runes from Sorcery. */
export const CRIT = [8005, 8009, 9104, 8017, 8233, 8236, 5005, 5008, 5011];
/** Sorcery with two runes from Precision. */
export const POKE = [8214, 8226, 8210, 8236, 8009, 9105, 5008, 5008, 5001];

interface Page {
  id: number;
  name: string;
  current: boolean;
  isDeletable: boolean;
  isEditable: boolean;
  isTemporary: boolean;
  isValid: boolean;
  primaryStyleId: number;
  subStyleId: number;
  selectedPerkIds: number[];
}

const page = (id: number, name: string, runes: number[]): Page => {
  const trees = runes === POKE ? [8200, 8000] : [8000, 8200];
  return {
    id,
    name,
    current: false,
    isDeletable: true,
    isEditable: true,
    isTemporary: false,
    isValid: true,
    primaryStyleId: trees[0]!,
    subStyleId: trees[1]!,
    selectedPerkIds: runes,
  };
};

export class RunePages {
  private pages = [page(101, "Fleet crit", CRIT), page(102, "Old page", CRIT)];
  private current = 101;
  private last = 102;

  /** `slots` is how many pages of their own the player can have. */
  constructor(
    private readonly league: League,
    private readonly slots = 3,
    reaction = 60,
  ) {
    const ids = [...new Set([...TREES.flatMap(({ rows }) => rows), ...STATS].flat())];
    const runes = ids.map((id) => ({
      id,
      name: NAMES[id] ?? `Rune ${id}`,
      shortDesc: `About <b>${NAMES[id] ?? id}</b>.`,
      iconPath: `${PICTURES}/Styles/${id}.png`,
    }));
    const styles = TREES.map(({ id, name, rows }) => ({
      id,
      name,
      tooltip: `What ${name} is for`,
      iconPath: `${PICTURES}/Styles/${id}.png`,
      allowedSubStyles: TREES.map((tree) => tree.id).filter((other) => other !== id),
      slots: [...rows, ...STATS].map((perks) => ({ perks })),
    }));
    league.push("/lol-game-data/assets/v1/perks.json", runes);
    league.push("/lol-game-data/assets/v1/perkstyles.json", { styles });
    this.tell();
    const next = league.onCall;
    league.onCall = (call) => {
      next(call);
      setTimeout(() => this.hear(call.call, call.body), reaction);
    };
  }

  /** What League recommends for a champion who's played in the bottom lane. */
  recommend(champion: number, runes: number[]) {
    const { primaryStyleId, subStyleId, selectedPerkIds } = page(0, "", runes);
    this.league.push(
      `/lol-perks/v1/recommended-pages/champion/${champion}/position/BOTTOM/map/11`,
      [
        {
          isDefaultPosition: true,
          isRecommendationOverride: false,
          position: "BOTTOM",
          primaryPerkStyleId: primaryStyleId,
          secondaryPerkStyleId: subStyleId,
          perks: selectedPerkIds.map((id) => ({ id })),
          recommendationChampionId: champion,
          recommendationId: "one",
        },
      ],
    );
  }

  private hear(call: string, body: unknown) {
    const id = Number(/pages\/(\d+)$/.exec(call)?.[1]);
    if (call === `PUT ${CURRENT}`) this.current = body as number;
    else if (call === `POST ${PAGES}`) {
      this.current = this.last += 1;
      this.pages.push({ ...page(this.current, "", []), ...(body as object) });
    } else if (call.startsWith(`PUT ${PAGES}/`)) {
      this.pages = this.pages.map((one) => (one.id === id ? { ...one, ...(body as object) } : one));
      this.current = id;
    } else if (call.startsWith(`DELETE ${PAGES}/`)) {
      this.pages = this.pages.filter((one) => one.id !== id);
      // The real one does this too, whatever was picked before.
      this.current = this.pages[0]?.id ?? 0;
    } else return;
    this.tell();
  }

  /** The runes the player goes into the match with. */
  get runes() {
    return this.pages.find(({ id }) => id === this.current)?.selectedPerkIds;
  }

  get names() {
    return this.pages.map(({ name }) => name);
  }

  private tell() {
    const own = this.pages.filter((one) => !one.isTemporary);
    this.league.push("/lol-perks/v1/inventory", { canAddCustomPage: own.length < this.slots });
    this.league.push(PAGES, this.pages);
    this.league.push(CURRENT, this.pages.find(({ id }) => id === this.current) ?? null);
  }
}
