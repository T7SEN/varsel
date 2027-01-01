in vec3 vPlace;
uniform vec2 uSize;
out vec4 color;

vec2 waves(vec2 p) {
  float t = uTime;
  float across = soft(vec3(p * vec2(5., 2.2) + vec2(0, -t * .35), t * .22))
    + .5 * soft(vec3(p * vec2(11., 5.) + vec2(t * .1, -t * .6), t * .3 + 4.));
  float along = soft(vec3(p * vec2(4.5, 2.) + vec2(3., -t * .35), t * .2 + 7.))
    + .5 * soft(vec3(p * vec2(10., 4.6) + vec2(-t * .1, -t * .6), t * .3 + 9.));
  return vec2(across, along) - .75;
}

float ground(vec2 p) {
  vec2 map = toMap(p);
  if (map.x < 0. || map.x > 1. || map.y > 1.) return -1.;
  vec2 size = vec2(textureSize(uHeights, 0));
  return textureLod(uHeights, (map * (size - 1.) + .5) / size, 0.).r;
}

// Where a reflected ray meets the ground, or -1 when it reaches the sky.
float reflected(vec3 from, vec3 ray) {
  float t = .12, stride = .12;
  for (int i = 0; i < 18; i++) {
    vec3 p = from + ray * t;
    float above = p.y - ground(p.xz);
    if (above < 0.) {
      float over = t - stride, under = t;
      for (int j = 0; j < 4; j++) {
        float middle = (over + under) * .5;
        vec3 q = from + ray * middle;
        if (q.y < ground(q.xz)) under = middle;
        else over = middle;
      }
      return under;
    }
    stride = max(above * .7, .1 + t * .06);
    t += stride;
    if (t > 24.) break;
  }
  return -1.;
}

void main() {
  float depth = WATER - bank(vPlace.xz);
  if (depth < 0.) discard;
  vec3 ray = vPlace - uEye;
  float t = length(ray);
  ray /= t;
  vec2 wave = waves(vPlace.xz) * exp(-t * .02);
  vec3 n = normalize(vec3(wave.x * .085, 1, wave.y * .13));
  vec3 up = reflect(ray, n);
  up.y = abs(up.y);

  vec3 fog = fogColor(ray);
  float hit = reflected(vPlace, up);
  vec3 seen = hit < 0. ? sky(vPlace, up)
    : mix(vec3(.004, .016, .026), fog, smoothstep(3., 22., t + hit));
  vec3 c = seen * mix(.35, 1., smoothstep(0., .1, depth)) + beams(vPlace, up, hit < 0. ? 60. : hit);
  float shine = .1 + .9 * pow(1. - max(dot(-ray, n), 0.), 3.);
  c = c * shine * 1.25 + vec3(.001, .01, .016);

  c = mix(c, fog, fogAt(vPlace, t) * .85) + beams(uEye, ray, t);
  color = vec4(finish(c, uSize), 1);
}
