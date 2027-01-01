import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { look } from "./testing/desk";

class Source {
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  buffer: unknown = null;
}
class Context {
  state = "suspended";
  destination = {};
  resume = vi.fn(async () => void (this.state = "running"));
  decodeAudioData = async () => "the sound";
  createBufferSource() {
    const source = new Source();
    sources.push(source);
    return source;
  }
  constructor() {
    contexts.push(this);
  }
}

let contexts: Context[];
let sources: Source[];
let sound: typeof import("./sound");
const tap = async () => {
  dispatchEvent(new Event("pointerup"));
  await vi.waitFor(() => expect(contexts[0]?.state).toBe("running"));
  await new Promise((done) => setTimeout(done));
};

beforeEach(async () => {
  contexts = [];
  sources = [];
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("fetch", async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }));
  vi.resetModules();
  sound = await import("./sound");
  sound.unlockSound();
});
afterEach(() => {
  look("visible");
  vi.unstubAllGlobals();
});

test("the sound is made ready on the first tap, and not before", async () => {
  sound.ring("match-1");
  expect(contexts).toHaveLength(0);
  await tap();
  sound.ring("match-2");
  expect(sources[0]?.buffer).toBe("the sound");
  expect(sources[0]?.start).toHaveBeenCalledOnce();
});

test("each match rings once, even when the connection comes back", async () => {
  await tap();
  sound.ring("match-1");
  sound.ring("match-1");
  expect(sources).toHaveLength(1);
  sound.ring("match-2");
  expect(sources).toHaveLength(2);
});

test("it stops when the match is answered", async () => {
  await tap();
  sound.ring("match-1")();
  expect(sources[0]?.stop).toHaveBeenCalledOnce();
});

test("a page nobody looks at stays quiet, because the alert rings", async () => {
  await tap();
  look("hidden");
  sound.ring("match-1");
  expect(sources).toHaveLength(0);
});

test("a tap wakes up a sound the phone has put to sleep", async () => {
  await tap();
  const [context] = contexts;
  if (context) context.state = "interrupted";
  await tap();
  expect(contexts).toHaveLength(1);
  expect(context?.resume).toHaveBeenCalledTimes(2);
});

test("a sound the phone has stopped rings only if it comes back right away", async () => {
  await tap();
  const [context] = contexts;
  if (!context) throw new Error("no sound");
  context.state = "interrupted";
  sound.ring("match-1");
  await vi.waitFor(() => expect(sources[0]?.start).toHaveBeenCalledOnce());

  let comesBack = () => {};
  context.state = "interrupted";
  const back = new Promise<undefined>((done) => {
    comesBack = () => done(undefined);
  });
  context.resume.mockReturnValue(back);
  const now = performance.now();
  sound.ring("match-2");
  vi.spyOn(performance, "now").mockReturnValue(now + 5000);
  context.state = "running";
  comesBack();
  await new Promise((done) => setTimeout(done));
  expect(sources).toHaveLength(1);
  vi.restoreAllMocks();
});

test("a match that was answered in the meantime doesn't ring", async () => {
  await tap();
  const [context] = contexts;
  if (context) context.state = "interrupted";
  sound.ring("match-1")();
  await new Promise((done) => setTimeout(done));
  expect(sources).toHaveLength(0);
});

test("a sound that couldn't be downloaded is tried again at the next tap", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("offline");
  });
  await tap();
  vi.stubGlobal("fetch", async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }));
  await tap();
  sound.ring("match-1");
  expect(sources).toHaveLength(1);
});

test("it stops when the page is hidden", async () => {
  await tap();
  sound.ring("match-1");
  look("hidden");
  expect(sources[0]?.stop).toHaveBeenCalledOnce();
});
