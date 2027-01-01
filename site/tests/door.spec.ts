import { expect, test } from "@playwright/test";
import { visit } from "./help";

/** Only where it goes matters here, and the app has its own tests. */
test.beforeEach(({ page }) =>
  page.route("**/app", (route) => route.fulfill({ contentType: "text/html", body: "the app" })),
);

const path = (url: string) => new URL(url).pathname + new URL(url).hash;

test("a PC sees the page, and a phone goes on to the app", async ({ page, isMobile }) => {
  const drawn: string[] = [];
  page.on("request", (request) => drawn.push(new URL(request.url()).pathname));
  await visit(page, "/");
  if (!isMobile) {
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    return expect(path(page.url())).toBe("/");
  }
  await expect(page.getByText("the app")).toBeVisible();
  expect(path(page.url())).toBe("/app");
  // It left before the page's own pictures and valley were asked for.
  expect(drawn.filter((file) => /ground|clouds|stills|worker/.test(file))).toEqual([]);
  // Going back doesn't get stuck in a loop.
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(2);
});

test("a link to a part of the page shows it on a phone too", async ({ page }) => {
  await visit(page, "/#download");
  await expect(page.getByRole("link", { name: "Download for Windows" })).toBeInViewport();
  expect(path(page.url())).toBe("/#download");
});

test("a phone takes a pairing link or an alert along", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Only for phones");
  for (const hash of ["#2.0123456789", "#/match?moment=7&pc=desk"]) {
    await page.goto("about:blank");
    await visit(page, `/${hash}`);
    await expect(page.getByText("the app")).toBeVisible();
    expect(path(page.url())).toBe(`/app${hash}`);
  }
});
