import { expect, test } from "vitest";
import { hasChip } from "./gl";

const RENDERER = 7937;
const UNMASKED = 37446;
/** A browser that names what draws, the way Chrome or Safari does. */
const drawnBy = (name: string, open = false) =>
  ({
    RENDERER,
    getExtension: () => (open ? { UNMASKED_RENDERER_WEBGL: UNMASKED } : null),
    getParameter: (what: number) => (what === (open ? UNMASKED : RENDERER) ? name : "WebKit WebGL"),
  }) as unknown as WebGL2RenderingContext;

test("a phone's own graphics chip can draw the valley", () => {
  expect(hasChip(drawnBy("ANGLE (ARM, Mali-G78, OpenGL ES 3.2)", true))).toBe(true);
  expect(hasChip(drawnBy("Apple GPU"))).toBe(true);
});

test("a processor that only pretends to be one can't", () => {
  const chrome = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";
  expect(hasChip(drawnBy(chrome, true))).toBe(false);
  expect(hasChip(drawnBy("llvmpipe (LLVM 19.1, 256 bits)"))).toBe(false);
  expect(hasChip(drawnBy("ANGLE (Microsoft, Microsoft Basic Render Driver)", true))).toBe(false);
});
