// Las capas generadas: la horizontal blanco y negro y los cuatro elementos (Fuego, Agua, Tierra,
// Aire). Cada una se dibuja a su propio destino (FBO) que cubre toda la pantalla; la composición
// después las mezcla con la costura, las ranuras de los golpes y la llamada.
//
// Uniformes comunes: uRes (px del destino), uAsp (ancho/alto de la PANTALLA, para que nada se
// estire), uT (tiempo propio del elemento: corre más rápido con la energía), uEnergia (0..1).
// Coordenadas: uv 0..1 con y hacia ARRIBA (convención GL); p = centrado e isótropo.
import { CABECERA, RUIDO } from './comun.js';

const ENTRADA = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uAsp;
uniform float uT;
uniform float uEnergia;
${RUIDO}
`;

// ── Horizontal: ESTRICTAMENTE blanco y negro ────────────────────────────────────────────────────
// 'linea': fondo negro y una línea blanca a la altura pedida, apenas orgánica, con un halo que late
// con el grave. 'horizonte': blanco arriba, negro abajo, borde suave con la misma ondulación.
export const FS_HORIZONTAL = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uT;
uniform float uAltura;   // 0 abajo .. 1 arriba (= y GL)
uniform float uGrosor;   // fracción del alto
uniform float uPulso;    // 0..1
uniform float uEstilo;   // 0 línea, 1 horizonte
${RUIDO}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  float x = uv.x * asp;
  // Ondula MUY poco: unos pocos px a 1080, lento. Se tiene que leer como una recta viva.
  float ond = 0.0021 * ruido(vec2(x * 1.15, uT * 0.11)) + 0.0006 * ruido(vec2(x * 5.3 + 3.0, uT * 0.33));
  float y0 = uAltura + ond;
  float dy = (uv.y - y0) * uRes.y;                         // px con signo
  float mitad = max(0.6, uGrosor * uRes.y * 0.5) * (1.0 + 0.10 * ruido(vec2(x * 2.7, uT * 0.17)));
  float c;
  if (uEstilo < 0.5) {
    float ady = abs(dy);
    float nucleo = 1.0 - smoothstep(mitad - 0.7, mitad + 0.7, ady);
    // Halo en dos escalas: uno pegado (le da cuerpo) y uno ancho muy tenue (aire alrededor).
    float pulso = 0.55 + 0.45 * uPulso;
    float halo = exp(-ady / (mitad * 2.2 + 2.0)) * 0.42 * pulso
               + exp(-pow(ady / (uRes.y * 0.05), 2.0)) * 0.10 * pulso
               + exp(-pow(ady / (uRes.y * 0.20), 2.0)) * 0.025 * uPulso;
    c = nucleo + halo * (1.0 - nucleo);
  } else {
    float borde = mitad * 2.0 + 1.0;
    c = smoothstep(-borde, borde, dy);
    c += exp(-abs(dy) / (borde * 2.5)) * 0.12 * uPulso * (1.0 - c);
    // El blanco de arriba no es plano: respira apenas (sigue siendo gris puro).
    c *= 1.0 - 0.06 * smoothstep(0.0, 1.0, uv.y - y0) * (0.5 + 0.5 * ruido(vec2(x * 0.8, uv.y * 1.5 + uT * 0.05)));
  }
  // Grano fílmico sutil: más en lo claro, casi nada en el negro (negro = sin luz en el proyector).
  float g = hash13(vec3(gl_FragCoord.xy, floor(uT * 24.0))) - 0.5;
  c += g * (0.006 + 0.07 * c);
  salida = vec4(vec3(clamp(c, 0.0, 1.0)), 1.0);
}
`;

// ── e0 Fuego ────────────────────────────────────────────────────────────────────────────────────
// Un muro de fuego lento: fbm con dominio deformado que sube, lenguas finas (crestas del ruido) y
// algunas brasas. Rampa de cuerpo negro: negro → rojo → naranja → amarillo → blanco.
export const FS_FUEGO = /* glsl */ `${ENTRADA}
vec3 paleta(float h) {
  h = clamp(h, 0.0, 1.0);
  vec3 c = mix(vec3(0.0), vec3(0.30, 0.015, 0.005), smoothstep(0.02, 0.22, h));
  c = mix(c, vec3(0.78, 0.10, 0.015), smoothstep(0.18, 0.42, h));
  c = mix(c, vec3(1.00, 0.42, 0.04), smoothstep(0.38, 0.64, h));
  c = mix(c, vec3(1.00, 0.76, 0.28), smoothstep(0.60, 0.84, h));
  c = mix(c, vec3(1.00, 0.97, 0.86), smoothstep(0.82, 1.00, h));
  return c;
}
float brasas(vec2 p, float t) {
  float s = 0.0;
  for (int k = 0; k < 2; k++) {
    float fk = float(k);
    vec2 q = p * (7.0 + fk * 5.0);
    q.y -= t * (0.55 + 0.35 * fk);
    q.x += 0.35 * sin(q.y * 0.55 + fk * 2.0 + t * 0.3);
    vec2 id = floor(q), f = fract(q) - 0.5;
    float h = hash12(id + fk * 37.0);
    if (h > 0.82) {
      vec2 o = (hash22(id + 3.1) - 0.5) * 0.6;
      float d = length(f - o);
      float vive = 0.5 + 0.5 * sin(t * (3.0 + 4.0 * h) + h * 50.0);
      s += smoothstep(0.075, 0.0, d) * vive * (0.6 + 0.4 * fk);
    }
  }
  return s;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT * 0.42;
  // Estirado en vertical: llamas, no nubes.
  vec2 q = p * vec2(1.7, 0.95) * 1.9;
  vec2 w = vec2(fbm4(q * 0.9 + vec2(0.0, -t * 0.9)),
                fbm4(q * 1.1 + vec2(5.2, -t * 1.3)));
  vec2 r = q + 1.35 * w + vec2(0.0, -t * 1.6);
  float f = fbm5(r);
  // Crestas finas: lenguas que se separan del cuerpo.
  float cresta = 1.0 - abs(ruido(r * 1.6 + vec2(0.0, -t * 0.8)));
  cresta = pow(cresta, 7.0);
  float alt = uv.y;                                        // 0 abajo, 1 arriba
  float base = mix(0.86, 0.20, smoothstep(0.0, 1.0, alt)); // más caliente abajo, pero llena todo
  float calor = (f * 0.55 + 0.5) * 1.05 + base - 0.62;
  calor += cresta * 0.22 * (1.0 - alt * 0.5);
  calor *= 1.0 + 0.35 * uEnergia;
  calor = clamp(calor, 0.0, 1.2);
  vec3 col = paleta(pow(calor, 1.25));
  // Humo rojo oscuro arriba para que lo frío no sea negro plano.
  col += vec3(0.09, 0.012, 0.004) * smoothstep(0.35, 1.0, alt) * (0.6 + 0.4 * fbm3(p * 2.0 + vec2(0.0, -t * 0.5)));
  col += vec3(1.0, 0.55, 0.15) * brasas(p, uT) * (0.55 + 0.45 * uEnergia);
  col *= 1.0 + 0.25 * uEnergia;
  salida = vec4(col, 1.0);
}
`;

// ── e1 Agua ─────────────────────────────────────────────────────────────────────────────────────
// Bajo el agua: azul profundo, una red de cáusticas que se mueve (más fuerte cerca de la superficie,
// con un poco de dispersión de color), rayos de luz desde arriba y una ondulación lenta de todo.
export const FS_AGUA = /* glsl */ `${ENTRADA}
// Cáusticas: bordes de un Voronoi con puntos que giran y dominio deformado. exp(-borde) da líneas
// finas y brillantes con caída suave, que es como se ve la luz concentrada en el fondo.
float causticas(vec2 p, float t) {
  p += 0.42 * vec2(ruido(p * 0.45 + vec2(t * 0.11, 0.0)), ruido(p * 0.45 + vec2(5.0, t * 0.09)));
  vec2 n = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 h = hash22(n + g);
    vec2 o = 0.5 + 0.42 * senoR(t * (0.5 + 0.6 * h.yx) + 6.2831 * h);
    vec2 r = g + o - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  float borde = sqrt(d2) - sqrt(d1);
  return exp(-borde * 17.0) * 0.82 + exp(-borde * 4.5) * 0.18;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT;
  vec2 o = vec2(ruido(p * 1.3 + vec2(t * 0.05, 0.0)), ruido(p * 1.3 + vec2(4.0, t * 0.045)));
  vec2 pw = p + 0.02 * o;
  float prof = 1.0 - uv.y;                                 // 0 superficie (arriba) .. 1 fondo
  vec3 col = mix(vec3(0.02, 0.15, 0.28), vec3(0.002, 0.012, 0.045), smoothstep(0.0, 1.0, prof));
  col += vec3(0.0, 0.035, 0.06) * (0.5 + 0.5 * fbm3(pw * 1.1 + vec2(0.0, t * 0.025)));
  // Dos redes a distinta escala; la grande con dispersión (R y B corridos).
  float tc = t * 0.42;
  vec2 cq = pw * 4.3;
  vec2 dsp = vec2(0.010, 0.004);
  float aR = causticas(cq + dsp, tc), aG = causticas(cq, tc), aB = causticas(cq - dsp, tc);
  float b = causticas(pw * 7.1 + 11.0, tc * 1.25 + 3.0);
  vec3 caus = vec3(aR, aG, aB) * 0.8 + b * 0.32 + vec3(aG * b) * 1.1;
  float cerca = mix(1.0, 0.18, smoothstep(0.0, 1.0, prof));
  // Las cáusticas se ven más en unas zonas que en otras (como sobre un fondo irregular).
  float zonas = 0.35 + 0.65 * smoothstep(-0.45, 0.45, fbm3(pw * 0.9 + vec2(t * 0.02, 3.0)));
  col += caus * vec3(0.30, 0.68, 0.86) * cerca * zonas * (0.9 + 0.7 * uEnergia);
  // Rayos de luz en abanico desde un punto por encima de la pantalla, que se mecen despacio.
  vec2 fuente = vec2(0.3 * sin(t * 0.027), 1.0);
  vec2 d = p - fuente;
  float ang = atan(d.x, -d.y);
  float rayo = 0.6 * ruido(vec2(ang * 13.0, t * 0.05)) + 0.4 * ruido(vec2(ang * 37.0 + 4.0, t * 0.09));
  rayo = smoothstep(-0.15, 0.75, rayo);
  rayo *= 0.6 + 0.4 * ruido(vec2(ang * 5.0 - 2.0, p.y * 1.5 + t * 0.04));
  float caida = pow(1.0 - prof, 1.25);
  col += vec3(0.28, 0.58, 0.78) * rayo * caida * 0.30 * (1.0 + 0.5 * uEnergia);
  // Partículas en suspensión, pocas y tenues.
  vec2 g = pw * 24.0 + vec2(t * 0.05, t * 0.10);
  vec2 gid = floor(g);
  if (hash12(gid) > 0.94) {
    vec2 gf = fract(g) - 0.5 - (hash22(gid) - 0.5) * 0.5;
    col += vec3(0.4, 0.65, 0.75) * smoothstep(0.06, 0.0, length(gf)) * 0.3 * (0.3 + 0.7 * cerca);
  }
  col *= 1.0 + 0.18 * uEnergia;
  salida = vec4(col, 1.0);
}
`;

// ── e2 Tierra ───────────────────────────────────────────────────────────────────────────────────
// Arenisca estratificada vista desde arriba (como "The Wave" de Arizona): capas finas de sedimento
// que se curvan siguiendo el relieve, cada una con su tono (ocre, siena, crema, sombra), con verde
// oscuro en los bajos y algunas grietas tipo Voronoi. Luz rasante cálida que gira muy despacio y
// una deriva lenta, como un plano aéreo. La normal sale de diferencias finitas de la altura.
export const FS_TIERRA = /* glsl */ `${ENTRADA}
// Distancia al borde de un Voronoi (Quílez), para las grietas.
float grieta(vec2 p) {
  vec2 n = floor(p), f = fract(p);
  vec2 mg = vec2(0.0), mr = vec2(0.0);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; }
  }
  md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = mg + vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    vec2 dr = r - mr;
    if (dot(dr, dr) > 0.00001) md = min(md, dot(0.5 * (mr + r), normalize(dr)));
  }
  return md;
}
// El campo que ordena los estratos: dunas grandes deformadas. La deformación w varía muy lento, así
// que se calcula una vez por píxel y se reusa en las tres muestras de la normal.
vec2 deformacion(vec2 q) { return vec2(fbm3(q * 0.55 + 1.3), fbm3(q * 0.55 + vec2(7.1, 2.9))); }
// Altura: la duna + escalones finos donde cambia de estrato (las capas "asoman").
float altura(vec2 q, vec2 w, out float s) {
  float h = fbm3(q * 0.8 + w * 1.4);
  s = q.y * 0.9 + h * 2.6;
  float e = s * 11.0;
  float esc = (floor(e) + smoothstep(0.7, 1.0, fract(e))) / 11.0;
  return h * 0.30 + esc * 0.035;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT;
  vec2 q = p * 1.25 + vec2(t * 0.011, t * 0.004);
  float s, sx, sy;
  float e = 1.5 / uRes.y;
  vec2 w = deformacion(q);
  float h = altura(q, w, s);
  float hx = altura(q + vec2(e, 0.0), w, sx);
  float hy = altura(q + vec2(0.0, e), w, sy);
  vec3 n = normalize(vec3(-(hx - h) / e, -(hy - h) / e, 1.6));
  float ang = 2.5 + 0.5 * sin(t * 0.035);
  vec3 L = normalize(vec3(cos(ang), sin(ang), 0.6));
  float dif = clamp(dot(n, L), 0.0, 1.0);
  // Color de cada estrato: paleta cíclica + un tono propio por capa.
  float capa = floor(s * 11.0);
  float hc = hash12(vec2(capa, 3.7));
  vec3 ocre = vec3(0.82, 0.54, 0.24), siena = vec3(0.70, 0.31, 0.12), crema = vec3(0.90, 0.77, 0.56), sombra = vec3(0.38, 0.23, 0.12);
  float c4 = fract(s * 1.15);
  vec3 alb = mix(ocre, siena, smoothstep(0.05, 0.3, c4));
  alb = mix(alb, crema, smoothstep(0.3, 0.55, c4));
  alb = mix(alb, sombra, smoothstep(0.55, 0.8, c4));
  alb = mix(alb, ocre, smoothstep(0.8, 1.0, c4));
  alb *= 0.82 + 0.3 * hc;
  // Línea oscura fina en el borde de cada capa (el canto del estrato).
  float fe = fract(s * 11.0);
  alb *= 1.0 - 0.28 * (1.0 - smoothstep(0.0, 0.05, fe)) - 0.10 * smoothstep(0.93, 1.0, fe);
  // Grano de la piedra.
  alb *= 0.9 + 0.16 * fbm3(q * vec2(9.0, 30.0) + capa);
  // Verde oscuro en los bajos (humedad, líquenes).
  float bajo = smoothstep(0.05, -0.35, h);
  alb = mix(alb, vec3(0.15, 0.20, 0.10), bajo * 0.75);
  vec3 col = alb * (0.16 + 1.05 * dif) + vec3(0.02, 0.025, 0.04) * (1.0 - dif);
  // Grietas: pocas, finas, sólo en algunas zonas.
  float zona = smoothstep(0.05, 0.45, fbm3(q * 0.9 + 4.0));
  float g = grieta(q * 3.0 + 0.6 * vec2(ruido(q * 1.6), ruido(q * 1.6 + 5.0)));
  col *= 1.0 - zona * 0.65 * (1.0 - smoothstep(0.004, 0.022, g));
  col += vec3(1.0, 0.8, 0.55) * zona * 0.06 * (smoothstep(0.02, 0.035, g) - smoothstep(0.035, 0.06, g)) * dif;
  col *= 1.0 + 0.35 * uEnergia;
  salida = vec4(col, 1.0);
}
`;

// ── e3 Aire ─────────────────────────────────────────────────────────────────────────────────────
// Cielo celeste pálido / lila con capas de nubes que fluyen en horizontal (paralaje: las de
// adelante van más rápido), sombreadas hacia la luz, y unos pocos hilos de viento.
export const FS_AIRE = /* glsl */ `${ENTRADA}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT;
  vec3 col = mix(vec3(0.80, 0.72, 0.90), vec3(0.30, 0.55, 0.88), smoothstep(-0.05, 1.05, uv.y));
  col += vec3(0.05, 0.03, 0.0) * smoothstep(0.5, 0.0, uv.y);   // calidez muy leve abajo
  // Una sola deformación lenta, compartida por las tres capas (cada una la lee a su escala).
  vec2 q0 = p * vec2(0.75, 1.7);
  vec2 w = vec2(fbm3(q0 * 0.8 + vec2(t * 0.010, 1.7)), fbm3(q0 * 0.8 + vec2(3.1, -t * 0.008)));
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float esc = 0.9 + fk * 0.45;
    vec2 q = q0 * esc + vec2(t * (0.030 + 0.028 * fk), fk * 4.7);
    vec2 r = q + w * (0.65 + 0.2 * fk) + vec2(fk * 1.3, -fk * 0.7);
    float d = k == 2 ? fbm5(r) : fbm4(r);
    float d2 = fbm3(r + vec2(-0.10, 0.08));                 // hacia la luz (arriba a la izquierda)
    float dens = smoothstep(-0.08 + 0.06 * fk, 0.30, d);
    float luz = clamp(0.5 + (d - d2) * 4.0, 0.0, 1.0);
    vec3 sombra = mix(vec3(0.62, 0.56, 0.82), vec3(0.58, 0.64, 0.86), fk * 0.5);
    vec3 nube = mix(sombra, vec3(1.0, 0.99, 0.985), luz);
    col = mix(col, nube, dens * (0.70 + 0.12 * fk));
  }
  // Hilos de viento: pocos, finos, por tramos.
  float h1 = ruido(vec2(p.x * 0.5 - t * 0.20, p.y * 7.0));
  float h2 = ruido(vec2(p.x * 0.35 - t * 0.14, p.y * 4.0 + 9.0));
  float tramo = smoothstep(0.0, 0.6, ruido(vec2(p.x * 0.8 - t * 0.25, p.y * 2.0 + 3.0)));
  float hilos = (pow(1.0 - abs(h1), 30.0) + 0.7 * pow(1.0 - abs(h2), 40.0)) * tramo;
  col += vec3(1.0) * hilos * 0.16 * (1.0 + uEnergia);
  col *= 1.0 + 0.10 * uEnergia;
  salida = vec4(col, 1.0);
}
`;

// Respaldo si un shader de elemento no compila en esta GPU: un degradé del color del elemento que
// se mueve lento. Mejor eso que un agujero negro en pleno show.
export const FS_RESPALDO = /* glsl */ `${ENTRADA}
uniform vec3 uColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float n = 0.5 + 0.5 * sin(uv.x * 3.0 + uT * 0.3) * sin(uv.y * 2.0 - uT * 0.2);
  salida = vec4(uColor * (0.35 + 0.65 * n), 1.0);
}
`;
