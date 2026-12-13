// Chispas: cada partícula es un cuadrilátero estirado según su velocidad (una estela corta, más
// brillante hacia la cabeza), sumado con mezcla aditiva encima del cuadro. Cantos nítidos: nada de
// halo ni de resplandor alrededor (regla del show: ningún brillo difuso).

export const VS_CHISPAS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec4 iA;   // x, y (norm de pantalla, y abajo), vx, vy (norm/s)
layout(location = 1) in vec4 iB;   // edad 0..1, tamaño (px a 1080), semilla, brillo
layout(location = 2) in vec3 iC;   // color
uniform vec2 uRes;
uniform float uT;
out vec2 vQ;
out vec3 vColor;
void main() {
  int v = gl_VertexID;
  vec2 esq = vec2(float(v & 1), float((v >> 1) & 1)) * 2.0 - 1.0;
  vec2 pos = vec2(iA.x, 1.0 - iA.y) * uRes;
  vec2 vel = vec2(iA.z, -iA.w) * uRes;
  float rapidez = length(vel);
  vec2 dir = rapidez > 0.001 ? vel / rapidez : vec2(0.0, 1.0);
  vec2 nor = vec2(-dir.y, dir.x);
  float esc = uRes.y / 1080.0;
  float edad = iB.x;
  float tam = max(0.8, iB.y * esc * (1.0 - 0.55 * edad));
  float largo = tam + min(rapidez * 0.035, 90.0 * esc);
  // La cabeza queda en la posición; la estela hacia atrás.
  vec2 p = pos - dir * largo * 0.5 + dir * esq.x * (largo * 0.5 + tam) + nor * esq.y * tam * 1.5;
  gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
  vQ = esq;
  float titila = 0.75 + 0.25 * sin(uT * (18.0 + 14.0 * iB.z) + iB.z * 40.0);
  vColor = iC * iB.w * pow(1.0 - edad, 1.6) * titila;
}
`;

export const FS_CHISPAS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vQ;
in vec3 vColor;
uniform float uAlfa;
out vec4 salida;
void main() {
  // Ancho nítido (~1 px de canto) y largo con las puntas cortadas; la intensidad sube hacia la cabeza.
  float a = 1.0 - smoothstep(0.45, 0.75, abs(vQ.y));
  float l = smoothstep(-1.0, -0.8, vQ.x) * (1.0 - smoothstep(0.85, 1.0, vQ.x));
  float i = a * l * (0.35 + 0.65 * smoothstep(-1.0, 0.7, vQ.x));
  salida = vec4(vColor * i * uAlfa, 1.0);
}
`;
