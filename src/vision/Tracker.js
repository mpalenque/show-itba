// VISIÓN DEL ESCENARIO, parte 2: seguimiento de personas entre cuadros.
//
//   const tr = new Tracker();
//   const vistas = tr.actualizar(detecciones, t, { confianza, alturaMin, pisoMin, exigirPiernas, aspecto });
//   tr.pistas          → todas (tentativas y confirmadas); las confirmadas tienen id
//   vistas             → [{ pista, det, disputada }] las que se vieron en este cuadro (para los saltos);
//                        disputada = la detección se pisa con otra persona (medición poco confiable)
//
// Coordenadas: norm de la imagen de la cámara SIN espejo (el espejo se aplica a la salida, así un
// cambio de espejo en vivo no rompe el seguimiento). t en segundos (hora del cuadro).
//
// Cómo asocia: costo = (1 − IoU) + distancia de centros (en altos de cuerpo, con la caja PREDICHA por
// la velocidad) + diferencia de alto + diferencia de la línea de los pies + diferencia de colores del
// torso; greedy por costo, con compuertas (una caja no salta a otra punta de la imagen). Primero las
// detecciones fuertes (≥ confianza) con todas las pistas; después las flojas (≥ 0.6·confianza) sólo
// pueden continuar una pista confirmada que se superponga (así una persona medio tapada al cruzarse
// no se pierde), y no más de 3 s seguidos sin una fuerte. Sólo una detección fuerte que pasa los
// filtros (alto, piso, piernas a la vista) puede crear una pista nueva.
//
// Mientras dos personas se pisan, las cajas son parciales o de las dos juntas: cada pista toma sólo la
// x del centro; su alto, su línea de pies, sus colores y su velocidad (que se apaga despacio) quedan
// como estaban. Si no, la de alguien quieto que queda tapado "arranca", o la que tomó la caja de las
// dos se queda con el alto y los pies de la otra y al separarse se cambian los ids.
//
// Estados: tentativa (necesita 3 detecciones, tolera 1 cuadro sin ver) → confirmada (recibe un id
// entero creciente que no se reusa) → perdida (se conserva 0.8 s, avanzando con su velocidad).

import { iouCajas, parecido } from './yolo.js';

const PERDIDA_MAX = 0.8;        // s que se conserva una pista confirmada sin verla
const PARA_CONFIRMAR = 3;
const MAX_PISTAS = 12;
const FLOJA = 0.6;              // fracción de `confianza` para continuar una pista confirmada
const FLOJA_MAX = 3;            // s que una pista puede seguir SÓLO con detecciones flojas

// Filtro One Euro (Casiez 2012): suaviza mucho cuando algo está quieto (mata el temblor) y poco
// cuando se mueve rápido (no se atrasa).
export class UnEuro {
  constructor(minCorte = 1.0, beta = 0.0, dCorte = 1.0) {
    this.minCorte = minCorte; this.beta = beta; this.dCorte = dCorte;
    this.x = NaN; this.dx = 0; this.t = NaN;
  }
  filtrar(x, t) {
    if (!Number.isFinite(x)) return this.x;
    if (!Number.isFinite(this.x) || !Number.isFinite(this.t)) { this.x = x; this.dx = 0; this.t = t; return x; }
    const dt = t - this.t;
    if (!(dt > 0)) return this.x;
    this.t = t;
    const a = (corte) => 1 / (1 + 1 / (2 * Math.PI * corte * Math.min(dt, 1)));
    const dx = (x - this.x) / dt;
    this.dx += a(this.dCorte) * (dx - this.dx);
    const corte = this.minCorte + this.beta * Math.abs(this.dx);
    this.x += a(corte) * (x - this.x);
    return this.x;
  }
  reiniciar(x, t) { this.x = x; this.dx = 0; this.t = t; }
}

class Pista {
  constructor(det, t) {
    this.id = null;
    this.confirmada = false;
    this.aciertos = 1;
    this.fallos = 0;
    this.tNacio = t;
    this.tVisto = t;
    this.tFuerte = t;            // última vez que se la vio con una detección fuerte (≥ confianza)
    this.tConfirmada = NaN;
    this.vista = true;
    this.det = det;
    this.apariencia = det.apariencia ? Float32Array.from(det.apariencia) : null;
    this.fCaja = [new UnEuro(1.2, 3), new UnEuro(1.2, 3), new UnEuro(0.8, 1), new UnEuro(0.8, 1)];
    this.fKp = Array.from({ length: 34 }, () => new UnEuro(1.5, 3));
    this.fX = new UnEuro(1.2, 4);
    this.kp = new Float32Array(51);
    this.caja = { cx: 0, cy: 0, w: 0, h: 0 };
    this.vel = { x: 0, y: 0 };
    this.x = NaN;
    this.salto = null;           // DetectorSalto (lo crea Escenario)
    this.disputada = false;      // en el último cuadro se pisaba con otra persona
    this._absorber(det, t, true);
  }

  // Caja predicha a la hora t (la última suavizada + la velocidad; la velocidad se apaga si hace rato
  // que no se ve, para que una pista perdida no se vaya volando).
  prediccion(t) {
    const d = Math.max(0, Math.min(t - this.tVisto, 0.6));
    const k = d * Math.exp(-d / 0.5);
    return { cx: this.caja.cx + this.vel.x * k, cy: this.caja.cy + this.vel.y * k, w: this.caja.w, h: this.caja.h, dx: this.vel.x * k, dy: this.vel.y * k };
  }

  // congelar: la detección está disputada (se pisa con otra persona): la caja puede ser parcial o la
  // de las dos juntas. Sólo se toma la x del centro; el alto, la línea de los pies y la velocidad
  // quedan como estaban, porque son justo lo que después distingue a una persona de la otra.
  _absorber(det, t, primera = false, congelar = false) {
    const cx = (det.x0 + det.x1) / 2, cy = (det.y0 + det.y1) / 2, w = det.x1 - det.x0, h = det.y1 - det.y0;
    const antes = this.caja;
    const dtv = t - this.tVisto;
    const caja = congelar && !primera
      ? { cx: this.fCaja[0].filtrar(cx, t), cy: antes.cy, w: antes.w, h: antes.h }
      : {
        cx: this.fCaja[0].filtrar(cx, t), cy: this.fCaja[1].filtrar(cy, t),
        w: this.fCaja[2].filtrar(w, t), h: this.fCaja[3].filtrar(h, t),
      };
    if (!primera && congelar && dtv > 0) {
      // Disputada: la velocidad no se mide (la caja miente); se apaga despacio (τ 1 s) por si la
      // persona se quedó quieta pegada a la otra.
      const k = Math.exp(-Math.min(dtv, 0.5) / 1.0);
      this.vel.x *= k; this.vel.y *= k;
    } else if (!primera && dtv > 0) {
      // Velocidad del centro suavizado, a su vez suavizada (τ 0.25 s).
      const a = 1 - Math.exp(-dtv / 0.25);
      this.vel.x += a * ((caja.cx - antes.cx) / dtv - this.vel.x);
      this.vel.y += a * ((caja.cy - antes.cy) / dtv - this.vel.y);
      if (!Number.isFinite(this.vel.x) || !Number.isFinite(this.vel.y)) this.vel = { x: 0, y: 0 };
    }
    this.caja = caja;
    // Keypoints: sólo se mueven los que se ven (c ≥ 0.2); los otros quedan donde estaban.
    for (let k = 0; k < 17; k++) {
      const c = det.kp[3 * k + 2];
      if (c >= 0.2 || primera || !(this.kp[3 * k + 2] > 0)) {
        this.kp[3 * k] = this.fKp[2 * k].filtrar(det.kp[3 * k], t);
        this.kp[3 * k + 1] = this.fKp[2 * k + 1].filtrar(det.kp[3 * k + 1], t);
      }
      this.kp[3 * k + 2] = c;
    }
    // x de la persona: centro del torso (hombros y caderas que se vean), más firme que el centro de
    // la caja (que baila con los brazos y las piernas); si no hay torso, el centro de la caja.
    let sx = 0, n = 0;
    for (const k of [5, 6, 11, 12]) if (det.kp[3 * k + 2] >= 0.4) { sx += det.kp[3 * k]; n++; }
    this.x = this.fX.filtrar(n >= 2 ? sx / n : cx, t);
    this.det = det;
    this.tVisto = t;
  }

  mezclarApariencia(a) {
    if (!a) return;
    if (!this.apariencia) { this.apariencia = Float32Array.from(a); return; }
    for (let i = 0; i < 64; i++) this.apariencia[i] += 0.1 * (a[i] - this.apariencia[i]);
  }
}

export class Tracker {
  constructor() {
    this.pistas = [];
    this.siguienteId = 1;
  }

  // Olvida todo (cámara nueva). Los ids siguen creciendo: nunca se reusan.
  reiniciar() { this.pistas = []; }

  actualizar(dets, t, op = {}) {
    const conf = Number.isFinite(op.confianza) ? op.confianza : 0.35;
    const aspecto = op.aspecto > 0 ? op.aspecto : 16 / 9;
    const fuertes = [], flojas = [];
    for (const d of dets) (d.conf >= conf ? fuertes : flojas).push(d);

    const usadasP = new Set(), usadasD = new Set();
    const vistas = [];
    const asignar = (pistas, ds, { soloConfirmadas = false, iouMin = 0 } = {}) => {
      const pares = [];
      for (const p of pistas) {
        if (usadasP.has(p) || (soloConfirmadas && !p.confirmada)) continue;
        // Las flojas sostienen una pista un rato (un cruce, alguien medio tapado), no para siempre: si
        // no, subir la confianza en vivo para sacar una detección falsa no la sacaría nunca.
        if (soloConfirmadas && t - p.tFuerte > FLOJA_MAX) continue;
        const pred = p.prediccion(t);
        for (const d of ds) {
          if (usadasD.has(d)) continue;
          const c = costo(p, pred, d, t, aspecto, iouMin);
          if (c < Infinity) pares.push([c + (p.confirmada ? 0 : 0.15), p, d]);
        }
      }
      pares.sort((a, b) => a[0] - b[0]);
      for (const [, p, d] of pares) {
        if (usadasP.has(p) || usadasD.has(d)) continue;
        usadasP.add(p); usadasD.add(d);
        vistas.push({ pista: p, det: d });
      }
    };
    asignar(this.pistas, fuertes);
    asignar(this.pistas, flojas, { soloConfirmadas: true, iouMin: 0.3 });

    // Actualizar las que se vieron. La apariencia se aprende sólo si la caja no se pisa con otra
    // (si no, se mezclan los colores de las dos personas).
    // Disputada: la detección se pisa con otra detección o con la caja (predicha) de otra pista. Pasa
    // cuando dos personas se cruzan: el modelo mezcla keypoints y la caja queda entre las dos, así que
    // ni la velocidad ni los pies de ese cuadro son de fiar. Se calcula antes de mover ninguna pista.
    const cajasPred = new Map(this.pistas.map(q => [q, cajaDe(q.prediccion(t))]));
    for (const w of vistas) {
      const d = w.det;
      w.disputada = dets.some(o => o !== d && interseccion(d, o) > 0.15 * Math.min(area(d), area(o)))
        || this.pistas.some(q => q !== w.pista && (q.confirmada || q.aciertos >= 2) && interseccion(d, cajasPred.get(q)) > 0.3 * Math.min(area(d), area(cajasPred.get(q))));
    }
    for (const { pista: p, det: d, disputada } of vistas) {
      p.disputada = disputada;
      if (d.conf >= conf) p.tFuerte = t;
      p._absorber(d, t, false, disputada);
      p.vista = true;
      p.aciertos++;
      p.fallos = 0;
      if (!p.confirmada && p.aciertos >= PARA_CONFIRMAR) {
        p.confirmada = true;
        p.id = this.siguienteId++;
        p.tConfirmada = t;
      }
      if (!disputada && !dets.some(o => o !== d && iouCajas(d.x0, d.y0, d.x1, d.y1, o.x0, o.y0, o.x1, o.y1) > 0.1)) p.mezclarApariencia(d.apariencia);
    }

    // Las que no se vieron.
    this.pistas = this.pistas.filter(p => {
      if (usadasP.has(p)) return true;
      p.vista = false;
      p.fallos++;
      if (!p.confirmada) return p.fallos < 2;
      return t - p.tVisto <= PERDIDA_MAX;
    });

    // Pistas nuevas: detecciones fuertes sin dueño que pasan los filtros y que no son un pedazo de
    // alguien que ya se sigue (caja casi toda adentro de otra caja de este cuadro).
    for (const d of fuertes) {
      if (usadasD.has(d) || this.pistas.length >= MAX_PISTAS) continue;
      if (!pasaFiltros(d, op)) continue;
      const tapada = dets.some(o => o !== d && (usadasD.has(o) || o.conf > d.conf) && interseccion(d, o) > 0.7 * area(d));
      if (tapada) continue;
      const p = new Pista(d, t);
      this.pistas.push(p);
      usadasD.add(d);
      vistas.push({ pista: p, det: d, nueva: true });
    }
    return vistas;
  }
}

function costo(p, pred, d, t, aspecto, iouMin) {
  const dcx = (d.x0 + d.x1) / 2, dcy = (d.y0 + d.y1) / 2, dh = d.y1 - d.y0;
  const iou = iouCajas(pred.cx - pred.w / 2, pred.cy - pred.h / 2, pred.cx + pred.w / 2, pred.cy + pred.h / 2, d.x0, d.y0, d.x1, d.y1);
  if (iou < iouMin) return Infinity;
  const hRef = Math.max(pred.h, dh, 0.02);
  const ex = (dcx - pred.cx) * aspecto / hRef;       // en altos de cuerpo
  const ey = (dcy - pred.cy) / hRef;
  const dAlto = Math.abs(Math.log(Math.max(dh, 1e-3) / Math.max(pred.h, 1e-3)));
  // Compuertas: de lado puede haberse movido más si hace rato que no se ve; de arriba a abajo poco
  // (la gente camina por el piso; un salto mueve la caja menos de medio cuerpo).
  const perdida = Math.min(Math.max(0, t - p.tVisto), PERDIDA_MAX);
  const gx = 0.5 + 1.5 * perdida, gy = 0.35 + 0.3 * perdida;
  if ((ex / gx) ** 2 + (ey / gy) ** 2 > 1 || dAlto > 0.6) return Infinity;
  // Línea de los pies: dos personas a distinta distancia de la cámara tienen los pies a distinta
  // altura de la imagen, aunque se tapen de costado. Es lo que más separa un cruce.
  const ePies = (d.y1 - (pred.cy + pred.h / 2)) / hRef;
  const sim = parecido(p.apariencia, d.apariencia);
  return (1 - iou) + 0.7 * Math.hypot(ex, ey) + 0.6 * dAlto + 0.8 * Math.abs(ePies) + 0.6 * (1 - sim);
}

const area = d => (d.x1 - d.x0) * (d.y1 - d.y0);
const cajaDe = c => ({ x0: c.cx - c.w / 2, y0: c.cy - c.h / 2, x1: c.cx + c.w / 2, y1: c.cy + c.h / 2 });

function interseccion(a, b) {
  const iw = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const ih = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return iw > 0 && ih > 0 ? iw * ih : 0;
}

// Filtros para que una detección cree una persona nueva: alto mínimo de la caja, pies por debajo de
// la línea pisoMin y (salvo exigirPiernas === false) piernas a la vista: rodilla o tobillo con algo
// de confianza, o la caja cortada por el borde inferior. Esto último deja afuera a alguien de medio
// cuerpo que aparece EN la pantalla de atrás (la llamada de la escena 4b) sin tocar a los performers.
export function pasaFiltros(d, op = {}) {
  const alturaMin = Number.isFinite(op.alturaMin) ? op.alturaMin : 0;
  const pisoMin = Number.isFinite(op.pisoMin) ? op.pisoMin : 0;
  if (d.y1 - d.y0 < alturaMin) return false;
  if (piesDe(d) < pisoMin) return false;
  if (op.exigirPiernas !== false) {
    let piernas = d.y1 >= 0.97;
    for (const k of [13, 14, 15, 16]) if (d.kp[3 * k + 2] >= 0.25) piernas = true;
    if (!piernas) return false;
  }
  return true;
}

// y de los pies de una detección: el tobillo más bajo con c ≥ 0.3, o el borde inferior de la caja.
export function piesDe(d) {
  let y = NaN;
  for (const k of [15, 16]) if (d.kp[3 * k + 2] >= 0.3 && !(d.kp[3 * k + 1] <= y)) y = d.kp[3 * k + 1];
  return Number.isFinite(y) ? y : d.y1;
}
