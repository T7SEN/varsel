import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Sheet } from "./Sheet";

const onClose = vi.fn();
const open = () =>
  render(
    <Sheet title="Your lanes" onClose={onClose}>
      {() => <p>Inside</p>}
    </Sheet>,
  );

afterEach(() => {
  cleanup();
  onClose.mockReset();
});

const head = () => screen.getByRole("heading", { name: "Your lanes" });
/** Puts a finger on the top of the sheet and lets go of it lower. */
function pull(by: number, pointerType = "touch") {
  fireEvent.pointerDown(head(), { pointerId: 1, pointerType, clientY: 100 });
  fireEvent.pointerMove(head(), { pointerId: 1, pointerType, clientY: 100 + by });
  const at = screen.getByRole("dialog").style.translate;
  fireEvent.pointerUp(head(), { pointerId: 1, pointerType, clientY: 100 + by });
  return at;
}

test("a sheet says its title at once", () => {
  open();
  expect(document.activeElement).toBe(head());
});

test("pulling a sheet down closes it", () => {
  open();
  expect(pull(90)).toBe("0px 90px");
  expect(onClose).toHaveBeenCalledOnce();
});

test("a short pull, or one up, leaves it open", () => {
  open();
  expect(pull(40)).toBe("0px 40px");
  expect(pull(-60)).toBe("");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog").style.translate).toBe("");
});

test("a mouse doesn't pull a sheet", () => {
  open();
  expect(pull(90, "mouse")).toBe("");
  expect(onClose).not.toHaveBeenCalled();
});

test("what opened inside a sheet goes back before the sheet closes", () => {
  const onBack = vi.fn();
  render(
    <Sheet title="First tree" onBack={onBack} onClose={onClose}>
      {() => <p>Inside</p>}
    </Sheet>,
  );
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  // Escape does the same.
  expect(fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }))).toBe(
    false,
  );
  expect(onBack).toHaveBeenCalledTimes(2);
  expect(onClose).not.toHaveBeenCalled();
});

test("closing a question leaves the sheet it opened on", () => {
  const onAsked = vi.fn();
  render(
    <Sheet title="Your lanes" onBack={onClose} onClose={onClose}>
      {() => (
        <Sheet title="Delete it?" onClose={onAsked}>
          {(close) => <button onClick={close}>Keep it</button>}
        </Sheet>
      )}
    </Sheet>,
  );
  fireEvent(
    screen.getByRole("dialog", { name: "Delete it?" }),
    new Event("cancel", { cancelable: true }),
  );
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(onAsked).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});
