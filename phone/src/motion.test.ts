import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { currentTitle, glide, leaves, sheetLeaves } from "./motion";

const animate = vi.fn();
let calm = false;

/** Removes it the way React does: first the cleanup, then the element. */
function remove(element: HTMLElement, watch = leaves) {
  const gone = watch(element);
  gone?.();
  element.remove();
}

const later = () => new Promise<void>((done) => queueMicrotask(done));
const ghosts = () => document.querySelectorAll<HTMLElement>("[data-ghost]");

beforeEach(() => {
  calm = false;
  vi.stubGlobal("matchMedia", () => ({ matches: calm }));
  Element.prototype.animate = animate;
  document.body.innerHTML = "<main><h1>Old</h1></main>";
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
});

const find = (what: string) => document.querySelector<HTMLElement>(what) as HTMLElement;

test("a copy of what's gone fades out, and nobody can tap or hear it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  remove(find("h1"));
  await later();
  const [ghost] = ghosts();
  expect(ghost?.textContent).toBe("Old");
  expect(ghost?.getAttribute("aria-hidden")).toBe("true");
  expect(ghost?.hasAttribute("inert")).toBe(true);
  expect(animate).toHaveBeenCalledOnce();

  vi.runAllTimers();
  expect(ghosts()).toHaveLength(0);
});

test("a page goes out on the other side than the next one comes in", async () => {
  const wayOut = async (from: string) => {
    document.body.innerHTML = `<div><p>Old</p><p data-from="${from}">New</p></div>`;
    remove(find("p"));
    await later();
    return animate.mock.lastCall?.[0][1].translate;
  };
  expect(await wayOut("right")).toBe("calc(-1 * var(--slide, 24px)) 0");
  expect(await wayOut("left")).toBe("var(--slide, 24px) 0");
});

test("the title on its way out isn't the current one", async () => {
  document.body.innerHTML = "<div><main><h1>Old</h1></main></div>";
  remove(find("main"));
  await later();
  expect(currentTitle()).toBeUndefined();
  find("div").insertAdjacentHTML("beforeend", "<main><h1>New</h1></main>");
  expect(document.querySelector("h1")?.textContent).toBe("Old");
  expect(currentTitle()?.textContent).toBe("New");
});

test("something that is still there leaves no copy", async () => {
  leaves(find("h1"))?.();
  await later();
  expect(ghosts()).toHaveLength(0);
});

test("a whole screen that goes leaves one copy, not one for each part", async () => {
  const part = leaves(find("h1"));
  const whole = leaves(find("main"));
  part?.();
  whole?.();
  find("main").remove();
  await later();
  expect(ghosts()).toHaveLength(1);
});

test("a copy has no open sheets", async () => {
  find("main").insertAdjacentHTML("beforeend", "<dialog open>Sheet</dialog>");
  remove(find("main"));
  await later();
  expect(ghosts()[0]?.textContent).toBe("Old");
});

test("nothing moves for someone who asked for that", async () => {
  calm = true;
  remove(find("h1"));
  sheetLeaves(find("main"));
  await later();
  expect(ghosts()).toHaveLength(0);
  expect(animate).not.toHaveBeenCalled();
});

test("nothing breaks in a browser that can't animate", async () => {
  Reflect.deleteProperty(Element.prototype, "animate");
  remove(find("h1"));
  await later();
  expect(ghosts()).toHaveLength(0);
});

test("a sheet goes down while the rest is there again", () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  document.body.innerHTML = "<dialog open>Lanes</dialog>";
  sheetLeaves(find("dialog"));
  const copy = [...ghosts()].find((it) => it.textContent === "Lanes");
  expect(copy?.tagName).toBe("DIV");
  vi.runAllTimers();
  expect(ghosts()).toHaveLength(0);
});

test("the rest of a list glides when something joins or leaves, and only then", () => {
  document.body.innerHTML = "<ul><li>One</li><li>Two</li></ul>";
  const list = find("ul");
  let top = 0;
  for (const item of list.children) {
    Object.defineProperty(item, "offsetTop", { get: () => top });
  }
  const seen = new Map<Element, [number, number]>();
  glide(list, seen);
  top = 60;
  // Only the window changed.
  glide(list, seen);
  expect(animate).not.toHaveBeenCalled();

  top = 0;
  list.append(document.createElement("li"));
  glide(list, seen);
  expect(animate).toHaveBeenCalledTimes(2);
  expect(animate.mock.calls[0]?.[0]).toEqual([{ translate: "0px 60px" }, { translate: "0px 0px" }]);
});

test("a list glides when something above it goes, except for what the page scrolled itself", () => {
  document.body.innerHTML = '<ul><li>One</li><li style="position: sticky">Button</li></ul>';
  const list = find("ul");
  let top = 100;
  for (const item of list.children) {
    Object.defineProperty(item, "offsetTop", { get: () => top });
  }
  const seen = new Map<Element, [number, number]>();
  glide(list, seen);
  top = 30;
  glide(list, seen, { changed: true, scrolled: 20 });
  expect(animate).toHaveBeenCalledOnce();
  expect(animate.mock.calls[0]?.[0][0]).toEqual({ translate: "0px 50px" });

  // All of it was the page itself.
  top = 0;
  glide(list, seen, { changed: true, scrolled: 30 });
  expect(animate).toHaveBeenCalledOnce();
});
