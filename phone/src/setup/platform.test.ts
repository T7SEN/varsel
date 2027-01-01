import { afterEach, expect, test, vi } from "vitest";
import { bePhone } from "../testing/phone";
import { handheld } from "./handheld";
import { type Platform, phoneName, setupStep, thisDevice } from "./platform";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const fresh: Platform = {
  iphone: false,
  installed: false,
  tooOld: false,
  paired: false,
  asked: false,
  welcomed: true,
};

test.each<[string, Partial<Platform>, ReturnType<typeof setupStep>]>([
  ["a new phone", { welcomed: false }, "welcome"],
  ["a new iPhone", { iphone: true, welcomed: false }, "welcome"],
  ["a paired phone that never saw the welcome", { paired: true, welcomed: false }, "alerts"],
  ["Android", {}, "pair"],
  ["Safari on an iPhone", { iphone: true }, "install"],
  ["the installed app on an iPhone", { iphone: true, installed: true }, "pair"],
  ["an iPhone where installing wouldn't bring alerts", { iphone: true, tooOld: true }, "pair"],
  ["a paired phone", { paired: true }, "alerts"],
  ["a paired phone that was asked about alerts", { paired: true, asked: true }, "done"],
  ["a phone that was asked and has no PC anymore", { asked: true }, "pair"],
])("the next step on %s", (_, phone, step) => {
  expect(setupStep({ ...fresh, ...phone })).toBe(step);
});

test("only an iPhone before 16.4 is too old", () => {
  const tooOld = (agent: string, touch = 5) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: touch });
    return thisDevice().tooOld;
  };
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const iphone = (version: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X)`;
  expect(tooOld(iphone("15_8"))).toBe(true);
  expect(tooOld(iphone("16_3_1"))).toBe(true);
  expect(tooOld(iphone("16_4"))).toBe(false);
  expect(tooOld(iphone("16_10"))).toBe(false);
  expect(tooOld(iphone("18_0"))).toBe(false);
  // An iPad says it's a Mac, and only Safari adds its own version.
  const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  expect(tooOld(`${ipad} Version/16.3 Safari/605.1.15`)).toBe(true);
  expect(tooOld(`${ipad} Version/17.0 Safari/605.1.15`)).toBe(false);
  expect(tooOld("Mozilla/5.0 (Linux; Android 9; Pixel 3)")).toBe(false);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
});

test("the PC gets a name that tells phones apart", async () => {
  bePhone("iphone");
  expect(await phoneName()).toBe("iPhone");
  bePhone("android");
  expect(await phoneName()).toBe("Android phone");
  const model = (model: string) => ({ getHighEntropyValues: async () => ({ model }) });
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: model("Pixel 7") });
  expect(await phoneName()).toBe("Pixel 7");
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: model("") });
  expect(await phoneName()).toBe("Android phone");
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: undefined });
});

test.each<[string, string, { touch?: number; mouse?: boolean }, boolean]>([
  ["an iPhone", "(iPhone; CPU iPhone OS 18_4 like Mac OS X) Safari/604.1", { touch: 5 }, true],
  ["an iPad, which says it's a Mac", "(Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", { touch: 5, mouse: true }, true],
  ["an Android phone", "(Linux; Android 15; Pixel 7) Chrome/145.0 Mobile", { touch: 5 }, true],
  ["an Android phone that asks for desktop sites", "(X11; Linux x86_64) Chrome/145.0", { touch: 5 }, true],
  ["a Windows PC", "(Windows NT 10.0; Win64; x64) Chrome/145.0", { mouse: true }, false],
  ["a Windows tablet", "(Windows NT 10.0; Win64; x64) Chrome/145.0", { touch: 10 }, false],
  ["a Mac", "(Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", { mouse: true }, false],
  ["a Linux laptop with a touch screen", "(X11; Linux x86_64) Chrome/145.0", { touch: 10, mouse: true }, false],
])("the phone app is for %s: %#", (_, agent, { touch = 0, mouse = false }, yes) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(`Mozilla/5.0 ${agent}`);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: touch });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("fine") && mouse }));
  expect(handheld()).toBe(yes);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
});
