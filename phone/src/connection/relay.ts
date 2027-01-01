/** What the relay says to phones. */
export type FromRelay =
  | { t: "challenge"; nonce: string }
  | { t: "ready" }
  | { t: "pcOffline" }
  | { t: "refused"; why: "auth" | "full" | "slot" | "rate" };

export const relayAddress = (site: string) => `${site.replace(/^http/, "ws")}/ws`;
