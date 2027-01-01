// Sparks in the air. The near ones move the most when the phone is tilted.
uniform float uTime, uUnit;
uniform vec3 uFly;
out float vBright;

void main() {
  float i = float(gl_VertexID);
  vec3 own = vec3(hash(vec3(i, 1, 1)), hash(vec3(i, 2, 5)), hash(vec3(i, 7, 3)));
  float far = .9 + mod(pow(own.z, 1.6) * 13. - uFly.z - 1.5, 13.);
  float life = fract(own.y + uTime * (.01 + .014 * own.x));
  vec3 place = vec3(
    uFly.x + (own.x * 2. - 1.) * (.35 + far * .5) + sin(uTime * .35 + i) * .1,
    -.05 + life * (1.1 + far * .42),
    uFly.z + far + cos(uTime * .27 + i * 2.) * .1);
  gl_Position = onScreen(place);
  float blink = .55 + .45 * sin(uTime * (1. + own.z * 2.) + i * 3.);
  vBright = smoothstep(0., .15, life) * smoothstep(1., .7, life) * blink * (.35 + .65 * own.x);
  gl_PointSize = uUnit * clamp(.05 / gl_Position.w, .006, .034) * (.6 + own.x);
}
