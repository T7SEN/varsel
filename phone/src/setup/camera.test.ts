import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { watchCamera } from "./camera";

class Stream {
  live = true;
  getTracks = () => [{ stop: () => void (this.live = false) }];
}

let streams: Stream[];
let allowed: boolean;
let hidden: boolean;
let readers: { answer: (text: string | null) => void; asked: number; closed: boolean }[];
let seen: string[];
let leave: AbortController;
let video: HTMLVideoElement;

const getUserMedia = vi.fn(async (_: MediaStreamConstraints) => {
  if (!allowed) throw new DOMException("no", "NotAllowedError");
  const stream = new Stream();
  streams.push(stream);
  return stream;
});

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  readers = [];
  seen = [];
  allowed = true;
  hidden = false;
  leave = new AbortController();
  video = document.createElement("video");
  video.play = async () => {};
  Object.defineProperties(video, {
    readyState: { value: 4 },
    videoWidth: { value: 1280 },
    videoHeight: { value: 720 },
    srcObject: { value: null, writable: true },
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: () => {},
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as unknown as CanvasRenderingContext2D as never);
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: { data: string | null }) => void;
      onerror?: () => void;
      reader = {
        answer: (data: string | null) => this.onmessage?.({ data }),
        asked: 0,
        closed: false,
      };
      constructor() {
        readers.push(this.reader);
      }
      postMessage = () => void this.reader.asked++;
      terminate = () => void (this.reader.closed = true);
    },
  );
});
afterEach(() => {
  leave.abort();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const watch = () => watchCamera(video, (text) => seen.push(text), leave.signal);
const later = () => vi.advanceTimersByTimeAsync(200);
const setHidden = async (now: boolean) => {
  hidden = now;
  document.dispatchEvent(new Event("visibilitychange"));
  await later();
};

test("it says what the code says, and keeps looking", async () => {
  void watch();
  await later();
  expect(getUserMedia.mock.calls.at(-1)?.[0].video).toMatchObject({ facingMode: "environment" });
  expect(readers[0]?.asked).toBe(1);
  readers[0]?.answer(null);
  await later();
  expect(seen).toEqual([]);
  expect(readers[0]?.asked).toBe(2);
  readers[0]?.answer("hello");
  expect(seen).toEqual(["hello"]);
  await later();
  expect(readers[0]?.asked).toBe(3);
});

test("it never asks for the next picture before the last one is read", async () => {
  void watch();
  await vi.advanceTimersByTimeAsync(5000);
  expect(readers[0]?.asked).toBe(1);
});

test("leaving turns the camera and the reader off", async () => {
  void watch();
  await later();
  leave.abort();
  await later();
  expect(streams.map(({ live }) => live)).toEqual([false]);
  expect(readers[0]?.closed).toBe(true);
  readers[0]?.answer("too late");
  await later();
  expect(seen).toEqual([]);
});

test("a camera that opens after the player left turns off again", async () => {
  void watch();
  leave.abort();
  await later();
  expect(streams.map(({ live }) => live)).toEqual([false]);
});

test("the camera is off while the app is in the background", async () => {
  void watch();
  await later();
  await setHidden(true);
  expect(streams.map(({ live }) => live)).toEqual([false]);
  await setHidden(false);
  expect(streams.map(({ live }) => live)).toEqual([false, true]);
  readers[0]?.answer("hello");
  expect(seen).toEqual(["hello"]);
});

test("a camera that isn't allowed is an error", async () => {
  allowed = false;
  await expect(watch()).rejects.toThrow("no");
  expect(readers[0]?.closed).toBe(true);
});

test("a phone without a camera is an error", async () => {
  vi.stubGlobal("navigator", {});
  await expect(watch()).rejects.toThrow();
});
