// LA COMPOSICIÓN: un solo pase a resolución completa que arma el cuadro final.
//
//   1. Geometría: dónde caen la costura, los bordes de las ranuras de los golpes y los bordes de la
//      ventana de la llamada (todos son "costuras": un borde vertical que ondula con el ruido). De
//      ahí sale cuánto desplazamiento líquido y cuánta separación cromática hay en este píxel.
//   2. Muestreo: de arriba hacia abajo (golpe más nuevo → más viejo → nuevo/base) con la uv
//      desplazada; cada capa tapa lo que tiene abajo según su cobertura (con antialias de 1 px).
//   3. Líneas: sombra sutil (para que se lean sobre fondos claros) + halo + núcleo blanco nítido.
//   4. Llamada: el video adentro de la ventana y sus dos bordes-costura encima.
//   5. Final: destello global, viñeta muy suave, grano, fundido a negro y dither.
//
// Convenciones: uv con y hacia ARRIBA. Las capas se identifican con un entero: -1 negro,
// 0 horizontal, 1..4 = e0..e3 (unidades de textura uC0..uC4).
import { CABECERA, RUIDO } from './comun.js';

export const FS_COMPOSICION = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uAsp;
uniform float uT;

uniform sampler2D uC0, uC1, uC2, uC3, uC4;
uniform vec4 uXf[5];        // uv de pantalla → uv de la textura: escala (xy) y corrimiento (zw)
uniform float uGan[5];      // ganancia de cada capa (energía de imágenes y videos)
uniform int uBase, uNuevo;

// Costura
uniform float uCOn, uCx, uCAmp, uCAncho, uCDesp, uCLinea, uCGros, uCVel;

// Golpes, del más nuevo al más viejo
uniform int uNG;
uniform vec4 uGA[6];        // x, mitad del ancho, intensidad de línea, desplazamiento
uniform vec4 uGB[6];        // semilla, destello, snare (0|1), capa
uniform float uGAmp;

// Llamada
uniform float uLOn;
uniform vec4 uLRect;        // x0, y0, x1, y1 en uv (y0 abajo)
uniform float uLAbre, uLLinea, uLHalo, uLDesp, uLVideo, uLEspejo, uLSombra;
uniform vec4 uLRec;         // recorte: izq, der, arriba, abajo
uniform sampler2D uLTex;

// Final
uniform float uZoom, uDestello, uGrano, uFundido, uSemilla;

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

// Con separación cromática horizontal (perpendicular a las líneas, que son verticales).
vec3 capaCroma(int id, vec2 uv, float cr) {
  if (id < 0) return vec3(0.0);
  if (cr < 0.0003) return capa(id, uv);
  vec2 o = vec2(cr, cr * 0.15);
  return vec3(capa(id, uv + o).r, capa(id, uv).g, capa(id, uv - o).b);
}

// Borde orgánico: corrimiento en x (en unidades de amplitud, ~[-1, 1]) y su derivada respecto de y.
// Una ondulación lenta y grande + algo más fino + un temblor chico.
vec2 curva(float y, float s) {
  vec3 a = ruidoD(vec2(y * 1.55 + s * 3.1, uT * 0.12 + s));
  vec3 b = ruidoD(vec2(y * 4.3 - s * 1.7, uT * 0.29 + 11.0 + s * 0.7));
  vec3 c = ruidoD(vec2(y * 12.5 + s * 2.3, uT * 0.70 + 23.0 + s));
  float v = a.x * 0.70 + b.x * 0.24 + c.x * 0.07;
  float d = a.y * 1.55 * 0.70 + b.y * 4.3 * 0.24 + c.y * 12.5 * 0.07;
  return vec2(v, d);
}

// Medio grosor del núcleo en px: 1..2 px a 1080 (núcleo de 2–4 px) × grosor, varía a lo largo de y.
float medioGrosor(float y, float s, float g) {
  float gv = ruido(vec2(y * 4.0 + s * 1.3, uT * 0.4 + s)) * 0.75 + ruido(vec2(y * 13.0 - s, uT * 0.9)) * 0.25;
  return max(0.55, g * (1.5 + 0.65 * gv) * uRes.y / 1080.0);
}

// (núcleo, halo) de una línea a distancia d px con medio grosor w px.
vec2 linea(float d, float w) {
  float a = abs(d);
  float nucleo = 1.0 - smoothstep(w - 0.6, w + 0.6, a);
  float halo = exp(-a / (w * 2.6 + 2.0)) * 0.6 + exp(-pow(a / (uRes.y * 0.024), 2.0)) * 0.30;
  return vec2(nucleo, halo);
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

void main() {
  vec2 uv0 = gl_FragCoord.xy / uRes;
  // Punch del bombo: todo el cuadro se acerca un poco y vuelve.
  vec2 uv = 0.5 + (uv0 - 0.5) / (1.0 + uZoom);
  gX = dFdx(uv); gY = dFdy(uv);
  float pxX = uRes.x * (1.0 + uZoom), pxY = uRes.y * (1.0 + uZoom);
  float aspPx = pxX / pxY;

  float fuerzaD = 0.0;      // desplazamiento total que pide este píxel
  float estira = 0.0;       // corrimiento en x hacia la línea más cercana (lente líquida)
  float croma = 0.0;
  float arrastre = 0.0;
  float nucleo = 0.0, halo = 0.0, sombra = 0.0;

  // ── 1a. Costura ──
  float covN = 0.0;
  if (uCOn > 0.5) {
    float dx0 = uv.x - uCx;
    float alcance = uCAmp * 1.3 + uCAncho * 1.9 + 0.05;
    if (abs(dx0) > alcance) {
      covN = dx0 < 0.0 ? 1.0 : 0.0;
    } else {
      vec2 c = curva(uv.y, 0.0);
      float dx = uv.x - (uCx + uCAmp * c.x);
      float m = uCAmp * c.y * aspPx;
      float d = dx * pxX * inversesqrt(1.0 + m * m);
      covN = 1.0 - smoothstep(-0.7, 0.7, d);
      float caida = exp(-pow(dx / max(uCAncho, 0.002), 2.0) * 2.2);
      fuerzaD += caida * uCDesp;
      croma += caida * uCDesp;
      arrastre += caida * uCVel;
      estira += dx * caida * min(uCDesp * 7.0, 0.6);
      vec2 l = linea(d, medioGrosor(uv.y, 0.0, uCGros)) * uCLinea;
      nucleo = max(nucleo, l.x);
      halo += l.y;
      sombra += exp(-abs(d) / (uRes.y * 0.006 + 4.0)) * uCLinea;
    }
  }

  // ── 1b. Golpes: ranuras verticales ──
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
    vec2 l1 = linea(dl, w), l2 = linea(dr, w);
    nucleo = max(nucleo, max(l1.x, l2.x) * a.z);
    halo += max(l1.y, l2.y) * a.z;
    sombra += exp(-min(abs(dl), abs(dr)) / (uRes.y * 0.006 + 4.0)) * a.z;
    float dist = min(abs(uv.x - xl), abs(uv.x - xr));
    float caida = max(exp(-pow(dist / max(uCAncho * 0.6, 0.015), 2.0) * 2.2), covG[i] * 0.5);
    fuerzaD += caida * a.w;
    croma += caida * a.w * (1.0 + b.z * 1.5);
  }

  // ── 1c. Llamada: la ventana y sus dos bordes ──
  float covL = 0.0;
  vec2 lineaL = vec2(0.0);
  float sombraL = 0.0;
  if (uLOn > 0.5) {
    float hw = (uLRect.z - uLRect.x) * 0.5;
    float hv = hw * uLAbre;
    float dyIn = min(uv.y - uLRect.y, uLRect.w - uv.y) * pxY;    // > 0 adentro (px)
    float covY = smoothstep(-0.7, 0.7, dyIn);
    float dxc = uv.x - 0.5;
    // Sombra suave alrededor de la ventana abierta (la despega del fondo).
    vec2 fuera = max(vec2(abs(dxc) - hv, -dyIn / pxY), 0.0);
    sombraL = uLSombra * exp(-length(fuera * vec2(aspPx, 1.0)) / 0.025) * step(0.0005, uLAbre);
    if (abs(dxc) < hv + 0.06 && dyIn > -0.06 * pxY) {
      // Con la ventana cerrada los dos bordes comparten la misma ondulación: es UNA línea (ring).
      // Al abrir, cada borde suma su propia ondulación hacia adentro.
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
      // Bordes del alto de la ventana; las puntas se apagan un poco más allá.
      float puntas = smoothstep(-0.03 * pxY, 0.0, dyIn);
      float w = medioGrosor(uv.y, 31.0, 1.0) * (1.0 + 0.5 * uLHalo);
      vec2 l1 = linea(dl, w), l2 = linea(dr, w);
      lineaL = vec2(max(l1.x, l2.x) * uLLinea, max(l1.y, l2.y) * uLHalo) * puntas;
      float dist = min(abs(uv.x - xl), abs(uv.x - xr));
      float caida = exp(-pow(dist / 0.03, 2.0) * 2.2) * puntas;
      fuerzaD += caida * uLDesp;
      croma += caida * uLDesp;
    }
  }

  // ── 2. Muestreo con desplazamiento ──
  // Si la ventana de la llamada tapa este píxel por completo, el fondo no se calcula.
  bool tapado = covL >= 0.999;
  vec2 D = vec2(0.0);
  if (fuerzaD > 0.00005 && !tapado) D = campo(uv) * fuerzaD * vec2(1.0 / uAsp, 1.0);
  D.x -= clamp(arrastre * 0.025, -0.02, 0.02) + estira;
  D = clamp(D, -0.04, 0.04);                 // Render calcula las franjas a generar con este tope
  vec2 uvd = uv + D;
  float cr = min(croma, 0.15) * 0.075;

  vec3 col = vec3(0.0);
  float resto = tapado ? 0.0 : 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= uNG) break;
    float cov = covG[i];
    if (cov <= 0.0 || resto <= 0.0) continue;
    vec4 b = uGB[i];
    vec3 c = capaCroma(int(b.w + 0.5), uvd, cr * (1.0 + b.z));
    if (b.y > 0.001) {
      // Bombo: un brillo redondo y cálido. Snare: un chispazo seco, granulado.
      float gr = hash13(vec3(gl_FragCoord.xy, uSemilla * 7.0 + float(i)));
      vec3 bombo = vec3(1.0, 0.95, 0.88) * 0.42;
      vec3 snare = vec3(0.15 + 1.25 * gr * gr * gr);
      c += b.y * mix(bombo, snare, b.z);
    }
    col += resto * cov * c;
    resto *= 1.0 - cov;
  }
  if (resto > 0.0) {
    if (covN > 0.0) col += resto * covN * capaCroma(uNuevo, uvd, cr);
    if (covN < 1.0) col += resto * (1.0 - covN) * capaCroma(uBase, uvd, cr);
  }

  // ── 3. Líneas de la costura y de los golpes ──
  col *= 1.0 - clamp(sombra, 0.0, 1.0) * 0.30;
  col += vec3(0.90, 0.94, 1.0) * clamp(halo, 0.0, 2.0) * 0.5;
  col = mix(col, vec3(1.0), clamp(nucleo, 0.0, 1.0));

  // ── 4. Llamada ──
  if (uLOn > 0.5) {
    col *= 1.0 - sombraL;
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
    col += vec3(0.90, 0.94, 1.0) * lineaL.y * 0.5;
    col = mix(col, vec3(1.0), clamp(lineaL.x, 0.0, 1.0));
  }

  // ── 5. Final ──
  col += (vec3(1.0) - col) * uDestello * 0.9;
  vec2 q = (uv0 - 0.5) * vec2(uAsp / 1.78, 1.0);
  col *= 1.0 - 0.16 * smoothstep(0.35, 0.95, length(q) * 1.25);
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  float g = hash13(vec3(gl_FragCoord.xy, uSemilla)) - 0.5;
  // Más en los medios tonos (como el grano de película); casi nada en el negro.
  col += g * uGrano * smoothstep(0.0, 0.25, luma) * (1.0 - 0.45 * smoothstep(0.6, 1.0, luma));
  col = clamp(col, 0.0, 1.0) * (1.0 - uFundido);
  // Dither de medio escalón contra las bandas de los degradés oscuros (no en el negro puro).
  col += (hash13(vec3(gl_FragCoord.xy, uSemilla + 0.37)) - 0.5) / 255.0 * smoothstep(0.0, 0.02, luma) * (1.0 - uFundido);
  salida = vec4(col, 1.0);
}
`;
