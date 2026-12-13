// Las capas generadas: la horizontal blanco y negro y los cuatro elementos (Fuego, Agua, Tierra,
// Aire). Cada una se dibuja a su propio destino (FBO) que cubre toda la pantalla; la composición
// después las reparte con los territorios (y las mezcla donde se superponen), las ranuras de los
// golpes y la llamada. Fuego y Agua son los protagonistas de la escaleta (enormes, en color, en una
// pantalla LED): tienen que leerse de lejos como fuego y como agua, sin ningún brillo agregado.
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
// 'linea': fondo negro y una línea blanca nítida a la altura pedida, apenas orgánica (sin halo).
// 'horizonte': blanco arriba, negro abajo, borde nítido con la misma ondulación.
// uDespliegue: la línea crece desde el centro; sólo se ve donde |x − 0.5| < 0.5·despliegue, con las
// puntas nítidas y apenas redondeadas.
export const FS_HORIZONTAL = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uT;
uniform float uAltura;   // 0 abajo .. 1 arriba (= y GL)
uniform float uGrosor;   // fracción del alto
uniform float uPulso;    // 0..1
uniform float uEstilo;   // 0 línea, 1 horizonte
uniform float uDespliegue; // 0..1: medio ancho visible / 0.5
${RUIDO}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  float x = uv.x * asp;
  // Ondula MUY poco: unos pocos px a 1080, lento. Se tiene que leer como una recta viva.
  float ond = 0.0021 * ruido(vec2(x * 1.15, uT * 0.11)) + 0.0006 * ruido(vec2(x * 5.3 + 3.0, uT * 0.33));
  // La línea nunca se sale de la pantalla: con el fader al tope (o abajo de todo) quedaba media línea
  // afuera (se veía de la mitad del grosor, cortada contra el borde). El recorrido va de margen a
  // 1 − margen (medio grosor + la ondulación + 1.5 px). El horizonte sí va de borde a borde.
  float marg = uGrosor * 0.55 + 0.003 + 1.5 / uRes.y;
  float y0 = (uEstilo < 0.5 ? mix(marg, 1.0 - marg, uAltura) : uAltura) + ond;
  float dy = (uv.y - y0) * uRes.y;                         // px con signo
  float mitad = max(0.6, uGrosor * uRes.y * 0.5) * (1.0 + 0.10 * ruido(vec2(x * 2.7, uT * 0.17)));
  // Despliegue: px más allá de la punta (> 0 afuera). La punta se redondea apenas: cerca del canto
  // de arriba y de abajo de la línea retrocede un poco (un cuarto de su grosor como mucho).
  float ady = abs(dy);
  float fuera = (abs(uv.x - 0.5) - 0.5 * uDespliegue) * uRes.x;
  float r = clamp(ady / max(mitad, 0.6), 0.0, 1.0);
  fuera += mitad * 0.5 * (1.0 - sqrt(max(0.0, 1.0 - r * r)));
  float largo = uDespliegue >= 0.9995 ? 1.0 : (uDespliegue <= 0.0005 ? 0.0 : 1.0 - smoothstep(-0.6, 0.6, fuera));
  float c;
  if (uEstilo < 0.5) {
    c = 1.0 - smoothstep(mitad - 0.7, mitad + 0.7, ady);   // sólo la línea: nada de halo
  } else {
    c = smoothstep(-0.8, 0.8, dy);                          // borde nítido, sin halo
    // El blanco de arriba no es plano: respira apenas (sigue siendo gris puro).
    c *= 1.0 - 0.06 * smoothstep(0.0, 1.0, uv.y - y0) * (0.5 + 0.5 * ruido(vec2(x * 0.8, uv.y * 1.5 + uT * 0.05)));
    // En el horizonte el blanco también crece desde el centro (sin redondeo: es un plano).
    largo = uDespliegue >= 0.9995 ? 1.0 : (uDespliegue <= 0.0005 ? 0.0 : 1.0 - smoothstep(-0.6, 0.6, (abs(uv.x - 0.5) - 0.5 * uDespliegue) * uRes.x));
  }
  c *= largo;
  // Grano fílmico sutil: más en lo claro, casi nada en el negro (negro = sin luz en el proyector).
  float g = hash13(vec3(gl_FragCoord.xy, floor(uT * 24.0))) - 0.5;
  c += g * (0.006 + 0.07 * c);
  salida = vec4(vec3(clamp(c, 0.0, 1.0)), 1.0);
}
`;

// ── e0 Fuego ────────────────────────────────────────────────────────────────────────────────────
// Un muro de llamas que sube y llena la pantalla (también un territorio angosto tiene que verse como
// fuego): lenguas verticales con huecos oscuros entre ellas, más calientes abajo, con puntas rojas que
// se cortan. El ruido avanza hacia abajo en el espacio (las llamas suben), con el dominio deformado
// por otro ruido más lento (el bamboleo), una parte "crestada" (1 − |ruido|) que da los bordes
// recortados de las lenguas y un detalle fino que los deshilacha. Rampa de cuerpo negro: negro → rojo
// → naranja → amarillo → amarillo pálido. Sin brasas, sin halo: nada de brillo agregado.
export const FS_FUEGO = /* glsl */ `${ENTRADA}
vec3 paleta(float h) {
  h = clamp(h, 0.0, 1.0);
  vec3 c = mix(vec3(0.0), vec3(0.30, 0.018, 0.005), smoothstep(0.03, 0.20, h));
  c = mix(c, vec3(0.78, 0.10, 0.012), smoothstep(0.17, 0.40, h));
  c = mix(c, vec3(1.00, 0.36, 0.03), smoothstep(0.36, 0.60, h));
  c = mix(c, vec3(1.00, 0.62, 0.12), smoothstep(0.56, 0.80, h));
  c = mix(c, vec3(1.00, 0.86, 0.46), smoothstep(0.80, 1.00, h));
  return c;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT;
  float alt = uv.y;                                         // 0 abajo, 1 arriba
  // Más apretado en x que en y: lenguas, no nubes.
  vec2 q = vec2(p.x * 3.8, p.y * 1.6);
  // Bamboleo lento (las llamas se mecen) y el cuerpo que sube rápido.
  vec2 w = vec2(fbm3(q * 0.5 + vec2(0.0, -t * 0.45)), fbm3(q * 0.5 + vec2(3.7, -t * 0.57)));
  vec2 r = q + vec2(1.05, 0.55) * w + vec2(0.0, -t * 1.75);
  float n = fbm5(r);
  // Detalle que sube más rápido (las lenguas chicas que se desprenden) y uno más fino todavía, que
  // deshilacha los bordes: sin él el fuego se ve fuera de foco en una pantalla grande.
  float d = fbm3(r * 2.3 + vec2(0.0, -t * 1.2) + 9.0);
  float d2 = ruido(vec2(r.x * 6.5, r.y * 3.2) + vec2(0.0, -t * 2.6) + w * 1.5);
  // Lenguas: crestas del ruido estiradas hacia arriba (bordes recortados).
  float lengua = 1.0 - abs(ruido(vec2(r.x * 1.25, r.y * 0.5) + w * 0.5));
  lengua *= lengua;
  // El calor: cae poco con la altura (es un muro de fuego: hay llamas en toda la pantalla, también
  // arriba) y el ruido lo talla en lenguas con huecos oscuros entre ellas.
  float calor = 0.66 - 0.58 * alt + 1.50 * n + 0.42 * d * (1.0 - 0.3 * alt) + 0.36 * (lengua - 0.4) + 0.16 * d2;
  // Parpadeo grande y lento (todo el muro respira, como una fogata).
  calor += 0.06 * ruido(vec2(p.x * 0.7, t * 0.9));
  calor *= 1.0 + 0.30 * uEnergia;
  // Rodilla suave arriba: lo muy caliente sigue teniendo dibujo (amarillo → naranja) en vez de
  // quedar en una mancha blanca pareja; abajo, pendiente fuerte (las lenguas se cortan nítidas).
  float c0 = max(calor * 1.25 - 0.08, 0.0);
  float h = c0 < 0.6 ? c0 : 0.6 + 0.4 * (1.0 - exp(-(c0 - 0.6) * 2.2));
  vec3 col = paleta(h);
  // Humo rojo muy oscuro arriba, para que lo frío no sea un negro plano.
  col += vec3(0.10, 0.013, 0.004) * smoothstep(0.30, 1.0, alt) * (0.55 + 0.45 * fbm3(p * 1.8 + vec2(0.0, -t * 0.35)));
  col *= 1.0 + 0.20 * uEnergia;
  salida = vec4(col, 1.0);
}
`;

// ── e1 Agua ─────────────────────────────────────────────────────────────────────────────────────
// Agua clara que corre: turquesa arriba, azul hondo abajo, manchas más claras y más oscuras (como un
// fondo irregular visto a través del agua), una red de cáusticas de líneas finas y nítidas que se
// mueve y ondula, y vetas de corriente que la cruzan hacia la derecha. Todo pasa por una refracción
// que fluye (la superficie). Sin rayos de luz ni brillos con halo: las cáusticas son líneas, no luces.
export const FS_AGUA = /* glsl */ `${ENTRADA}
// Cáusticas: bordes de un Voronoi con puntos que se mueven y el dominio deformado (celdas curvas,
// como las de la luz en el fondo de una pileta). Devuelve 1 sobre la línea, 0 lejos; el canto de la
// línea es nítido (~1.5 px de transición, por la derivada de pantalla) y no hay nada afuera de su
// grosor (nada de halo).
float causticas(vec2 p, float t, float grosor) {
  p += 0.55 * vec2(ruido(p * 0.37 + vec2(t * 0.10, 0.0)), ruido(p * 0.37 + vec2(5.0, t * 0.08)));
  vec2 n = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 h = hash22(n + g);
    vec2 o = 0.5 + 0.42 * senoR(t * (0.45 + 0.5 * h.yx) + 6.2831 * h);
    vec2 r = g + o - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  float borde = sqrt(d2) - sqrt(d1);
  float aa = fwidth(borde) + 1e-4;
  return 1.0 - smoothstep(grosor * 0.45, grosor + aa, borde);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0);
  float t = uT;
  // La superficie: una refracción que fluye hacia la derecha (el agua corre).
  vec3 n1 = ruidoD(p * 1.9 + vec2(-t * 0.16, t * 0.03));
  vec3 n2 = ruidoD(p * 4.3 + vec2(-t * 0.34, -t * 0.05) + 7.0);
  vec2 pw = p + (n1.yz * 0.65 + n2.yz * 0.3) * 0.028;
  float prof = 1.0 - uv.y;                                 // 0 arriba .. 1 abajo
  // Color del agua: turquesa → azul → azul hondo, con manchas grandes que derivan.
  vec3 col = mix(vec3(0.04, 0.45, 0.60), vec3(0.015, 0.27, 0.49), smoothstep(0.0, 0.55, prof));
  col = mix(col, vec3(0.008, 0.14, 0.35), smoothstep(0.45, 1.05, prof));
  float manchas = fbm3(pw * 1.1 + vec2(-t * 0.03, t * 0.01));
  col *= 0.78 + 0.45 * smoothstep(-0.5, 0.5, manchas);
  // Vetas de corriente: bandas finas estiradas en x que corren hacia la derecha (más claras).
  float v1 = ruido(vec2(pw.x * 0.9 - t * 0.55, pw.y * 11.0));
  float v2 = ruido(vec2(pw.x * 1.4 - t * 0.80, pw.y * 17.0 + 4.0));
  float vetas = smoothstep(0.5, 0.85, v1) * 0.6 + smoothstep(0.55, 0.9, v2) * 0.4;
  col += vec3(0.05, 0.15, 0.17) * vetas * (0.6 + 0.4 * (1.0 - prof));
  // Dos redes de cáusticas a distinta escala que se mueven distinto; donde se cruzan, más luz. La
  // intensidad cambia por zonas y a lo largo de cada línea (tramos que se apagan): no es una red
  // pareja como una malla.
  float tc = t * 0.5;
  float a = causticas(pw * 5.2 + vec2(-t * 0.07, 0.0), tc, 0.030);
  float b = causticas(pw * 8.4 + vec2(11.0 - t * 0.12, 2.0), tc * 1.25 + 3.0, 0.042);
  float ka = smoothstep(-0.30, 0.45, fbm3(pw * 3.1 + vec2(t * 0.06, 7.0)));
  float kb = smoothstep(-0.20, 0.50, fbm3(pw * 3.7 + vec2(-t * 0.05, 1.0)));
  float zonas = 0.55 + 0.45 * smoothstep(-0.4, 0.4, fbm3(pw * 0.85 + vec2(t * 0.02, 3.0)));
  float cerca = mix(1.0, 0.62, smoothstep(0.0, 1.0, prof));
  float luz = max(a * (0.25 + 0.75 * ka), b * kb * 0.75) + a * b * 0.3;
  luz *= zonas * cerca * (0.9 + 0.5 * uEnergia);
  col = mix(col, vec3(0.64, 0.93, 1.0), clamp(luz, 0.0, 1.0) * 0.78);
  col *= 1.0 + 0.15 * uEnergia;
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
