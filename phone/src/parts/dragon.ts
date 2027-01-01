// Riot's Data Dragon has the pictures. Both apps show them.

/** Where its pictures are. It says `16.24.1` where the client says `16.24.848`. */
export function dataDragon(version: string | undefined): string | undefined {
  const patch = /^\d+\.\d+/.exec(version ?? "")?.[0];
  return patch && `https://ddragon.leagueoflegends.com/cdn/${patch}.1/img`;
}

export const profilePicture = (dragon: string, icon: number) =>
  `${dragon}/profileicon/${icon}.png`;

export function championPicture(dragon: string, alias: string): string {
  // The only picture that Data Dragon spells differently than the League client.
  const file = alias === "FiddleSticks" ? "Fiddlesticks" : alias;
  return `${dragon}/champion/${encodeURIComponent(file)}.png`;
}
