// The camera, from `camera.ts`.

uniform vec3 uEye;
uniform mat3 uLook;
uniform vec2 uScale;
uniform float uZoom, uRise;

vec4 onScreen(vec3 place) {
  vec3 c = (place - uEye) * uLook;
  vec2 at = vec2(c.x * uZoom, c.y * uZoom - uRise * c.z) * uScale;
  return vec4(at, c.z * 1.002 - .2, c.z);
}
