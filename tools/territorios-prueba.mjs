// PRUEBA DE LOS TERRITORIOS (escena 2) en Node, sin navegador: src/salida/Territorios.js con
// personas sintéticas que hacen la escaleta (pasos 4–8) y los casos difíciles.
//
//   node tools/territorios-prueba.mjs            todas las pasadas, varias semillas
//   node tools/territorios-prueba.mjs --v        además, el detalle de cada falla
//   --semillas 100 --ruido 0.02 --vacios 0.1     más exigente (márgenes)
//
// Simula una cámara a ~30 inferencias por segundo (la salida actualiza a 60), con ruido en x (±0.01),
// cuadros sueltos sin ninguna persona y un tracker de juguete que reporta id, xPantalla, vx (medida
// por id, así que se ensucia si el id cambia de persona, como en el de verdad), edad y perdida.
// Afirma, en cada paso, lados, bordes, la sola línea en el contacto, la mezcla, las regiones del
// sonido (izquierda / derecha), el vapor, el silencio, y que nunca aparece un NaN.
import { Territorios, FUERA_IZQ, FUERA_DER } from '../src/salida/Territorios.js';
import { normalizar } from '../src/comun/config.js';

const VERBOSO = process.argv.includes('--v');
const arg = (n, def) => { const i = process.argv.indexOf(n); return i >= 0 ? Number(process.argv[i + 1]) : def; };
const RUIDO = arg('--ruido', 0.01), VACIOS = arg('--vacios', 0.03);
const CFG = normalizar({});
const DT = 1 / 60;
const INF = 1 / 30;

// ── Azar con semilla (cada pasada se repite igual) ──────────────────────────────────────────────
function prng(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Personas "físicas": recorrido por puntos [t, x] (lineal), id según el tiempo, huecos ─────────
class Fisica {
  constructor(puntos, { ids, ocultas = [], hasta = Infinity } = {}) {
    this.p = puntos;
    this.ids = ids;                 // [[desde t, id], ...]
    this.ocultas = ocultas;         // [[t0, t1], ...]: el detector no la ve
    this.hasta = hasta;             // después de esto ya no está (salió de cuadro)
  }
  x(t) {
    const p = this.p;
    if (t < p[0][0] || t > this.hasta) return null;
    if (this.ocultas.some(([a, b]) => t >= a && t < b)) return null;
    for (let i = 1; i < p.length; i++) {
      if (t <= p[i][0]) {
        const [t0, x0] = p[i - 1], [t1, x1] = p[i];
        return x0 + (x1 - x0) * (t1 > t0 ? (t - t0) / (t1 - t0) : 1);
      }
    }
    return p[p.length - 1][1];
  }
  xReal(t) { const o = this.ocultas; this.ocultas = []; const h = this.hasta; this.hasta = Infinity; const x = this.x(t); this.ocultas = o; this.hasta = h; return x; }
  id(t) { let id = this.ids[0][1]; for (const [t0, i] of this.ids) if (t >= t0) id = i; return id; }
}

class TrackerSim {
  constructor(fisicas, { rnd, ruido = 0.01, vacios = 0.03 }) {
    Object.assign(this, { fisicas, rnd, ruido, vacios });
    this.pistas = new Map();
  }
  personas(t) {
    if (this.rnd() < this.vacios) return [];
    const out = [];
    for (const f of this.fisicas) {
      const x = f.x(t);
      if (x == null) continue;
      const id = f.id(t);
      const xr = x + (this.rnd() * 2 - 1) * this.ruido;
      let s = this.pistas.get(id);
      if (!s) { s = { primera: t, x: xr, t, vx: 0 }; this.pistas.set(id, s); }
      else if (t > s.t) { s.vx += ((xr - s.x) / (t - s.t) - s.vx) * 0.3; s.x = xr; s.t = t; }
      out.push({ id, xPantalla: xr, vx: s.vx, edad: t - s.primera, perdida: 0 });
    }
    return out;
  }
}

// ── Corrida ──────────────────────────────────────────────────────────────────────────────────────
const fallas = [];
let afirmaciones = 0;
function corrida(nombre, fisicas, { semilla = 1, ruido = RUIDO, vacios = VACIOS, cfg = CFG } = {}) {
  const rnd = prng(semilla);
  const trk = new TrackerSim(fisicas, { rnd, ruido, vacios });
  const terr = new Territorios(cfg);
  let t = 0, prox = 0, personas = [];
  let antes = null;
  const r = {
    terr, nombre, semilla,
    get t() { return t; },
    get personas() { return personas; },
    fallas: 0,
    paso() {
      t += DT;
      if (t >= prox - 1e-9) { personas = trk.personas(t); prox += INF; }
      terr.update(DT, t, personas, cfg);
      revisar(r, antes);
      antes = terr.estado();
    },
    hasta(tf, cada) { while (t < tf - 1e-9) { r.paso(); cada?.(r); } },
    // Una acción discreta (PASO, MEZCLAR, REINICIAR, restaurar) puede mover un borde de golpe.
    accion(fn) { const v = fn(r.terr); antes = null; return v; },
    afirmar(cond, msg) {
      afirmaciones++;
      if (cond) return true;
      r.fallas++;
      fallas.push(`[${nombre} · semilla ${semilla} · t=${t.toFixed(2)}] ${msg}`);
      return false;
    },
  };
  return r;
}

// Cada cuadro: sin NaN en nada de lo que sale, y bordes visibles continuos (mientras no cambia el lado).
function revisar(r, antes) {
  const { terr } = r;
  const e = terr.estado(), s = terr.sonido(), v = terr.visibles(), p = terr.persistente();
  const nan = JSON.stringify({ e, s, v, p }, (k, x) => (typeof x === 'number' && !Number.isFinite(x) ? '__NAN__' : x)).includes('__NAN__');
  if (nan) r.afirmar(false, `NaN en la salida: ${JSON.stringify({ e, s })}`);
  for (const c of s.capas) if (!(c.lo >= 0 && c.hi <= 1 && c.lo <= c.hi && c.nivel >= 0 && c.nivel <= 1)) r.afirmar(false, `capa de sonido fuera de rango ${JSON.stringify(c)}`);
  if (!(s.vapor >= 0 && s.vapor <= 1)) r.afirmar(false, `vapor fuera de rango ${s.vapor}`);
  if (antes) {
    for (let i = 0; i < 2; i++) {
      const a = antes.territorios[i], b = e.territorios[i];
      if (a.lado === b.lado && a.lado !== 0 && Math.abs(a.xVis - b.xVis) > 0.1) r.afirmar(false, `salto del borde visible ${a.cual}: ${a.xVis} → ${b.xVis}`);
    }
  }
}

const T = (r, cual) => r.terr.estado().territorios[cual === 'A' ? 0 : 1];
const cerca = (a, b, tol) => Math.abs(a - b) <= tol;
// Cuánto de la región [lo, hi] cae en cada mitad (≈ lo que debería salir por cada parlante).
const lr = c => [Math.max(0, Math.min(c.hi, 0.5) - c.lo) / 0.5, Math.max(0, c.hi - Math.max(c.lo, 0.5)) / 0.5];
const capaDe = (r, el) => r.terr.sonido().capas.find(c => c.el === el);
const unaLinea = r => { const [a, b] = r.terr.estado().territorios; return a.lado && b.lado && Math.abs(a.xVis - b.xVis) < 1e-6; };

const AGUA = CFG.entrada.primero;    // 1
const FUEGO = CFG.entrada.segundo;   // 0
const D = CFG.costura.desfase;       // 0.05

// ── 1. La escaleta, pasos 4–8 ────────────────────────────────────────────────────────────────────
// variante: 'normal' | 'swap' (el tracker intercambia los ids justo en el cruce) | 'tapada' (P2 queda
// detrás de P1 0.3 s en el cruce y reaparece con un id nuevo; P1 además toma el id de P2).
// sep0: qué tan cerca quedan enfrentados en el paso 7 antes de cruzarse (arrancan quietos). 0.16 es lo
// esperable (dos cuerpos frente a frente en una pantalla de 3 m); 0.12 es el caso duro: casi pegados,
// así que cuando se tapan apenas se movieron y su velocidad casi no se puede medir.
function escaleta(variante, semilla, sep0 = 0.16) {
  const x1m = 0.5 - sep0;
  const v1 = (0.85 - x1m) / 2, v2 = (0.5 - 0.12) / 2;
  const tCruce = 22 + sep0 / (v1 + v2);           // acá se encuentran
  const P1 = new Fisica([
    [1, -0.12], [3, 0.35], [4, 0.35], [5, 0.2], [6, 0.5], [8.5, 0.97], [10, 0.97], [12.5, 0.15],
    [19.5, 0.15], [21, x1m], [22, x1m], [24, 0.85], [40, 0.85],
  ], { ids: variante === 'normal' ? [[0, 1]] : [[0, 1], [tCruce, 2]] });
  const P2 = new Fisica([
    [13.5, 1.12], [15.5, 0.6], [17, 0.31], [17.8, 0.31], [18.8, 0.5], [22, 0.5], [24, 0.12], [40, 0.12],
  ], {
    ids: variante === 'normal' ? [[0, 2]] : variante === 'swap' ? [[0, 2], [tCruce, 1]] : [[0, 2], [tCruce + 0.15, 7]],
    ocultas: variante === 'tapada' ? [[tCruce - 0.15, tCruce + 0.15]] : [],
  });
  const r = corrida(`escaleta-${variante}-${sep0}`, [P1, P2], { semilla });
  const { afirmar } = r;

  r.hasta(0.9);
  afirmar(r.terr.visibles().length === 0, 'antes de que entre nadie no se ve ningún territorio');

  // Paso 4: P1 entra por la izquierda: agua desde el borde izquierdo hasta él, sólo a la izquierda.
  r.hasta(3.3);
  let a = T(r, 'A');
  afirmar(a.lado === 1 && a.modo === 'persona' && a.id === 1, `A toma a P1 por la izquierda (${JSON.stringify(a)})`);
  afirmar(cerca(a.x, 0.35 + D, 0.03), `A sigue a P1: x ${a.x} ≈ ${0.35 + D}`);
  afirmar(T(r, 'B').lado === 0, 'B sigue vacío');
  let c = capaDe(r, AGUA);
  afirmar(c && c.lo === 0 && cerca(c.hi, 0.4, 0.03) && c.nivel === 1, `sonido del agua [0, ~0.4] (${JSON.stringify(c)})`);
  afirmar(c && lr(c)[1] === 0, 'el agua sólo a la izquierda');
  afirmar(r.terr.de(1) === 'A', 'de(1) = A');
  // Va y viene.
  r.hasta(5.0); a = T(r, 'A');
  afirmar(cerca(a.x, 0.2 + D, 0.03), `vuelve con P1: x ${a.x} ≈ ${0.2 + D}`);
  r.hasta(6.0); a = T(r, 'A');
  afirmar(cerca(a.x, 0.5 + D, 0.03), `avanza con P1: x ${a.x} ≈ ${0.5 + D}`);
  // Cruza toda la pantalla: se completa y el agua suena en los dos lados.
  r.hasta(9.5); a = T(r, 'A'); c = capaDe(r, AGUA);
  afirmar(a.x === FUERA_DER && a.xVis === FUERA_DER, `pantalla completa: x ${a.x}`);
  afirmar(c && c.lo === 0 && c.hi === 1 && lr(c)[0] === 1 && lr(c)[1] === 1, `agua en toda la pantalla, los dos parlantes (${JSON.stringify(c)})`);

  // Paso 5: vuelve a la izquierda y se queda: el agua vuelve con él, sólo a la izquierda.
  r.hasta(13.3); a = T(r, 'A'); c = capaDe(r, AGUA);
  afirmar(cerca(a.x, 0.15 + D, 0.03), `A vuelve con P1 a ~0.2: x ${a.x}`);
  afirmar(c && cerca(c.hi, 0.2, 0.03) && lr(c)[1] === 0, `agua sólo a la izquierda [0, ~0.2] (${JSON.stringify(c)})`);

  // Paso 6: P2 entra por la derecha: fuego desde el borde derecho hasta él, a la derecha.
  r.hasta(15.6);
  let b = T(r, 'B');
  afirmar(b.lado === -1 && b.id === 2 && b.modo === 'persona', `B toma a P2 por la derecha (${JSON.stringify(b)})`);
  afirmar(cerca(b.x, 0.6 - D, 0.04), `B sigue a P2: x ${b.x} ≈ ${0.6 - D}`);
  c = capaDe(r, FUEGO);
  afirmar(c && c.hi === 1 && cerca(c.lo, 0.55, 0.04) && lr(c)[0] < 0.01, `fuego sólo a la derecha (${JSON.stringify(c)})`);
  afirmar(cerca(T(r, 'A').x, 0.2, 0.03), 'A no se movió');
  // Se frena frente a P1: los dos bordes a menos de `contacto` → una sola línea.
  r.hasta(17.7);
  afirmar(unaLinea(r), `frente a P1: una sola línea (${JSON.stringify(r.terr.estado().territorios.map(x => [x.x, x.xVis]))})`);
  afirmar(r.terr.estado().mezcla === 0 && !r.terr.mezclado, 'enfrentados no se mezclan');
  // Vuelve al medio: hueco (lo de atrás) entre los dos.
  r.hasta(19.3);
  a = T(r, 'A'); b = T(r, 'B');
  afirmar(cerca(b.x, 0.45, 0.03) && cerca(b.xVis, b.x, 1e-9) && cerca(a.xVis, a.x, 1e-9), `separados: bordes visibles = bordes (A ${a.xVis}, B ${b.xVis})`);

  // Paso 7: P1 se acerca al medio: enfrentados, la pantalla dividida en una sola línea.
  r.hasta(21.95);
  a = T(r, 'A'); b = T(r, 'B');
  const mEsp = (x1m + D + 0.5 - D) / 2;
  afirmar(unaLinea(r) && cerca(a.xVis, mEsp, 0.03), `pantalla dividida en una sola línea en ~${mEsp} (A ${a.xVis}, B ${b.xVis})`);
  const ca = capaDe(r, AGUA), cf = capaDe(r, FUEGO);
  afirmar(ca && cf && cerca(ca.hi, cf.lo, 1e-9), 'agua [0, m] y fuego [m, 1] se tocan sin hueco');
  afirmar(ca && lr(ca)[1] === 0 && cf && lr(cf)[1] > 0.95, `agua a la izquierda, fuego sobre todo a la derecha (${lr(ca)} / ${lr(cf)})`);
  afirmar(r.terr.sonido().vapor === 0, 'sin vapor antes de cruzarse');

  // Paso 8: se cruzan. Pase lo que pase con los ids, A sigue a P1 y B a P2 hasta que se mezclan.
  let mapeoOk = true, tMezcla = null, vistaCruzados = false;
  r.hasta(24, rr => {
    const e = rr.terr.estado();
    if (rr.terr.mezclado) { tMezcla ??= rr.t; return; }
    const [ta, tb] = e.territorios;
    const x1 = P1.xReal(rr.t), x2 = P2.xReal(rr.t);
    // Después del cruce (separados 0.1 en el otro orden), A tiene que estar del lado de P1. Mientras
    // el cruce está en su parte ambigua (no se distinguen) los ids todavía no se reasignaron.
    if (x1 - x2 > 0.1 && !rr.terr.cruce?.ambiguo) {
      vistaCruzados = true;
      if (!(ta.x > tb.x)) mapeoOk = false;
      if (ta.id != null && ta.id !== P1.id(rr.t)) mapeoOk = false;
      if (tb.id != null && tb.id !== P2.id(rr.t)) mapeoOk = false;
    }
  });
  afirmar(vistaCruzados || tMezcla != null, 'se llegaron a cruzar');
  afirmar(mapeoOk, 'durante el cruce A siguió a P1 y B a P2 (aunque el tracker cambió los ids)');
  afirmar(tMezcla != null && tMezcla < tCruce + 1.2, `se mezclaron solos al cruzarse (t ${tMezcla?.toFixed(2)})`);
  if (tMezcla == null) return r;
  r.hasta(tMezcla + 1.25);
  afirmar(r.terr.sonido().vapor > 0.6, `vapor fuerte durante la mezcla (${r.terr.sonido().vapor.toFixed(2)})`);
  r.hasta(tMezcla + CFG.entrada.mezclaSeg + 0.1);
  a = T(r, 'A'); b = T(r, 'B');
  afirmar(r.terr.mezclaCompleta && a.modo === 'mezcla' && a.x === FUERA_DER && b.x === FUERA_IZQ, `mezcla a toda la pantalla (A ${a.x}, B ${b.x})`);
  for (const k of r.terr.sonido().capas) afirmar(k.lo === 0 && k.hi === 1, `los dos sonidos en toda la pantalla (${JSON.stringify(k)})`);
  afirmar(r.terr.estado().mezcla === 1, 'ancho mezclado visible = 1');
  // P1 y P2 se siguen moviendo: la mezcla no sigue a nadie.
  r.hasta(tMezcla + CFG.entrada.silencioSeg + 0.1);
  const s = r.terr.sonido();
  afirmar(s.vapor === 0 && s.capas.every(k => k.nivel === 0) && r.terr.estado().silencio === 1, `silencio (${JSON.stringify(s)})`);
  afirmar(T(r, 'A').x === FUERA_DER && T(r, 'B').x === FUERA_IZQ, 'la mezcla quedó quieta');
  return r;
}

// ── 2. Casos difíciles ───────────────────────────────────────────────────────────────────────────

// Una persona perdida 0.5 s (vuelve con el mismo id) y otra vez (vuelve con un id nuevo).
function perdida(semilla) {
  const P = new Fisica([[0.5, -0.1], [2.5, 0.4], [3, 0.4], [4, 0.6], [5.5, 0.6], [6.5, 0.3], [20, 0.3]], {
    ids: [[0, 1], [5.05, 9]],
    ocultas: [[3.0, 3.5], [4.55, 5.05]],
  });
  const r = corrida('perdida', [P], { semilla });
  r.hasta(2.95);
  const x0 = T(r, 'A').x;
  let quieto = true;
  r.hasta(3.45, rr => { if (Math.abs(T(rr, 'A').x - x0) > 0.015) quieto = false; });
  r.afirmar(quieto, 'perdida, el borde se queda quieto');
  r.afirmar(T(r, 'A').perdido && T(r, 'A').lado === 1, 'A figura perdido, sigue activo');
  r.hasta(4.4);
  r.afirmar(T(r, 'A').id === 1 && cerca(T(r, 'A').x, 0.6 + D, 0.04) && T(r, 'A').perdidoSeg < 0.1, `volvió con el mismo id y la sigue (${JSON.stringify(T(r, 'A'))})`);
  r.hasta(5.04);
  r.afirmar(T(r, 'A').perdido, 'perdida otra vez');
  r.hasta(5.7);
  r.afirmar(T(r, 'A').id === 9 && T(r, 'A').perdidoSeg < 0.1, `re-adquirida con el id nuevo (${JSON.stringify(T(r, 'A'))})`);
  r.hasta(7);
  r.afirmar(cerca(T(r, 'A').x, 0.3 + D, 0.03), `y la sigue: x ${T(r, 'A').x}`);
  r.afirmar(T(r, 'B').lado === 0, 'el id nuevo no se lo llevó B');
  return r;
}

// Sale por donde entró: el territorio se retira y queda vacío; quien entra después lo toma de nuevo
// (re-entrada), esta vez por la derecha.
function saleYReentra(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2, 0.3], [3, 0.3], [4.5, -0.15]], { ids: [[0, 1]], hasta: 4.5 });
  const P3 = new Fisica([[8, 1.12], [10, 0.7], [20, 0.7]], { ids: [[0, 3]] });
  const r = corrida('sale-y-reentra', [P1, P3], { semilla });
  r.hasta(3);
  r.afirmar(T(r, 'A').lado === 1 && cerca(T(r, 'A').x, 0.35, 0.03), 'A entró con P1');
  r.hasta(4.5);
  r.afirmar(T(r, 'A').x < 0.05, `A volvió con P1 hasta el borde (x ${T(r, 'A').x})`);
  r.hasta(5.5);
  r.afirmar(T(r, 'A').lado === 1, 'perdida hace 1 s: todavía no se retira');
  r.hasta(6.6);
  r.afirmar(T(r, 'A').lado === 0 && T(r, 'A').modo === 'espera' && r.terr.visibles().length === 0, `salió por donde entró: A vacío (${JSON.stringify(T(r, 'A'))})`);
  r.afirmar(r.terr.sonido().capas.length === 0, 'sin sonido de territorios');
  r.hasta(10.2);
  const a = T(r, 'A');
  r.afirmar(a.lado === -1 && a.id === 3 && cerca(a.x, 0.65, 0.04), `re-entrada por la derecha: A otra vez (${JSON.stringify(a)})`);
  r.afirmar(T(r, 'B').lado === 0, 'B vacío');
  return r;
}

// El primero entra por la DERECHA y el segundo por la izquierda; se cruzan y se mezclan.
function primeroPorDerecha(semilla) {
  const P1 = new Fisica([[0.5, 1.12], [2.5, 0.6], [6, 0.6], [8, 0.2], [20, 0.2]], { ids: [[0, 1]] });
  const P2 = new Fisica([[3, -0.12], [5, 0.3], [6, 0.3], [8, 0.75], [20, 0.75]], { ids: [[0, 2]] });
  const r = corrida('primero-por-derecha', [P1, P2], { semilla });
  r.hasta(2.7);
  let a = T(r, 'A');
  r.afirmar(a.lado === -1 && cerca(a.x, 0.55, 0.04), `A entra por la derecha (${JSON.stringify(a)})`);
  let c = capaDe(r, AGUA);
  r.afirmar(c && c.hi === 1 && cerca(c.lo, 0.55, 0.04) && lr(c)[0] < 0.01, 'el agua a la derecha');
  r.hasta(5.3);
  const b = T(r, 'B');
  r.afirmar(b.lado === 1 && b.id === 2 && cerca(b.x, 0.35, 0.04), `B entra por la izquierda (${JSON.stringify(b)})`);
  c = capaDe(r, FUEGO);
  r.afirmar(c && c.lo === 0 && lr(c)[1] === 0, 'el fuego a la izquierda');
  let mezclo = null;
  r.hasta(9.5, rr => { if (rr.terr.mezclado) mezclo ??= rr.t; });
  r.afirmar(mezclo != null, 'al cruzarse se mezclan');
  return r;
}

// Se acercan hasta casi tocarse y vuelven (sin cruzarse): nada de intercambio ni de mezcla.
function acercanYVuelven(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2.5, 0.25], [3, 0.25], [4, 0.42], [4.6, 0.42], [5.6, 0.2], [20, 0.2]], { ids: [[0, 1]] });
  const P2 = new Fisica([[1.2, 1.12], [2.5, 0.75], [3, 0.75], [4, 0.55], [4.6, 0.55], [5.6, 0.8], [20, 0.8]], { ids: [[0, 2]] });
  const r = corrida('acercan-y-vuelven', [P1, P2], { semilla });
  let mezclo = false, maxW = 0;
  r.hasta(7, rr => { if (rr.terr.mezclado) mezclo = true; maxW = Math.max(maxW, rr.terr.estado().mezcla); });
  r.afirmar(!mezclo && maxW === 0, `no se mezclan (ancho mezclado máx ${maxW})`);
  r.afirmar(T(r, 'A').id === 1 && T(r, 'B').id === 2 && cerca(T(r, 'A').x, 0.25, 0.03) && cerca(T(r, 'B').x, 0.75, 0.03), `cada uno con su persona (${JSON.stringify(r.terr.estado().territorios.map(x => [x.id, x.x]))})`);
  return r;
}

// Enfrentados cerca del borde izquierdo (dentro del cruce) y P1 sale de cuadro de golpe: A tiene que
// soltarse del cruce y retirarse (salió por donde entró); B sigue a P2 cuando se va. (Antes A quedaba
// congelado para siempre: mientras dura el cruce no se re-adquiere ni se retira.) Con P2 a 0.09 de
// donde estaba P1 puede parecer que P1 quedó tapada detrás: el cruce espera hasta 2.5 s y después
// cuenta la pérdida (1.2 s para retirarse).
function saleEnElCruce(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2.5, 0.03], [20, 0.03]], { ids: [[0, 1]], hasta: 8 });
  const P2 = new Fisica([[3, 1.12], [5.5, 0.12], [13, 0.12], [15, 0.6], [20, 0.6]], { ids: [[0, 2]] });
  const r = corrida('sale-en-el-cruce', [P1, P2], { semilla });
  r.hasta(7.9);
  r.afirmar(T(r, 'A').lado === 1 && T(r, 'B').lado === -1, 'los dos adentro');
  r.hasta(13.2);
  // (Con el ruido el borde puede quedar apenas pasado CERCA_ENTRADA: entonces queda quieto y perdido,
  // que también es lo de siempre. Lo que no puede pasar es seguir atrapado en el cruce.)
  r.afirmar(!r.terr.cruce && (T(r, 'A').lado === 0 || T(r, 'A').perdidoSeg > 1), `P1 salió en el cruce: A se retiró o figura perdido (${JSON.stringify(T(r, 'A'))})`);
  r.hasta(16);
  r.afirmar(T(r, 'B').id === 2 && cerca(T(r, 'B').x, 0.55, 0.03), `B sigue a P2 (${JSON.stringify(T(r, 'B'))})`);
  return r;
}

// Se juntan hasta taparse (un abrazo de 3.5 s, más que los 2.5 s en que se suelta el cruce) y cada una
// vuelve a su lado: no se cruzaron, así que nada de intercambio ni de mezcla. (Antes el cruce se
// rearmaba al soltarse y al separarse decidía con la velocidad de ANTES del abrazo: "se cruzaron".)
function abrazoLargo(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [3, 0.2], [4, 0.2], [6, 0.47], [9.5, 0.47], [11, 0.2], [20, 0.2]], { ids: [[0, 1]] });
  const P2 = new Fisica([[1, 1.12], [3, 0.8], [4, 0.8], [6, 0.51], [9.5, 0.51], [11, 0.8], [20, 0.8]], { ids: [[0, 2]] });
  const r = corrida('abrazo-largo', [P1, P2], { semilla });
  let mezclo = false;
  r.hasta(13, rr => { if (rr.terr.mezclado) mezclo = true; });
  r.afirmar(!mezclo, 'no se mezclan');
  r.afirmar(T(r, 'A').id === 1 && T(r, 'B').id === 2 && cerca(T(r, 'A').x, 0.25, 0.03) && cerca(T(r, 'B').x, 0.75, 0.03), `cada uno con su persona (${JSON.stringify(r.terr.estado().territorios.map(x => [x.id, x.x]))})`);
  return r;
}

// Un cruce soltado (P1 sin detectar 1.5 s junto a P2) no puede dejar sin velocidad al cruce de
// después: se separan, vuelven a juntarse y se cruzan con los ids intercambiados → se mezclan solos.
function sueltaYCruza(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2.5, 0.3], [6, 0.3], [7, 0.15], [9, 0.15], [11, 0.75], [20, 0.75]], {
    ids: [[0, 1], [9.95, 2]], ocultas: [[3.5, 5]],
  });
  const P2 = new Fisica([[1, 1.12], [3, 0.4], [6, 0.4], [7, 0.6], [9, 0.6], [11, 0.2], [20, 0.2]], { ids: [[0, 2], [9.95, 1]] });
  const r = corrida('suelta-y-cruza', [P1, P2], { semilla });
  let mezclo = null;
  r.hasta(13, rr => { if (rr.terr.mezclado) mezclo ??= rr.t; });
  r.afirmar(mezclo != null && mezclo < 11, `se cruzaron (ids intercambiados) y se mezclaron solos (t ${mezclo?.toFixed(2)})`);
  return r;
}

// Pasos 7→8 con los dos QUIETOS y enfrentados muy cerca (sep 0.03–0.07, menos que lo que hace falta
// para salir de la zona ambigua) 1.2 s, y después se cruzan despacio con ids estables: se tienen que
// mezclar. (Antes la velocidad de la ventana era casi toda quietud, "no se venían acercando", y el
// cruce los descruzaba: nunca se mezclaban.) Y la contracara: quietos igual de cerca y cada uno vuelve
// a su lado → no se mezclan.
function quietosYCruzan(sep, vuelven, limpio = false) {
  return semilla => {
    const a = 0.5 - sep / 2, b = 0.5 + sep / 2;
    const fin1 = vuelven ? 0.2 : 0.85, fin2 = vuelven ? 0.8 : 0.15;
    const P1 = new Fisica([[0.5, -0.12], [3, a], [5.2, a], [8.2, fin1], [20, fin1]], { ids: [[0, 1]] });
    const P2 = new Fisica([[1, 1.12], [3.5, b], [5.2, b], [8.2, fin2], [20, fin2]], { ids: [[0, 2]] });
    const r = corrida(`quietos-${sep}-${vuelven ? 'vuelven' : 'cruzan'}`, [P1, P2], limpio ? { semilla, ruido: 0, vacios: 0 } : { semilla, ruido: Math.min(RUIDO, sep / 4) });
    let mezclo = false;
    r.hasta(11, rr => { if (rr.terr.mezclado) mezclo = true; });
    if (vuelven) r.afirmar(!mezclo, `quietos a ${sep} y vuelven: no se mezclan`);
    else r.afirmar(mezclo, `quietos a ${sep} y se cruzan: se mezclan (A ${JSON.stringify(T(r, 'A'))} B ${JSON.stringify(T(r, 'B'))})`);
    return r;
  };
}

// Enfrentados quietos con temblor (ruido ±0.01): una sola línea todo el tiempo, sin franja mezclada.
function temblor(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2.5, 0.40], [20, 0.40]], { ids: [[0, 1]] });
  const P2 = new Fisica([[1.2, 1.12], [2.5, 0.53], [20, 0.53]], { ids: [[0, 2]] });
  const r = corrida('temblor', [P1, P2], { semilla, ruido: Math.max(RUIDO, 0.012) });
  r.hasta(3.5);
  let siempre = true, maxW = 0;
  r.hasta(9, rr => { if (!unaLinea(rr)) siempre = false; maxW = Math.max(maxW, rr.terr.estado().mezcla); });
  r.afirmar(siempre, 'una sola línea todo el tiempo');
  r.afirmar(maxW === 0 && !r.terr.mezclado, `sin franja mezclada (máx ${maxW})`);
  return r;
}

// PASO AUTO ×3 sin nadie en escena (y un 4.º), MEZCLAR con uno solo, manual y SEGUIR.
function acciones(semilla) {
  const r = corrida('paso-auto', [], { semilla });
  r.hasta(0.5);
  let txt = r.accion(t => t.paso());
  r.afirmar(/A/.test(txt) && T(r, 'A').modo === 'auto' && T(r, 'A').lado === 1, `PASO 1: entra A por la izquierda (${txt})`);
  r.hasta(0.5 + CFG.entrada.pasoSeg + 0.05);
  r.afirmar(cerca(T(r, 'A').x, 0.5, 1e-6), `A llegó a 0.5 (${T(r, 'A').x})`);
  txt = r.accion(t => t.paso());
  r.afirmar(/B/.test(txt) && T(r, 'B').lado === -1, `PASO 2: entra B por la derecha (${txt})`);
  r.hasta(r.t + CFG.entrada.pasoSeg + 0.05);
  r.afirmar(unaLinea(r) && cerca(T(r, 'B').x, 0.5, 1e-6), `B se encontró con A: pantalla dividida (${T(r, 'B').x})`);
  txt = r.accion(t => t.paso());
  r.afirmar(r.terr.mezclado, `PASO 3: se mezclan (${txt})`);
  r.hasta(r.t + CFG.entrada.mezclaSeg + 0.05);
  r.afirmar(r.terr.mezclaCompleta, 'mezcla terminada');
  txt = r.accion(t => t.paso());
  r.afirmar(txt === 'Ya están mezclados', `PASO 4: aviso (${txt})`);
  r.afirmar(typeof r.terr.manual('A', 0.3) === 'string', 'manual sobre la mezcla avisa');
  r.accion(t => t.reiniciar());
  r.afirmar(!r.terr.activo && !r.terr.mezclado, 'REINICIAR: los dos vacíos');

  // MEZCLAR sin nadie: A desde la izquierda, B desde la derecha.
  r.accion(t => t.mezclar());
  r.afirmar(T(r, 'A').lado === 1 && T(r, 'B').lado === -1 && r.terr.mezclado, 'MEZCLAR sin nadie: A por la izquierda, B por la derecha');
  r.hasta(r.t + CFG.entrada.mezclaSeg + 0.05);
  r.afirmar(T(r, 'A').x === FUERA_DER && T(r, 'B').x === FUERA_IZQ, 'barrieron toda la pantalla');
  return r;
}

function mezclarConUno(semilla) {
  const P1 = new Fisica([[0.5, 1.12], [2.5, 0.6], [20, 0.6]], { ids: [[0, 1]] });
  const r = corrida('mezclar-con-uno', [P1], { semilla });
  r.hasta(3);
  r.afirmar(T(r, 'A').lado === -1, 'A entró por la derecha');
  r.accion(t => t.mezclar());
  r.afirmar(T(r, 'B').lado === 1 && T(r, 'B').x === FUERA_IZQ && r.terr.mezclado, `B entra barriendo desde la izquierda (${JSON.stringify(T(r, 'B'))})`);
  r.hasta(3 + CFG.entrada.mezclaSeg / 2);
  r.afirmar(r.terr.sonido().vapor > 0.3, 'vapor al mezclarse');
  r.hasta(3 + CFG.entrada.mezclaSeg + 0.05);
  r.afirmar(T(r, 'A').x === FUERA_IZQ && T(r, 'B').x === FUERA_DER, 'mezcla completa');
  return r;
}

function manualYSeguir(semilla) {
  const P1 = new Fisica([[0.5, -0.12], [2.5, 0.6], [4, 0.6], [5, 0.7], [20, 0.7]], { ids: [[0, 1]] });
  const r = corrida('manual-y-seguir', [P1], { semilla });
  r.hasta(3);
  r.terr.manual('A', 0.3);
  r.hasta(4.5);
  let a = T(r, 'A');
  r.afirmar(a.modo === 'manual' && cerca(a.x, 0.3, 0.005) && a.id === null, `manual: A en 0.3 y no sigue a nadie (${JSON.stringify(a)})`);
  r.afirmar(r.terr.de(1) === null, 'de(1) = null en manual');
  r.terr.manual('B', 0.9);
  r.hasta(5);
  r.afirmar(T(r, 'B').lado === -1 && cerca(T(r, 'B').x, 0.9, 0.01), 'manual B: entra por el lado contrario a A');
  const txt = r.terr.seguir();
  r.hasta(5.6);
  a = T(r, 'A');
  r.afirmar(a.modo === 'persona' && a.id === 1 && cerca(a.x, 0.75, 0.03), `SEGUIR: A vuelve a P1 (${txt}; ${JSON.stringify(a)})`);
  r.afirmar(T(r, 'B').modo === 'persona', 'B también vuelve a modo persona');
  r.hasta(7.5);
  r.afirmar(T(r, 'B').lado === 0, `B, sin nadie a quien seguir y cerca de su borde, se retira (${JSON.stringify(T(r, 'B'))})`);
  return r;
}

function restaurar() {
  const r = corrida('restaurar', [new Fisica([[0, 0.42], [20, 0.42]], { ids: [[0, 5]] })], { semilla: 1, vacios: 0 });
  r.hasta(0.2);
  r.accion(t => t.restaurar({ territorios: [{ capa: 'e1', lado: 1, x: 0.5, modo: 'persona' }, { capa: 'e0', lado: -1, x: 0.8, modo: 'manual' }], mezclado: false }));
  r.hasta(0.8);
  r.afirmar(T(r, 'A').id === 5 && cerca(T(r, 'A').x, 0.47, 0.03), `A restaurado toma a la persona que está (${JSON.stringify(T(r, 'A'))})`);
  r.afirmar(T(r, 'B').modo === 'manual' && cerca(T(r, 'B').x, 0.8, 1e-3), 'B restaurado quieto en manual');
  r.accion(t => t.restaurar({ territorios: [{ lado: 1, x: 1.08, modo: 'mezcla' }, { lado: -1, x: -0.08, modo: 'mezcla' }], mezclado: true }));
  r.hasta(1);
  r.afirmar(r.terr.mezclaCompleta && r.terr.estado().silencio === 1, 'mezcla restaurada, terminada y en silencio');
  r.accion(t => t.restaurar({ territorios: 'basura', mezclado: 'x' }));
  r.afirmar(!r.terr.activo && !r.terr.mezclado, 'restaurar con basura: vacíos, sin romperse');
  r.accion(t => t.restaurar(null));
  r.afirmar(!r.terr.activo, 'restaurar(null): vacíos');
  r.hasta(1.2);
  return r;
}

// Datos rotos del tracker y configuración rota: nunca un NaN, nunca lanza.
function basura() {
  const cfgRota = normalizar({});
  cfgRota.entrada.contacto = NaN; cfgRota.costura.suavizado = 'x'; cfgRota.entrada.mezclaSeg = -3;
  const terr = new Territorios(cfgRota);
  const r = corrida('basura', [], { semilla: 3, cfg: cfgRota });
  const cosas = [null, undefined, 5, 'x', [null, {}, { id: 1 }, { id: 2, xPantalla: NaN }, { id: 3, xPantalla: Infinity, vx: NaN }, { id: 4, xPantalla: 0.02, vx: 'a', edad: NaN, perdida: NaN }]];
  let lanzo = null;
  try {
    for (let i = 0; i < 600; i++) {
      terr.update(i % 7 === 0 ? NaN : DT, i * DT, cosas[i % cosas.length], cfgRota);
      if (i === 100) terr.paso();
      if (i === 200) terr.manual('B', NaN);
      if (i === 210) terr.manual('Z', 0.4);
      if (i === 300) terr.mezclar('x');
      revisar({ terr, afirmar: r.afirmar }, null);
    }
  } catch (e) { lanzo = e; }
  r.afirmar(!lanzo, `nunca lanza (${lanzo?.stack})`);
  return r;
}

// ── Correr todo ──────────────────────────────────────────────────────────────────────────────────
const SEMILLAS = Array.from({ length: arg('--semillas', 25) }, (_, i) => i + 1);
const tabla = [];
function grupo(nombre, fn, semillas = SEMILLAS) {
  let ok = 0;
  const t0 = performance.now();
  for (const s of semillas) { const r = fn(s); if (!r.fallas) ok++; }
  tabla.push({ pasada: nombre, ok: `${ok}/${semillas.length}`, ms: Math.round(performance.now() - t0) });
}
grupo('escaleta (ids estables)', s => escaleta('normal', s));
grupo('escaleta (ids intercambiados en el cruce)', s => escaleta('swap', s));
grupo('escaleta (tapada 0.3 s + ids cambiados/nuevo)', s => escaleta('tapada', s));
grupo('escaleta dura: enfrentados a 0.12, ids interc.', s => escaleta('swap', s, 0.12));
grupo('escaleta dura: enfrentados a 0.12, tapada', s => escaleta('tapada', s, 0.12));
grupo('perdida 0.5 s (mismo id / id nuevo)', perdida);
grupo('sale por donde entró + re-entrada', saleYReentra);
grupo('primero por la derecha', primeroPorDerecha);
grupo('se acercan y vuelven', acercanYVuelven);
grupo('sale de cuadro en el cruce', saleEnElCruce);
grupo('abrazo largo y vuelven', abrazoLargo);
grupo('cruce soltado y después se cruzan', sueltaYCruza);
for (const sep of [0.03, 0.05, 0.07]) grupo(`quietos a ${sep} y se cruzan → mezcla`, quietosYCruzan(sep, false));
for (const sep of [0.05, 0.07]) grupo(`quietos a ${sep} y vuelven → no`, quietosYCruzan(sep, true));
for (const sep of [0.03, 0.05]) grupo(`quietos a ${sep} sin ruido, se cruzan → mezcla`, quietosYCruzan(sep, false, true), [1]);
grupo('enfrentados con temblor', temblor);
grupo('PASO AUTO ×3 + MEZCLAR sin nadie', acciones);
grupo('MEZCLAR con uno solo', mezclarConUno);
grupo('manual + SEGUIR', manualYSeguir);
grupo('restaurar', () => restaurar(), [1]);
grupo('datos y config rotos', () => basura(), [1]);

// Costo: una actualización con dos personas.
{
  const terr = new Territorios(CFG);
  const ps = [{ id: 1, xPantalla: 0.3, vx: 0.2, edad: 5, perdida: 0 }, { id: 2, xPantalla: 0.7, vx: -0.2, edad: 5, perdida: 0 }];
  const N = 200000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) { ps[0].xPantalla = 0.3 + 0.1 * Math.sin(i / 50); terr.update(DT, i * DT, [...ps], CFG); terr.sonido(); terr.visibles(); }
  tabla.push({ pasada: `costo: update+sonido+visibles`, ok: `${((performance.now() - t0) * 1000 / N).toFixed(2)} µs/cuadro`, ms: Math.round(performance.now() - t0) });
}

console.table(tabla);
console.log(`${afirmaciones} afirmaciones, ${fallas.length} fallas`);
if (fallas.length) {
  const muestra = VERBOSO ? fallas : fallas.slice(0, 25);
  console.log(muestra.join('\n'));
  if (!VERBOSO && fallas.length > muestra.length) console.log(`… (${fallas.length - muestra.length} más; --v para todas)`);
  process.exit(1);
}
