// EL PAD de la línea (escena 1): grave, cálido, con TONO que sigue a la línea (abajo muy grave,
// arriba dos octavas más) y un FILTRO que abre con la altura. La clase y el archivo se siguen
// llamando Grave porque `audio.grave` es la API de siempre (objetivo, corte, nivelActual) + tono.
//
//   sierra −7¢ ─ pan −0.6   ┐
//   sierra  0¢ ─ pan  0     ┤                                  ┌───────── seco ─────────────┐
//   sierra +7¢ ─ pan +0.6   ┼─ gen ─ tanh ─ LP1 ─ LP2 ─ comp ──┤                            ├─ suma ─ HP 25 ─ resp ─ nivA ─ nivB ─┬─ vol ─┬────────→ destino
//   octava 2f ∓4¢ ─ pan ±0.3┤                                  └─ HP 300 ─ coro (2 retardos) ┘                                     │       └─ sala ─ húmedo → destino
//   quinta 3f (triángulo)   ┤                                                                                                     └─ analizador (nivelActual)
//   ruido rosado ───────────┘
//   tono (ConstantSource, cents) ──→ detune de todos los osciladores (y de un pad.* de archivo)
//
// Por qué así:
//  · "Tipo pad": tres sierras desafinadas ±7 cents (el coro natural: laten entre sí, el sonido se
//    mueve solo), la octava (dos sierras más, espesan el medio) y una quinta suave en 3f (la quinta
//    UNA OCTAVA ARRIBA: así sigue siendo un armónico de f y la fundamental que se oye es la de la
//    línea; una quinta en 1.5f haría oír una fundamental fantasma una octava abajo). Un coro de
//    retardos modulados SOLO por arriba de 300 Hz (en el grave haría notas que se cancelan) y una sala
//    corta y oscura. El nivel entra lento (objetivo) y el filtro "florece" en el ataque.
//  · Tono: altura 0..1 → tonoMin..tonoMax exponencial (lineal en cents). Un ConstantSource en cents
//    alimenta el detune de todos los osciladores: un solo parámetro, todo se mueve junto.
//  · Sin escalones con un CC de 7 bits: 128 pasos en dos octavas son 19 cents por paso, y el filtro
//    salta 2.7 semitonos por paso; con un deslizamiento fijo de 40 ms un fader lento se oye como una
//    escalera. El deslizamiento se ADAPTA a la velocidad de la línea: si se mueve rápido o salta,
//    15 ms (90 % en ~35 ms: pegado al fader); si se mueve lento, el tiempo entre dos pasos del CC
//    (hasta 250 ms), así cada escalón se funde con el siguiente en una rampa continua. El atraso que
//    eso agrega es, como mucho, un paso del CC (≈ 19 cents): no se oye ni se ve.
//  · Filtro: pasabajos de 4.º orden (dos biquads, la resonancia en el segundo, como antes). El corte
//    sigue a la altura (corteMin..corteMax) pero nunca baja de 2.5× la fundamental: abajo de todo el
//    pad sigue teniendo la 2.ª armónica, que es lo que un PA sin subs reproduce.
//  · comp: unos dB más abajo de todo (la fundamental de 41 Hz casi no se oye en un PA; sin esto la
//    línea abajo "desaparece").
//  · El sub de 27.5 Hz del drone viejo no va: con la línea abajo la fundamental ya es de 41 Hz.
//  · El nivel (objetivo) pasa por DOS ganancias en cascada con la raíz del valor: una rampa lineal
//    en cada una da una curva cuadrática, que al oído es un fundido parejo. La rampa se lleva en
//    cuenta propia (`_rampa`) y se ancla exacta en cada cambio: dura lo que dice y nunca salta.
import { ruidoRosado } from './sintesis.js';
import { azar, ceder, curvaTanh, limitar, num, qDb, rampa, rampaLineal, rmsDe, seguir } from './utiles.js';

const Q1 = 0.5412;                  // primera etapa de un Butterworth de 4.º orden (Q lineal)
const Q1_DB = qDb(Q1);              // ≈ −5.33 dB (Web Audio: el Q del lowpass va en dB)
const TAU_CORTE = 0.022;            // corte() suelto: llega al ~90 % en ~50 ms
const PASO_CC = 1 / 127;            // un paso de un CC MIDI de 7 bits, en altura
const TAU_TONO_MIN = 0.015;         // 90 % en ~35 ms
const TAU_TONO_MAX = 0.25;
const TAU_VELOCIDAD = 0.25;         // con qué memoria se estima la velocidad de la línea
const CLAVE_FILTRO = 2.5;           // el corte nunca baja de 2.5× la fundamental
const COMP_DB = 2.5;                // dB de más con la línea abajo de todo (cae cuadrático hasta 0 en 0.6)
const LFO_FILTRO_HZ = 0.045, LFO_FILTRO_CENTS = 180;
const LFO_AMP_HZ = 0.083, LFO_AMP_PROF = 0.08;
const HUMEDO = 0.3;                 // cuánto de sala
// El 1.0 de nivelActual (RMS mono de la salida del pad a nivel 1, ventana de 85 ms; ver
// pruebas/audio.js): con esto el pulso visual anda por ~0.6 y le queda lugar para respirar.
const RMS_REFERENCIA = 0.42;
const RMS_ARCHIVO = 0.2;            // a qué RMS se lleva un pad.* de archivo antes del filtro

export class Grave {
  constructor() {
    this._n = null;
    this._ctx = null;
    this._offline = false;
    this._nivel = 0;
    this._segPendiente = 1;
    this._pendiente = true;
    this._rampa = { t0: 0, a0: 0, t1: 0, a1: 0 };   // en raíz del nivel (ver arriba)
    this._corte = 0.5;              // filtro pedido 0..1
    this._corteEnviado = NaN;
    this._altura = 0.5;             // tono pedido 0..1
    this._tonoEnviado = NaN;
    this._tTono = NaN;
    this._velocidad = 0;            // altura por segundo, suavizada
    this._filtro = { corteMin: 90, corteMax: 2400, resonancia: 4 };
    this._tono = { tonoMin: 41.2, tonoMax: 164.8 };
    this._volumen = 0.24;
    this._buf = null;
    this.origen = 'sintetizado';
    // Los métodos públicos se pasan sueltos (Show puede guardar `audio.grave.tono`): atados.
    this.objetivo = this.objetivo.bind(this);
    this.corte = this.corte.bind(this);
    this.tono = this.tono.bind(this);
  }

  // ── API pública ──

  // Lleva el nivel del pad a `nivel` (0..1) en `seg` segundos. Antes de construir, o con el contexto
  // suspendido (el tiempo no corre), se guarda y se aplica al arrancar/reanudar en los mismos `seg`.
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
      // El filtro florece al entrar desde el silencio (arranca dos octavas abajo y abre durante el
      // fundido) y se oscurece al irse. Saltar el punto de partida sólo cuando no suena (< −34 dB).
      const at = this._n.ataque.offset;
      if (this._nivel > 0.001) {
        if (a0 < 0.02) { try { at.cancelAndHoldAtTime(ahora); at.setValueAtTime(-2400, ahora); } catch { /* nada */ } }
        seguir(at, 0, Math.max(d, 0.1) / 3, this._ctx);
      } else seguir(at, -1200, Math.max(d, 0.1) / 3, this._ctx);
    } catch { /* nunca lanza */ }
  }

  // Altura de la línea 0..1 → tono tonoMin..tonoMax (exponencial) Y filtro (la línea abre el filtro).
  // Se llama cada cuadro. El deslizamiento se adapta a la velocidad (ver arriba).
  tono(altura) {
    try {
      const a = limitar(num(altura, this._altura), 0, 1);
      const d = Math.abs(a - this._altura);
      const t = this._ctx ? this._ctx.currentTime : 0;
      const dt = t - this._tTono;
      if (dt > 0) {
        this._velocidad += (d / dt - this._velocidad) * (1 - Math.exp(-dt / TAU_VELOCIDAD));
        this._tTono = t;
      } else if (!(dt === 0)) this._tTono = t;          // primera vez (NaN)
      this._altura = a;
      this._corte = a;
      if (!this._n || !this._corriendo()) { this._tonoEnviado = NaN; this._corteEnviado = NaN; return; }
      if (Math.abs(a - this._tonoEnviado) < 1e-6 && Math.abs(this._corte - this._corteEnviado) < 1e-6) return;
      const tau = d > 1.5 * PASO_CC ? TAU_TONO_MIN : limitar(PASO_CC / Math.max(this._velocidad, 1e-4), TAU_TONO_MIN, TAU_TONO_MAX);
      this._mandarTono(tau);
    } catch { /* nunca lanza */ }
  }

  // Sólo el filtro, 0..1 → corteMin..corteMax exponencial (suavizado ~50 ms). tono() también lo
  // mueve: el último que se llama manda.
  corte(c) {
    try {
      this._corte = limitar(num(c, this._corte), 0, 1);
      // Con el contexto suspendido el tiempo no corre: cada llamada agendaría un evento en el mismo
      // instante y la línea de tiempo del parámetro crecería sin límite. Se aplica al reanudar.
      if (!this._n || !this._corriendo()) { this._corteEnviado = NaN; return; }
      if (Math.abs(this._corte - this._corteEnviado) < 1e-4) return;
      this._corteEnviado = this._corte;
      const cents = this._centsFiltro();
      seguir(this._n.lp1.detune, cents, TAU_CORTE, this._ctx);
      seguir(this._n.lp2.detune, cents, TAU_CORTE, this._ctx);
    } catch { /* nunca lanza */ }
  }

  // RMS de la salida del pad (antes del volumen de la botonera: el pulso visual no depende de la
  // mezcla), normalizado. Se calcula al leerlo, sin alocar. Con el contexto parado da 0.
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

  // Extras para el estado: nivel actual 0..1 (siguiendo la rampa), el último corte pedido 0..1 y el
  // tono pedido en Hz (estado.horizontal.tonoHz).
  get nivel() {
    if (!this._n) return 0;
    const a = this._raiz(this._ctx.currentTime);
    return limitar(a * a, 0, 1);
  }
  get valorCorte() { return this._corte; }
  get tonoHz() { return +(this._tono.tonoMin * Math.pow(2, this._altura * this._rango() / 1200)).toFixed(2); }

  // ── Para el motor ──

  // buffers = { ruido, sala } de prepararGrave (si no vienen, se calculan acá: ~10 ms seguidos).
  _construir(ctx, destino, offline = false, buffers = null) {
    this._ctx = ctx;
    this._offline = offline;
    const { corteMin } = this._filtro;
    const f = this._tono.tonoMin;
    const n = {};
    n.gen = new GainNode(ctx, { gain: 0.22 });
    n.sat = new WaveShaperNode(ctx, { curve: curvaTanh(1.4), oversample: '2x' });
    n.lp1 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: corteMin, Q: Q1_DB });
    n.lp2 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: corteMin, Q: this._q2() });
    n.comp = new GainNode(ctx, { gain: this._compDe(this._altura) });
    n.suma = new GainNode(ctx, { gain: 1 });
    n.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 25, Q: qDb(Math.SQRT1_2) });
    n.resp = new GainNode(ctx, { gain: 1 - LFO_AMP_PROF });
    n.nivA = new GainNode(ctx, { gain: 0 });
    n.nivB = new GainNode(ctx, { gain: 0 });
    n.vol = new GainNode(ctx, { gain: this._volumen });
    n.sala = new ConvolverNode(ctx, { buffer: buffers?.sala ?? respuestaSala(ctx.sampleRate), disableNormalization: true });
    n.humedo = new GainNode(ctx, { gain: HUMEDO });
    // Ventana de 4096 (85 ms): más de tres ciclos de 41 Hz (si no, el RMS salta según dónde cae el ciclo).
    n.an = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0 });
    this._buf = new Float32Array(n.an.fftSize);
    n.gen.connect(n.sat).connect(n.lp1);
    n.lp1.connect(n.lp2).connect(n.comp).connect(n.suma);
    n.suma.connect(n.hp).connect(n.resp).connect(n.nivA).connect(n.nivB);
    n.nivB.connect(n.vol).connect(destino);
    n.vol.connect(n.sala).connect(n.humedo).connect(destino);
    n.nivB.connect(n.an);

    // Coro (sólo arriba de 300 Hz): dos retardos de ~12 ms que se mecen ±2.5 ms a ritmos distintos.
    n.coroHP = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 300, Q: qDb(Math.SQRT1_2) });
    n.coroDiv = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    n.coroUne = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    n.coroG = new GainNode(ctx, { gain: 0.45 });
    n.comp.connect(n.coroHP).connect(n.coroDiv);
    n.coroUne.connect(n.coroG).connect(n.suma);
    n.lfos = [];
    [[0.011, 0.31], [0.0135, 0.23]].forEach(([base, hz], c) => {
      const d = new DelayNode(ctx, { delayTime: base, maxDelayTime: 0.05 });
      const lfo = new OscillatorNode(ctx, { type: 'sine', frequency: hz });
      const prof = new GainNode(ctx, { gain: 0.0025 });
      lfo.connect(prof).connect(d.delayTime);
      n.coroDiv.connect(d, c).connect(n.coroUne, 0, c);
      n.lfos.push(lfo);
    });

    // Generadores. Todos reciben el tono (cents) en el detune.
    n.tono = new ConstantSourceNode(ctx, { offset: this._altura * this._rango() });
    n.osc = [];
    const voz = (tipo, ratio, cents, pan, g) => {
      const o = new OscillatorNode(ctx, { type: tipo, frequency: f * ratio, detune: cents });
      const v = new GainNode(ctx, { gain: g });
      const p = new StereoPannerNode(ctx, { pan });
      o.connect(v).connect(p).connect(n.gen);
      n.tono.connect(o.detune);
      n.osc.push({ o, ratio });
      return o;
    };
    const sA = voz('sawtooth', 1, -7, -0.6, 1);
    voz('sawtooth', 1, 0, 0, 0.85);
    const sC = voz('sawtooth', 1, 7, 0.6, 1);
    const oA = voz('sawtooth', 2, -4, -0.3, 0.3);
    voz('sawtooth', 2, 4, 0.3, 0.3);
    voz('triangle', 3, 2, 0.15, 0.18);
    n.ruido = new AudioBufferSourceNode(ctx, { buffer: buffers?.ruido ?? ruidoRosado(ctx.sampleRate), loop: true });
    n.ruidoG = new GainNode(ctx, { gain: 0.12 });
    n.ruido.connect(n.ruidoG).connect(n.gen);

    // Respiración: el corte sube y baja lento, el volumen ±8 % a otro ritmo (no coinciden nunca: el
    // pad no se repite) y la desafinación de las sierras deriva (el batido se acelera y se frena).
    n.lfoF = new OscillatorNode(ctx, { type: 'sine', frequency: LFO_FILTRO_HZ });
    n.lfoFG = new GainNode(ctx, { gain: LFO_FILTRO_CENTS });
    n.lfoF.connect(n.lfoFG);
    n.lfoFG.connect(n.lp1.detune);
    n.lfoFG.connect(n.lp2.detune);
    n.lfoA = new OscillatorNode(ctx, { type: 'sine', frequency: LFO_AMP_HZ });
    n.lfoAG = new GainNode(ctx, { gain: LFO_AMP_PROF });
    n.lfoA.connect(n.lfoAG).connect(n.resp.gain);
    for (const [osc, hz, cents] of [[sA, 0.047, 3], [sC, 0.061, 3], [oA, 0.073, 2.5]]) {
      const l = new OscillatorNode(ctx, { type: 'sine', frequency: hz });
      const g = new GainNode(ctx, { gain: cents });
      l.connect(g).connect(osc.detune);
      n.lfos.push(l);
    }
    // El ataque del filtro (cents, ver objetivo).
    n.ataque = new ConstantSourceNode(ctx, { offset: -2400 });
    n.ataque.connect(n.lp1.detune);
    n.ataque.connect(n.lp2.detune);

    const t = ctx.currentTime;
    for (const o of [...n.osc.map(x => x.o), n.ruido, n.lfoF, n.lfoA, n.tono, n.ataque, ...n.lfos]) o.start(t);
    this._n = n;

    // Lo pedido antes de construir (si el contexto todavía no corre, queda para _reaplicar).
    this._corteEnviado = NaN;
    this._tonoEnviado = this._altura;
    const cents = this._centsFiltro();
    n.lp1.detune.value = cents;
    n.lp2.detune.value = cents;
    if (this._pendiente) this.objetivo(this._nivel, this._segPendiente);
  }

  // Un pad.* (o grave.*) de archivo reemplaza a los generadores: entra al mismo filtro, en bucle,
  // con el tono por el detune de la fuente (= playbackRate). Suena como está grabado con la línea en
  // el medio (altura 0.5), una octava arriba con la línea arriba de todo y una abajo con la línea abajo.
  _usarArchivo(buffer) {
    const n = this._n, ctx = this._ctx;
    if (!n || !buffer) return;
    try {
      const r = rmsDe(buffer);
      if (r > 1e-6) {
        const g = RMS_ARCHIVO / r;
        for (let c = 0; c < buffer.numberOfChannels; c++) {
          const d = buffer.getChannelData(c);
          for (let i = 0; i < d.length; i++) d[i] *= g;
        }
      }
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      src.detune.value = -this._rango() / 2;
      n.tono.connect(src.detune);
      const g = new GainNode(ctx, { gain: 0 });
      src.connect(g).connect(n.lp1);
      const t = ctx.currentTime;
      src.start(t);
      // Fundido cruzado de 1 s: sin hueco ni salto si el show ya está sonando.
      rampa(g.gain, 1, 1, ctx);
      rampa(n.gen.gain, 0, 1, ctx);
      // rampa() llega al 99 % en 1 s; se paran a los 2.5 s, cuando ya son −90 dB (sin clic).
      for (const o of [...n.osc.map(x => x.o), n.ruido]) {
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

  _setTono({ tonoMin, tonoMax }) {
    const fmin = limitar(num(tonoMin, this._tono.tonoMin), 20, 1000);
    const fmax = limitar(num(tonoMax, this._tono.tonoMax), fmin * 1.01, 4000);
    if (fmin === this._tono.tonoMin && fmax === this._tono.tonoMax) return;
    this._tono = { tonoMin: fmin, tonoMax: fmax };
    const n = this._n;
    if (!n) return;
    if (this._corriendo()) {
      for (const { o, ratio } of n.osc) seguir(o.frequency, fmin * ratio, 0.03, this._ctx);
      if (n.archivo) seguir(n.archivo.src.detune, -this._rango() / 2, 0.03, this._ctx);
      this._mandarTono(0.03);
    } else { this._tonoEnviado = NaN; this._corteEnviado = NaN; }
  }

  // El motor lo llama cuando el contexto vuelve a correr.
  _reaplicar() {
    this._corteEnviado = NaN;
    this._tonoEnviado = NaN;
    const n = this._n;
    if (n) for (const { o, ratio } of n.osc) seguir(o.frequency, this._tono.tonoMin * ratio, 0.01, this._ctx);
    // El centro del pad de archivo depende del rango (tonoMin/tonoMax): si el rango cambió con el
    // contexto parado (_setTono no agenda nada), se pone acá. Si no, sonaría corrido (p. ej. media
    // octava con 41–165 → 55–440 Hz).
    if (n?.archivo) seguir(n.archivo.src.detune, -this._rango() / 2, 0.01, this._ctx);
    this._mandarTono(TAU_TONO_MIN);
    if (this._pendiente) this.objetivo(this._nivel, this._segPendiente);
  }
  _corriendo() { return this._offline || this._ctx?.state === 'running'; }

  _mandarTono(tau) {
    const n = this._n;
    if (!n) return;
    this._tonoEnviado = this._altura;
    this._corteEnviado = this._corte;
    seguir(n.tono.offset, this._altura * this._rango(), tau, this._ctx);
    const cents = this._centsFiltro();
    seguir(n.lp1.detune, cents, tau, this._ctx);
    seguir(n.lp2.detune, cents, tau, this._ctx);
    seguir(n.comp.gain, this._compDe(this._altura), tau, this._ctx);
  }

  _rango() { return 1200 * Math.log2(this._tono.tonoMax / this._tono.tonoMin); }
  _q2() { return this._filtro.resonancia - Q1_DB; }       // dB en el corte = Q1_DB + Q2_DB
  // Cents sobre corteMin: el corte de la altura pedida, nunca debajo de CLAVE_FILTRO × la fundamental.
  _centsFiltro() {
    const { corteMin, corteMax } = this._filtro;
    const porAltura = 1200 * Math.log2(corteMax / corteMin) * this._corte;
    const f0 = this._tono.tonoMin * Math.pow(2, this._altura * this._rango() / 1200);
    return Math.max(porAltura, 1200 * Math.log2(CLAVE_FILTRO * f0 / corteMin));
  }
  _compDe(a) { const u = Math.max(0, 1 - a / 0.6); return Math.pow(10, COMP_DB * u * u / 20); }

  _raiz(t) {
    const { t0, a0, t1, a1 } = this._rampa;
    if (!(t1 > t0) || t >= t1) return a1;
    if (t <= t0) return a0;
    return a0 + (a1 - a0) * (t - t0) / (t1 - t0);
  }
}

// Los buffers del pad (el ruido rosado y la sala), cada uno en su tarea: así el motor arma el grafo
// sin una tarea larga en el hilo principal.
export async function prepararGrave(sr) {
  const ruido = ruidoRosado(sr);
  await ceder();
  const sala = respuestaSala(sr);
  await ceder();
  return { ruido, sala };
}

// La sala del pad: 1.6 s (RT60 ≈ 2.6 s; a los 1.6 s ya cayó 36 dB: el corte no se oye), estéreo
// descorrelacionada, que se oscurece mientras cae (no catedral: un pad con mucha sala se vuelve barro
// en el grave). Es lo más caro del motor (medido offline con todo sonando: 1.9 % de un núcleo sin
// sala, 3.5 % con esta, 4.1 % con una de 2.4 s). Normalizada a energía 1 por canal: el nivel de la
// sala lo pone HUMEDO.
function respuestaSala(sr, seg = 1.6) {
  const n = Math.ceil(seg * sr);
  const b = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
  for (let c = 0; c < 2; c++) {
    const rnd = azar(3301 + c * 7);
    const d = b.getChannelData(c);
    let lp = 0, e = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const k = 0.45 * Math.exp(-t / 0.4) + 0.04;
      lp += k * ((rnd() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t / 0.38) * (t < 0.015 ? t / 0.015 : 1);
      e += d[i] * d[i];
    }
    const g = 1 / Math.sqrt(e || 1);
    for (let i = 0; i < n; i++) d[i] *= g;
  }
  return b;
}
