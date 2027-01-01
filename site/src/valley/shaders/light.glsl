// The light in the valley: the beam, the sky and the fog.

uniform float uTime, uSpin, uDeep, uCalm;
uniform vec3 uBeam, uTop, uHorizon, uFog, uLitFog, uMoon, uCloud, uLitCloud;
uniform float uPower, uWide, uSwirl, uGold, uBroken, uTwin, uRings;
uniform sampler2D uGround, uClouds;
uniform highp sampler2D uHeights, uBank;
uniform highp sampler3D uNoise;

const float PI = 3.14159265;
const float KNEE = .2, MOST = .45;
const vec2 BEAM_AT = vec2(.38, 17.);
const vec3 GOLD = vec3(1., .7, .34);

// The same as `noise`, but looked up.
float soft(vec3 p) {
  vec3 i = floor(p);
  return textureLod(uNoise, (i + smoothed(p - i) + .5) / 64., 0.).r;
}

float mist(vec3 p) {
  return soft(p) * .6 + soft(p * 2.1 + 5.) * .28 + soft(p * 4.3 + 9.) * .12;
}

// Height by the river. This map follows its bends, so it has more detail there.
float bank(vec2 p) {
  return textureLod(uBank, vec2(river(p) / 2.5 + .5, toMap(p).y), 0.).r;
}

// How much light a ray collects within `size` of the beam before it hits something. `reach` is how
// far it goes, `at` is where it's closest to the beam, and `gap` is how close, squared.
float collected(float reach, float at, float gap, float size) {
  float near = inversesqrt(gap + size * size);
  return (atan((reach - at) * near) + atan(at * near)) / PI * size * near;
}

vec3 beam(vec3 from, vec3 ray, float t, vec2 place, vec3 color) {
  float level = max(length(ray.xz), 1e-4);
  vec2 to = from.xz - place, way = ray.xz / level;
  float at = -dot(to, way);
  float gap = max(dot(to, to) - at * at, 0.);
  float reach = t * level;
  float core = collected(reach, at, gap, .095 * uWide);
  float halo = collected(reach, at, gap, .62);
  float air = collected(reach, at, gap, 2.6);

  float y = from.y + ray.y * at / level;
  float aside = dot(place - from.xz, vec2(-way.y, way.x));
  // It rises: haze drifts through the light, and brighter pulses go up.
  float haze = .62 + .62 * mist(vec3(aside * 1.6, y * .55 - uTime * .55, uTime * .12));
  float threads = .75 + .5 * soft(
    vec3(aside * 26. + sin(y * 1.3 - uTime * 1.4) * 2., y * 1.1 - uTime * 2.2, 3.));
  float pulse = 1. + .55 * pow(.5 + .5 * sin(y * .85 - uTime * 1.5), 12.);

  float whole = 1.;
  if (uBroken > .01) {
    float gaps = soft(vec3(y * .9 - uTime * .25, 3., floor(uTime * 7.) * .13));
    float flicker = .55 + .45 * step(.35, hash(vec3(floor(uTime * 11.), 2., 2.)));
    whole = mix(1., smoothstep(.42, .6, gaps) * flicker, uBroken);
  }
  // Around the gaps the glow is only weaker close to the beam.
  float around = mix(1., .62 + .38 * whole * exp(-abs(aside) * 1.1), uBroken);

  vec3 hot = mix(color, vec3(1.), .1 + .12 * uGold);
  vec3 light = hot * core * core * 2.6 * threads * pulse * whole
    + color * halo * mix(.42, .2, uGold) * haze * around
    + color * color * air * mix(.1, .05, uGold) * haze;
  float fade = exp(-max(y, 0.) * mix(.05, .02, uGold));
  return uPower * smoothstep(-.5, .5, y) * fade * light;
}

// Where it meets the river.
vec3 foot(vec3 from, vec3 ray, float t, vec2 place, vec3 color) {
  vec3 to = vec3(place.x, .35, place.y) - from;
  float at = max(dot(to, ray), 0.);
  vec3 off = to - ray * at;
  float gap = dot(off, off);
  float glow = .55 / (gap + .75) + .1 / (sqrt(gap) + .6);
  return color * uPower * smoothstep(at - 6., at + 1., t) * glow;
}

// All the light of the beam that a ray collects on its way to `t`.
vec3 beams(vec3 from, vec3 ray, float t) {
  vec2 apart = vec2(.96 * uTwin, 0);
  vec3 c = beam(from, ray, t, BEAM_AT - apart, uBeam) + foot(from, ray, t, BEAM_AT - apart, uBeam);
  if (uTwin > .01) {
    c += uTwin * beam(from, ray, t, BEAM_AT + apart, GOLD);
    c += uTwin * foot(from, ray, t, BEAM_AT + apart, GOLD);
  }
  return c;
}

vec3 stars(vec2 u, float clouds) {
  vec3 c = vec3(0);
  for (int layer = 0; layer < 2; layer++) {
    vec2 grid = u * (38. + float(layer) * 36.);
    vec2 id = floor(grid);
    if (hash(vec3(id, float(layer) + 2.)) < .93) continue;
    vec2 star = vec2(hash(vec3(id, 5.)), hash(vec3(id, 6.)));
    vec2 spot = .2 + star * .6;
    float d = length(fract(grid) - spot);
    // Its glow ends before its square does, or the square would show.
    vec2 edge = min(spot, 1. - spot);
    float reach = mix(.5, min(edge.x, edge.y), uDeep);
    float size = .0012 + .004 * pow(star.y, 6.);
    float twinkle = .72 + .28 * sin(uTime * (.6 + star.x * 1.7) + star.y * 40.);
    c += size * .9 / (d * d + size) * smoothstep(reach, reach * .4, d) * (.45 + .9 * star.x) * twinkle;
  }
  return c * (1. - clouds) * vec3(.6, .85, 1.);
}

// Circles that spread out from the beam, like the sound of the alert.
vec3 rings(vec3 from, vec2 u) {
  vec3 middle = vec3(BEAM_AT.x, 9.15, BEAM_AT.y) - from;
  float r = length(u - middle.xy / middle.z);
  float sum = .0045 / (r * r + .01);
  for (int i = 0; i < 5; i++) {
    float age = float(i) + fract(uTime * .22);
    float line = .004 / (abs(r - .03 - age * .115) + .003);
    sum += line * exp(-age * .52) * smoothstep(0., .6, age) * smoothstep(5., 4., age);
  }
  return uBeam * uRings * sum * .75;
}

vec3 sky(vec3 from, vec3 ray) {
  vec3 c = mix(uHorizon, uTop, pow(clamp(ray.y * 1.9 + .05, 0., 1.), .55));
  if (ray.z < .05) return c;
  vec2 u = ray.xy / ray.z;
  vec2 q = u - vec2(.007, .42);
  float r = length(q);
  float turn = uSwirl / (r + .25) + uSpin;
  vec2 turned = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * q;
  vec2 at = clamp(turned / 1.4 * .5 + .5, .004, .996);
  // Two pictures side by side: where the clouds are, and how thick they are.
  float cover = texture(uClouds, vec2(at.x * .5, 1. - at.y)).r;
  float thick = texture(uClouds, vec2(at.x * .5 + .5, 1. - at.y)).r;
  vec3 lit = mix(uCloud, uLitCloud, exp(-r * mix(2.4, 2.6, uGold)));
  c = mix(c, lit * (.55 + 1.3 * thick), cover * .82);
  c += stars(u, cover) * smoothstep(.05, .4, ray.y);
  if (uRings > .01) c += rings(from, u);
  return c;
}

vec3 fogColor(vec3 ray) {
  return mix(uFog, uLitFog, exp(-abs(ray.x) * 4.));
}

// How much fog there is on the way to a place: some everywhere, and drifting mist near the ground.
float fogAt(vec3 place, float t) {
  float low = exp(-max(place.y, 0.) * 1.5) * (1. - exp(-t * .1));
  vec3 drift = vec3(uTime * .05, 0., -uTime * .1);
  float all = 1. - exp(-pow(t * .062, 1.9));
  return clamp(all + low * .75 * (.45 + mist(place * vec3(.9, 1.8, .9) + drift)), 0., 1.);
}

// From light to the color on the screen. A bit of noise hides the steps between dark colors.
vec3 finish(vec3 c, vec2 size) {
  vec2 q = gl_FragCoord.xy / size;
  vec4 cover = coverAt(1. - q.y);
  // Most of the cover takes away light before the colors are worked out, so they don't turn gray.
  c *= 1. - cover.a * .8 * uDeep;
  cover *= 1. - .5 * uDeep;
  c = clamp((c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14), 0., 1.);
  c = pow(c, vec3(1. / 2.2));
  c *= mix(.72, 1., pow(16. * q.x * q.y * (1. - q.x) * (1. - q.y), .22));
  c = c * (1. - cover.a) + cover.rgb;
  // Nothing behind text gets brighter than `MOST`, and the text's own shadow does the rest. Up to `KNEE` it all stays as it is.
  float bright = dot(c, vec3(.2126, .7152, .0722));
  float held = KNEE + (MOST - KNEE) * (1. - exp(-max(bright - KNEE, 0.) / (MOST - KNEE)));
  float less = uCalm * (1. - min(held / max(bright, 1e-3), 1.));
  c *= 1. - less;
  // The light takes on the color of the haze it shines through, or it would look gray.
  vec3 haze = pow(uLitFog, vec3(1. / 2.2));
  haze *= dot(c, vec3(.2126, .7152, .0722)) / dot(haze, vec3(.2126, .7152, .0722));
  c = mix(c, haze, smoothstep(0., .4, less) * .5);
  return c + (hash(vec3(gl_FragCoord.xy, 7.)) - .5) * .016;
}
