// The valley in three dimensions.

import { type Camera, cameraAt } from "./camera";
import cloudsUrl from "./clouds.webp";
import type { ShaderCover } from "./covers";
import { ease } from "./ease";
import { type Program, bytes, heightMap, noise, picture, program } from "./gl";
import { COLUMNS, ROWS, type Tile, buildGround, inView } from "./ground";
import groundUrl from "./ground.webp";
import { Lean, type Where } from "./lean";
import { type Art, LOOKS, type Look } from "./looks";
import cover from "./shaders/cover.glsl?raw";
import groundShape from "./shaders/ground.glsl?raw";
import groundVertex from "./shaders/ground.vert.glsl?raw";
import heightsFragment from "./shaders/heights.frag.glsl?raw";
import landFragment from "./shaders/land.frag.glsl?raw";
import light from "./shaders/light.glsl?raw";
import screenVertex from "./shaders/screen.vert.glsl?raw";
import skyFragment from "./shaders/sky.frag.glsl?raw";
import sparksFragment from "./shaders/sparks.frag.glsl?raw";
import sparksVertex from "./shaders/sparks.vert.glsl?raw";
import view from "./shaders/view.glsl?raw";
import waterFragment from "./shaders/water.frag.glsl?raw";

const GRID = [COLUMNS, ROWS] as const;
/** The riverbank has more detail along the river than across it. */
const BANK = [512, 768] as const;
const SPARKS = 90;
/** How fast a look and the flash of a found match get where they're going. */
const CHANGE = 5;
const FLASH = 4;

/** Which texture is where. */
const GROUND = 0;
const CLOUDS = 1;
const HEIGHTS = 2;
const RIVERBANK = 3;
const NOISE = 4;

export interface Valley {
  /** Changes to another look over about a second. */
  show: (art: Art, cover: ShaderCover) => void;
  /** Is there at once, the way it looks after `time` seconds. */
  jump: (art: Art, cover: ShaderCover, time: number) => void;
  lean: (x: number, y: number) => void;
  /** Lets time pass and draws. With less `flow`, from 0 to 1, the haze and light drift slower. */
  draw: (seconds: number, width: number, height: number, flow?: number) => void;
}

async function load(url: string) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} didn't load`);
  return createImageBitmap(await answer.blob(), { colorSpaceConversion: "none" });
}

export async function buildValley(
  g: WebGL2RenderingContext,
  where: Where = "phone",
): Promise<Valley> {
  const [groundPicture, cloudsPicture] = await Promise.all([load(groundUrl), load(cloudsUrl)]);

  const heights = program(g, screenVertex, `${groundShape}${heightsFragment}`);
  const bake = (size: readonly [number, number], alongRiver: boolean) => {
    const read = bytes(g, size, () => {
      heights.use();
      g.uniform2f(heights.at.uSize ?? null, ...size);
      g.uniform1i(heights.at.uAlongRiver ?? null, alongRiver ? 1 : 0);
      g.drawArrays(g.TRIANGLES, 0, 3);
    });
    return Float32Array.from({ length: read.length / 4 }, (_, at) => {
      const [a = 0, b = 0, c = 0] = read.subarray(at * 4, at * 4 + 3);
      return (a / 255 + b / 65025 + c / 16581375) * 24 - 1;
    });
  };
  const high = bake(GRID, false);
  const bank = bake(BANK, true);
  picture(g, GROUND, groundPicture);
  picture(g, CLOUDS, cloudsPicture);
  heightMap(g, HEIGHTS, GRID, high);
  heightMap(g, RIVERBANK, BANK, bank);
  noise(g, NOISE, 64);
  groundPicture.close();
  cloudsPicture.close();

  const ground = buildGround(high);
  const shape = g.createVertexArray();
  g.bindVertexArray(shape);
  g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, g.createBuffer());
  g.bufferData(g.ELEMENT_ARRAY_BUFFER, ground.index, g.STATIC_DRAW);
  g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
  g.bufferData(g.ARRAY_BUFFER, ground.points, g.STATIC_DRAW);
  g.enableVertexAttribArray(0);
  g.vertexAttribPointer(0, 3, g.FLOAT, false, 20, 0);
  g.enableVertexAttribArray(1);
  g.vertexAttribPointer(1, 2, g.FLOAT, false, 20, 12);
  g.bindVertexArray(null);

  const vertex = `${groundShape}${view}${groundVertex}`;
  const lit = `${groundShape}${cover}${light}${view}`;
  const land = program(g, vertex, `${lit}${landFragment}`);
  // A phone draws ground without holes much faster, so only the riverbank gets them.
  const shore = program(g, vertex, `#define SHORE\n${lit}${landFragment}`);
  const water = program(g, vertex, `${lit}${waterFragment}`);
  const sky = program(g, screenVertex, `${lit}${skyFragment}`);
  const sparks = program(
    g,
    `${groundShape}${view}${sparksVertex}`,
    `precision highp float;\n${cover}${sparksFragment}`,
  );

  let goal: Goal = { ...LOOKS.night, cover: Array(16).fill(0), coverAt: [0, 1, 1, 1] };
  let now = structuredClone(goal);
  let speed = still(goal);
  let shown: Art = "night";
  let flash = 0;
  let flashSpeed = 0;
  let time = 0;
  let spin = 0;
  const lean = new Lean(where);

  function pass(seconds: number, flow: number) {
    time += seconds * flow;
    for (const name of Object.keys(goal) as (keyof Goal)[]) {
      now[name].forEach((value, part) => {
        const [next, faster] = ease(
          value,
          speed[name][part] ?? 0,
          goal[name][part] ?? 0,
          CHANGE,
          seconds,
        );
        now[name][part] = next;
        speed[name][part] = faster;
      });
    }
    [flash, flashSpeed] = ease(flash, flashSpeed, 0, FLASH, seconds);
    lean.pass(seconds);
    spin += seconds * flow * turning();
  }
  const turning = () => 0.006 * (1 + (now.swirl[0] ?? 0) * 1.6);

  function draw(width: number, height: number) {
    const camera = cameraAt(lean.x, lean.y, width, height, where);
    const set = (one: Program) => {
      one.use();
      setView(one, camera);
      setLight(one);
      g.uniform2f(one.at.uSize ?? null, width, height);
    };
    const tiles = (list: Tile[]) => {
      for (const [first, count] of inView(list, camera)) {
        g.drawElements(g.TRIANGLES, count, g.UNSIGNED_INT, first * 4);
      }
    };
    g.viewport(0, 0, width, height);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.depthMask(true);
    g.disable(g.BLEND);
    g.clear(g.DEPTH_BUFFER_BIT);

    // From near to far, so nothing is worked out that something else covers.
    g.bindVertexArray(shape);
    g.enable(g.CULL_FACE);
    set(land);
    tiles(ground.land);
    set(shore);
    tiles(ground.shore);
    set(water);
    g.drawElements(g.TRIANGLES, ground.river.count, g.UNSIGNED_INT, ground.river.first * 4);
    g.disable(g.CULL_FACE);
    g.bindVertexArray(null);
    set(sky);
    g.drawArrays(g.TRIANGLES, 0, 3);

    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE);
    g.depthMask(false);
    set(sparks);
    g.uniform1f(sparks.at.uUnit ?? null, (width * camera.scale[0]) / 2);
    g.drawArrays(g.POINTS, 0, SPARKS);
  }

  function setView({ at }: Program, { eye, look, scale, zoom, rise }: Camera) {
    g.uniform3f(at.uEye ?? null, ...eye);
    g.uniformMatrix3fv(at.uLook ?? null, false, look);
    g.uniform2f(at.uScale ?? null, ...scale);
    g.uniform1f(at.uZoom ?? null, zoom);
    g.uniform1f(at.uRise ?? null, rise);
  }

  function setLight({ at }: Program) {
    // The beam is never quite steady.
    const breath = 1 + 0.05 * Math.sin(time * 0.9) + 0.03 * Math.sin(time * 2.3);
    const inFog = Math.min(Math.min(now.lit[0] ?? 0, 1.2) * breath + flash * 0.4, 1.2);
    g.uniform1f(at.uTime ?? null, time);
    g.uniform1f(at.uSpin ?? null, spin);
    g.uniform1f(at.uPower ?? null, (now.power[0] ?? 0) * breath + flash * 3);
    g.uniform1fv(at.uWide ?? null, now.wide);
    g.uniform1fv(at.uSwirl ?? null, now.swirl);
    g.uniform1fv(at.uGold ?? null, now.gold);
    g.uniform1fv(at.uBroken ?? null, now.broken);
    g.uniform1fv(at.uTwin ?? null, now.twin);
    g.uniform1fv(at.uRings ?? null, now.rings);
    g.uniform3fv(at.uBeam ?? null, now.beam);
    g.uniform3fv(at.uTop ?? null, now.top);
    g.uniform3fv(at.uHorizon ?? null, now.horizon);
    g.uniform3fv(at.uFog ?? null, now.fog);
    g.uniform3fv(
      at.uLitFog ?? null,
      now.fog.map((dark, part) => dark + ((now.litFog[part] ?? 0) - dark) * inFog),
    );
    g.uniform4fv(at["uCover[0]"] ?? null, now.cover);
    g.uniform1fv(at["uCoverAt[0]"] ?? null, now.coverAt);
    g.uniform3fv(at.uMoon ?? null, now.moon);
    g.uniform3fv(at.uCloud ?? null, now.cloud);
    g.uniform3fv(at.uLitCloud ?? null, now.litCloud);
    g.uniform1i(at.uGround ?? null, GROUND);
    g.uniform1i(at.uClouds ?? null, CLOUDS);
    g.uniform1i(at.uHeights ?? null, HEIGHTS);
    g.uniform1i(at.uBank ?? null, RIVERBANK);
    g.uniform1i(at.uNoise ?? null, NOISE);
  }

  return {
    show(art, cover) {
      if (art === "match" && shown !== art) flashSpeed = 11;
      shown = art;
      goal = { ...LOOKS[art], ...cover };
    },
    jump(art, cover, seconds) {
      shown = art;
      goal = { ...LOOKS[art], ...cover };
      now = structuredClone(goal);
      speed = still(goal);
      flash = flashSpeed = 0;
      time = seconds;
      spin = seconds * turning();
    },
    lean: (x, y) => lean.to(x, y),
    draw(seconds, width, height, flow = 1) {
      pass(seconds, flow);
      draw(width, height);
    },
  };
}

type Goal = Look & ShaderCover;

const still = (goal: Goal) =>
  Object.fromEntries(Object.entries(goal).map(([name, parts]) => [name, parts.map(() => 0)])) as {
    [Name in keyof Goal]: number[];
  };
