// The search in the wiki and in the help. Both look through a list that comes with the site.

type Line = [page: string, part: string, text: string, address: string, group: string];

export interface Entry {
  page: string;
  /** The part of the page, or nothing for its beginning. */
  part: string;
  text: string;
  address: string;
  group: string;
}

/** Words that are in almost every text. They only count when there are no others. */
const SMALL = new Set(
  "the a an is it i my on in to do they does can what how why and of for with no not".split(" "),
);

const simple = (text: string) =>
  text
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/wi-fi/g, "wifi")
    .replace(/[^a-z0-9#]+/g, " ")
    .trim();

/** The words that count in what someone typed. */
export function wordsIn(asked: string): string[] {
  const every = simple(asked).split(" ").filter(Boolean);
  const large = every.filter((word) => !SMALL.has(word));
  return large.length ? large : every;
}

export class Finder {
  #address: string;
  #entries: Promise<Entry[]> | undefined;

  constructor(address: string) {
    this.#address = address;
  }

  /** Every entry. Only asks for them once, unless that failed. */
  entries(): Promise<Entry[]> {
    this.#entries ??= this.#load().catch((error: unknown) => {
      this.#entries = undefined;
      throw error;
    });
    return this.#entries;
  }

  /** What fits, the best first. Every word has to be in there somewhere. */
  async find(words: string[]): Promise<Entry[]> {
    const phrase = words.join(" ");
    const points = ({ page, part, text }: Entry) => {
      const [inPage, inPart, inText] = [page, part, text].map((it) => ` ${simple(it)}`) as [
        string,
        string,
        string,
      ];
      let sum = 0;
      for (const word of words) {
        const start = ` ${word}`;
        const here =
          (inPart.includes(start) ? 6 : 0) +
          (inPage.includes(start) ? (part ? 3 : 9) : 0) +
          (inText.includes(start) ? 2 : 0);
        if (!here) return 0;
        sum += here;
      }
      const together =
        words.length > 1 && [inPage, inPart, inText].some((it) => it.includes(phrase));
      return sum + (together ? 6 : 0);
    };
    return (await this.entries())
      .map((entry) => ({ entry, sum: points(entry) }))
      .filter(({ sum }) => sum > 0)
      .sort((a, b) => b.sum - a.sum)
      .map(({ entry }) => entry);
  }

  async #load(): Promise<Entry[]> {
    const answer = await fetch(this.#address);
    if (!answer.ok) throw new Error(`The search list is missing: ${answer.status}`);
    const lines: Line[] = await answer.json();
    return lines.map(([page, part, text, address, group]) => ({
      page,
      part,
      text,
      address,
      group,
    }));
  }
}
