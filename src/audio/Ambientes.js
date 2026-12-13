// LOS AMBIENTES (escena 2): el sonido de cada elemento sale de donde está su imagen.
//
//   amb.actualizar({ capas: [{ el: 0..3, lo, hi, nivel }], vapor })     cada cuadro (audio.ambiente)
//
//   bucle A ─┐                      ┌─ izquierda (canal 0) ─┐
//   bucle B ─┼─ suma estéreo ─ div ─┤                       ├─ une ─ volumen (botonera × CAL) → música
//   archivo ─┘                      └─ derecha  (canal 1) ──┘
//
// Uno por elemento (fuego, agua, tierra, aire: el índice `el` es el de config.elementos) y uno para
// el vapor (donde el agua apaga el fuego).
//
// Espacialización: la pantalla es el escenario estéreo. El parlante izquierdo es la mitad izquierda
// de la pantalla: su ganancia depende de cuánto de [lo, hi] cae en [0, 0.5]; el derecho, de cuánto
// cae en [0.5, 1]. Con una curva con PISO (conPiso): una franja angosta ya suena clara (la persona que
// recién entra trae el agua bien audible, no un susurro) y de ahí crece despacio hasta la mitad
// llena. Como los dos canales de cada bucle son texturas independientes del mismo RMS (texturas.js; un
// archivo se prepara igual: prepararArchivo), una región sólo a la izquierda suena sólo por el
// izquierdo (nada se cuela en el otro parlante) y pantalla completa da los dos iguales.
//
// Las ganancias siguen a lo pedido con una constante de 35 ms (llegan al 90 % en ~80 ms y al 95 % en
// ~105 ms): sin clics ni "zipper" aunque cambien cada cuadro. Con el contexto suspendido se guarda y
// se aplica al volver (no se apilan eventos). En el apagón quedan en 0 y lo pedido se guarda.
import { cerrarBucle, limitar, num, rampa, repartidor, seguir } from './utiles.js';

export const CANALES = ['fuego', 'agua', 'tierra', 'aire', 'vapor'];
const ELEMENTOS = 4;                 // fuego..aire; 'vapor' va aparte
const TAU = 0.035;
const W0 = 0.12;                     // la curva con piso: una franja del 12 % de media pantalla ya da −4 dB
const W0_VAPOR = 0.2;
const BLOQUE = 1 << 16;               // muestras entre pausas al preparar un archivo
// RMS de referencia de un ambiente, por canal (los dos bucles juntos, como salen de texturas.js:
// agua 0.101 y 0.045 → 0.11; fuego 0.08 y 0.019 → 0.082; …): a esto se lleva un archivo de Manuel
// antes de la calibración (prepararArchivo), así su volumen queda parecido al sintetizado.
const RMS_REF = { fuego: 0.082, agua: 0.11, tierra: 0.11, aire: 0.085, vapor: 0.078 };

// Cuánto de [lo, hi] cae en cada mitad de la pantalla, como fracción de esa mitad (0..1).
export function cobertura(lo, hi) {
  const a = limitar(num(lo, 0), 0, 1), b = limitar(num(hi, 0), 0, 1);
  if (!(b > a)) return [0, 0];
  return [Math.max(0, Math.min(b, 0.5) - a) / 0.5, Math.max(0, b - Math.max(a, 0.5)) / 0.5];
}

const curvaPiso = w0 => { const norma = 1 - Math.exp(-1 / w0); return w => (w > 0 ? (1 - Math.exp(-Math.min(w, 1) / w0)) / norma : 0); };
export const conPiso = curvaPiso(W0);
const conPisoVapor = curvaPiso(W0_VAPOR);

// [izquierda, derecha] 0..1 de una región [lo, hi] de la pantalla.
export function gananciasLR(lo, hi) {
  const [a, b] = cobertura(lo, hi);
  return [conPiso(a), conPiso(b)];
}

const cero = () => Object.fromEntries(CANALES.map(k => [k, [0, 0]]));

// Un archivo de ambiente (audio/agua.*, …) → el bucle estéreo que suena. Cada parlante es una mitad de
// la pantalla y tiene que llevar la textura COMPLETA todo el tiempo (como los bucles sintetizados), y
// un archivo real no la trae así. Los agua.m4a y fuego.m4a que hay en public/audio/ (medidos):
//  · están corridos a un lado ~9.6 dB (el agua más fuerte a la DERECHA, el fuego a la IZQUIERDA, al
//    revés de la escaleta; el fuego casi sin canal derecho los primeros 5 s): tal cual, el agua que
//    entra por la izquierda sonaba 7 dB más baja que la sintetizada y la pantalla completa ~11 dB
//    corrida a un lado (en vez de L = R);
//  · fuego.m4a tiene 48 s de silencio digital (de 62 a 110 s de sus 113): en bucle, el fuego callaba
//    casi la mitad del tiempo. agua.m4a baja a −78 dB a los 136 s y vuelve de golpe a los 137.
// Por eso: (1) se usa el tramo seguido más largo en el que suena (tramoUtil), (2) en mono, y (3) el
// canal derecho es ese mismo sonido corrido medio bucle: la misma textura, descorrelacionada (el
// bucle ya está cerrado, así que la vuelta de la copia corrida tampoco tiene costura). La imagen
// estéreo del archivo se pierde, pero en este show el estéreo es la posición en la pantalla.
// Async y repartido en tramos (repartidor): un archivo de 2 min son ~13 M de muestras y de un tirón
// trabaría el visual ~35 ms (medido con los de public/audio/).
export async function prepararArchivo(buffer, rms) {
  const pausa = repartidor(4);
  const [i0, i1] = await tramoUtil(buffer, pausa);
  const n = buffer.numberOfChannels, sr = buffer.sampleRate;
  const mono = new AudioBuffer({ length: i1 - i0, numberOfChannels: 1, sampleRate: sr });
  const m = mono.getChannelData(0);
  for (let c = 0; c < n; c++) {
    const d = buffer.getChannelData(c);
    for (let a = 0; a < m.length; a += BLOQUE) {
      for (let i = a, f = Math.min(m.length, a + BLOQUE); i < f; i++) m[i] += d[i0 + i] / n;
      await pausa();
    }
  }
  const lazo = cerrarBucle(mono, Math.min(0.5, mono.duration / 4)).getChannelData(0);
  await pausa();
  const L = lazo.length;
  let s = 0;
  for (let a = 0; a < L; a += BLOQUE) {
    for (let i = a, f = Math.min(L, a + BLOQUE); i < f; i++) s += lazo[i] * lazo[i];
    await pausa();
  }
  const r = Math.sqrt(s / (L || 1));
  const g = r > 1e-6 ? rms / r : 1;
  const out = new AudioBuffer({ length: L, numberOfChannels: 2, sampleRate: sr });
  const izq = out.getChannelData(0), der = out.getChannelData(1), medio = L >> 1;
  for (let a = 0; a < L; a += BLOQUE) {
    for (let i = a, f = Math.min(L, a + BLOQUE); i < f; i++) izq[i] = lazo[i] * g;
    await pausa();
  }
  der.set(izq.subarray(medio), 0);
  der.set(izq.subarray(0, medio), L - medio);
  await igualarEnvolvente(izq, der, sr, pausa);
  return out;
}

// La copia corrida medio bucle tiene la textura de OTRO momento del archivo: si el archivo tiene
// oleadas (agua.m4a: niveles de 1 s entre −28 y −15 dB), con la pantalla llena un parlante sonaba
// hasta ±10 dB más fuerte que el otro durante segundos (medido: |L − R| > 6 dB el 35 % del tiempo) y
// el agua "se corría" de un lado al otro sola. Se le da al derecho la envolvente del izquierdo
// (ventanas de 100 ms, suavizada a ~0.7 s, interpolada, en ronda: el bucle sigue sin costura, tope
// ±12 dB): los dos crecen y bajan juntos y la textura fina sigue descorrelacionada.
async function igualarEnvolvente(izq, der, sr, pausa) {
  const L = izq.length, w = Math.max(1, Math.round(0.1 * sr)), nv = Math.floor(L / w);
  if (nv < 8) return;
  const eL = new Float64Array(nv), eR = new Float64Array(nv);
  for (let k = 0; k < nv; k++) {
    let a = 0, b = 0;
    const f = k === nv - 1 ? L : (k + 1) * w;
    for (let i = k * w; i < f; i++) { a += izq[i] * izq[i]; b += der[i] * der[i]; }
    eL[k] = a / (f - k * w); eR[k] = b / (f - k * w);
    if ((k & 63) === 63) await pausa();
  }
  const R = 3;   // ±3 ventanas: ~0.7 s
  const gan = new Float64Array(nv);
  for (let k = 0; k < nv; k++) {
    let a = 0, b = 0;
    for (let j = -R; j <= R; j++) { const q = (k + j + nv) % nv; a += eL[q]; b += eR[q]; }
    gan[k] = b > 1e-12 ? Math.min(4, Math.max(0.25, Math.sqrt(a / b))) : 1;
  }
  // Ganancia por muestra: lineal entre los centros de las ventanas (en ronda).
  for (let a0 = 0; a0 < L; a0 += BLOQUE) {
    for (let i = a0, f = Math.min(L, a0 + BLOQUE); i < f; i++) {
      const x = i / w - 0.5, k = Math.floor(x), t = x - k;
      const g0 = gan[((k % nv) + nv) % nv], g1 = gan[(k + 1) % nv];
      der[i] *= g0 + (g1 - g0) * t;
    }
    await pausa();
  }
}

// [desde, hasta) en muestras: el tramo seguido más largo en el que el archivo suena. Ventanas de
// 100 ms (la energía del canal más fuerte); "silencio" = 30 dB por debajo del nivel típico (el
// percentil 90) durante 1 s o más (un pozo corto es parte de la textura). Los bordes del tramo se
// recortan mientras estén 12 dB abajo (fundidos de entrada/salida, que en bucle serían un pozo). Si
// el tramo dura menos de 3 s, o el análisis no sirve, se usa el archivo entero.
export async function tramoUtil(buffer, pausa = async () => {}) {
  const sr = buffer.sampleRate, L = buffer.length, n = buffer.numberOfChannels;
  const w = Math.max(1, Math.round(0.1 * sr)), nv = Math.floor(L / w);
  const entero = [0, L];
  if (nv < 30) return entero;
  const e = new Float64Array(nv);
  for (let c = 0; c < n; c++) {
    const d = buffer.getChannelData(c);
    for (let k = 0; k < nv; k++) {
      let s = 0;
      for (let i = k * w, f = i + w; i < f; i++) s += d[i] * d[i];
      if (s / w > e[k]) e[k] = s / w;
      if ((k & 63) === 63) await pausa();
    }
  }
  const ref = Float64Array.from(e).sort()[Math.floor(0.9 * (nv - 1))];
  if (!(ref > 1e-12)) return entero;
  const umbral = ref * 1e-3, borde = ref * Math.pow(10, -1.2);
  // Tramos separados por silencios de 10 ventanas o más.
  let mejor = null, desde = 0, mudas = 0;
  const cerrar = hasta => { if (hasta > desde && (!mejor || hasta - desde > mejor[1] - mejor[0])) mejor = [desde, hasta]; };
  for (let k = 0; k < nv; k++) {
    if (e[k] < umbral) { mudas++; continue; }
    if (mudas >= 10) { cerrar(k - mudas); desde = k; }
    mudas = 0;
  }
  cerrar(nv - mudas);
  if (!mejor) return entero;
  let [a, b] = mejor;
  while (b - a > 1 && e[a] < borde) a++;
  while (b - a > 1 && e[b - 1] < borde) b--;
  if ((b - a) * w < 3 * sr) return entero;
  return [a * w, b === nv ? L : b * w];
}

export class Ambientes {
  constructor() {
    this._ctx = null;
    this._offline = false;
    this._n = null;
    this._pedido = cero();
    this._enviado = Object.fromEntries(CANALES.map(k => [k, [NaN, NaN]]));
    this._silencio = false;
    this._volumenes = Object.fromEntries(CANALES.map(k => [k, 0]));
    this._archivo = Object.fromEntries(CANALES.map(k => [k, false]));
    this.origen = Object.fromEntries(CANALES.map(k => [k, 'sin-iniciar']));
  }

  // ── API (la llama AudioMotor.ambiente) ──

  actualizar(p) {
    try {
      const obj = cero();
      const capas = Array.isArray(p?.capas) ? p.capas : [];
      for (const c of capas.slice(0, 8)) {
        if (!c || typeof c !== 'object') continue;
        // `el` (el contrato); si viene `capa: 'e1'` como en el ev del render, también sirve.
        const el = Math.round(num(c.el, typeof c.capa === 'string' && /^e[0-3]$/.test(c.capa) ? Number(c.capa[1]) : -1));
        if (!(el >= 0 && el < ELEMENTOS)) continue;
        const nivel = limitar(num(c.nivel, 1), 0, 1);
        const [l, r] = gananciasLR(c.lo, c.hi);
        const o = obj[CANALES[el]];
        o[0] = Math.min(1, o[0] + l * nivel);
        o[1] = Math.min(1, o[1] + r * nivel);
      }
      // Vapor: un número (sale por los dos parlantes) o, si algún día Show lo manda, { nivel, lo, hi }
      // (sale de la zona mezclada).
      const v = p?.vapor;
      if (typeof v === 'number') { const g = conPisoVapor(limitar(num(v, 0), 0, 1)); obj.vapor = [g, g]; }
      else if (v && typeof v === 'object') {
        const nivel = limitar(num(v.nivel, 1), 0, 1);
        const [l, r] = gananciasLR(v.lo, v.hi);
        obj.vapor = [l * nivel, r * nivel];
      }
      this._pedido = obj;
      this._aplicar(false);
    } catch { /* nunca lanza */ }
  }

  // Lo que se está pidiendo (antes del volumen), para los medidores de la botonera.
  get sonido() {
    const o = {};
    for (const k of CANALES) o[k] = this._silencio ? [0, 0] : [+this._pedido[k][0].toFixed(3), +this._pedido[k][1].toFixed(3)];
    return o;
  }

  // ── Para el motor ──

  _construir(ctx, destino, offline = false) {
    this._ctx = ctx;
    this._offline = offline;
    this._n = {};
    for (const nombre of CANALES) {
      // channelCountMode explícito con interpretación 'speakers': un archivo mono entra a los dos canales.
      const suma = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
      const div = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      const gL = new GainNode(ctx, { gain: 0 });
      const gR = new GainNode(ctx, { gain: 0 });
      const une = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
      const vol = new GainNode(ctx, { gain: this._volumenes[nombre] });
      suma.connect(div);
      div.connect(gL, 0);
      div.connect(gR, 1);
      gL.connect(une, 0, 0);
      gR.connect(une, 0, 1);
      une.connect(vol).connect(destino);
      this._n[nombre] = { suma, gL, gR, vol, fuentes: [] };
    }
  }

  // texturas = { agua: [A, B], ... } (texturas.js). No pisa a un archivo que ya esté sonando. Entran
  // con un fundido corto: si el show ya pide ese ambiente (la salida se recargó en la escena 2 y las
  // texturas llegan ~1 s después), arrancar de golpe a pleno sería un escalón.
  _usarTexturas(texturas) {
    if (!this._n || !texturas) return;
    for (const nombre of CANALES) {
      const b = texturas[nombre];
      if (!Array.isArray(b) || this._archivo[nombre]) continue;
      this._ponerFuentes(nombre, b, 'sintetizado', 0.05);
    }
  }

  // Un archivo de Manuel (audio/agua.wav, …) reemplaza a los dos bucles: su tramo útil, en bucle sin
  // costura, con los dos canales al RMS del sintetizado (prepararArchivo), y un fundido cruzado de 1 s
  // (sin hueco si ya estaba sonando).
  async _usarArchivo(nombre, buffer, ruta) {
    if (!this._n?.[nombre] || !buffer) return;
    const lazo = await prepararArchivo(buffer, RMS_REF[nombre]);
    this._archivo[nombre] = true;
    this._ponerFuentes(nombre, [lazo], ruta, 1);
  }

  _ponerFuentes(nombre, buffers, origen, fundido) {
    const n = this._n[nombre], ctx = this._ctx;
    const t = ctx.currentTime;
    const viejas = n.fuentes;
    n.fuentes = buffers.filter(Boolean).map(buffer => {
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      const g = new GainNode(ctx, { gain: fundido > 0 ? 0 : 1 });
      src.connect(g).connect(n.suma);
      src.start(t);
      if (fundido > 0) rampa(g.gain, 1, fundido, ctx);
      return { src, g };
    });
    for (const v of viejas) {
      rampa(v.g.gain, 0, Math.max(fundido, 0.05), ctx);
      v.src.onended = () => { try { v.src.disconnect(); v.g.disconnect(); } catch { /* nada */ } };
      try { v.src.stop(t + 2.5 * Math.max(fundido, 0.05) + 0.05); } catch { /* ya parada */ }
    }
    this.origen[nombre] = origen;
  }

  _setVolumenes(vols, seg = 0.08) {
    for (const k of CANALES) {
      this._volumenes[k] = Math.max(0, num(vols[k], this._volumenes[k]));
      if (this._n) rampa(this._n[k].vol.gain, this._volumenes[k], seg, this._ctx);
    }
  }

  // Apagón: a los `desde` s (cuando el master ya está mudo) todo a 0; lo pedido se guarda.
  _silenciar(desde) {
    this._silencio = true;
    if (!this._n) return;
    for (const k of CANALES) {
      for (const p of [this._n[k].gL.gain, this._n[k].gR.gain]) {
        try { p.cancelAndHoldAtTime(desde); p.setValueAtTime(0, desde); } catch { /* nada */ }
      }
      this._enviado[k] = [0, 0];
    }
  }

  _desilenciar() {
    this._silencio = false;
    // Si el apagón fue hace menos de 16 ms, su "a 0" todavía está agendado en el futuro: se cancela.
    if (this._n && this._ctx) {
      const t = this._ctx.currentTime;
      for (const k of CANALES) for (const p of [this._n[k].gL.gain, this._n[k].gR.gain]) { try { p.cancelAndHoldAtTime(t); } catch { /* nada */ } }
    }
    this._aplicar(true);
  }

  _reaplicar() {
    for (const k of CANALES) this._enviado[k] = [NaN, NaN];
    this._aplicar(false);
  }

  _corriendo() { return this._offline || this._ctx?.state === 'running'; }

  _aplicar(forzar) {
    if (!this._n) return;
    // Suspendido: el tiempo no corre y cada cuadro apilaría un evento en el mismo instante.
    if (!this._corriendo()) { for (const k of CANALES) this._enviado[k] = [NaN, NaN]; return; }
    if (this._silencio) return;
    for (const k of CANALES) {
      const pedido = this._pedido[k], enviado = this._enviado[k], n = this._n[k];
      for (let c = 0; c < 2; c++) {
        const v = pedido[c], e = enviado[c];
        if (!forzar && Math.abs(v - e) < 1e-3 && !(v === 0 && e !== 0)) continue;
        seguir(c === 0 ? n.gL.gain : n.gR.gain, v, TAU, this._ctx);
        enviado[c] = v;
      }
    }
  }
}
