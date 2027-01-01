import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { choose, heading, open, shut, tap } from "../testing/open";
import { bePhone } from "../testing/phone";
import { text } from "../testing/show";

const camera = vi.hoisted(() => ({ on: false }));
vi.mock("./camera", () => ({
  watchCamera: async (_: HTMLVideoElement, _seen: unknown, signal: AbortSignal) => {
    camera.on = true;
    signal.addEventListener("abort", () => (camera.on = false));
  },
}));

const WELCOME = "Accept your League match from your phone";
const PAGE = `${location.origin}/`;
const phone = navigator as { share?: unknown; clipboard?: unknown };

beforeEach(() => bePhone("android"));
afterEach(() => {
  shut();
  camera.on = false;
  delete phone.share;
  delete phone.clipboard;
});

/** What this phone can do with a link. */
const canDo = (ways: { share?: unknown; clipboard?: unknown }) => {
  for (const [name, value] of Object.entries(ways)) {
    Object.defineProperty(navigator, name, { configurable: true, value });
  }
};

test("a new phone is asked about the PC before the camera turns on", async () => {
  await open();
  expect(heading()).toBe(WELCOME);
  expect(text()).toContain("Is Varsel on your PC?");
  expect(camera.on).toBe(false);
  await choose("Yes, pair this phone");
  expect(heading()).toBe("Scan the code on your PC");
  expect(camera.on).toBe(true);
  await tap("Back");
  expect(heading()).toBe(WELCOME);
  expect(camera.on).toBe(false);
});

test("an iPhone goes to the Home Screen steps first, and can go back", async () => {
  bePhone("iphone");
  await open();
  expect(heading()).toBe(WELCOME);
  await choose("Yes, pair this phone");
  expect(heading()).toBe("Add Varsel to your Home Screen");
  await tap("Back");
  expect(heading()).toBe(WELCOME);
});

test.each([
  ["the installed app", { installed: true }, {}],
  ["a phone that was paired before", {}, { asked: true }],
])("%s starts with the scanner", async (_, kind, rest) => {
  bePhone("android", kind);
  await open(rest);
  expect(heading()).toBe("Scan the code on your PC");
});

test("the page about Varsel is one tap away", async () => {
  await open();
  const link = [...document.links].find((it) => it.textContent === "What it does");
  expect(link?.getAttribute("href")).toBe("/#does");
});

test("the link goes to the PC through the phone's own share menu", async () => {
  const share = vi.fn(async () => {});
  const writeText = vi.fn();
  canDo({ share, clipboard: { writeText } });
  await open();
  await choose("Not yet, send me the link");
  expect(share).toHaveBeenCalledExactlyOnceWith({ title: "Varsel", url: PAGE });
  // Closing the menu is fine, and nothing else happens.
  share.mockRejectedValueOnce(new DOMException("closed", "AbortError"));
  await choose("Not yet, send me the link");
  expect(writeText).not.toHaveBeenCalled();
  expect(heading()).toBe(WELCOME);
});

test.each([
  ["has no share menu", undefined],
  [
    "can't open its share menu",
    async () => Promise.reject(new DOMException("", "NotAllowedError")),
  ],
])("a phone that %s copies the link", async (_, share) => {
  const writeText = vi.fn(async () => {});
  canDo({ share, clipboard: { writeText } });
  await open();
  await choose("Not yet, send me the link");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(PAGE);
  expect(text()).toContain("Link copied. Open it on your PC.");
});

test("a phone that can't do either shows the address", async () => {
  await open();
  await choose("Not yet, send me the link");
  expect(text()).toContain(`Open ${location.host} on your PC.`);
});
