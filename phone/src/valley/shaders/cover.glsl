// The dark cover from `covers.ts`, from the top of the screen down.

uniform vec4 uCover[4];
uniform float uCoverAt[4];

vec4 coverAt(float y) {
  vec4 color = uCover[0];
  for (int i = 1; i < 4; i++) {
    float from = uCoverAt[i - 1];
    color = mix(color, uCover[i], clamp((y - from) / max(uCoverAt[i] - from, 1e-4), 0., 1.));
  }
  return color;
}
