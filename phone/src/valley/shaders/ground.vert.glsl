layout(location = 0) in vec3 aPlace;
layout(location = 1) in vec2 aMap;
out vec3 vPlace;
out vec2 vMap;

void main() {
  vPlace = aPlace;
  vMap = aMap;
  gl_Position = onScreen(aPlace);
}
