// The order of the wiki. Each group has a page of its own, with the same name as the group.

import type { Icon } from "./icons.ts";

export interface Group {
  page: string;
  icon: Icon;
  /** What's in it, for the start page. */
  about: string;
  articles: string[];
}

export const MENU: Group[] = [
  {
    page: "get-started",
    icon: "install",
    about: "Install it, pair your phone, play",
    articles: ["install", "pair", "iphone", "first-match"],
  },
  {
    page: "lobby-and-queue",
    icon: "group",
    about: "Modes, friends, queue and the way back",
    articles: ["lobby", "friends", "swiftplay", "queue", "after"],
  },
  {
    page: "champion-select",
    icon: "sword",
    about: "Ban, pick, runes, swaps and ARAM",
    articles: ["ban-pick", "runes-spells", "skins", "swaps", "aram"],
  },
  {
    page: "your-phone",
    icon: "phone",
    about: "Alerts, settings and more than one PC",
    articles: ["alerts", "phone-settings", "more-pcs"],
  },
  {
    page: "your-pc",
    icon: "pc",
    about: "The window, phones, settings and updates",
    articles: ["pc-home", "pc-phones", "pc-settings", "updates"],
  },
  {
    page: "fix-a-problem",
    icon: "warning",
    about: "Messages, patches and reports",
    articles: ["messages", "connection", "patches", "report", "remove"],
  },
  {
    page: "about",
    icon: "info",
    about: "How it works, Riot and the license",
    articles: ["how-it-works", "riot", "license", "whats-new"],
  },
];

export const ORDER = MENU.flatMap(({ page, articles }) => [page, ...articles]);

export const groupOf = (slug: string) =>
  MENU.find(({ page, articles }) => page === slug || articles.includes(slug))!;
