// The shape of the valley. `ground.ts` has some of the same numbers, and ground.webp was made with
// this file, so none of it can change on its own.

precision highp float;
precision highp int;

const float WATER = -.12;
const vec2 HOME = vec2(.25, -1.5);

float hash(vec3 p) {
  uvec3 q = uvec3(ivec3(floor(p)) + 100000) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = q.x ^ q.y ^ q.z;
  n = (n ^ (n >> 15)) * 2246822519u;
  n ^= n >> 13;
  n *= 3266489917u;
  return float(n ^ (n >> 16)) / 4294967295.;
}

vec3 smoothed(vec3 f) {
  return f * f * f * (f * (f * 6. - 15.) + 10.);
}

float noise(vec3 p) {
  vec3 i = floor(p), f = smoothed(p - i);
  return mix(
    mix(
      mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
      mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x),
      f.y),
    mix(
      mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
      mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x),
      f.y),
    f.z);
}

float ridges(vec2 p, int octaves) {
  float size = .55, sum = 0., weight = 1.;
  for (int i = 0; i < octaves; i++) {
    float n = 1. - abs(noise(vec3(p, float(i) * 3.1)) * 2. - 1.);
    n *= n;
    sum += size * n * weight;
    weight = clamp(n * 1.7, 0., 1.);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + 7.3;
    size *= .48;
  }
  return sum;
}

// How far a place is from the middle of the river.
float river(vec2 p) {
  return p.x - sin(p.y * .33 + .6) * .85 * smoothstep(0., 5., p.y) - .25;
}

float height(vec2 p, int octaves) {
  float side = abs(river(p));
  float wall = smoothstep(.35, 4.8, side);
  float h = ridges(p * .23 + 3.7, octaves) * 3.6 * wall * (1. + .05 * p.y);
  return h + wall * side * .16 - .22 * (1. - smoothstep(.25, 1., side)) - .1;
}

// The map of the ground is as wide as the view: x goes across and y away from the camera.
const float NEAREST = .45, SPAN = 80., SPREAD = .66;

vec2 toGround(vec2 map) {
  float far = NEAREST * pow(SPAN, map.y);
  return HOME + vec2((map.x * 2. - 1.) * SPREAD * (far + .9), far);
}

vec2 toMap(vec2 p) {
  float far = max(p.y - HOME.y, NEAREST);
  return vec2((p.x - HOME.x) / (SPREAD * (far + .9)) * .5 + .5, log(far / NEAREST) / log(SPAN));
}
