import { CONFIG_DEFECTO } from '../comun/config.js';

// LOS TERRITORIOS de la escena 2 (Entrada).
//
// Quien entra primero trae un elemento (territorio A, `entrada.primero`) desde el borde por donde
// entra hasta donde está; quien entra segundo, otro (B, `entrada.segundo`) desde el suyo. Cada borde va
// y viene con su persona. Enfrentados se ven como UNA sola línea (la pantalla dividida); al cruzarse
// se superponen y, pasado un ancho, se mezclan solos a toda la pantalla; después, silencio.
//
// Puro (sin navegador ni Web Audio): lo usa Show cada cuadro y se prueba en Node
// (tools/territorios-prueba.mjs).
//
//   const terr = new Territorios(cfg);
//   terr.update(dt, t, esc.personas, cfg)       cada cuadro (escenas 2–5)
//   terr.paso() · terr.mezclar(seg?) · terr.manual('A'|'B', x) · terr.seguir() · terr.reiniciar()
//                                               (devuelven un texto para avisar, o null)
//   terr.visibles()   → [{ capa, lado, x, alfa }]           ev.territorios (Render)
//   terr.sonido()     → { capas: [{ el, lo, hi, nivel }], vapor }   audio.ambiente
//   terr.estado()     → lo que muestra la botonera
//   terr.de(id)       → 'A' | 'B' | null (a quién sigue cada persona)
//   terr.activo · terr.mezclado · terr.mezclaCompleta
//   terr.persistente() / terr.restaurar(p)
//
// Coordenadas: x de pantalla (0 izquierda → 1 derecha). Cada territorio tiene `lado` +1 (entró por la
// IZQUIERDA: su región es [0, x]), −1 (por la DERECHA: [x, 1]) o 0 (vacío). Su `x` es el borde que
// sigue a la persona; `xVis` es el borde que se VE (los dos bordes se juntan en una sola línea cuando
// están cerca, y una superposición chica no se muestra: ver _visibles).

export const FUERA_IZQ = -0.08;
export const FUERA_DER = 1.08;

const CERCA = 0.12;          // dos personas a menos de esto: A/B se deciden por continuidad, no por id
const AMBIGUO = 0.05;        // ... y a menos de esto (o una tapa a la otra) no se sabe quién es quién
const RESUELTO = 0.08;       // para salir de la zona ambigua tienen que separarse hasta acá (histéresis)
const RADIO_CRUCE = 0.22;    // durante el cruce sólo cuentan las personas cerca de lo predicho
const TAPADA = 0.08;         // una sola a la vista con las dos predicciones a menos de esto: la otra está detrás
const CRUZAN = 0.08;         // pantallas/s con que se tienen que venir acercando para "se cruzaron"
const AMBIGUO_MAX = 1.2;     // s: juntas más que esto, la velocidad de antes ya no dice nada
const VIVA = 0.35;           // s: una pista que el tracker predice (no la ve) más que esto no se sigue
const T_VEL = 0.6;           // s: al predecir, la velocidad de antes se apaga con esta constante
const VENTANA_VEL = 0.3;     // s de historia para medir la velocidad propia de cada persona
const ESPERA_READQ = 0.4;    // s perdida antes de tomar a otra pista (el tracker puede cambiarle el id)
const RADIO_READQ = 0.3;     // ... que esté a menos de esto del borde
const RETIRO_SEG = 1.2;      // s perdida cerca de su borde de entrada → salió por donde entró
const CERCA_ENTRADA = 0.12;
const SOSTENER_MEZCLA = 0.3; // s seguidos con la superposición sobre mezclaDesde para mezclarse
const ENTRA_SONIDO = 0.03;   // ancho visible con que el sonido de un territorio llega a nivel 1

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const suave = x => x * x * (3 - 2 * x);
const num = (v, def) => (Number.isFinite(v) ? v : def);
const r4 = v => Math.round(v * 1e4) / 1e4;
const fueraDe = lado => (lado < 0 ? FUERA_DER : FUERA_IZQ);    // afuera, del lado por donde entró
const finDe = lado => (lado < 0 ? FUERA_IZQ : FUERA_DER);      // afuera, del lado de enfrente
const elemento = (v, def) => clamp(Math.round(num(v, def)), 0, 3);

function nuevo(cual) {
  return {
    cual, capa: cual === 'A' ? 'e1' : 'e0', lado: 0, x: FUERA_IZQ, xVis: FUERA_IZQ, modo: 'espera',
    id: null, perdidoT: 0, manualX: FUERA_IZQ,
    objetivo: null,          // a dónde va el borde (persona); null = se queda quieto
    px: null, pv: 0, tpx: 0, // posición y velocidad propias de su persona (y cuándo se la vio)
    hist: [],                // [{ t, x }] de su persona, para medir la velocidad
    mov: null,               // movimiento programado (auto / mezcla): { desde, hacia, t, dur, curva }
    retirando: false,        // perdida cerca de su borde de entrada: vuelve afuera y queda vacío
    buscar: false,           // SEGUIR / recarga: toma a la persona libre más cercana, sin esperar
  };
}

function vaciar(T) {
  Object.assign(T, {
    lado: 0, x: FUERA_IZQ, xVis: FUERA_IZQ, modo: 'espera', id: null, perdidoT: 0, manualX: FUERA_IZQ,
    objetivo: null, px: null, pv: 0, tpx: 0, hist: [], mov: null, retirando: false, buscar: false,
  });
}

// La configuración que usa este módulo, saneada: una config rota (o parcial, en las pruebas) nunca
// produce un NaN.
function leer(cfg) {
  const de = (def, val) => {
    const out = { ...def };
    for (const k of Object.keys(def)) {
      const v = val?.[k];
      if (typeof def[k] === 'number') out[k] = num(v, def[k]);
      else if (typeof v === typeof def[k]) out[k] = v;
    }
    return out;
  };
  const E = de(CONFIG_DEFECTO.entrada, cfg?.entrada);
  const C = de(CONFIG_DEFECTO.costura, cfg?.costura);
  E.contacto = clamp(E.contacto, 0.005, 0.5);
  E.mezclaDesde = clamp(E.mezclaDesde, 0.02, 1);
  E.mezclaSeg = clamp(E.mezclaSeg, 0.1, 60);
  E.silencioSeg = clamp(E.silencioSeg, 0.1, 300);
  E.bordeSnap = clamp(E.bordeSnap, 0, 0.45);
  E.pasoSeg = clamp(E.pasoSeg, 0.2, 120);
  C.desfase = clamp(C.desfase, -0.3, 0.3);
  C.velocidadMax = clamp(C.velocidadMax, 0.05, 100);
  C.suavizado = clamp(C.suavizado, 0.005, 10);
  return { E, C };
}

// Lo que importa de cada persona de Escenario, saneado. Las pistas que el tracker sólo predice hace
// rato no cuentan: una predicción larga se va de donde está la persona.
function sanear(personas) {
  const out = [];
  if (!Array.isArray(personas)) return out;
  for (const p of personas) {
    if (!p || p.id == null) continue;
    const x = Number(p.xPantalla);
    if (!Number.isFinite(x)) continue;
    const perdida = Number.isFinite(p.perdida) ? Math.max(0, p.perdida) : 0;
    if (perdida > VIVA) continue;
    out.push({
      id: p.id, x: clamp(x, -0.5, 1.5),
      vx: Number.isFinite(p.vx) ? clamp(p.vx, -5, 5) : 0,
      edad: Number.isFinite(p.edad) ? p.edad : 99,
      perdida,
    });
  }
  return out;
}

// Velocidad por cuadrados mínimos sobre la historia (robusta al ruido de la detección, y propia: no
// depende de la velocidad que el tracker le asigna a un id, que se ensucia si el id cambia de persona).
function pendiente(h) {
  const n = h.length;
  const t0 = h[0].t;
  let st = 0, sx = 0;
  for (const p of h) { st += p.t - t0; sx += p.x; }
  const mt = st / n, mx = sx / n;
  let nu = 0, de = 0;
  for (const p of h) { const d = p.t - t0 - mt; nu += d * (p.x - mx); de += d * d; }
  return de > 1e-9 ? nu / de : 0;
}

export class Territorios {
  constructor(cfg) {
    this.A = nuevo('A');
    this.B = nuevo('B');
    this.t = 0;
    this._cfg = undefined;
    this.setConfig(cfg);
    this.reiniciar();
  }

  setConfig(cfg) {
    if (cfg === this._cfg && this.E) return;
    this._cfg = cfg;
    const { E, C } = leer(cfg);
    this.E = E;
    this.C = C;
    // El elemento de cada territorio sale de la config en vivo: cambiarlo en la botonera se ve ya.
    this.A.capa = `e${elemento(E.primero, 1)}`;
    this.B.capa = `e${elemento(E.segundo, 0)}`;
  }

  get activo() { return this.A.lado !== 0 || this.B.lado !== 0; }
  get mezclaCompleta() { return this.mezclado && !this.A.mov && !this.B.mov; }

  reiniciar() {
    vaciar(this.A);
    vaciar(this.B);
    this.mezclado = false;
    this.mezclaT0 = null;
    this.mezclaSeg = this.E.mezclaSeg;
    this.cruce = null;
    this._soltado = false;
    this.superpuestoT = 0;
    this.w = 0;
    this._visibles();
    return 'Territorios reiniciados';
  }

  // ── Cuadro ───────────────────────────────────────────────────────────────────────────────────
  update(dt, t, personas, cfg) {
    if (cfg) this.setConfig(cfg);
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    if (Number.isFinite(t)) this.t = t; else this.t += dt;
    if (!this.mezclado) this._asignar(dt, this.t, sanear(personas));
    this._mover(this.A, dt);
    this._mover(this.B, dt);
    this._visibles();
    if (!this.mezclado && this.w >= this.E.mezclaDesde) {
      this.superpuestoT += dt;
      if (this.superpuestoT >= SOSTENER_MEZCLA) this.mezclar();
    } else this.superpuestoT = 0;
  }

  _sigue(T) { return T.modo === 'persona' && T.lado !== 0; }

  _asignar(dt, t, obs) {
    const { A, B, C } = this;
    const porId = new Map();
    for (const o of obs) porId.set(o.id, o);

    // 1. Seguir. Si las dos personas están cerca, quién es quién se decide por continuidad (_cruce);
    //    si no, por el id del tracker (separadas, el tracker no se confunde).
    const ambos = this._sigue(A) && this._sigue(B) && A.px != null && B.px != null && !A.retirando && !B.retirando;
    if (!ambos) this.cruce = null;
    else if (!this.cruce) {
      const oa = porId.get(A.id), ob = porId.get(B.id);
      const xa = oa?.x ?? A.px, xb = ob?.x ?? B.px;
      // Un cruce que se soltó con una de las dos sin ver (_soltar) sólo vuelve con las dos a la vista:
      // si no, se rearmaba al cuadro siguiente con la posición vieja de la perdida y ella nunca se
      // re-adquiría ni se retiraba.
      if (Math.abs(xa - xb) < CERCA && (!this._soltado || (oa && ob))) {
        this.cruce = { ambiguo: false, tAmb: 0, bMenosA: B.px - A.px, visible: null, sinVel: this._soltado };
        this._soltado = false;
      }
    }
    if (this.cruce) this._cruce(dt, t, obs);
    else {
      let vistas = 0;
      for (const T of [A, B]) {
        if (!this._sigue(T)) continue;
        const o = T.id != null ? porId.get(T.id) : undefined;
        if (o) { this._ver(T, o, t); vistas++; } else this._perder(T, dt);
      }
      // Las dos a la vista y separadas: la velocidad se mide de nuevo y el próximo cruce ya la usa.
      if (vistas === 2) this._soltado = false;
    }

    const tomadas = new Set();
    for (const T of [A, B]) if (T.id != null) tomadas.add(T.id);
    let libres = obs.filter(o => !tomadas.has(o.id));
    const perdido = T => this._sigue(T) && !this.cruce && (T.id == null || !porId.has(T.id));
    const bordeDe = (o, T) => o.x + C.desfase * T.lado;

    // 2. Re-adquirir: el tracker pudo darle otro id a la misma persona (se tapó, salió un instante).
    for (const T of [A, B]) {
      if (!perdido(T) || (!T.buscar && T.perdidoT < ESPERA_READQ)) continue;
      const cands = T.buscar ? libres
        : libres.filter(o => Math.abs(bordeDe(o, T) - T.x) < RADIO_READQ && (o.edad < 1.5 || Math.abs(o.vx) > 0.05));
      if (!cands.length) continue;
      const o = cands.reduce((m, c) => (Math.abs(bordeDe(c, T) - T.x) < Math.abs(bordeDe(m, T) - T.x) ? c : m));
      this._tomar(T, o, t);
      libres = libres.filter(c => c !== o);
    }

    // 3. Salió por donde entró: perdida un rato con el borde cerca de su borde de entrada.
    for (const T of [A, B]) {
      if (!perdido(T) || T.retirando || T.perdidoT < RETIRO_SEG) continue;
      if ((T.lado > 0 ? T.x : 1 - T.x) < CERCA_ENTRADA) { T.retirando = true; T.objetivo = null; T.buscar = false; }
    }

    // 4. Entrar: una persona libre que recién aparece, o que está cerca de un borde caminando hacia
    //    adentro. Las que están cerca del borde de un territorio que perdió a su persona quedan para él.
    if (A.lado === 0 || B.lado === 0) {
      const reservada = o => [A, B].some(T => perdido(T) && Math.abs(bordeDe(o, T) - T.x) < RADIO_READQ);
      const aBorde = o => Math.min(Math.abs(o.x), Math.abs(1 - o.x));
      const haciaAdentro = o => (o.x < 0.5 ? o.vx : -o.vx);
      const entrando = libres
        .filter(o => !reservada(o) && (o.edad < 2 || (aBorde(o) < 0.25 && haciaAdentro(o) > 0.05)))
        .sort((a, b) => aBorde(a) - aBorde(b));
      for (const T of [A, B]) {
        if (T.lado !== 0 || T.modo !== 'espera') continue;
        const o = entrando.shift();
        if (!o) break;
        T.lado = o.x < 0.5 ? 1 : -1;
        T.x = fueraDe(T.lado);
        this._tomar(T, o, t);
      }
    }
  }

  // Las dos personas cerca. Mientras se distinguen (separadas más que AMBIGUO) cada territorio toma a
  // la que mejor continúa su trayectoria (posición predicha), aunque el tracker les haya cambiado los
  // ids. Cuando no se distinguen:
  //   · una tapa a la otra (se ve una sola, y se nota de quién es): a la de adelante se la sigue por
  //     continuidad; al reaparecer la de atrás, cada una con la suya;
  //   · pegadas (o no se sabe cuál se ve): los bordes siguen lo predicho, y al volver a separarse se
  //     decide si se cruzaron: sí, si antes se venían acercando (cada una sigue en el sentido en que
  //     venía; la velocidad se mide con su historia propia, no con la que el tracker le da a un id).
  // Es lo que hace falta para el paso 8: si el tracker intercambia los ids justo en el cruce, seguir los
  // ids "descruzaría" los territorios y nunca se mezclarían.
  _cruce(dt, t, obs) {
    const { A, B } = this;
    const cr = this.cruce;
    const pA = this._prediccion(A, t), pB = this._prediccion(B, t);
    const cerca = obs.filter(o => Math.min(Math.abs(o.x - pA), Math.abs(o.x - pB)) < RADIO_CRUCE);
    let par = null;
    for (const a of cerca) {
      if (Math.abs(a.x - pA) >= RADIO_CRUCE) continue;
      for (const b of cerca) {
        if (a === b || Math.abs(b.x - pB) >= RADIO_CRUCE) continue;
        const c = Math.abs(a.x - pA) + Math.abs(b.x - pB);
        if (!par || c < par.c) par = { a, b, c };
      }
    }
    const sep = par ? Math.abs(par.a.x - par.b.x) : 0;
    // ¿Este cuadro no deja distinguir a una de otra? Dos pegadas, o una sola a la vista con las dos
    // predicciones encima (la otra está detrás). Un cuadro sin nadie no cambia nada (la detección se
    // cortó: no dice que se hayan juntado).
    let ambiguo = cr.ambiguo;
    if (par) ambiguo = sep < (cr.ambiguo ? RESUELTO : AMBIGUO);
    else if (cerca.length === 1 && !cr.ambiguo) {
      const o = cerca[0];
      ambiguo = Math.abs(o.x - pA) < TAPADA && Math.abs(o.x - pB) < TAPADA;
    }
    if (par && !ambiguo) {
      let { a, b } = par;
      if (cr.ambiguo && cr.visible) {
        // Una tapó a la otra y a la de adelante se la siguió todo el tiempo: se queda con la que
        // continúa su recorrido; la que estaba detrás, con la otra.
        const V = cr.visible === 'A' ? A : B;
        const pV = V === A ? pA : pB;
        const [sigue, otra] = Math.abs(a.x - pV) <= Math.abs(b.x - pV) ? [a, b] : [b, a];
        [a, b] = V === A ? [sigue, otra] : [otra, sigue];
      } else if (cr.ambiguo) {
        const orden = Math.sign(cr.bMenosA) || 1;            // +1: A estaba a la izquierda de B
        const acercandose = (A.pv - B.pv) * orden;            // > 0: se venían juntando
        // La velocidad de antes sólo dice algo si estuvieron juntas poco (y no viene de un cruce
        // soltado por un abrazo largo, donde ya se la descartó).
        const sabe = !cr.sinVel && t - cr.tAmb < AMBIGUO_MAX;
        const cruzaron = sabe && acercandose > CRUZAN;
        // Si la velocidad no dice "se cruzaron" (no hay, o no se venían acercando: p. ej. enfrentadas
        // QUIETAS a menos de RESUELTO que después se cruzan, paso 7→8: la ventana de velocidad es casi
        // toda quietud) y el tracker les conservó los ids, se le cree (+1 tal cual, −1 intercambiados);
        // si no, cada una vuelve a su lado (no se cruzaron). Antes, quietas y enfrentadas a < 0.08, el
        // cruce las "descruzaba" y nunca se mezclaban aunque el tracker las siguiera bien.
        const porIds = cruzaron ? 0 : (a.id === A.id && b.id === B.id ? 1 : a.id === B.id && b.id === A.id ? -1 : 0);
        const [izq, der] = a.x <= b.x ? [a, b] : [b, a];
        if (porIds < 0) [a, b] = [b, a];
        else if (!porIds) {
          a = (orden > 0) !== cruzaron ? izq : der;
          b = a === izq ? der : izq;
        }
      }
      cr.ambiguo = false;
      cr.visible = null;
      cr.sinVel = false;                                    // se las vuelve a ver separadas: velocidad nueva
      A.id = a.id; B.id = b.id;
      this._ver(A, a, t);
      this._ver(B, b, t);
      cr.bMenosA = B.px - A.px;
      if (sep > CERCA + 0.03) this.cruce = null;          // ya separadas: vuelve el seguimiento por id
      return;
    }
    if (!cerca.length) {
      // No se ve a ninguna de las dos: como cualquier persona perdida (el borde se queda quieto).
      this._perder(A, dt);
      this._perder(B, dt);
      if (Math.min(A.perdidoT, B.perdidoT) > 1) this._soltar();
      return;
    }
    if (!ambiguo) {
      // Una sola a la vista y claramente de uno de los dos: ese la sigue; el otro espera quieto.
      const o = cerca[0];
      const T = Math.abs(o.x - pA) <= Math.abs(o.x - pB) ? A : B, O = T === A ? B : A;
      T.id = o.id;
      if (O.id === o.id) O.id = null;
      this._ver(T, o, t);
      this._perder(O, dt);
      cr.bMenosA = B.px - A.px;
      // La otra no aparece (salió de cuadro, el tracker la soltó) y la que se ve ya se alejó de donde
      // se la vio por última vez, o pasó un rato: se suelta el cruce y valen las reglas de siempre
      // (re-adquirir, salió por donde entró). Si no, el territorio perdido quedaba congelado para
      // siempre (mientras dura el cruce no se re-adquiere ni se retira).
      if (O.perdidoT > 1 || Math.abs(T.px - O.px) > CERCA + 0.03) this._soltar();
      return;
    }
    if (!cr.ambiguo) {
      cr.ambiguo = true;
      cr.tAmb = t;
      // Si empieza con una sola a la vista y se nota de quién es (la más cerca de su predicción), es
      // la de adelante: se la sigue por continuidad mientras la otra está tapada.
      cr.visible = null;
      if (cerca.length === 1) {
        const dA = Math.abs(cerca[0].x - pA), dB = Math.abs(cerca[0].x - pB);
        if (Math.abs(dA - dB) > 0.015) cr.visible = dA < dB ? 'A' : 'B';
      }
    }
    const holgura = cerca.length > 1 ? 0.04 : 0.12;
    let lo = Infinity, hi = -Infinity;
    for (const o of cerca) { lo = Math.min(lo, o.x); hi = Math.max(hi, o.x); }
    A.perdidoT = B.perdidoT = 0;
    if (cr.visible) {
      const V = cr.visible === 'A' ? A : B, H = V === A ? B : A;
      const pV = V === A ? pA : pB, pH = V === A ? pB : pA;
      const o = cerca.reduce((m, c) => (Math.abs(c.x - pV) < Math.abs(m.x - pV) ? c : m));
      V.id = o.id;
      if (H.id === o.id) H.id = null;
      this._ver(V, o, t);
      H.objetivo = this._objetivoDe(H, clamp(pH, lo - holgura, hi + holgura));
    } else {
      // Lo predicho, sin irse de donde están las personas que se ven (la tapada está detrás de la otra).
      A.objetivo = this._objetivoDe(A, clamp(pA, lo - holgura, hi + holgura));
      B.objetivo = this._objetivoDe(B, clamp(pB, lo - holgura, hi + holgura));
    }
    // Juntas demasiado tiempo (un abrazo): se suelta el cruce y sigue cada uno con el id que tenga;
    // si se separan después, las reglas de siempre (re-adquirir) lo arreglan.
    if (t - cr.tAmb > 2.5) this._soltar();
  }

  // Suelta el cruce: no se rearma hasta ver a las dos (ver _asignar) y la velocidad de antes ya no
  // decide si se cruzaron. (Antes, tras un abrazo de más de 2.5 s el cruce se rearmaba al cuadro
  // siguiente con la velocidad de ANTES del abrazo: al separarse "se habían cruzado" aunque cada una
  // volviera a su lado, y los territorios se mezclaban solos.)
  _soltar() {
    this.cruce = null;
    this._soltado = true;
    for (const T of [this.A, this.B]) { T.pv = 0; T.hist = []; }
  }

  _prediccion(T, t) {
    const d = Math.max(0, t - T.tpx);
    const p = T.px + T.pv * T_VEL * (1 - Math.exp(-d / T_VEL));
    return Number.isFinite(p) ? p : T.x;
  }

  _tomar(T, o, t) {
    T.modo = 'persona';
    T.id = o.id;
    T.buscar = false;
    T.retirando = false;
    T.mov = null;
    T.hist = [];
    this._ver(T, o, t);
  }

  _ver(T, o, t) {
    T.perdidoT = 0;
    T.retirando = false;
    const h = T.hist;
    const ult = h[h.length - 1];
    // Una muestra por inferencia (la salida dibuja a 60, la cámara llega a ~30): misma x, mismo dato.
    // Pero una persona quieta igual suma una cada tanto, para que su velocidad vuelva a 0.
    if (!ult || ult.x !== o.x || t - ult.t > 0.1) h.push({ t, x: o.x });
    while (h.length > 2 && t - h[0].t > VENTANA_VEL) h.shift();
    const v = h.length >= 3 && h[h.length - 1].t - h[0].t >= 0.08 ? pendiente(h) : o.vx;
    T.pv = clamp(Number.isFinite(v) ? v : 0, -3, 3);
    T.px = o.x;
    T.tpx = t;
    T.objetivo = this._objetivoDe(T, o.x);
  }

  _perder(T, dt) {
    T.perdidoT += dt;
    T.objetivo = null;
  }

  // Dónde va el borde para una persona en px: un poco adelante de ella (desfase), y si queda cerca del
  // borde de enfrente de la pantalla, hasta afuera (la pantalla se completa).
  _objetivoDe(T, px) {
    let obj = px + this.C.desfase * T.lado;
    const s = this.E.bordeSnap;
    if (T.lado > 0 && obj > 1 - s) obj = FUERA_DER;
    else if (T.lado < 0 && obj < s) obj = FUERA_IZQ;
    return clamp(obj, FUERA_IZQ, FUERA_DER);
  }

  _mover(T, dt) {
    if (T.lado === 0) return;
    if (T.modo === 'auto' || T.modo === 'mezcla') {
      const m = T.mov;
      if (m) {
        m.t += dt;
        const k = clamp(m.t / m.dur);
        const hacia = typeof m.hacia === 'function' ? m.hacia() : m.hacia;
        const f = m.curva === 'salida' ? 1 - (1 - k) * (1 - k) : suave(k);
        T.x = k >= 1 ? hacia : m.desde + (hacia - m.desde) * f;
        if (k >= 1) T.mov = null;
      }
    } else if (T.modo === 'manual') {
      T.x += (T.manualX - T.x) * (1 - Math.exp(-dt / 0.08));
    } else if (T.retirando) {
      const fuera = fueraDe(T.lado);
      T.x += (fuera - T.x) * (1 - Math.exp(-dt / 0.2));
      if (Math.abs(T.x - fuera) < 0.01) { vaciar(T); return; }
    } else if (T.objetivo != null) {
      const k = 1 - Math.exp(-dt / this.C.suavizado);
      const tope = this.C.velocidadMax * dt;
      T.x += clamp((T.objetivo - T.x) * k, -tope, tope);
    }
    if (!Number.isFinite(T.x)) T.x = fueraDe(T.lado);
    T.x = clamp(T.x, FUERA_IZQ, FUERA_DER);
  }

  // Los bordes que se VEN. Con un territorio de cada lado (izq = el de lado +1, der = el de −1,
  // d = der.x − izq.x, c = entrada.contacto, m = el punto medio):
  //   · separados (d ≥ 0): hueco visible 0 si d ≤ c (una sola línea: la pantalla dividida), d si
  //     d ≥ 2c, y en el medio una curva continua y monótona;
  //   · superpuestos (d < 0): ancho mezclado visible 0 si −d ≤ c/2, −d si −d ≥ 1.5c, curva en el medio.
  // Así dos personas enfrentadas que tiemblan no abren un hueco negro ni una franja mezclada.
  _visibles() {
    const { A, B } = this;
    const c = this.E.contacto;
    A.xVis = A.x;
    B.xVis = B.x;
    this.w = 0;
    if (A.lado !== 0 && B.lado !== 0 && A.lado === -B.lado) {
      const izq = A.lado > 0 ? A : B, der = A.lado > 0 ? B : A;
      const d = der.x - izq.x, m = (izq.x + der.x) / 2;
      // (Donde la curva vale d o −d, el borde visible ES el borde: se copia, sin restos de redondeo.)
      if (d >= 2 * c || -d >= 1.5 * c) { /* se ven donde están */ }
      else if (d >= 0) {
        const g = d <= c ? 0 : d * suave((d - c) / c);
        izq.xVis = m - g / 2;
        der.xVis = m + g / 2;
      } else {
        const e = -d;
        const w = e <= c / 2 ? 0 : e * suave((e - c / 2) / c);
        izq.xVis = m + w / 2;
        der.xVis = m - w / 2;
      }
      // El ancho mezclado que cae DENTRO de la pantalla (una superposición afuera no cuenta).
      this.w = Math.max(0, Math.min(1, izq.xVis) - Math.max(0, der.xVis));
    }
  }

  // ── Acciones (botonera) ──────────────────────────────────────────────────────────────────────

  // PASO AUTO (ESPACIO): el respaldo si la cámara falla. Entra A; después B hasta encontrarse con A;
  // después se mezclan.
  paso() {
    const { A, B, E } = this;
    if (this.mezclado) return 'Ya están mezclados';
    if (A.lado === 0 || B.lado === 0) {
      const T = A.lado === 0 ? A : B, O = T === A ? B : A;
      T.lado = O.lado !== 0 ? -O.lado : 1;
      T.x = fueraDe(T.lado);
      T.modo = 'auto';
      T.id = null; T.retirando = false; T.buscar = false; T.objetivo = null; T.perdidoT = 0;
      const hacia = O.lado !== 0 ? () => (O.lado !== 0 ? O.x : 0.5) : 0.5;
      T.mov = { desde: T.x, hacia, t: 0, dur: E.pasoSeg, curva: 'suave' };
      return `PASO: entra ${T.cual} por la ${T.lado > 0 ? 'izquierda' : 'derecha'}`;
    }
    this.mezclar();
    return 'PASO: se mezclan';
  }

  // MEZCLAR: los dos a toda la pantalla en `seg` (los que faltan entran barriendo desde su lado).
  mezclar(seg) {
    if (this.mezclado) return 'Ya están mezclados';
    const { A, B } = this;
    if (A.lado === 0 && B.lado === 0) { A.lado = 1; A.x = FUERA_IZQ; B.lado = -1; B.x = FUERA_DER; }
    else if (A.lado === 0) { A.lado = -B.lado; A.x = fueraDe(A.lado); }
    else if (B.lado === 0 || B.lado === A.lado) { B.lado = -A.lado; B.x = fueraDe(B.lado); }
    const dur = clamp(num(seg, this.E.mezclaSeg), 0.05, 60);
    for (const T of [A, B]) {
      Object.assign(T, { modo: 'mezcla', id: null, buscar: false, retirando: false, objetivo: null, perdidoT: 0 });
      T.mov = { desde: T.x, hacia: finDe(T.lado), t: 0, dur, curva: 'salida' };
    }
    this.mezclado = true;
    this.mezclaT0 = this.t;
    this.mezclaSeg = dur;
    this.cruce = null;
    this.superpuestoT = 0;
    return 'Se mezclan';
  }

  // Deslizador manual de un territorio (x de pantalla). Deja de seguir a su persona hasta SEGUIR.
  manual(cual, x) {
    if (!Number.isFinite(x)) return null;
    if (this.mezclado) return 'Ya están mezclados (REINICIAR para volver a empezar)';
    const T = cual === 'B' ? this.B : this.A, O = T === this.A ? this.B : this.A;
    if (T.lado === 0) {
      T.lado = O.lado !== 0 ? -O.lado : (T === this.A ? 1 : -1);
      T.x = fueraDe(T.lado);
    }
    Object.assign(T, { modo: 'manual', manualX: clamp(x, FUERA_IZQ, FUERA_DER), id: null, mov: null, retirando: false, buscar: false, objetivo: null, perdidoT: 0 });
    return null;
  }

  // SEGUIR PERSONAS: los territorios en manual o auto vuelven a seguir a la persona libre más cercana.
  seguir() {
    if (this.mezclado) return 'Ya están mezclados (REINICIAR para volver a empezar)';
    let n = 0;
    for (const T of [this.A, this.B]) {
      if (T.modo !== 'manual' && T.modo !== 'auto') continue;
      n++;
      Object.assign(T, { modo: 'persona', mov: null, id: null, objetivo: null, perdidoT: ESPERA_READQ, buscar: true, hist: [], px: null });
    }
    return n ? 'Siguen a las personas' : 'Ya siguen a las personas';
  }

  // ── Para Render, audio y la botonera ─────────────────────────────────────────────────────────
  visibles() {
    const out = [];
    for (const T of [this.A, this.B]) if (T.lado !== 0) out.push({ capa: T.capa, lado: T.lado, x: T.xVis, alfa: 1 });
    return out;
  }

  // Elementos: región visible [lo, hi] y nivel (sube con el ancho visible, así no hay un clic al
  // entrar; baja a 0 en el silencio). Vapor: el ancho mezclado, con un empujón al mezclarse. Desde que
  // empieza la mezcla, los elementos se apagan en el 60 % de silencioSeg y el vapor en silencioSeg: se
  // oye el agua apagando el fuego y después nada.
  sonido() {
    const g = this._silencio();
    const capas = [];
    for (const T of [this.A, this.B]) {
      if (T.lado === 0) continue;
      const v = clamp(T.xVis);
      const lo = T.lado > 0 ? 0 : v, hi = T.lado > 0 ? v : 1;
      capas.push({ el: Number(T.capa.slice(1)), lo, hi, nivel: clamp((hi - lo) / ENTRA_SONIDO) * g.el });
    }
    let vapor = this.w;
    if (this.mezclado) vapor = Math.max(vapor, suave(clamp((this.t - this.mezclaT0) / (0.5 * this.mezclaSeg))));
    return { capas, vapor: clamp(vapor) * g.vapor };
  }

  _silencio() {
    if (!this.mezclado) return { el: 1, vapor: 1, silencio: 0 };
    const tau = Math.max(0, this.t - this.mezclaT0), S = this.E.silencioSeg;
    const s = suave(clamp(tau / S));
    return { el: 1 - suave(clamp(tau / (0.6 * S))), vapor: 1 - s, silencio: s };
  }

  de(id) {
    if (id == null) return null;
    for (const T of [this.A, this.B]) if (this._sigue(T) && T.id === id) return T.cual;
    return null;
  }

  estado() {
    return {
      territorios: [this.A, this.B].map(T => ({
        cual: T.cual, capa: T.capa, lado: T.lado, x: r4(T.x), xVis: r4(T.xVis), modo: T.modo,
        id: this._sigue(T) ? T.id : null,
        perdido: this._sigue(T) && (T.id == null || T.perdidoT > 0),
        perdidoSeg: this._sigue(T) ? r4(T.perdidoT) : 0,
        retirando: T.retirando,
      })),
      mezcla: r4(clamp(this.w)),
      mezclado: this.mezclado,
      silencio: r4(this._silencio().silencio),
      cruce: !!this.cruce,
    };
  }

  persistente() {
    return {
      territorios: [this.A, this.B].map(T => ({ capa: T.capa, lado: T.lado, x: r4(T.x), modo: T.modo })),
      mezclado: this.mezclado,
    };
  }

  // La salida se recargó: los territorios vuelven donde estaban. Los que seguían a alguien toman a la
  // persona más cercana (la misma, con otro id); los manuales/auto quedan quietos ahí (SEGUIR los
  // suelta); una mezcla vuelve terminada y en silencio.
  restaurar(p) {
    this.reiniciar();
    const lista = Array.isArray(p?.territorios) ? p.territorios : [];
    [this.A, this.B].forEach((T, i) => {
      const q = lista[i];
      const lado = q?.lado === 1 || q?.lado === -1 ? q.lado : 0;
      if (!lado) return;
      T.lado = lado;
      T.x = clamp(num(Number(q.x), fueraDe(lado)), FUERA_IZQ, FUERA_DER);
      if (q.modo === 'manual' || q.modo === 'auto') { T.modo = 'manual'; T.manualX = T.x; }
      else if (q.modo === 'mezcla') T.modo = 'mezcla';
      else Object.assign(T, { modo: 'persona', id: null, perdidoT: ESPERA_READQ, buscar: true });
    });
    if (p?.mezclado === true || lista.some(q => q?.modo === 'mezcla')) this.mezclaYa();
    this._visibles();
  }

  // Mezcla ya terminada (sin animación) y en silencio: para restaurar o para un fondo inmediato.
  mezclaYa() {
    this.mezclar(0.05);
    for (const T of [this.A, this.B]) { T.x = finDe(T.lado); T.mov = null; }
    this.mezclaT0 = this.t - this.E.silencioSeg - 1;
    this._visibles();
  }
}
