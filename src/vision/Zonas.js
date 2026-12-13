// VISIÓN DEL ESCENARIO, parte 4: zonas de la imagen que NO son el escenario.
//
//   const zonas = zonasEnCamara(rects, cfg.camara);     // rects en norm de PANTALLA → norm de cámara SIN espejo
//   const { quedan, descartadas } = filtrarZonas(dets, zonas, tracker.pistas, t);
//   zonasParaVer(rects, cfg.camara)                     // las mismas, sin agrandar y ESPEJADAS (como la miniatura)
//
// La cámara mira a la pantalla desde el público: con la llamada abierta, la persona de la videollamada
// se ve EN la pantalla, detrás de los performers, y para el detector es una persona más. Show pasa el
// rectángulo de la ventana de la llamada (norm de pantalla) y acá se descartan, ANTES del tracker, las
// detecciones que son esa persona: no crean ni continúan pistas, y tampoco cuentan como "otra persona
// pisada" para las de verdad (si no, un performer parado delante de la ventana quedaría disputado y
// no se le detectaría ningún salto).
//
// Una detección es "de la pantalla" si:
//   1. su caja cae ≥ 80 % adentro de una zona (agrandada 2 % de la imagen por lado: la caja de alguien
//      cortado por el borde de la ventana puede pasarse unos píxeles), y
//   2. su borde de abajo (los pies) no baja hasta donde están los pies de la gente de verdad: una
//      persona real está parada en el piso, DELANTE de la pantalla, así que sus pies quedan más abajo
//      que el borde de abajo de la pantalla. El límite es el borde de abajo de la zona; con la pantalla
//      calibrada (yAbajo < 0.98), hasta 12 % del alto de la pantalla más abajo de la ventana, sin llegar
//      al borde de la pantalla: YOLO estira la caja de la persona de la llamada sobre las piernas del
//      performer que tiene delante (medido: hasta 0.09 de imagen por debajo de la ventana, video
//      'pantalla'), y esas cajas que se escapaban creaban pistas que dejaban "pisado" al performer (sin
//      saltos). Sin calibrar, el borde de la pantalla no se conoce y queda el de la zona. Esto importa:
//      con un video de la llamada 16:9 en una pantalla 3:2 la ventana ocupa casi todo el ancho, y la caja
//      de un performer parado delante queda casi 80 % adentro.
//      SIN la pantalla calibrada en y (yArriba/yAbajo de fábrica: 0/1, lo más probable con una config
//      que viene de v2, donde no existían) la ventana se lleva a la cámara como si la pantalla ocupara
//      toda la altura de la imagen, y su borde de abajo puede quedar MÁS ABAJO que los pies de los
//      performers: con la cámara encuadrada con algo de piso (pies en 0.82), la zona se comía a los
//      dos performers enteros y no sonaba ningún salto con la llamada abierta (medido re-jugando el
//      video 'pantalla': 0 saltos de 27). Así que sin calibrar no se descarta a nadie con las piernas a
//      la vista (rodilla o tobillo, como pide el tracker para crear una persona): sin saber dónde
//      termina la pantalla, alguien de cuerpo entero puede ser un performer. La de la llamada de medio
//      cuerpo (lo normal en una videollamada) se sigue descartando; la de cuerpo entero queda como sin
//      zona (como en v2);
//   3. y no continúa a una persona real: si coincide con una pista confirmada vista hace muy poco
//      (≤ 0.15 s: el cuadro anterior, aun con la máquina cargada) con casi la misma caja (IoU ≥ 0.65 con
//      la predicha y alto parecido) y cuyos pies en el piso (el borde de abajo de su caja antes de
//      saltar, que el detector de saltos guarda) están más abajo que el límite de la regla 2, es esa
//      persona en el aire (o agachada), no la de la llamada. Entre dos
//      cuadros de un salto la caja casi no cambia (IoU ≈ 0.9); la de la llamada, cortada por el borde
//      de abajo de la ventana, no puede coincidir más que IoU ≈ 0.6 con un performer parado delante (sus
//      pies están más abajo). Con una superposición cualquiera, un performer parado delante de la
//      persona de la llamada la "rescataba" y su pista seguía viva con la zona puesta (medido: 9 s,
//      prueba 'pantalla en vivo').
//
// Coordenadas: las zonas y las detecciones están en norm de la imagen de la cámara SIN espejo (como el
// tracker); la calibración (xIzq/xDer, yArriba/yAbajo) está en coordenadas YA espejadas (como la ve la
// botonera), así que se espeja al final.

const DENTRO_MIN = 0.8;      // fracción del área de la caja que tiene que caer adentro
const MARGEN = 0.02;         // fracción de la imagen que se agranda cada zona por lado
const PIES_PANTALLA = 0.12;  // fracción del alto de la pantalla que el límite de los pies puede bajar de la ventana
const MARGEN_PIES = 0.01;    // los pies en el piso de una pista "real" tienen que estar al menos esto debajo de la zona
const PISTA_RECIENTE = 0.15; // s: una pista vista hace más que esto no rescata a nadie
const IOU_RESCATE = 0.65;
const ALTO_RESCATE = 0.25;   // |ln(alto detección / alto pista)| máximo para rescatar
const MAX_ZONAS = 8;

// rects: [{ x0, y0, x1, y1 }] (o [x0, y0, x1, y1]) en norm de pantalla. Los que no son números
// finitos o son vacíos se ignoran. → rects limpios (ordenados, recortados a algo razonable).
export function limpiarRects(rects) {
  const out = [];
  if (!Array.isArray(rects)) return out;
  for (const r of rects) {
    if (out.length >= MAX_ZONAS) break;
    const v = Array.isArray(r) ? r.slice(0, 4) : r && typeof r === 'object' ? [r.x0, r.y0, r.x1, r.y1] : null;
    if (!v || v.length < 4 || !v.every(Number.isFinite)) continue;
    // Una ventana razonable no se va más allá de media pantalla afuera: lo demás es basura.
    const [x0, y0, x1, y1] = v.map(c => Math.min(1.5, Math.max(-0.5, c)));
    const a = { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
    if (a.x1 - a.x0 < 1e-3 || a.y1 - a.y0 < 1e-3) continue;
    out.push(a);
  }
  return out;
}

// Pantalla → cámara (YA espejada, como la miniatura y la calibración).
function aCamaraEspejada(r, c) {
  const xI = finito(c?.xIzq, 0), xD = finito(c?.xDer, 1);
  const yA = finito(c?.yArriba, 0), yB = finito(c?.yAbajo, 1);
  const fx = x => xI + x * (xD - xI), fy = y => yA + y * (yB - yA);
  const xa = fx(r.x0), xb = fx(r.x1), ya = fy(r.y0), yb = fy(r.y1);
  return { x0: Math.min(xa, xb), y0: Math.min(ya, yb), x1: Math.max(xa, xb), y1: Math.max(ya, yb) };
}

// Las zonas para ver (botonera): sin agrandar, en norm de cámara espejada (las mismas coordenadas que
// Persona.caja), redondeadas.
export function zonasParaVer(rects, camara) {
  return limpiarRects(rects).map(r => {
    const z = aCamaraEspejada(r, camara);
    return { x0: r4(z.x0), y0: r4(z.y0), x1: r4(z.x1), y1: r4(z.y1) };
  });
}

// Las zonas para filtrar: agrandadas y en norm de cámara SIN espejo (las del tracker), con piesHasta:
// el límite de la regla 2.
export function zonasEnCamara(rects, camara) {
  const espejo = !!camara?.espejo;
  const yA = finito(camara?.yArriba, 0), yB = finito(camara?.yAbajo, 1);
  const bordePantalla = Math.max(yA, yB), altoPantalla = Math.abs(yB - yA);
  const calibrada = bordePantalla < 0.98 && altoPantalla > 0.05;
  const out = [];
  for (const r of limpiarRects(rects)) {
    const z = aCamaraEspejada(r, camara);
    const x0 = espejo ? 1 - z.x1 : z.x0, x1 = espejo ? 1 - z.x0 : z.x1;
    const y1 = z.y1 + MARGEN;
    const piesHasta = calibrada ? Math.max(y1, Math.min(z.y1 + PIES_PANTALLA * altoPantalla, bordePantalla - 0.01)) : y1;
    // sinCalibrar: no se sabe dónde termina la pantalla en la imagen (ver la regla 2).
    out.push({ x0: x0 - MARGEN, y0: z.y0 - MARGEN, x1: x1 + MARGEN, y1, piesHasta, sinCalibrar: !calibrada });
  }
  return out;
}

// ¿La detección es la persona que se ve en la pantalla? (reglas 1 y 2) → la zona, o null.
export function zonaDe(d, zonas) {
  const area = (d.x1 - d.x0) * (d.y1 - d.y0);
  if (!(area > 0)) return null;
  for (const z of zonas) {
    if (d.y1 > (Number.isFinite(z.piesHasta) ? z.piesHasta : z.y1)) continue;
    if (z.sinCalibrar && conPiernas(d)) continue;
    const iw = Math.min(d.x1, z.x1) - Math.max(d.x0, z.x0);
    const ih = Math.min(d.y1, z.y1) - Math.max(d.y0, z.y0);
    if (iw > 0 && ih > 0 && iw * ih >= DENTRO_MIN * area) return z;
  }
  return null;
}

// dets: detecciones del cuadro (norm de cámara sin espejo); pistas: las del tracker (para la regla 3);
// t: hora del cuadro (s). → { quedan: dets que siguen, descartadas: cuántas se sacaron }
export function filtrarZonas(dets, zonas, pistas = [], t = NaN) {
  if (!zonas?.length || !dets?.length) return { quedan: dets ?? [], descartadas: 0 };
  const quedan = [];
  let descartadas = 0;
  for (const d of dets) {
    const z = zonaDe(d, zonas);
    if (z && !continuaPersonaReal(d, z, pistas, t)) { descartadas++; continue; }
    quedan.push(d);
  }
  return { quedan, descartadas };
}

function continuaPersonaReal(d, z, pistas, t) {
  for (const p of pistas ?? []) {
    if (!p?.confirmada || !(t - p.tVisto <= PISTA_RECIENTE)) continue;
    // El borde de abajo de la caja en el piso (no la línea de los tobillos, que está más arriba).
    const piso = Number.isFinite(p.salto?.baseSuelo) ? p.salto.baseSuelo : p.caja.cy + p.caja.h / 2;
    if (!(piso > (Number.isFinite(z.piesHasta) ? z.piesHasta : z.y1) + MARGEN_PIES)) continue;
    const c = typeof p.prediccion === 'function' ? p.prediccion(t) : p.caja;
    if (!(c.h > 0) || Math.abs(Math.log((d.y1 - d.y0) / c.h)) > ALTO_RESCATE) continue;
    if (iou(d, { x0: c.cx - c.w / 2, y0: c.cy - c.h / 2, x1: c.cx + c.w / 2, y1: c.cy + c.h / 2 }) >= IOU_RESCATE) return true;
  }
  return false;
}

// Piernas a la vista: rodilla o tobillo con algo de confianza (el mismo criterio que Tracker.pasaFiltros
// para crear una persona).
function conPiernas(d) {
  const kp = d?.kp;
  if (!kp) return false;
  for (const k of [13, 14, 15, 16]) if (kp[3 * k + 2] >= 0.25) return true;
  return false;
}

function iou(a, b) {
  const iw = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const ih = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (iw <= 0 || ih <= 0) return 0;
  const i = iw * ih;
  const u = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - i;
  return u > 0 ? i / u : 0;
}

const finito = (v, d) => (Number.isFinite(v) ? v : d);
const r4 = v => Math.round(v * 1e4) / 1e4;
