in float vBright;
uniform vec3 uBeam;
uniform float uPower;
uniform vec2 uSize;
out vec4 color;

void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float glow = (exp(-d * d * 5.) * .6 + smoothstep(.3, 0., d)) * step(d, 1.);
  float lit = .35 + min(uPower, 1.6) * .45;
  float seen = 1. - coverAt(1. - gl_FragCoord.y / uSize.y).a;
  color = vec4(mix(uBeam, vec3(1), .3) * vBright * lit * glow * seen, 1);
}
