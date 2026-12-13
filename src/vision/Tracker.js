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
// torso, con compuertas (una caja no salta a otra punta de la imagen), y la asignación de costo total
// mínimo (no la greedy: en un cruce la pareja más barata suele ser la equivocada). Primero las
// detecciones fuertes (≥ confianza) con todas las pistas; después las flojas (≥ 0.6·confianza) sólo
// pueden continuar una pista confirmada que se superponga (así una persona medio tapada al cruzarse
// no se pierde), y no más de 3 s seguidos sin una fuerte. Sólo una detección fuerte que pasa los
// filtros (alto, piso, piernas a la vista) puede crear una pista nueva.
//
// Mientras dos personas se pisan, las cajas son parciales (la de atrás se ve cortada del lado de la
// otra) o de las dos juntas (crece del lado de la otra): cada pista toma sólo su posición en x, medida
// desde el borde de la caja que está del lado CONTRARIO a la otra persona (ese no lo toca nadie) con su
// ancho de antes; su alto, su línea de pies y sus colores quedan como estaban. La velocidad se sigue
// midiendo con esa posición (más suavizada): dos que se quedan enfrentados y después se cruzan
// arrancan a caminar todavía pisados, y la de atrás queda tapada del todo unos cuadros; si su pista no
// sabe para dónde iba, al reaparecer del otro lado la toma la de adelante (medido con el video 'cruce':
// pasaba en todas las pasadas). Una pista que se pierde tapada por otra sigue avanzando con su
// velocidad más tiempo que una que se pierde sola.
//
// Durante el segundo siguiente a un conflicto (pisada o perdida) la posición predicha vale menos y los
// rasgos de identidad (colores, línea de pies, alto) valen más: son lo único que no se mezcla.
//
// Estados: tentativa (necesita 3 detecciones, tolera 1 cuadro sin ver) → confirmada (recibe un id
// entero creciente que no se reusa) → perdida (se conserva 0.8 s, avanzando con su velocidad).

import { iouCajas, parecido } from './yolo.js';

const PERDIDA_MAX = 0.8;        // s que se conserva una pista confirmada sin verla
const PARA_CONFIRMAR = 3;
const MAX_PISTAS = 12;
const FLOJA = 0.6;              // fracción de `confianza` para continuar una pista confirmada
const FLOJA_MAX = 3;            // s que una pista puede seguir SÓLO con detecciones flojas
const CONFLICTO = 1.0;          // s después de estar pisada o perdida en que manda la identidad
const TAU_VEL_PISADA = 0.35;    // s: suavizado de la velocidad mientras está pisada
const RECARGO_FLOJA = 0.2;      // una detección floja vale un poco menos que una fuerte
const SIN_PAREJA = 1e6;         // costo de una pareja que no pasa las compuertas (para la asignación)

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
    this.tConflicto = -Infinity; // última vez que estuvo pisada o sin ver
    this.oculta = false;         // perdida tapada por otra persona (sigue avanzando con su velocidad)
    this.desfaseX = 0;           // x del torso − centro de la caja, de cuando no estaba pisada
    this._absorber(det, t, true);
  }

  // Caja predicha a la hora t (la última suavizada + la velocidad; la velocidad se apaga si hace rato
  // que no se ve, para que una pista perdida no se vaya volando; tapada por otra, más despacio: está
  // detrás, caminando).
  prediccion(t) {
    const d = Math.max(0, Math.min(t - this.tVisto, this.oculta ? 1.0 : 0.6));
    const k = d * Math.exp(-d / (this.oculta ? 1.5 : 0.5));
    return { cx: this.caja.cx + this.vel.x * k, cy: this.caja.cy + this.vel.y * k, w: this.caja.w, h: this.caja.h, dx: this.vel.x * k, dy: this.vel.y * k };
  }

  // congelar: la detección está disputada (se pisa con otra persona): la caja puede ser parcial o la
  // de las dos juntas. Sólo se toma la posición en x (desde el borde libre, con el ancho de antes:
  // ver abajo; otroCx = el centro de la otra persona); el alto y la línea de los pies quedan como
  // estaban, porque son justo lo que después distingue a una persona de la otra.
  _absorber(det, t, primera = false, congelar = false, otroCx = NaN) {
    const cx = (det.x0 + det.x1) / 2, cy = (det.y0 + det.y1) / 2, w = det.x1 - det.x0, h = det.y1 - det.y0;
    const antes = this.caja;
    const dtv = t - this.tVisto;
    const pisada = congelar && !primera;
    // x del torso (hombros y caderas que se vean) en esta detección.
    let sx = 0, n = 0;
    for (const k of [5, 6, 11, 12]) if (det.kp[3 * k + 2] >= 0.4) { sx += det.kp[3 * k]; n++; }
    const torso = n >= 2 ? sx / n : NaN;
    // Pisada, ¿la caja es de su ancho, está cortada (más angosta: la tapa la otra) o es de las dos
    // juntas (más ancha)?
    const cortada = pisada && w < 0.85 * antes.w, juntas = pisada && w > 1.15 * antes.w;
    let cxMedido = cx;
    if (cortada || juntas) {
      // Las dos posiciones posibles, desde cada borde con el ancho de antes. Cortada: el borde libre es
      // el del lado contrario a la que la tapa (que se ve entera: su posición es confiable); los
      // keypoints no sirven para elegir, quedan del lado visible. De las dos juntas: el borde más
      // cercano al torso de la detección, porque los keypoints siguen a la persona que domina la caja
      // (la de adelante), y es una medición de ESTE cuadro; elegirlo por el lado donde se cree que está
      // la otra (tapada del todo) se refuerza a sí mismo: justo cuando se cruzan, esa creencia está
      // atrasada (medido con el video 'cruce').
      const desdeIzq = det.x0 + antes.w / 2, desdeDer = det.x1 - antes.w / 2;
      const porOtra = Number.isFinite(otroCx) ? (otroCx > antes.cx ? desdeIzq : desdeDer) : NaN;
      const porTorso = Number.isFinite(torso) ? (Math.abs(desdeIzq - torso) <= Math.abs(desdeDer - torso) ? desdeIzq : desdeDer) : NaN;
      const elegido = cortada ? (Number.isFinite(porOtra) ? porOtra : porTorso) : (Number.isFinite(porTorso) ? porTorso : porOtra);
      if (Number.isFinite(elegido)) cxMedido = elegido;
    }
    const caja = pisada
      ? { cx: this.fCaja[0].filtrar(cxMedido, t), cy: antes.cy, w: antes.w, h: antes.h }
      : {
        cx: this.fCaja[0].filtrar(cx, t), cy: this.fCaja[1].filtrar(cy, t),
        w: this.fCaja[2].filtrar(w, t), h: this.fCaja[3].filtrar(h, t),
      };
    if (pisada && dtv > 0) {
      // Pisada: la velocidad en x se sigue midiendo con la posición desde el borde libre, algo más
      // suavizada (τ 0.35 s); la vertical no (la caja miente) y se apaga.
      const a = 1 - Math.exp(-dtv / TAU_VEL_PISADA);
      this.vel.x += a * ((caja.cx - antes.cx) / dtv - this.vel.x);
      this.vel.y *= Math.exp(-Math.min(dtv, 0.5) / 1.0);
      if (!Number.isFinite(this.vel.x)) this.vel.x = 0;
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
    // x de la persona: centro del torso, más firme que el centro de la caja (que baila con los brazos
    // y las piernas); si no hay torso, el centro de la caja. Pisada con una caja cortada o de las dos
    // juntas (ancho que no es el suyo), los keypoints son de la otra o de las dos: la posición desde el
    // borde libre más el desfase torso/caja de antes. Pisada pero con una caja de su ancho (dos
    // enfrentadas, cada una con su detección), el torso sigue siendo lo mejor.
    if (pisada && (cortada || juntas || !Number.isFinite(torso))) this.x = this.fX.filtrar(caja.cx + this.desfaseX, t);
    else if (pisada) this.x = this.fX.filtrar(torso, t);
    else {
      if (Number.isFinite(torso) && !primera) this.desfaseX += 0.1 * ((torso - caja.cx) - this.desfaseX);
      this.x = this.fX.filtrar(Number.isFinite(torso) ? torso : cx, t);
    }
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

  actualizar(todasLasDets, t, op = {}) {
    const conf = Number.isFinite(op.confianza) ? op.confianza : 0.35;
    const aspecto = op.aspecto > 0 ? op.aspecto : 16 / 9;
    // Una caja mucho más ancha que alta no es una persona parada, caminando ni saltando (ver
    // pasaFiltros): ni crea ni continúa una pista. Si no, cuando la gente sale, una "persona" del
    // tamaño de la pantalla LED puede seguir la pista de alguien que se fue.
    const dets = todasLasDets.filter(d => (d.x1 - d.x0) * aspecto <= ANCHO_MAX_SEGUIR * (d.y1 - d.y0));
    const fuertes = [], flojas = [];
    for (const d of dets) (d.conf >= conf ? fuertes : flojas).push(d);

    // Una sola asignación con todas las detecciones: las flojas sólo pueden continuar una pista
    // confirmada que se superponga, y no más de FLOJA_MAX s seguidos (si no, subir la confianza en vivo
    // para sacar una detección falsa no la sacaría nunca). Juntas y no en dos vueltas: en un cruce, la
    // pista de la que quedó tapada puede quedarse con la caja fuerte (la de las dos) y dejarle a la de
    // adelante la floja de la que reaparece.
    const usadasP = new Set(), usadasD = new Set();
    const vistas = [];
    const todas = [...fuertes, ...flojas];
    if (this.pistas.length && todas.length) {
      const costos = this.pistas.map(p => {
        const pred = p.prediccion(t);
        const flojaOk = p.confirmada && t - p.tFuerte <= FLOJA_MAX;
        return todas.map(d => {
          const fuerte = d.conf >= conf;
          if (!fuerte && !flojaOk) return SIN_PAREJA;
          const c = costo(p, pred, d, t, aspecto, fuerte ? 0 : 0.3);
          return c < Infinity ? c + (p.confirmada ? 0 : 0.15) + (fuerte ? 0 : RECARGO_FLOJA) : SIN_PAREJA;
        });
      });
      asignacionMinima(costos).forEach((j, i) => {
        if (j < 0 || costos[i][j] >= SIN_PAREJA) return;
        usadasP.add(this.pistas[i]); usadasD.add(todas[j]);
        vistas.push({ pista: this.pistas[i], det: todas[j] });
      });
    }

    // Actualizar las que se vieron. La apariencia se aprende sólo si la caja no se pisa con otra
    // (si no, se mezclan los colores de las dos personas).
    // Disputada: la detección se pisa con otra detección o con la caja (predicha) de otra pista. Pasa
    // cuando dos personas se cruzan: el modelo mezcla keypoints y la caja queda entre las dos, así que
    // ni la velocidad ni los pies de ese cuadro son de fiar. Se calcula antes de mover ninguna pista.
    // otroCx: el centro de la otra persona (la pista que más se pisa con esta detección, o si no la
    // otra detección), para saber de qué lado está el borde libre.
    const cajasPred = new Map(this.pistas.map(q => [q, q.prediccion(t)]));
    for (const w of vistas) {
      const d = w.det;
      let otroCx = NaN, mejor = 0;
      for (const q of this.pistas) {
        if (q === w.pista || !(q.confirmada || q.aciertos >= 2)) continue;
        const c = cajasPred.get(q), b = cajaDe(c);
        const i = interseccion(d, b);
        if (i > 0.3 * Math.min(area(d), area(b)) && i > mejor) { mejor = i; otroCx = c.cx; }
      }
      const pisadaPorPista = mejor > 0;
      let pisadaPorDet = false;
      for (const o of dets) {
        if (o === d || !(interseccion(d, o) > 0.15 * Math.min(area(d), area(o)))) continue;
        pisadaPorDet = true;
        if (!pisadaPorPista) otroCx = (o.x0 + o.x1) / 2;
      }
      w.disputada = pisadaPorPista || pisadaPorDet;
      w.otroCx = otroCx;
    }
    for (const { pista: p, det: d, disputada, otroCx } of vistas) {
      p.disputada = disputada;
      if (disputada) p.tConflicto = t;
      if (d.conf >= conf) p.tFuerte = t;
      p._absorber(d, t, false, disputada, otroCx);
      p.oculta = false;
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

    // Las que no se vieron. Una que se pierde detrás de otra persona que sí se ve queda "oculta".
    this.pistas = this.pistas.filter(p => {
      if (usadasP.has(p)) return true;
      if (p.vista && p.confirmada) {
        const b = cajaDe(p.prediccion(t));
        p.oculta = vistas.some(w => interseccion(b, w.det) > 0.3 * area(b));
      }
      p.vista = false;
      p.tConflicto = t;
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
    return vistas.map(({ pista, det, disputada, nueva }) => ({ pista, det, disputada, nueva }));
  }
}

// Asignación de costo total mínimo (método húngaro con potenciales, O(n²·m)). costos: matriz
// filas × columnas (números finitos). → para cada fila, su columna (o −1 si hay más filas que columnas).
export function asignacionMinima(costos) {
  const n0 = costos.length, m0 = n0 ? costos[0].length : 0;
  if (!n0 || !m0) return new Array(n0).fill(-1);
  // El método pide filas ≤ columnas: si no, se resuelve la traspuesta.
  const tras = n0 > m0;
  const n = tras ? m0 : n0, m = tras ? n0 : m0;
  const a = (i, j) => (tras ? costos[j - 1][i - 1] : costos[i - 1][j - 1]);
  const u = new Float64Array(n + 1), v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1), camino = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(Infinity);
    const usado = new Uint8Array(m + 1);
    do {
      usado[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (usado[j]) continue;
        const cur = a(i0, j) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; camino[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (usado[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = camino[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(n0).fill(-1);
  for (let j = 1; j <= m; j++) {
    if (!p[j]) continue;
    if (tras) out[j - 1] = p[j] - 1; else out[p[j] - 1] = j - 1;
  }
  return out;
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
  // Recién salida de un conflicto, la posición predicha es dudosa: mandan los rasgos de identidad.
  if (t - p.tConflicto < CONFLICTO) return 0.35 * (1 - iou) + 0.35 * Math.hypot(ex, ey) + 0.8 * dAlto + 1.5 * Math.abs(ePies) + 1.6 * (1 - sim);
  return (1 - iou) + 0.7 * Math.hypot(ex, ey) + 0.6 * dAlto + 0.8 * Math.abs(ePies) + 0.6 * (1 - sim);
}

const area = d => (d.x1 - d.x0) * (d.y1 - d.y0);
const cajaDe = c => ({ x0: c.cx - c.w / 2, y0: c.cy - c.h / 2, x1: c.cx + c.w / 2, y1: c.cy + c.h / 2 });

function interseccion(a, b) {
  const iw = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const ih = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return iw > 0 && ih > 0 ? iw * ih : 0;
}

// Filtros para que una detección cree una persona nueva: alto mínimo de la caja, una caja que no sea
// más ancha que alta, pies por debajo de la línea pisoMin y (salvo exigirPiernas === false) piernas a
// la vista: rodilla o tobillo con algo de confianza, o la caja cortada por el borde inferior. Esto
// último deja afuera a alguien de medio cuerpo que aparece EN la pantalla de atrás (la llamada) sin
// tocar a los performers. Lo del ancho: alguien parado, caminando o saltando tiene la caja más alta que
// ancha (con los brazos abiertos, ~1:1); yolo11s llegó a ver una "persona" del tamaño de toda la
// pantalla LED en un contenido abstracto (caja 1.4:1, video de prueba 'cruce').
const ANCHO_MAX = 1.2;          // ancho / alto (en píxeles) máximo de la caja de una persona nueva
const ANCHO_MAX_SEGUIR = 1.3;   // ídem para continuar una pista (dos juntas de costado andan por 0.8)
export function pasaFiltros(d, op = {}) {
  const alturaMin = Number.isFinite(op.alturaMin) ? op.alturaMin : 0;
  const pisoMin = Number.isFinite(op.pisoMin) ? op.pisoMin : 0;
  const aspecto = op.aspecto > 0 ? op.aspecto : 16 / 9;
  if (d.y1 - d.y0 < alturaMin) return false;
  if ((d.x1 - d.x0) * aspecto > ANCHO_MAX * (d.y1 - d.y0)) return false;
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
