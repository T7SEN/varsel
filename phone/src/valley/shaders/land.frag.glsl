in vec3 vPlace;
in vec2 vMap;
uniform vec2 uSize;
out vec4 color;

// ground.webp has four gray pictures: moonlight, rock, and the two sides the ground faces.
float pane(vec2 which) {
  vec2 at = (clamp(vMap, .002, .998) + which) * .5;
  return texture(uGround, vec2(at.x, 1. - at.y)).r;
}

void main() {
#ifdef SHORE
  if (vPlace.y < .25 && bank(vPlace.xz) < WATER - .012) discard;
#endif
  vec3 ray = vPlace - uEye;
  float t = length(ray);
  ray /= t;
  float moon = pane(vec2(0));
  float rock = pane(vec2(1, 0));
  vec3 n = vec3(pane(vec2(0, 1)) * 2. - 1., 0, pane(vec2(1, 1)) * 2. - 1.);
  n.y = sqrt(max(1. - dot(n.xz, n.xz), .0025));

  vec3 toBeam = vec3(BEAM_AT.x, 2., BEAM_AT.y) - vPlace;
  float facing = max(dot(n, normalize(toBeam)), 0.);
  vec3 stone = mix(vec3(.035, .05, .062), vec3(.09, .115, .125), rock);
  stone = mix(stone, vec3(.02, .055, .05), smoothstep(.72, .95, n.y) * .8);
  vec3 c = stone * (moon * moon * uMoon + vec3(.03, .075, .12) * (.5 + .5 * n.y))
    + stone * uBeam * facing * uPower * 17. / (4. + length(toBeam.xz) * 1.3)
    + stone * pow(1. - max(dot(n, -ray), 0.), 3.) * vec3(.12, .4, .5);
  // Wet by the river.
  c *= smoothstep(-.2, .02, vPlace.y) * .35 + .65;

  c = mix(c, fogColor(ray), fogAt(vPlace, t)) + beams(uEye, ray, t);
  color = vec4(finish(c, uSize), 1);
}
