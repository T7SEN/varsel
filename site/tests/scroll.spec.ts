import { expect, test } from "@playwright/test";
import { SECTIONS, jump, open, room, still } from "./help";

test.describe("on a PC", () => {
  test.beforeEach(({ isMobile }) => test.skip(isMobile, "Only with a mouse"));

  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 950],
    [2560, 1300],
  ] as const) {
    test(`each tab shows its whole section in the middle at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await open(page);
      const nav = page.getByRole("navigation", { name: "Main" });
      for (const id of [...SECTIONS, "how", "does"] as const) {
        await nav.locator(`a[href="#${id}"]`).click();
        await still(page);
        const { above, below, most } = await room(page, id);
        expect(above, id).toBeGreaterThan(-1);
        expect(below, id).toBeGreaterThan(-1);
        if (most > 1) expect(Math.abs(above - below), id).toBeLessThan(3);
        expect(new URL(page.url()).hash).toBe(`#${id}`);
        await expect(nav.locator("[aria-current]")).toHaveAttribute("href", `#${id}`);
        await expect
          .poll(() =>
            page.evaluate(() => {
              const m = document.querySelector(".mark")!.getBoundingClientRect(),
                t = document.querySelector(".nav [aria-current]")!.getBoundingClientRect();
              return Math.max(Math.abs(m.left - t.left), Math.abs(m.right - t.right));
            }),
          )
          .toBeLessThan(1.5);
      }
      await nav.getByText("Varsel").click();
      expect(await still(page)).toBe(0);
      await expect(nav.locator("[aria-current]")).toHaveCount(0);
      expect(new URL(page.url()).hash).toBe("");
    });
  }

  test("the wheel scrolls smoothly, exactly as far as it should", async ({ page, browserName }) => {
    await open(page);
    await page.mouse.move(700, 450);
    const went = page.evaluate(
      () =>
        new Promise<number[]>((ok) => {
          const ys: number[] = [];
          const look = () => {
            ys.push(scrollY);
            if (ys.length < 110) requestAnimationFrame(look);
            else ok(ys);
          };
          look();
        }),
    );
    await page.mouse.wheel(0, 600);
    const ys = await went,
      moving = ys.filter((y, i) => i && y !== ys[i - 1]);
    // WebKit for Windows draws without the graphics card, so it scrolls in fewer steps.
    expect(moving.length).toBeGreaterThan(browserName === "webkit" ? 5 : 12);
    ys.forEach((y, i) => expect(y).toBeGreaterThanOrEqual((ys[i - 1] ?? 0) - 0.5));
    expect(Math.abs((await still(page)) - 600)).toBeLessThan(2);
    await page.mouse.wheel(0, -2000);
    expect(await still(page)).toBe(0);
  });

  test("scrolling on after the page changed size goes as far as it should", async ({ page }) => {
    await open(page);
    await page.mouse.move(700, 450);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(60);
    await page.evaluate(() => dispatchEvent(new Event("resize")));
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(60);
    await page.evaluate(() => {
      document.querySelector("details")!.open = true;
    });
    await page.waitForTimeout(40);
    await page.mouse.wheel(0, 400);
    expect(Math.abs((await still(page)) - 1500)).toBeLessThan(2);
  });

  test("the keys scroll, and zooming with the wheel still works", async ({ page }) => {
    await open(page);
    const key = async (k: string) => {
      await page.keyboard.press(k);
      return still(page);
    };
    const most = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    expect(await key("PageDown")).toBeGreaterThan(500);
    expect(await key("Space")).toBeGreaterThan(1200);
    const a = await key("ArrowDown");
    expect(await key("ArrowUp")).toBeLessThan(a);
    expect(Math.abs((await key("End")) - most)).toBeLessThan(2);
    expect(await key("Home")).toBe(0);
    expect(
      await page.evaluate(() => {
        const e = new WheelEvent("wheel", {
          deltaY: 100,
          ctrlKey: true,
          cancelable: true,
          bubbles: true,
        });
        document.body.dispatchEvent(e);
        return e.defaultPrevented;
      }),
    ).toBe(false);
  });

  test("the scrollbar shows where you are, and can be dragged and clicked", async ({ page }) => {
    await open(page);
    const thumb = page.locator(".thumb"),
      { width, height } = page.viewportSize()!;
    await expect(page.locator(".scroll")).toBeVisible();
    expect(await page.evaluate(() => innerWidth - document.documentElement.clientWidth)).toBe(0);
    const most = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    const box = (await thumb.boundingBox())!;
    expect(box.y).toBeCloseTo(6, 0);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await page.mouse.move(width - 7, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(width - 7, box.y + 220, { steps: 8 });
    // The thumb follows the mouse, even off the bar.
    await page.mouse.move(width - 300, height * 0.5, { steps: 5 });
    await expect
      .poll(async () => Math.abs((await thumb.boundingBox())!.y + 20 - height * 0.5))
      .toBeLessThan(2);
    await page.mouse.move(width - 300, height + 200, { steps: 5 });
    await page.waitForTimeout(150);
    expect(Math.abs((await page.evaluate(() => scrollY)) - most)).toBeLessThan(2);
    await page.mouse.up();
    await page.mouse.move(400, 300);
    const after = await still(page);
    await page.mouse.move(400, 100);
    expect(await still(page)).toBe(after);
    expect(await page.evaluate(() => getSelection()!.toString())).toBe("");
    await page.mouse.click(width - 7, height / 2);
    await still(page);
    expect(Math.abs((await page.evaluate(() => scrollY)) - most / 2)).toBeLessThan(most * 0.02);
    const end = (await thumb.boundingBox())!;
    await jump(page, most);
    await page.waitForTimeout(150);
    expect((await thumb.boundingBox())!.y + end.height).toBeCloseTo(height - 6, 0);
  });

  test("the Tab key goes through the menu, shows where it is, and goes on in the section", async ({
    page,
    browserName,
  }) => {
    // Like Safari, WebKit goes past links with the Tab key until that's turned on in its settings.
    const skips = browserName === "webkit";
    await open(page);
    if (skips) await page.locator(".skip").focus();
    else await page.keyboard.press("Tab");
    await expect(page.locator(".skip")).toBeFocused();
    await expect(page.locator(".skip")).toBeInViewport();
    await page.keyboard.press("Enter");
    await still(page);
    expect((await room(page, "does")).above).toBeGreaterThan(-1);
    await page.locator('.nav a[href="#questions"]').focus();
    await page.keyboard.press("Enter");
    await still(page);
    await page.keyboard.press("Tab");
    await expect(
      skips ? page.locator("summary").first() : page.getByRole("link", { name: "Read the wiki" }),
    ).toBeFocused();
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe(
      "solid",
    );
  });
});

test("a link to a section opens there", async ({ page, isMobile }) => {
  for (const id of SECTIONS) {
    await page.goto("about:blank");
    await open(page, `/#${id}`);
    await page.waitForTimeout(400);
    await still(page);
    const { above, below, most } = await room(page, id);
    expect(above, id).toBeGreaterThan(-1);
    if (!isMobile && most > 1) expect(Math.abs(above - below), id).toBeLessThan(3);
    if (isMobile && below < 0 && most > 1) expect(above, id).toBeLessThan(26);
  }
});

test("Back, Forward and a reload go to where you were", async ({ page, isMobile }) => {
  await open(page);
  const go = (id: string) =>
    page.evaluate((id) => document.querySelector<HTMLElement>(`a[href="#${id}"]`)!.click(), id);
  await go("download");
  const a = await still(page);
  await go("works");
  const b = await still(page);
  await page.goBack();
  await page.waitForTimeout(300);
  expect(Math.abs((await still(page)) - a)).toBeLessThan(3);
  await page.goForward();
  await page.waitForTimeout(300);
  expect(Math.abs((await still(page)) - b)).toBeLessThan(3);
  await page.goBack();
  await page.goBack();
  await page.waitForTimeout(300);
  expect(await still(page)).toBe(0);
  // With a link to a part of the page, the browser goes there instead. A phone always has one.
  if (isMobile) return;
  await jump(page, 3000);
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForTimeout(700);
  expect(Math.abs((await still(page)) - 3000)).toBeLessThan(3);
});

test("a touch screen keeps its own scrolling and scrollbar", async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(!isMobile, "Only with a finger");
  await open(page);
  await expect(page.locator(".scroll")).toBeHidden();
  expect(
    await page.evaluate(() => {
      const e = new Event("touchmove", { cancelable: true, bubbles: true });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    }),
  ).toBe(false);
  await page.getByRole("link", { name: "Get Varsel" }).tap();
  await still(page);
  const { above } = await room(page, "download");
  expect(above).toBeGreaterThan(-1);
  expect(above).toBeLessThan(200);
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page),
      y = await page.evaluate(() => scrollY);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: at === undefined ? [] : [{ x: 200, y: at }],
      });
    await touch("touchStart", 700);
    for (let at = 680; at >= 200; at -= 20) {
      await touch("touchMove", at);
      await page.waitForTimeout(8);
    }
    await touch("touchEnd");
    expect((await still(page)) - y).toBeGreaterThan(350);
  }
});
