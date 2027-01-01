import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "../src/harness";
import { APP, PROJECT } from "../src/programs";

test("the page can only reach its own server and the pictures", async ({ page, phoneSide }) => {
  const answer = await page.goto(`${phoneSide.url}/app`);
  const rules = answer?.headers()["content-security-policy"] ?? "";
  expect(rules).toContain("default-src 'none'");
  const blocked = await page.evaluate(async () => {
    const list: string[] = [];
    addEventListener("securitypolicyviolation", (event) => list.push(event.effectiveDirective));
    await fetch("https://elsewhere.invalid/").catch(() => {});
    const script = document.createElement("script");
    script.textContent = "window.injected = true";
    document.body.append(script);
    const picture = new Image();
    picture.src = "https://elsewhere.invalid/a.png";
    await new Promise((done) => setTimeout(done, 200));
    return { list, injected: "injected" in window };
  });
  expect(blocked.injected).toBe(false);
  expect(blocked.list.join()).toMatch(/connect-src/);
  expect(blocked.list.join()).toMatch(/script-src/);
  expect(blocked.list.join()).toMatch(/img-src/);
});

test("the code reader works under the same rules", async ({ page, phoneSide }) => {
  await page.goto(`${phoneSide.url}/app`);
  const reader = readdirSync(join(APP, "assets")).find((file) => file.startsWith("codeReader"));
  const svg = readFileSync(join(PROJECT, "phone/e2e/code.svg"), "utf8");
  const text = await page.evaluate(
    async ({ reader, svg }) => {
      const code = new Image();
      code.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      await code.decode();
      const view = document.createElement("canvas");
      [view.width, view.height] = [400, 400];
      const paint = view.getContext("2d") as CanvasRenderingContext2D;
      paint.fillStyle = "#123b45";
      paint.fillRect(0, 0, 400, 400);
      paint.drawImage(code, 30, 30, 340, 340);
      const worker = new Worker(`/assets/${reader}`, { type: "module" });
      return new Promise<string>((done, fail) => {
        worker.onmessage = ({ data }) => done(data);
        worker.onerror = ({ message }) => fail(new Error(message));
        worker.postMessage(paint.getImageData(0, 0, 400, 400));
      });
    },
    { reader, svg },
  );
  expect(text).toContain("https://varsel.example/app#");
});
