import type { Why } from "./handshake";

/** What to tell the player when a pairing didn't work. */
export const PROBLEMS: Record<Why, [title: string, text: string]> = {
  badCode: ["That code ran out", "Codes last 2 minutes. Make a new one on your PC."],
  tooManyTries: ["Too many tries", "Wait 2 minutes, then make a new code on your PC."],
  full: ["Varsel is full right now", "Too many people are using it today. Try again later."],
  noConnection: ["No connection", "Check this phone's internet connection and try again."],
  stopped: [
    "Pairing was stopped on your PC",
    "If the digits were the same, make a new code and try again.",
  ],
  notSaved: [
    "This phone couldn't save your PC",
    "Leave private browsing or free up some space, then make a new code on your PC.",
  ],
  newer: ["Update Varsel on this phone", "Your PC has a newer version, and the two have to match."],
};
