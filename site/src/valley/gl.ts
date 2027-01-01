// The few WebGL steps the valley needs.

/**
 * False when the processor does the drawing, which is far too slow here. A browser should say so
 * with `failIfMajorPerformanceCaveat`, but Chrome doesn't for its own.
 */
export function hasChip(g: WebGL2RenderingContext): boolean {
  const open = g.getExtension("WEBGL_debug_renderer_info");
  const name = String(g.getParameter(open?.UNMASKED_RENDERER_WEBGL ?? g.RENDERER));
  return !/swiftshader|llvmpipe|softpipe|basic render|software/i.test(name);
}

export interface Program {
  use: () => void;
  /** Where each of its uniforms is. One the shader doesn't use is missing, and WebGL skips it. */
  at: Record<string, WebGLUniformLocation | null>;
}

/**
 * Chrome can prepare a program in the background. Asking how it went before it's done would hold
 * up the whole window for half a second on a first visit.
 */
async function prepared(g: WebGL2RenderingContext, made: WebGLProgram) {
  const inBackground = g.getExtension("KHR_parallel_shader_compile");
  if (!inBackground) return;
  g.flush();
  while (!g.isContextLost() && !g.getProgramParameter(made, inBackground.COMPLETION_STATUS_KHR)) {
    await new Promise((go) => setTimeout(go, 8));
  }
}

export async function program(
  g: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): Promise<Program> {
  const made = g.createProgram();
  const shaders: WebGLShader[] = [];
  const sources = [
    [g.VERTEX_SHADER, vertex],
    [g.FRAGMENT_SHADER, fragment],
  ] as const;
  for (const [type, source] of sources) {
    const shader = g.createShader(type);
    if (!shader) throw new Error("no shader");
    g.shaderSource(shader, `#version 300 es\n${source}`);
    g.compileShader(shader);
    g.attachShader(made, shader);
    shaders.push(shader);
  }
  g.linkProgram(made);
  await prepared(g, made);
  if (!g.getProgramParameter(made, g.LINK_STATUS)) {
    const why = [...shaders.map((it) => g.getShaderInfoLog(it)), g.getProgramInfoLog(made)];
    throw new Error(why.filter(Boolean).join("\n") || "a program didn't link");
  }
  const at: Program["at"] = {};
  for (let i = 0; i < g.getProgramParameter(made, g.ACTIVE_UNIFORMS); i++) {
    const name = g.getActiveUniform(made, i)?.name;
    if (name) at[name] = g.getUniformLocation(made, name);
  }
  return { use: () => g.useProgram(made), at };
}

function newTexture(g: WebGL2RenderingContext, unit: number, kind: number) {
  g.activeTexture(g.TEXTURE0 + unit);
  g.bindTexture(kind, g.createTexture());
}

/** One of the gray pictures. */
export function picture(g: WebGL2RenderingContext, unit: number, image: ImageBitmap) {
  newTexture(g, unit, g.TEXTURE_2D);
  g.texImage2D(g.TEXTURE_2D, 0, g.R8, g.RED, g.UNSIGNED_BYTE, image);
  g.generateMipmap(g.TEXTURE_2D);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  // The ground is mostly seen from the side.
  const sharp = g.getExtension("EXT_texture_filter_anisotropic");
  if (sharp) g.texParameterf(g.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 4);
}

export function heightMap(
  g: WebGL2RenderingContext,
  unit: number,
  [width, height]: readonly [number, number],
  heights: Float32Array,
) {
  newTexture(g, unit, g.TEXTURE_2D);
  g.texImage2D(g.TEXTURE_2D, 0, g.R16F, width, height, 0, g.RED, g.FLOAT, heights);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
}

/** The noise from `hash` in ground.glsl, because looking it up is faster than working it out. */
export function noise(g: WebGL2RenderingContext, unit: number, size: number) {
  const values = new Uint8Array(size ** 3);
  for (let at = 0; at < values.length; at++) {
    const [x, y, z] = [at % size, Math.floor(at / size) % size, Math.floor(at / size ** 2)];
    let n = Math.imul(x + 100000, 1597334673);
    n ^= Math.imul(y + 100000, 3812015801);
    n ^= Math.imul(z + 100000, 2798796415);
    n = Math.imul(n ^ (n >>> 15), 2246822519);
    n ^= n >>> 13;
    n = Math.imul(n, 3266489917);
    values[at] = ((n ^ (n >>> 16)) >>> 24) & 255;
  }
  newTexture(g, unit, g.TEXTURE_3D);
  g.texImage3D(g.TEXTURE_3D, 0, g.R8, size, size, size, 0, g.RED, g.UNSIGNED_BYTE, values);
  g.texParameteri(g.TEXTURE_3D, g.TEXTURE_MIN_FILTER, g.LINEAR);
}

/** Draws once into a texture and gives back its bytes. */
export function bytes(
  g: WebGL2RenderingContext,
  [width, height]: readonly [number, number],
  draw: () => void,
) {
  const texture = g.createTexture();
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D, texture);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, width, height, 0, g.RGBA, g.UNSIGNED_BYTE, null);
  const target = g.createFramebuffer();
  g.bindFramebuffer(g.FRAMEBUFFER, target);
  g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, texture, 0);
  g.viewport(0, 0, width, height);
  draw();
  const read = new Uint8Array(width * height * 4);
  g.readPixels(0, 0, width, height, g.RGBA, g.UNSIGNED_BYTE, read);
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  g.deleteFramebuffer(target);
  g.deleteTexture(texture);
  return read;
}
