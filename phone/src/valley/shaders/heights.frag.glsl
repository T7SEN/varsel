// Works out the heights once, on the phone. They come back as bytes, which every phone can do.
uniform vec2 uSize;
uniform bool uAlongRiver;
out vec4 color;

void main() {
  vec2 map = (gl_FragCoord.xy - .5) / (uSize - 1.);
  vec2 place = toGround(map);
  if (uAlongRiver) place.x = (map.x - .5) * 2.5 - river(vec2(0, place.y));
  float h = (height(place, uAlongRiver ? 4 : 7) + 1.) / 24.;
  vec3 parts = fract(h * vec3(1, 255, 65025));
  color = vec4(parts - parts.yzz * vec3(1. / 255., 1. / 255., 0), 1);
}
