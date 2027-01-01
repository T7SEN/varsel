// What kind of phone this is, and what setup it still needs.

import { readSaved, save } from "../saved";

export interface Device {
  iphone: boolean;
  /** Opened from the Home Screen. */
  installed: boolean;
  /** An iPhone that can't show alerts from web apps, installed or not. */
  tooOld: boolean;
}

export interface Platform extends Device {
  paired: boolean;
  /** The player decided about alerts, which is the end of setup. */
  asked: boolean;
  /** The player said that Varsel is on the PC, or that's clear without asking. */
  welcomed: boolean;
}

export function setupStep(p: Platform): "welcome" | "install" | "pair" | "alerts" | "done" {
  if (!p.paired && !p.welcomed) return "welcome";
  // An iPhone keeps nothing from Safari in the installed app, so pairing has to wait for it.
  if (!p.paired) return p.iphone && !p.installed && !p.tooOld ? "install" : "pair";
  return p.asked ? "done" : "alerts";
}

export const thisDevice = (): Device => ({
  iphone: onIphone(),
  installed: matchMedia("(display-mode: standalone)").matches,
  tooOld: onIphone() && beforeAlerts(),
});

const ASKED = "asked";
export const wasAsked = () => readSaved(ASKED) !== null;
export const rememberAsked = () => save(ASKED, "yes");

/** iPads count too, though they say they're a Mac. Web apps work the same on both. */
export function onIphone(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** Alerts came with iOS 16.4. */
function beforeAlerts(): boolean {
  // An iPad only gives the version of Safari, which has the same number.
  const version = /(?:OS |Version\/)(\d+)[._](\d+)/.exec(
    navigator.userAgent.replace(/Mac OS X \d+/, ""),
  );
  if (!version) return false;
  const [major, minor] = [Number(version[1]), Number(version[2])];
  return major < 16 || (major === 16 && minor < 4);
}

/** Only Chrome has this, and it's the only way to learn the model there. */
interface UserAgentData {
  getHighEntropyValues(wanted: ["model"]): Promise<{ model?: string }>;
}

/** What the PC calls this phone. */
export async function phoneName(): Promise<string> {
  if (onIphone()) return /iPhone|iPod/.test(navigator.userAgent) ? "iPhone" : "iPad";
  const { userAgentData } = navigator as { userAgentData?: UserAgentData };
  const about = await userAgentData?.getHighEntropyValues(["model"]).catch(() => null);
  if (about?.model) return about.model;
  return /Android/.test(navigator.userAgent) ? "Android phone" : "Browser";
}
