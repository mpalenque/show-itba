// Pedazos de GLSL compartidos por todos los shaders del render.

export const CABECERA = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
`;

// Un triángulo que tapa toda la pantalla, sin buffers (gl_VertexID): drawArrays(TRIANGLES, 0, 3).
export const VS_PANTALLA = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Ruido. Hash sin seno (Dave Hoskins): estable en cualquier GPU, sin los patrones que deja
// fract(sin()) con coordenadas grandes. Ruido de gradiente (con y sin derivadas, Íñigo Quílez) y fbm
// con rotación entre octavas para que no se vea la grilla.
export const RUIDO = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 grad2(vec2 i) {
  // Gradiente unitario en una dirección pseudoaleatoria, SIN trigonometría: en Metal (vía ANGLE)
  // sin/cos son precisos y caros, y este ruido se evalúa decenas de veces por píxel.
  vec2 g = hash22(i) - 0.5;
  return g * inversesqrt(max(dot(g, g), 1e-4));
}
// Seno aproximado (parábola por tramos), para animar puntos en lazos internos: suave y barato.
float senoR(float x) {
  float s = fract(x * 0.15915494 + 0.5) * 2.0 - 1.0;
  return 4.0 * s * (1.0 - abs(s));
}
vec2 senoR(vec2 x) { return vec2(senoR(x.x), senoR(x.y)); }
// Ruido de gradiente 2D en [-1, 1] aprox.
float ruido(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(grad2(i), f);
  float b = dot(grad2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(grad2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(grad2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return 1.4 * (a + u.x * (b - a) + u.y * (c - a) + u.x * u.y * (a - b - c + d));
}
// Igual, con derivadas: .x valor, .yz gradiente (para remolinos sin divergencia y pendientes).
vec3 ruidoD(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = grad2(i), gb = grad2(i + vec2(1.0, 0.0)), gc = grad2(i + vec2(0.0, 1.0)), gd = grad2(i + vec2(1.0, 1.0));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
  vec2 g = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
         + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
  return 1.4 * vec3(v, g);
}
const mat2 ROT = mat2(0.80, 0.60, -0.60, 0.80);
float fbm3(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * ruido(p); p = ROT * p * 2.02 + 17.1; a *= 0.5; }
  return s / 0.875;
}
float fbm4(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * ruido(p); p = ROT * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.9375;
}
float fbm5(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * ruido(p); p = ROT * p * 2.01 + 7.3; a *= 0.5; }
  return s / 0.96875;
}
`;
