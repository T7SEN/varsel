import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

/** What the PC app draws. A test there keeps this file the same. */
const CODE = readFileSync(new URL("code.svg", import.meta.url), "utf8");
const digits = Array.from({ length: 160 }, (_, at) => ((at * at) % 11) % 10).join("");
const LINK = `https://varsel.example/app#2.${digits}`;

const VIEWS = {
  straight: [0, 0, 0],
  "at an angle": [14, 0.12, 0],
  "blurred and dark": [-8, 0.06, 1.2],
} as const;

for (const [name, [turn, lean, blur]] of Object.entries(VIEWS)) {
  test(`the camera reads the code from the PC: ${name}`, async ({ page }) => {
    await page.goto("/e2e/stage.html");
    const read = await page.evaluate(
      async ({ svg, turn, lean, blur }) => {
        const code = new Image();
        code.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
        await code.decode();
        const view = document.createElement("canvas");
        [view.width, view.height] = [1280, 720];
        const paint = view.getContext("2d") as CanvasRenderingContext2D;
        // The test's browsers have no camera.
        const draw = () => {
          paint.resetTransform();
          paint.fillStyle = "#123b45";
          paint.fillRect(0, 0, 1280, 720);
          paint.translate(640, 360);
          paint.rotate((turn * Math.PI) / 180);
          paint.transform(1, lean, lean, 1 - lean, 0, 0);
          if (blur) paint.filter = `blur(${blur}px) brightness(0.6)`;
          paint.drawImage(code, -170, -170, 340, 340);
          paint.filter = "none";
        };
        draw();
        const timer = setInterval(draw, 50);
        // WebKit on Windows can't make a stream either, so the drawing takes the video's place.
        const canStream: boolean = "captureStream" in view;
        const stream = canStream ? view.captureStream(20) : { getTracks: () => [] };
        const camera = { getUserMedia: async () => stream };
        Object.defineProperty(navigator, "mediaDevices", { value: camera, configurable: true });
        const video = canStream
          ? Object.assign(document.createElement("video"), { muted: true, playsInline: true })
          : (Object.assign(view, {
              readyState: 4,
              videoWidth: view.width,
              videoHeight: view.height,
              play: async () => {},
            }) as unknown as HTMLVideoElement);
        document.body.append(video);
        const over = new AbortController();
        try {
          return await new Promise<string>((done, fail) => {
            window.watchCamera(video, done, over.signal).catch((why) => fail(String(why)));
          });
        } finally {
          over.abort();
          clearInterval(timer);
        }
      },
      { svg: CODE, turn, lean, blur },
    );
    expect(read).toBe(LINK);
  });
}
