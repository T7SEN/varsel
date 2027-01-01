// The camera, and what the codes in front of it say. A worker reads the pictures, so the screen
// stays smooth.

import type { FromReader } from "./codeReader";

/** Between two pictures, in milliseconds. */
const PAUSE = 80;
/** The most dots per side that the reader gets. More makes it slower, not better. */
const MOST = 720;

/**
 * Shows the camera in `video` and calls `seen` for every code. Rejects if the phone has no camera
 * or the player doesn't allow it, and ends once `over` is aborted.
 */
export async function watchCamera(
  video: HTMLVideoElement,
  seen: (text: string) => void,
  over: AbortSignal,
): Promise<void> {
  const reader = new Worker(new URL("./codeReader.ts", import.meta.url), { type: "module" });
  const canvas = document.createElement("canvas");
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;

  const close = () => {
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
  };

  const look = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const picture = stream && middleOf(video, canvas);
      if (!picture) return look();
      reading = true;
      reader.postMessage(picture, [picture.data.buffer]);
    }, PAUSE);
  };

  const open = async () => {
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (over.aborted || document.hidden || stream) {
      return opened.getTracks().forEach((track) => track.stop());
    }
    stream = opened;
    video.srcObject = opened;
    // It breaks off if the camera closes right away, and that's fine.
    await video.play().catch(() => {});
    if (!reading) look();
  };

  try {
    await new Promise<void>((done, fail) => {
      reader.onerror = () => fail(new Error("the reader didn't start"));
      reader.onmessage = ({ data }: MessageEvent<FromReader>) => {
        reading = false;
        if (over.aborted) return;
        if (data !== null) seen(data);
        if (stream) look();
      };
      over.addEventListener("abort", () => done());
      // The camera's light shouldn't stay on while the player is somewhere else.
      const change = () => (document.hidden ? close() : void open().catch(fail));
      document.addEventListener("visibilitychange", change, { signal: over });
      open().catch(fail);
    });
  } finally {
    close();
    reader.terminate();
  }
}

/** The square that the player sees. Null while the camera is still starting. */
function middleOf(video: HTMLVideoElement, canvas: HTMLCanvasElement): ImageData | null {
  const side = Math.min(video.videoWidth, video.videoHeight);
  if (!side || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
  const size = Math.min(side, MOST);
  if (canvas.width !== size) canvas.width = canvas.height = size;
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  if (!paint) return null;
  const [left, top] = [(video.videoWidth - side) / 2, (video.videoHeight - side) / 2];
  paint.drawImage(video, left, top, side, side, 0, 0, size, size);
  return paint.getImageData(0, 0, size, size);
}
