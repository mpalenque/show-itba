// LA COMPOSICIÓN: un solo pase a resolución completa que arma el cuadro final.
//
//   0. Quiebre (escena 5): la uv se rompe antes que nada (fragmentos de vidrio, cortes horizontales,
//      bloques trabados), así que todo lo que sigue —contenidos, líneas, la llamada— se rompe junto.
//   1. Geometría: los bordes de los territorios (hasta 2), los de las ranuras de los golpes (si están
//      activadas) y los de la ventana de la llamada. Todos son bordes verticales que ondulan con el
//      ruido; de ahí sale cuánto desplazamiento líquido hay en este píxel.
//   2. Muestreo con la uv desplazada. Con a = cobertura de A y b = la de B:
//        col = a(1−b)·A + b(1−a)·B + a·b·MEZCLA(A,B) + (1−a)(1−b)·base
//      donde una franja de transición tiene a la vez algo de "mezcla" (a·b) y algo de "base"
//      ((1−a)(1−b)) —que es lo que pasa cuando dos bordes blandos se tocan— esa parte común se
//      reparte entre A y B: así dos bordes en la misma x son UNA línea con fusión directa entre A y B
//      (sin franja negra ni franja mezclada), y al separarse o superponerse aparece de a poco.
//   3. Línea: una línea fina y nítida a lo largo de cada borde (sin halo, sin sombra: nada de brillos).
//   4. Llamada: el video adentro de la ventana y sus dos bordes nítidos encima.
//   5. Final: flash (negativo, blanco o teñido de un color), grietas y parpadeo del quiebre, grano,
//      fundido a negro y dither.
//
// Convenciones: uv con y hacia ARRIBA. Las capas se identifican con un entero: -1 negro,
// 0 horizontal, 1..4 = e0..e3 (unidades de textura uC0..uC4). Lado de un territorio: +1 = entró por
// la IZQUIERDA (su región es [0, x]); −1 = por la DERECHA ([x, 1]). Con lados opuestos la ranura 0 es
// siempre la de la izquierda (Render las ordena).
import { CABECERA, RUIDO } from './comun.js';

export const FS_COMPOSICION = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uAsp;
uniform float uT;

uniform sampler2D uC0, uC1, uC2, uC3, uC4;
uniform vec4 uXf[5];        // uv de pantalla → uv de la textura: escala (xy) y corrimiento (zw)
uniform float uGan[5];      // ganancia de cada capa (energía de imágenes y videos)
uniform int uBase;

// Territorios (hasta 2)
uniform int uTN;
uniform int uTCapa[2];
uniform vec4 uTA[2];        // x del borde, lado (±1), alfa, estado (0 vacío · 1 con borde · 2 lleno)
uniform vec4 uTB[2];        // fusión, desplazamiento, intensidad de línea, velocidad del borde (ya atenuados en los bordes de la pantalla)
uniform float uTPar;        // 1 = lados opuestos (donde se superponen se mezclan); 0 = el 2.º tapa al 1.º
uniform float uTK;          // 0..1: qué tan juntos están los dos bordes (1 = contacto: misma forma, mismo ruido)
uniform float uCAmp, uCAncho, uCGros, uCAlcance;
uniform float uMDesp;       // fuerza del desplazamiento de la mezcla
uniform float uMOn;         // 1 = hay zona mezclada en este cuadro (se lee el mármol)
uniform sampler2D uMarmol;  // el campo de la mezcla (shaders/mezcla.js), media resolución

// Golpes (ranuras, opcionales), del más nuevo al más viejo
uniform int uNG;
uniform vec4 uGA[6];        // x, mitad del ancho, intensidad de línea, desplazamiento
uniform vec4 uGB[6];        // semilla, (sin uso), snare (0|1), capa
uniform float uGAmp;

// Llamada
uniform float uLOn;
uniform vec4 uLRect;        // x0, y0, x1, y1 en uv (y0 abajo)
uniform float uLAbre, uLLinea, uLDesp, uLVideo, uLEspejo;
uniform vec4 uLRec;         // recorte: izq, der, arriba, abajo
uniform sampler2D uLTex;

// Final
uniform float uZoom, uGrano, uFundido, uSemilla;
uniform vec4 uFlash;        // color (rgb 0..1) y activo (w)
uniform float uQ;           // quiebre efectivo (0 = nada)
uniform int uDepurar;       // sólo pruebas: 1 = sale el peso de A, B y la mezcla (rgb) en vez del color

${RUIDO}

vec2 gX, gY;                // derivadas de la uv (se calculan fuera de toda rama)

vec3 capa(int id, vec2 uv) {
  if (id < 0) return vec3(0.0);
  vec4 xf = uXf[id];
  vec2 u = uv * xf.xy + xf.zw;
  vec2 dx = gX * xf.xy, dy = gY * xf.xy;
  vec3 c;
  if (id == 0) c = textureGrad(uC0, u, dx, dy).rgb;
  else if (id == 1) c = textureGrad(uC1, u, dx, dy).rgb;
  else if (id == 2) c = textureGrad(uC2, u, dx, dy).rgb;
  else if (id == 3) c = textureGrad(uC3, u, dx, dy).rgb;
  else c = textureGrad(uC4, u, dx, dy).rgb;
  return c * uGan[id];
}

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// Borde orgánico: corrimiento en x (en unidades de amplitud, ~[-1, 1]) y su derivada respecto de y.
vec2 curva(float y, float s) {
  vec3 a = ruidoD(vec2(y * 1.55 + s * 3.1, uT * 0.12 + s));
  vec3 b = ruidoD(vec2(y * 4.3 - s * 1.7, uT * 0.29 + 11.0 + s * 0.7));
  vec3 c = ruidoD(vec2(y * 12.5 + s * 2.3, uT * 0.70 + 23.0 + s));
  float v = a.x * 0.70 + b.x * 0.24 + c.x * 0.07;
  float d = a.y * 1.55 * 0.70 + b.y * 4.3 * 0.24 + c.y * 12.5 * 0.07;
  return vec2(v, d);
}

// Ruido de la fusión: el umbral entre dos contenidos se mueve con esto (lenguas que avanzan).
float ruidoFusion(vec2 uv, float s) {
  vec2 q = vec2(uv.x * uAsp, uv.y) * 6.0 + vec2(s * 17.0, s * 5.0);
  return ruido(q + vec2(uT * 0.45, -uT * 0.33)) * 0.6
       + ruido(q * 2.4 + vec2(-uT * 0.7, uT * 0.5) + 13.0) * 0.3
       + ruido(q * 5.3 + vec2(uT * 1.1, 4.0)) * 0.1;
}

// Medio grosor de la línea en px: fina (≈ 1–1.5 px a 1080 × grosor), varía apenas a lo largo de y.
float medioGrosor(float y, float s, float g) {
  float gv = ruido(vec2(y * 4.0 + s * 1.3, uT * 0.4 + s)) * 0.75 + ruido(vec2(y * 13.0 - s, uT * 0.9)) * 0.25;
  return max(0.5, g * (1.1 + 0.4 * gv) * uRes.y / 1080.0);
}

// Núcleo nítido de una línea a distancia d px con medio grosor w px (sin halo).
float linea(float d, float w) {
  return 1.0 - smoothstep(w - 0.6, w + 0.6, abs(d));
}

// Campo de desplazamiento líquido: rotor (curl) de un ruido → remolinos sin fuentes ni sumideros,
// que es lo que hace que parezca un fluido y no un vidrio ondulado.
vec2 campo(vec2 uv) {
  vec2 p = (uv - 0.5) * vec2(uAsp, 1.0) * 2.3;
  vec3 n1 = ruidoD(p + vec2(0.0, uT * 0.30));
  vec3 n2 = ruidoD(p * 2.1 + vec2(uT * 0.22, 7.7));
  vec2 g = n1.yz + 0.4 * n2.yz;
  return vec2(g.y, -g.x) * 0.30;
}

// ── MEZCLA(A, B): "tipo displacement" ──
// Los dos contenidos se reparten la pantalla con un mármol líquido (el campo uMarmol, ver
// shaders/mezcla.js: vetas y filamentos que se enroscan y fluyen despacio) y los dos son llevados
// por el mismo flujo, así que adentro de cada veta la imagen se ve estirada a lo largo de ella. Además
// cada uno se muestrea corrido por el brillo del otro (como el efecto Displacement Map: los filamentos
// del agua tuercen al fuego y las lenguas del fuego tuercen al agua). El reparto es una SELECCIÓN
// (nunca una suma): no agrega brillo ni lava a blanco, y los dos quedan presentes en toda la pantalla.
//   m = valor del mármol (cruza cero en las fronteras), fl = vector del flujo, aa = suavizado de la
//   frontera (de las derivadas de pantalla).
vec3 mezcla(int ia, int ib, vec2 uv, float m, vec2 fl, float aa) {
  vec2 iso = vec2(1.0 / uAsp, 1.0);
  // (Sin normalize: con un vector nulo da NaN; así a lo sumo da un vector muy corto.)
  vec2 dir = vec2(fl.y, -fl.x) + vec2(0.23, 0.11);
  dir *= inversesqrt(max(dot(dir, dir), 1e-6));
  vec2 nor = vec2(-dir.y, dir.x);
  // Llevados por el flujo (los dos igual: el dibujo se arrastra como un fluido).
  vec2 u = uv + fl * uMDesp * 0.9 * iso;
  vec3 a0 = capa(ia, u), b0 = capa(ib, u);
  float la = luma(a0), lb = luma(b0);
  vec2 dA = (lb - 0.22) * dir * uMDesp * iso;
  vec2 dB = (la - 0.22) * nor * uMDesp * iso;
  // Cerca de cada frontera los dos se arrastran en sentidos contrarios (la cizalla de dos fluidos que
  // se rozan). La dirección es la del flujo, que es suave: la de la frontera (derivadas de pantalla)
  // cambia de golpe de un grupo de 2×2 píxeles al otro y dejaba dientes en la imagen.
  float cerca = exp(-m * m * 30.0);
  dA += dir * cerca * uMDesp * 0.45 * iso;
  dB -= dir * cerca * uMDesp * 0.45 * iso;
  vec3 a = capa(ia, u + dA), b = capa(ib, u + dB);
  // Frontera nítida, movida un poco por el brillo: lo más brillante de cada uno se mete en el otro.
  float s = m + (luma(a) - luma(b)) * 0.25;
  return mix(b, a, smoothstep(-aa, aa, s));
}

// ── Quiebre ──
// Voronoi con distancia al borde (Quílez): la celda, su punto y cuánto falta (en celdas) al borde.
float voronoi(vec2 p, out vec2 celda, out vec2 punto) {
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
  celda = n + mg;
  punto = p + mr;
  return md;
}

// Un fragmento de vidrio: si ya se rompió (cada uno tiene su umbral), se corre y gira un poco
// alrededor de su punto. Devuelve la posición corrida y, en .z, cuánto está roto (0..1).
vec3 fragmento(vec2 p, float esc, float q, float semilla, out float borde) {
  vec2 celda, punto;
  borde = voronoi(p * esc, celda, punto);
  celda += semilla;
  float h = hash12(celda + 3.7);
  float roto = smoothstep(h * 0.8, h * 0.8 + 0.15, q);
  vec2 dir = hash22(celda + 11.0) - 0.5;
  float ang = (hash12(celda + 5.1) - 0.5) * 0.22 * roto * q;
  float ca = cos(ang), sa = sin(ang);
  vec2 rel = p * esc - punto;
  rel = vec2(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);
  vec2 pp = (punto + rel) / esc + dir * roto * (0.012 + 0.10 * q * q);
  return vec3(pp, roto);
}

// La uv rota y, por referencia, las grietas (0..1) y si el píxel cae en un bloque trabado. Con
// quiebreFuerza alta q pasa de 1: las probabilidades tienen tope (siempre queda algo de imagen hasta
// el apagón, que lo pone Show con el fundido).
vec2 quebrar(vec2 uv, out float grieta, out float traba) {
  float q = uQ;
  grieta = 0.0; traba = 0.0;
  vec2 p = vec2((uv.x - 0.5) * uAsp, uv.y - 0.5);
  float px = 1.0 / uRes.y;                           // un píxel, en unidades de p
  // 1. Vidrio: fragmentos grandes y, más tarde, otros chicos adentro de esos.
  float b1, b2;
  vec3 f1 = fragmento(p, 2.3, q, 0.0, b1);
  grieta = (1.0 - smoothstep(0.7 * px * 2.3, 1.7 * px * 2.3, b1)) * smoothstep(0.0, 0.4, f1.z);
  vec2 pp = f1.xy;
  if (q > 0.35) {
    float q2 = (q - 0.35) / 0.65;
    vec3 f2 = fragmento(pp, 6.5, q2, 17.0, b2);
    grieta = max(grieta, (1.0 - smoothstep(0.7 * px * 6.5, 1.7 * px * 6.5, b2)) * smoothstep(0.0, 0.4, f2.z) * 0.8);
    pp = f2.xy;
  }
  vec2 u = vec2(pp.x / uAsp + 0.5, pp.y + 0.5);
  // 2. Cortes horizontales (tearing): franjas de alto variable que saltan de costado a ~12 Hz.
  float paso = floor(uT * 12.0);
  float gruesa = floor(uv.y * 11.0);
  float filas = 18.0 + 70.0 * hash12(vec2(gruesa, floor(uT * 3.0)));
  float fila = floor(uv.y * filas);
  float hf = hash12(vec2(fila + gruesa * 31.0, paso));
  if (hf < min(q * q * 0.45, 0.7)) u.x += (hash12(vec2(fila, paso + 7.0)) - 0.5) * (0.04 + 0.30 * q * q);
  // 3. Bloques trabados: un bloque toma la imagen de otro lugar, en mosaico (como un códec roto).
  vec2 bq = floor(vec2(uv.x * uAsp, uv.y) * 9.0);
  float pasoB = floor(uT * 7.0);
  float hb = hash12(bq + vec2(pasoB * 1.37, 2.0));
  if (hb < min(q * q * q * 0.35, 0.6)) {
    traba = 1.0;
    vec2 cel = vec2(uAsp, 1.0) * 70.0;
    u = (floor(u * cel) + 0.5) / cel + (hash22(bq + pasoB) - 0.5) * vec2(0.18, 0.06) * q;
  }
  return clamp(u, vec2(0.001), vec2(0.999));
}

void main() {
  vec2 uv0 = gl_FragCoord.xy / uRes;
  vec2 uv = 0.5 + (uv0 - 0.5) / (1.0 + uZoom);
  gX = dFdx(uv); gY = dFdy(uv);
  float pxX = uRes.x * (1.0 + uZoom), pxY = uRes.y * (1.0 + uZoom);
  float aspPx = pxX / pxY;

  float grieta = 0.0, traba = 0.0;
  if (uQ > 0.0001) uv = quebrar(uv, grieta, traba);

  float fuerzaD = 0.0;      // desplazamiento total que pide este píxel
  float estira = 0.0;       // corrimiento en x hacia el borde (lente líquida)
  float arrastre = 0.0;
  float nucleo = 0.0;

  // ── 1a. Territorios ──
  float cov0 = 0.0, cov1 = 0.0;
  bool par = uTPar > 0.5 && uTN == 2;
  if (uTN > 0) {
    float w = max(uCAncho, 0.002);
    vec4 A0 = uTA[0], A1 = uTA[1];
    bool b0 = A0.w > 0.5 && A0.w < 1.5 && abs(uv.x - A0.x) <= uCAlcance;
    bool b1 = uTN > 1 && A1.w > 0.5 && A1.w < 1.5 && abs(uv.x - A1.x) <= uCAlcance;
    // Forma y ruido de cada borde; al juntarse (uTK → 1) el 2.º toma la forma del 1.º y su ruido
    // con el signo opuesto: así las dos coberturas suman exactamente 1 y el corte es uno solo.
    vec2 c0 = vec2(0.0), c1 = vec2(0.0);
    float n0 = 0.0, n1 = 0.0;
    bool compartido = par && uTK > 0.0;
    if (b0 || (b1 && compartido)) { c0 = curva(uv.y, 0.0); n0 = ruidoFusion(uv, 0.0); }
    if (b1) {
      if (!par || uTK < 0.999) { c1 = curva(uv.y, 7.3); n1 = ruidoFusion(uv, 3.1); }
      if (par) { c1 = mix(c1, c0, uTK); n1 = mix(n1, -n0, uTK); }
    }
    float pesoD = par ? 1.0 - 0.5 * uTK : 1.0;      // dos bordes en el mismo lugar no desplazan el doble
    for (int i = 0; i < 2; i++) {
      if (i >= uTN) break;
      vec4 A = uTA[i], B = uTB[i];
      float cov;
      bool cerca = i == 0 ? b0 : b1;
      if (A.w < 0.5) cov = 0.0;
      else if (A.w > 1.5) cov = 1.0;
      else if (!cerca) cov = (uv.x - A.x) * A.y < 0.0 ? 1.0 : 0.0;
      else {
        vec2 c = i == 0 ? c0 : c1;
        float n = i == 0 ? n0 : n1;
        float dx = uv.x - (A.x + uCAmp * c.x);            // al borde, en uv
        float m = uCAmp * c.y * aspPx;
        float d = dx * pxX * inversesqrt(1.0 + m * m);     // al borde, en px
        float s = dx * A.y / w;                            // > 0: afuera del territorio (en anchos)
        float f = s + n * 0.9 * B.x;
        float paso = max(0.7 / (w * pxX), 0.22 * B.x);     // sin fusión: 1 px nítido
        cov = 1.0 - smoothstep(-paso, paso, f);
        float banda = exp(-s * s * 1.4) * pesoD;           // 1 en el borde, ~0 a un ancho
        fuerzaD += banda * B.y;
        arrastre += banda * B.w;
        estira += dx * banda * min(B.y * 6.0, 0.6);
        nucleo = max(nucleo, linea(d, medioGrosor(uv.y, 0.0, uCGros)) * B.z);
      }
      if (i == 0) cov0 = cov; else cov1 = cov;
    }
  }

  // ── 1b. Golpes: ranuras verticales (opcionales) ──
  float covG[6];
  for (int i = 0; i < 6; i++) covG[i] = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= uNG) break;
    vec4 a = uGA[i], b = uGB[i];
    if (abs(uv.x - a.x) > a.y + uGAmp * 1.3 + 0.07) continue;
    vec2 cl = curva(uv.y, b.x);
    vec2 cr = curva(uv.y, b.x + 5.7);
    float xl = a.x - a.y + uGAmp * cl.x;
    float xr = a.x + a.y + uGAmp * cr.x;
    float ml = uGAmp * cl.y * aspPx, mr = uGAmp * cr.y * aspPx;
    float dl = (uv.x - xl) * pxX * inversesqrt(1.0 + ml * ml);
    float dr = (xr - uv.x) * pxX * inversesqrt(1.0 + mr * mr);
    covG[i] = smoothstep(-0.7, 0.7, dl) * smoothstep(-0.7, 0.7, dr);
    float w = medioGrosor(uv.y, b.x, uCGros);
    nucleo = max(nucleo, max(linea(dl, w), linea(dr, w)) * a.z);
    float dist = min(abs(uv.x - xl), abs(uv.x - xr));
    float caida = max(exp(-pow(dist / max(uCAncho * 0.6, 0.015), 2.0) * 2.2), covG[i] * 0.5);
    fuerzaD += caida * a.w;
  }

  // ── 1c. Llamada: la ventana y sus dos bordes ──
  float covL = 0.0;
  float lineaL = 0.0;
  if (uLOn > 0.5) {
    float hw = (uLRect.z - uLRect.x) * 0.5;
    float hv = hw * uLAbre;
    float dyIn = min(uv.y - uLRect.y, uLRect.w - uv.y) * pxY;    // > 0 adentro (px)
    float covY = smoothstep(-0.7, 0.7, dyIn);
    float dxc = uv.x - 0.5;
    if (abs(dxc) < hv + 0.06 && dyIn > -0.06 * pxY) {
      // Con la ventana cerrada los dos bordes comparten la misma ondulación: es UNA línea (ring).
      float sep = smoothstep(0.0, 0.08, uLAbre);
      vec2 cc = curva(uv.y, 31.0), c1 = curva(uv.y, 47.0), c2 = curva(uv.y, 59.0);
      const float ampC = 0.005, ampB = 0.004;
      float xl = 0.5 - hv + ampC * cc.x * (1.0 - sep) + ampB * (0.5 + 0.5 * c1.x) * sep;
      float xr = 0.5 + hv + ampC * cc.x * (1.0 - sep) - ampB * (0.5 + 0.5 * c2.x) * sep;
      float ml = (ampC * cc.y * (1.0 - sep) + ampB * 0.5 * c1.y * sep) * aspPx;
      float mr = (ampC * cc.y * (1.0 - sep) - ampB * 0.5 * c2.y * sep) * aspPx;
      float dl = (uv.x - xl) * pxX * inversesqrt(1.0 + ml * ml);
      float dr = (xr - uv.x) * pxX * inversesqrt(1.0 + mr * mr);
      covL = smoothstep(-0.7, 0.7, dl) * smoothstep(-0.7, 0.7, dr) * covY * step(0.0005, uLAbre);
      float puntas = smoothstep(-0.03 * pxY, 0.0, dyIn);
      float w = medioGrosor(uv.y, 31.0, 1.0);
      lineaL = max(linea(dl, w), linea(dr, w)) * uLLinea * puntas;
      float dist = min(abs(uv.x - xl), abs(uv.x - xr));
      fuerzaD += exp(-pow(dist / 0.03, 2.0) * 2.2) * puntas * uLDesp;
    }
  }

  // ── 2. Muestreo con desplazamiento ──
  bool tapado = covL >= 0.999;
  vec2 D = vec2(0.0);
  if (fuerzaD > 0.00005 && !tapado) D = campo(uv) * fuerzaD * vec2(1.0 / uAsp, 1.0);
  D.x -= clamp(arrastre * 0.025, -0.02, 0.02) + estira;
  D = clamp(D, -0.08, 0.08);                 // Render calcula las franjas a generar con este tope
  vec2 uvd = uv + D;

  // El mármol de la mezcla y sus derivadas, en flujo uniforme (uMOn es igual para todos los píxeles).
  float mV = 0.0, mAA = 0.02;
  vec2 mFl = vec2(0.0);
  if (uMOn > 0.5) {
    vec4 mf = textureLod(uMarmol, uvd, 0.0);
    mV = mf.r * 2.0 - 1.0;
    mFl = mf.gb * 2.0 - 1.0;
    vec2 dm = vec2(dFdx(mV), dFdy(mV));
    // + un poco por el aporte del brillo a la frontera (ver mezcla), que no se puede derivar acá.
    mAA = (abs(dm.x) + abs(dm.y)) * 0.75 + 0.003;
  }

  vec3 col = vec3(0.0);
  float resto = tapado ? 0.0 : 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= uNG) break;
    float cov = covG[i];
    if (cov <= 0.0 || resto <= 0.0) continue;
    col += resto * cov * capa(int(uGB[i].w + 0.5), uvd);
    resto *= 1.0 - cov;
  }
  if (resto > 0.0) {
    // Pesos de A, B, la mezcla y la base (ver arriba), y después el alfa de cada territorio.
    float a = cov0, b = cov1;
    float wA = 0.0, wB = 0.0, wM = 0.0, w0 = 1.0;
    if (uTN == 1) { wA = a; w0 = 1.0 - a; }
    else if (uTN == 2) {
      if (par) {
        wA = a * (1.0 - b); wB = b * (1.0 - a); wM = a * b; w0 = (1.0 - a) * (1.0 - b);
        float comun = min(wM, w0);
        wA += comun; wB += comun; wM -= comun; w0 -= comun;
      } else { wB = b; wA = a * (1.0 - b); wM = 0.0; w0 = (1.0 - a) * (1.0 - b); }
    }
    float alA = uTA[0].z, alB = uTA[1].z;
    float pM = wM * alA * alB;
    float pA = wA * alA + wM * alA * (1.0 - alB);
    float pB = wB * alB + wM * alB * (1.0 - alA);
    float p0 = max(0.0, 1.0 - pM - pA - pB);
    vec3 c = vec3(0.0);
    if (pA > 0.0) c += pA * capa(uTCapa[0], uvd);
    if (pB > 0.0) c += pB * capa(uTCapa[1], uvd);
    if (pM > 0.0) c += pM * mezcla(uTCapa[0], uTCapa[1], uvd, mV, mFl, mAA);
    if (p0 > 0.0) c += p0 * capa(uBase, uvd);
    col += resto * c;
    if (uDepurar == 1) { salida = vec4(pA, pB, pM, 1.0); return; }
  }

  // ── 3. Línea fina del borde (nítida, sin halo) ──
  col = mix(col, vec3(1.0), clamp(nucleo, 0.0, 1.0));

  // ── 4. Llamada ──
  if (uLOn > 0.5) {
    if (covL > 0.0) {
      vec3 v = vec3(0.0);
      if (uLVideo > 0.5) {
        vec2 lu = clamp((uv + D * 0.6 - uLRect.xy) / (uLRect.zw - uLRect.xy), 0.0, 1.0);
        if (uLEspejo > 0.5) lu.x = 1.0 - lu.x;
        // El video está subido con la fila 0 arriba: v = 1 - y.
        vec2 tu = vec2(uLRec.x + lu.x * (1.0 - uLRec.x - uLRec.y),
                       uLRec.z + (1.0 - lu.y) * (1.0 - uLRec.z - uLRec.w));
        v = textureLod(uLTex, tu, 0.0).rgb;
      }
      col = mix(col, v, covL);
    }
    col = mix(col, vec3(1.0), clamp(lineaL, 0.0, 1.0));
  }

  // ── 5. Final ──
  if (uQ > 0.0001) {
    // Bloques trabados: posterizados (pocos niveles, como un códec que se quedó sin datos).
    if (traba > 0.5) col = floor(col * 5.0 + 0.5) / 5.0;
    // Grietas: líneas finas y nítidas (sin halo).
    col = mix(col, vec3(0.92), clamp(grieta, 0.0, 1.0) * min(1.0, uQ * 3.0));
  }
  // Flash: el golpe de un salto (un instante de negativo). Blanco = negativo completo; con color =
  // el negativo en monocromo de ese color, tanto más cuanto más saturado sea.
  if (uFlash.w > 0.5) {
    vec3 neg = vec3(1.0) - clamp(col, 0.0, 1.0);
    vec3 fc = clamp(uFlash.rgb, 0.0, 1.0);
    float mx = max(fc.r, max(fc.g, fc.b)), mn = min(fc.r, min(fc.g, fc.b));
    float sat = mx > 0.001 ? (mx - mn) / mx : 0.0;
    col = mix(neg, fc * luma(neg), sat);
  }
  if (uQ > 0.0001) {
    // Parpadeos: cada vez más seguidos hacia el final; a veces toda la pantalla, a veces una franja.
    float pasoP = floor(uT * 20.0);
    float r = hash12(vec2(pasoP, 3.3));
    float todo = step(r, min(pow(uQ, 2.4) * 0.42, 0.55));
    float franja = step(hash12(vec2(floor(uv0.y * 7.0), pasoP + 0.5)), min(uQ * uQ * 0.18, 0.35));
    col *= 1.0 - 0.9 * max(todo, franja);
  }
  float lum = luma(col);
  float g = hash13(vec3(gl_FragCoord.xy, uSemilla)) - 0.5;
  // Grano: más en los medios tonos (como el de película); casi nada en el negro.
  col += g * uGrano * smoothstep(0.0, 0.25, lum) * (1.0 - 0.45 * smoothstep(0.6, 1.0, lum));
  col = clamp(col, 0.0, 1.0) * (1.0 - uFundido);
  // Dither de medio escalón contra las bandas de los degradés oscuros (no en el negro puro).
  col += (hash13(vec3(gl_FragCoord.xy, uSemilla + 0.37)) - 0.5) / 255.0 * smoothstep(0.0, 0.02, lum) * (1.0 - uFundido);
  salida = vec4(col, 1.0);
}
`;
