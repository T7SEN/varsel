import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useBack } from "./back";

const depth = () => history.state?.open ?? 0;
const settled = (want: number) => waitFor(() => expect(depth()).toBe(want));
const open = () => screen.queryAllByRole("listitem").map((item) => item.textContent);

function Thing({ name, onBack }: { name: string; onBack: () => void }) {
  useBack(onBack);
  return <li>{name}</li>;
}

let show: (names: string[]) => void;
let stuck = false;

/** Shows what's open. Going back closes one thing. */
function Things() {
  const [names, setNames] = useState<string[]>([]);
  show = (next) => act(() => setNames(next));
  const close = (name: string) => {
    if (!stuck) setNames((before) => before.filter((one) => one !== name));
  };
  return names.map((name) => <Thing key={name} name={name} onBack={() => close(name)} />);
}

const go = async (step: number, want: number) => {
  history.go(step);
  await new Promise((done) => addEventListener("popstate", done, { once: true }));
  await act(async () => {});
  await settled(want);
};

beforeEach(() => {
  history.pushState(null, "", "/");
  stuck = false;
  render(<Things />);
});
afterEach(async () => {
  cleanup();
  await settled(0);
});

test("the phone's back button closes what's open, the newest first", async () => {
  show(["settings"]);
  await settled(1);
  show(["settings", "sheet"]);
  await settled(2);
  await go(-1, 1);
  expect(open()).toEqual(["settings"]);
  await go(-1, 0);
  expect(open()).toEqual([]);
});

test("closing it on the screen leaves nothing behind for the back button", async () => {
  show(["settings", "sheet"]);
  await settled(2);
  show([]);
  await settled(0);
});

test("one that takes the place of another keeps a single step", async () => {
  show(["settings"]);
  await settled(1);
  const steps = history.length;
  show(["about"]);
  await act(async () => {});
  expect([depth(), history.length]).toEqual([1, steps]);
  await go(-1, 0);
  expect(open()).toEqual([]);
});

test("going forward again opens nothing", async () => {
  show(["settings"]);
  await settled(1);
  await go(-1, 0);
  await go(1, 0);
  expect(open()).toEqual([]);
});

test("something that has to stay open still catches the next try", async () => {
  stuck = true;
  show(["settings"]);
  await settled(1);
  await go(-1, 1);
  stuck = false;
  await go(-1, 0);
  expect(open()).toEqual([]);
});
