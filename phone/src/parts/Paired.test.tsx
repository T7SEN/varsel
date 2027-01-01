import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Paired } from "./Paired";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("the check for a new pairing goes away by itself", () => {
  vi.useFakeTimers();
  const { container } = render(<Paired />);
  expect(container.querySelector(".paired")?.getAttribute("aria-hidden")).toBe("true");
  act(() => vi.advanceTimersByTime(2000));
  expect(container.innerHTML).toBe("");
});
