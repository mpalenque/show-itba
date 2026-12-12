// EL GRAVE: el drone de la escena 1, cuyo pasabajos sigue a la línea horizontal.
//
//   sierra −5¢ ─ pan izq ┐
//   sierra +5¢ ─ pan der ┼─ gen ─ saturación tanh ─ LP1 ─ LP2 ────────────────┐
//   sierra 110 Hz ───────┤                    (24 dB/oct, resonante)           ├─ HP 20 Hz ─ respiración ─ nivel A ─ nivel B ─┬─ volumen → master
//   ruido rosado ────────┘                                  sub 27.5 Hz ───────┘                                              └─ analizador (nivelActual)
//
// Por qué así:
//  · Dos sierras apenas desafinadas (±5 cents, y una deriva ±4) laten lento entre sí (un batido cada
//    2–5 s): el sonido se mueve solo. Más desafinación hace que la fundamental se cancele en mono
//    cada 2 s (un PA mono "pierde" el grave a pulsos). Y una
//    sierra tiene TODOS los armónicos, que es lo que hace que el barrido del filtro se oiga (un seno
//    filtrado no cambia nada). La octava (110 Hz) espesa el medio; el ruido rosado, bajito, es el
//    "aire" que aparece cuando el filtro abre del todo.
//  · El sub (27.5 Hz) entra DESPUÉS de la saturación y del filtro: si saturara ensuciaría a las
//    sierras con intermodulación. Va moderado y fijo (un PA casi no lo reproduce, y a nivel alto
//    fuerza a los subwoofers por debajo de su sintonía), y el HP de 20 Hz corta lo infrasónico.
//  · Pasabajos de 4.º orden con dos biquads: el primero es la etapa Butterworth (Q 0.54) y el
//    segundo lleva la resonancia. `horizontal.resonancia` = cuántos dB sobresale el filtro justo en
//    el corte respecto de la banda pasante (−3 = plano Butterworth, 7 = el "canto" del filtro).
//  · El corte se maneja por `detune` (cents) sobre una frecuencia base = corteMin: el suavizado de
//    ~50 ms ocurre en el dominio logarítmico (como se oye), y el LFO de respiración se suma en
//    cents al mismo parámetro.
//  · Sin compensación de volumen según el corte: medido, el RMS queda casi plano en todo el barrido
//    (con el filtro cerrado la resonancia levanta la fundamental de 55 Hz). Al oído eso es lo
//    natural: abajo profundo y más suave (55 Hz "suena" menos que los medios a igual energía),
//    arriba brillante y presente. Una compensación probada (+6 dB abajo) dejaba el grave cerrado
//    7 LU MÁS fuerte que abierto: al revés de lo que pide la escena.
//  · El nivel (objetivo) pasa por DOS ganancias en cascada con la raíz del valor: una rampa lineal
//    en cada una da una curva cuadrática, que al oído es un fundido parejo (una rampa lineal sola
//    suena a que no baja nada y después se corta de golpe). La rampa se lleva en cuenta propia
//    (`_rampa`) y se ancla exacta en cada cambio: dura lo que dice y nunca salta.
import { ruidoRosado } from './sintesis.js';
import { curvaTanh, limitar, num, qDb, rampa, rampaLineal, rmsDe, seguir } from './utiles.js';

const Q1 = 0.5412;                  // primera etapa de un Butterworth de 4.º orden (Q lineal)
const Q1_DB = qDb(Q1);              // ≈ −5.33 dB (Web Audio: el Q del lowpass va en dB)
const TAU_CORTE = 0.022;            // s → llega al ~90 % en ~50 ms
const LFO_FILTRO_HZ = 0.045, LFO_FILTRO_CENTS = 240;   // respira cada ~22 s, ±⅕ de octava
const LFO_AMP_HZ = 0.083, LFO_AMP_PROF = 0.1;          // ±10 % de volumen cada ~12 s
// El 1.0 de nivelActual. El RMS (mono, ventana de 85 ms) del grave a nivel 1 mide ~0.30 de media en
// todo el barrido, con picos de ~0.45 cuando la resonancia pasa por la fundamental (ver
// pruebas/audio.html): con 0.5 el pulso visual anda por ~0.6 y le queda lugar para las
// respiraciones sin quedar clavado en 1.
const RMS_REFERENCIA = 0.5;
const RMS_ARCHIVO = 0.22;           // a qué RMS se lleva un grave.* de archivo antes del filtro
const SUB = 0.1;                    // amplitud del sub de 27.5 Hz (después del filtro)

export class Grave {
  constructor() {
    this._n = null;                 // nodos (null hasta construir)
    this._ctx = null;
    this._offline = false;
    this._nivel = 0;                // nivel pedido 0..1
    this._segPendiente = 1;
    this._pendiente = true;         // hay un objetivo sin aplicar (se aplica al construir/reanudar)
    this._rampa = { t0: 0, a0: 0, t1: 0, a1: 0 };   // en raíz del nivel (ver arriba)
    this._corte = 0.5;              // corte pedido 0..1
    this._corteEnviado = NaN;
    this._filtro = { corteMin: 45, corteMax: 2400, resonancia: 7 };
    this._volumen = 0.7;
    this._buf = null;
    this.origen = 'sintetizado';
    // Los métodos públicos se pasan sueltos (Show puede guardar `audio.grave.corte`): atados.
    this.objetivo = this.objetivo.bind(this);
    this.corte = this.corte.bind(this);
  }

  // ── API pública ──

  // Lleva la ganancia del grave a `nivel` (0..1) en `seg` segundos. Antes de construir, o con el
  // contexto suspendido (el tiempo no corre: no hay fundido que hacer), se guarda y se aplica al
  // arrancar/reanudar, desde donde esté, en los mismos `seg`.
  objetivo(nivel, seg = 1) {
    try {
      this._nivel = limitar(num(nivel, 0), 0, 1);
      const dur = limitar(num(seg, 1), 0, 600);
      if (!this._n || !this._corriendo()) { this._segPendiente = dur; this._pendiente = true; return; }
      this._pendiente = false;
      const ahora = this._ctx.currentTime;
      const a0 = this._raiz(ahora);
      const a1 = Math.sqrt(this._nivel);
      const d = Math.max(dur, 0.02);
      this._rampa = { t0: ahora, a0, t1: ahora + d, a1 };
      rampaLineal(this._n.nivA.gain, a0, a1, d, this._ctx);
      rampaLineal(this._n.nivB.gain, a0, a1, d, this._ctx);
    } catch { /* nunca lanza */ }
  }

  // 0..1 → corteMin..corteMax exponencial, suavizado ~50 ms. Se puede llamar cada cuadro.
  corte(c) {
    try {
      this._corte = limitar(num(c, this._corte), 0, 1);
      // Con el contexto suspendido el tiempo no corre: cada llamada agendaría un evento en el mismo
      // instante y la línea de tiempo del parámetro crecería sin límite (horas a 60 por segundo si
      // nadie hace clic). Se guarda y se aplica al reanudar (_reaplicar).
      if (!this._n || !this._corriendo()) { this._corteEnviado = NaN; return; }
      // Cada cuadro con el mismo valor no agenda nada (la línea de tiempo del parámetro no crece).
      if (Math.abs(this._corte - this._corteEnviado) < 1e-4) return;
      this._corteEnviado = this._corte;
      const { lp1, lp2 } = this._n;
      const cents = this._centsDe(this._corte);
      seguir(lp1.detune, cents, TAU_CORTE, this._ctx);
      seguir(lp2.detune, cents, TAU_CORTE, this._ctx);
    } catch { /* nunca lanza */ }
  }

  // RMS de la salida del grave (antes del volumen de la botonera: el pulso visual no depende de la
  // mezcla), normalizado (ver RMS_REFERENCIA: ~0.6 de media a nivel 1). Se calcula al leerlo, sin
  // alocar. Con el contexto parado da 0 (el analizador se queda con el último bloque congelado).
  get nivelActual() {
    const an = this._n?.an;
    if (!an || !this._buf || !this._corriendo()) return 0;
    try {
      an.getFloatTimeDomainData(this._buf);
      const b = this._buf;
      let s = 0;
      for (let i = 0; i < b.length; i++) s += b[i] * b[i];
      const v = Math.sqrt(s / b.length) / RMS_REFERENCIA;
      return Number.isFinite(v) ? limitar(v, 0, 1) : 0;
    } catch { return 0; }
  }

  // Extras (no están en SPEC; útiles para el estado): ganancia actual 0..1 siguiendo la rampa, y el
  // último corte pedido 0..1.
  get nivel() {
    if (!this._n) return 0;
    const a = this._raiz(this._ctx.currentTime);
    return limitar(a * a, 0, 1);
  }
  get valorCorte() { return this._corte; }

  // ── Para el motor ──

  _construir(ctx, destino, offline = false) {
    this._ctx = ctx;
    this._offline = offline;
    const { corteMin } = this._filtro;
    const n = {};
    n.gen = new GainNode(ctx, { gain: 0.4 });
    n.sat = new WaveShaperNode(ctx, { curve: curvaTanh(1.6), oversample: '2x' });
    n.lp1 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: corteMin, Q: Q1_DB });
    n.lp2 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: corteMin, Q: this._q2() });
    n.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 20, Q: qDb(Math.SQRT1_2) });
    n.suma = new GainNode(ctx, { gain: 1 });
    n.resp = new GainNode(ctx, { gain: 1 - LFO_AMP_PROF });
    n.nivA = new GainNode(ctx, { gain: 0 });
    n.nivB = new GainNode(ctx, { gain: 0 });
    n.vol = new GainNode(ctx, { gain: this._volumen });
    // Ventana de 4096 (85 ms): más de dos ciclos del sub de 27.5 Hz, si no el RMS salta según dónde
    // cae el ciclo. Para un pulso visual de un drone, 85 ms es de sobra rápido.
    n.an = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0 });
    this._buf = new Float32Array(n.an.fftSize);
    n.gen.connect(n.sat).connect(n.lp1);
    n.lp1.connect(n.lp2).connect(n.suma).connect(n.hp).connect(n.resp).connect(n.nivA).connect(n.nivB);
    n.nivB.connect(n.vol).connect(destino);
    n.nivB.connect(n.an);

    // Generadores.
    const sierra = (f, cents, pan, g) => {
      const o = new OscillatorNode(ctx, { type: 'sawtooth', frequency: f, detune: cents });
      const p = new StereoPannerNode(ctx, { pan });
      const v = new GainNode(ctx, { gain: g });
      o.connect(v).connect(p).connect(n.gen);
      return o;
    };
    n.s1 = sierra(55, -5, -0.45, 1);
    n.s2 = sierra(55, 5, 0.45, 1);
    n.s3 = sierra(110, 3, 0, 0.32);
    n.sub = new OscillatorNode(ctx, { type: 'sine', frequency: 27.5 });
    n.subG = new GainNode(ctx, { gain: SUB });
    n.sub.connect(n.subG).connect(n.suma);
    n.ruido = new AudioBufferSourceNode(ctx, { buffer: ruidoRosado(ctx.sampleRate), loop: true });
    n.ruidoG = new GainNode(ctx, { gain: 0.22 });
    n.ruido.connect(n.ruidoG).connect(n.gen);

    // Respiración: el corte sube y baja ⅕ de octava muy lento, el volumen ±10 % a otro ritmo (no
    // coinciden nunca: el drone no se repite), y la desafinación de una sierra deriva (el batido
    // entre las dos se acelera y se frena).
    n.lfoF = new OscillatorNode(ctx, { type: 'sine', frequency: LFO_FILTRO_HZ });
    n.lfoFG = new GainNode(ctx, { gain: LFO_FILTRO_CENTS });
    n.lfoF.connect(n.lfoFG);
    n.lfoFG.connect(n.lp1.detune);
    n.lfoFG.connect(n.lp2.detune);
    n.lfoA = new OscillatorNode(ctx, { type: 'sine', frequency: LFO_AMP_HZ });
    n.lfoAG = new GainNode(ctx, { gain: LFO_AMP_PROF });
    n.lfoA.connect(n.lfoAG).connect(n.resp.gain);
    n.lfoD = new OscillatorNode(ctx, { type: 'sine', frequency: 0.061 });
    n.lfoDG = new GainNode(ctx, { gain: 4 });
    n.lfoD.connect(n.lfoDG).connect(n.s2.detune);

    const t = ctx.currentTime;
    for (const o of [n.s1, n.s2, n.s3, n.sub, n.ruido, n.lfoF, n.lfoA, n.lfoD]) o.start(t);
    this._n = n;

    // Lo pedido antes de construir (si el contexto todavía no corre, queda para _reaplicar).
    this._corteEnviado = NaN;
    const cents = this._centsDe(this._corte);
    n.lp1.detune.value = cents;
    n.lp2.detune.value = cents;
    if (this._pendiente) this.objetivo(this._nivel, this._segPendiente);
  }

  // Un grave.* de archivo reemplaza a los generadores: entra al mismo filtro, en bucle.
  _usarArchivo(buffer) {
    const n = this._n, ctx = this._ctx;
    if (!n || !buffer) return;
    try {
      const r = rmsDe(buffer);
      if (r > 1e-6) {
        let g = RMS_ARCHIVO / r;
        for (let c = 0; c < buffer.numberOfChannels; c++) {
          const d = buffer.getChannelData(c);
          for (let i = 0; i < d.length; i++) d[i] *= g;
        }
      }
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      const g = new GainNode(ctx, { gain: 0 });
      src.connect(g).connect(n.lp1);
      const t = ctx.currentTime;
      src.start(t);
      // Fundido cruzado de 1 s: sin hueco ni salto si el show ya está sonando.
      rampa(g.gain, 1, 1, ctx);
      rampa(n.gen.gain, 0, 1, ctx);
      rampa(n.subG.gain, 0, 1, ctx);
      // rampa() llega al 99 % en 1 s; se paran a los 2.5 s, cuando ya son −90 dB (sin clic).
      for (const o of [n.s1, n.s2, n.s3, n.sub, n.ruido]) {
        o.onended = () => { try { o.disconnect(); } catch { /* nada */ } };
        try { o.stop(t + 2.5); } catch { /* ya parado */ }
      }
      if (n.archivo) { const viejo = n.archivo; rampa(viejo.g.gain, 0, 1, ctx); try { viejo.src.stop(t + 2.5); } catch { /* nada */ } }
      n.archivo = { src, g };
    } catch { /* se queda con lo que había */ }
  }

  _setVolumen(v, seg = 0.08) {
    this._volumen = Math.max(0, num(v, this._volumen));
    if (this._n) rampa(this._n.vol.gain, this._volumen, seg, this._ctx);
  }

  _setFiltro({ corteMin, corteMax, resonancia }, seg = 0.08) {
    const nyq = (this._ctx?.sampleRate ?? 48000) / 2;
    const fmin = limitar(num(corteMin, this._filtro.corteMin), 20, 4000);
    const fmax = limitar(num(corteMax, this._filtro.corteMax), fmin * 1.05, nyq * 0.9);
    const res = limitar(num(resonancia, this._filtro.resonancia), -3, 18);
    const cambioRango = fmin !== this._filtro.corteMin || fmax !== this._filtro.corteMax;
    this._filtro = { corteMin: fmin, corteMax: fmax, resonancia: res };
    if (!this._n) return;
    const { lp1, lp2 } = this._n;
    seguir(lp1.frequency, fmin, seg / 3, this._ctx);
    seguir(lp2.frequency, fmin, seg / 3, this._ctx);
    seguir(lp2.Q, this._q2(), seg / 3, this._ctx);
    if (cambioRango) { this._corteEnviado = NaN; this.corte(this._corte); }
  }

  // El motor lo llama cuando el contexto vuelve a correr.
  _reaplicar() {
    this._corteEnviado = NaN;
    this.corte(this._corte);
    if (this._pendiente) this.objetivo(this._nivel, this._segPendiente);
  }
  _corriendo() { return this._offline || this._ctx?.state === 'running'; }

  _q2() { return this._filtro.resonancia - Q1_DB; }       // dB en el corte = Q1_DB + Q2_DB
  _centsDe(c) { return 1200 * Math.log2(this._filtro.corteMax / this._filtro.corteMin) * c; }

  _raiz(t) {
    const { t0, a0, t1, a1 } = this._rampa;
    if (!(t1 > t0) || t >= t1) return a1;
    if (t <= t0) return a0;
    return a0 + (a1 - a0) * (t - t0) / (t1 - t0);
  }
}
