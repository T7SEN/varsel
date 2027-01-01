uniform vec2 uSize;
out vec4 color;

void main() {
  vec2 at = (gl_FragCoord.xy / uSize * 2. - 1.) / uScale;
  vec3 ray = normalize(uLook * vec3(at.x / uZoom, (at.y + uRise) / uZoom, 1));
  color = vec4(finish(sky(uEye, ray) + beams(uEye, ray, 60.), uSize), 1);
}
