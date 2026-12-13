// LAS MUESTRAS SINTETIZADAS: bombo, snare, shaker (varias tomas), la capa de sonajero y el ring.
//
// Se generan una vez al arrancar, cada una en su OfflineAudioContext (corre fuera del hilo principal
// y es determinista: con la misma semilla suena igual en el ensayo y en la función). Después se
// disparan como AudioBufferSourceNode, que es lo más barato y lo más preciso en tiempo que tiene
// Web Audio. Si Manuel pone archivos en public/audio/ (bombo.wav, etc.) reemplazan a estas.
//
// Todas salen normalizadas a un pico fijo (≈ 0.9) y con el final fundido a cero: el nivel lo
// deciden después el motor (calibración) y la botonera (volúmenes), no la síntesis.
import { azar, ceder, cerrarBucle, curvaTanh, domar, escalarAPico, fundirFinal, qDb, repartidor, rmsDe, picoDe } from './utiles.js';

const BUTTER = qDb(Math.SQRT1_2);   // Q (en dB, convención Web Audio) de un pasaaltos/pasabajos plano

const offline = (sr, seg, canales = 1) =>
  new OfflineAudioContext({ numberOfChannels: canales, length: Math.max(128, Math.ceil(seg * sr)), sampleRate: sr });

function bufferDe(sr, datos, canales = 1) {
  const b = new AudioBuffer({ length: datos[0].length, numberOfChannels: canales, sampleRate: sr });
  for (let c = 0; c < canales; c++) b.copyToChannel(datos[c], c);
  return b;
}

function ruidoBlanco(sr, seg, semilla) {
  const rnd = azar(semilla);
  const d = new Float32Array(Math.max(1, Math.ceil(seg * sr)));
  for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1;
  return d;
}

// Envolvente con ataque lineal y caída exponencial, programada sobre un GainNode.
function envolvente(param, t0, pico, ataque, retencion, tau) {
  param.setValueAtTime(0, t0);
  param.linearRampToValueAtTime(pico, t0 + ataque);
  if (retencion > 0) param.setValueAtTime(pico, t0 + ataque + retencion);
  param.setTargetAtTime(0, t0 + ataque + retencion, tau);
}

// ── BOMBO ─────────────────────────────────────────────────────────────────────────────────────
// Un seno con barrido de tono (~165 → 50 Hz en unos 60 ms, después se asienta en ~46 Hz) que da el
// "pum" y la cola; un golpecito triangular grave-medio (~240 → 120 Hz, 20 ms) que le da pegada en
// los parlantes chicos; y un click corto de ruido filtrado (~3 kHz) que es el parche/maza y hace
// que el bombo se "lea" en un PA con mucha gente. El cuerpo pasa por una saturación tanh suave que
// le agrega armónicos (2.º y 3.er orden de los 50 Hz): sin eso, en un PA sin subs, desaparece.
export async function sintetizarBombo(sr) {
  const dur = 0.7;
  const ctx = offline(sr, dur);
  const sat = new WaveShaperNode(ctx, { curve: curvaTanh(1.8), oversample: '4x' });
  const preSat = new GainNode(ctx, { gain: 0.85 });
  const salida = new GainNode(ctx, { gain: 1 });
  preSat.connect(sat).connect(salida).connect(ctx.destination);

  const cuerpo = new OscillatorNode(ctx, { type: 'sine', frequency: 165 });
  cuerpo.frequency.setValueAtTime(165, 0);
  cuerpo.frequency.setTargetAtTime(51, 0, 0.028);
  cuerpo.frequency.setTargetAtTime(46, 0.1, 0.22);
  const envC = new GainNode(ctx, { gain: 0 });
  envolvente(envC.gain, 0, 1, 0.0015, 0.03, 0.105);
  cuerpo.connect(envC).connect(preSat);

  const pegada = new OscillatorNode(ctx, { type: 'triangle', frequency: 240 });
  pegada.frequency.setValueAtTime(240, 0);
  pegada.frequency.setTargetAtTime(115, 0, 0.012);
  const envP = new GainNode(ctx, { gain: 0 });
  envolvente(envP.gain, 0, 0.32, 0.001, 0.002, 0.011);
  pegada.connect(envP).connect(preSat);

  const click = new AudioBufferSourceNode(ctx, { buffer: bufferDe(sr, [ruidoBlanco(sr, 0.03, 11)]) });
  const bpClick = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 3200, Q: 0.9 });
  const hpClick = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 900, Q: BUTTER });
  const envK = new GainNode(ctx, { gain: 0 });
  envolvente(envK.gain, 0, 0.55, 0.0004, 0.0006, 0.0016);
  click.connect(bpClick).connect(hpClick).connect(envK).connect(salida);

  cuerpo.start(0); pegada.start(0); click.start(0);
  cuerpo.stop(dur); pegada.stop(0.2); click.stop(0.03);
  const out = await ctx.startRendering();
  return fundirFinal(escalarAPico(out, 0.92), 0.04);
}

// ── SNARE ─────────────────────────────────────────────────────────────────────────────────────
// Cuerpo: dos modos del parche (≈ 190 y ≈ 330 Hz) con una caída breve de tono, saturados apenas.
// Ruido "de parche": pasa-banda ancho en ~1.8 kHz (es lo que hace que suene a tambor y no a hi-hat).
// Cascabel (las bordonas): ruido agudo granulado (modulado por ruido lento, ese "chiiik" metálico
// irregular) que entra 3 ms después y dura más. Más un transitorio de baqueta de 2 ms.
// Varias tomas (afinación ±1.5 %, ruidos distintos, cascabel un poco más o menos largo): dos golpes
// seguidos nunca son idénticos, sin tener que cambiar el tono al reproducir (ver AudioMotor: el
// remuestreo de Chrome ensucia los agudos).
const TOMAS_SNARE = [[1, 0], [0.985, 0.004], [1.012, -0.004], [0.993, 0.006]];

export async function sintetizarSnare(sr, toma = 0) {
  const [afin, colaExtra] = TOMAS_SNARE[toma % TOMAS_SNARE.length];
  const semilla = 100 * toma;
  const dur = 0.5;
  const ctx = offline(sr, dur);
  const salida = new GainNode(ctx, { gain: 1 });
  salida.connect(ctx.destination);
  const sat = new WaveShaperNode(ctx, { curve: curvaTanh(1.5), oversample: '4x' });
  sat.connect(salida);

  const modo1 = new OscillatorNode(ctx, { type: 'sine', frequency: 205 * afin });
  modo1.frequency.setValueAtTime(205 * afin, 0);
  modo1.frequency.setTargetAtTime(186 * afin, 0, 0.02);
  const env1 = new GainNode(ctx, { gain: 0 });
  envolvente(env1.gain, 0, 0.55, 0.0015, 0.008, 0.045);
  modo1.connect(env1).connect(sat);

  const modo2 = new OscillatorNode(ctx, { type: 'sine', frequency: 345 * afin });
  modo2.frequency.setValueAtTime(345 * afin, 0);
  modo2.frequency.setTargetAtTime(326 * afin, 0, 0.015);
  const env2 = new GainNode(ctx, { gain: 0 });
  envolvente(env2.gain, 0, 0.28, 0.0015, 0.004, 0.028);
  modo2.connect(env2).connect(sat);

  // Ruido de parche.
  const parche = new AudioBufferSourceNode(ctx, { buffer: bufferDe(sr, [ruidoBlanco(sr, dur, 21 + semilla)]) });
  const bp = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 1800 * afin, Q: 0.75 });
  const envR = new GainNode(ctx, { gain: 0 });
  envolvente(envR.gain, 0, 1.0, 0.001, 0.006, 0.055);
  parche.connect(bp).connect(envR).connect(salida);

  // Cascabel: ruido blanco × (0.5 + 0.5·ruido lento ~300 Hz) → granulado irregular.
  const rnd = azar(23 + semilla);
  const n = Math.ceil(dur * sr);
  const cas = new Float32Array(n);
  let lento = 0;
  const kLento = 1 - Math.exp(-2 * Math.PI * 300 / sr);
  for (let i = 0; i < n; i++) {
    lento += kLento * ((rnd() * 2 - 1) * 3 - lento);
    cas[i] = (rnd() * 2 - 1) * (0.45 + 0.55 * Math.min(1, Math.abs(lento)));
  }
  const cascabel = new AudioBufferSourceNode(ctx, { buffer: bufferDe(sr, [cas]) });
  const hpC = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 3200, Q: BUTTER });
  const brillo = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 6500, Q: 0.9, gain: 4 });
  const lpC = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 13000, Q: BUTTER });
  const envC = new GainNode(ctx, { gain: 0 });
  envolvente(envC.gain, 0.003, 0.9, 0.002, 0.012, 0.07 + colaExtra);
  cascabel.connect(hpC).connect(brillo).connect(lpC).connect(envC).connect(salida);

  // Baqueta.
  const baq = new AudioBufferSourceNode(ctx, { buffer: bufferDe(sr, [ruidoBlanco(sr, 0.02, 27 + semilla)]) });
  const hpB = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 2000, Q: BUTTER });
  const envB = new GainNode(ctx, { gain: 0 });
  envolvente(envB.gain, 0, 0.3, 0.0003, 0.0005, 0.0012);
  baq.connect(hpB).connect(envB).connect(salida);

  for (const f of [modo1, modo2, parche, cascabel, baq]) f.start(0);
  modo1.stop(dur); modo2.stop(dur); baq.stop(0.02);
  const out = await ctx.startRendering();
  return fundirFinal(escalarAPico(domar(out, 0.995, 0.8), 0.92), 0.05);
}

// De a una (con una pausa entre tomas): las cuatro juntas son ~10 ms seguidos en el hilo principal.
export async function sintetizarSnares(sr) {
  const tomas = [];
  for (let i = 0; i < TOMAS_SNARE.length; i++) { tomas.push(sintetizarSnare(sr, i)); await ceder(); }
  return Promise.all(tomas);
}

// ── SHAKER ────────────────────────────────────────────────────────────────────────────────────
// Modelo granular estilo PhISEM (Perry Cook): un shaker es una nube de bolitas que chocan contra la
// pared. La "energía de la sacudida" sube en 3 ms y decae; mientras hay energía, cada muestra tiene
// una probabilidad de que una bolita choque (más energía → más choques); cada choque es un pulso de
// ruido de menos de 1 ms con amplitud muy variable. Esa nube después resuena en la cáscara (dos
// pasa-banda agudos que varían en cada toma) y se recorta abajo (HP ~4 kHz). Resultado: granos
// audibles, no un "pfff" de ruido liso.
// `pausa` (opcional, ver utiles.repartidor): las texturas largas del sonajero (300 000 muestras) se
// calculan en tramos que ceden el hilo, así el visual no se traba al arrancar.
async function granos(sr, n, rnd, energiaDe, tasaDe, { variacion = 0.85, pausa = null } = {}) {
  const x = new Float32Array(n);
  let nivel = 0;
  let caida = 0;
  for (let i = 0; i < n; i++) {
    if (pausa && (i & 8191) === 0) await pausa();
    const t = i / sr;
    const E = energiaDe(t);
    if (E > 1e-4 && rnd() < tasaDe(t, E) / sr) {
      // Un choque: unas bolitas pegan fuerte, la mayoría rozan (producto de dos azares → muchos chicos).
      nivel += E * ((1 - variacion) + variacion * rnd() * rnd());
      caida = Math.exp(-1 / ((0.00022 + 0.0007 * rnd()) * sr));
    }
    x[i] = nivel * (rnd() * 2 - 1);
    nivel *= caida;
  }
  return x;
}

// La "cáscara": resonancias agudas + aire, todo por encima de ~4 kHz.
async function cascara(sr, datos, rnd, { f1 = 5400, f2 = 8800, corte = 4000 } = {}) {
  const ctx = offline(sr, datos.length / sr);
  const src = new AudioBufferSourceNode(ctx, { buffer: bufferDe(sr, [datos]) });
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: corte, Q: BUTTER });
  const hp2 = new BiquadFilterNode(ctx, { type: 'highpass', frequency: corte * 0.8, Q: BUTTER });
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 15000, Q: BUTTER });
  hp.connect(hp2).connect(lp).connect(ctx.destination);
  const ramas = [
    [new BiquadFilterNode(ctx, { type: 'bandpass', frequency: f1 * (0.9 + 0.2 * rnd()), Q: 2.2 }), 1.0],
    [new BiquadFilterNode(ctx, { type: 'bandpass', frequency: f2 * (0.9 + 0.2 * rnd()), Q: 3.0 }), 0.8],
    [new BiquadFilterNode(ctx, { type: 'highpass', frequency: 6500, Q: BUTTER }), 0.32],
  ];
  for (const [f, g] of ramas) src.connect(f).connect(new GainNode(ctx, { gain: g })).connect(hp);
  src.start(0);
  return ctx.startRendering();
}

export async function sintetizarShakers(sr, cuantos = 8) {
  const tomas = [];
  for (let k = 0; k < cuantos; k++) {
    const rnd = azar(1000 + k * 77);
    const dur = 0.2;
    const ataque = 0.003;
    const tau = 0.02 + 0.012 * rnd();              // caída de la energía → ~70–100 ms audibles
    const tasa = 1700 + 800 * rnd();               // choques por segundo a energía plena
    const E = t => (t < ataque ? t / ataque : Math.exp(-(t - ataque) / tau));
    // Al principio de la sacudida chocan todas juntas contra la pared: ráfaga densa los primeros ms.
    const tasaDe = (t, e) => tasa * Math.sqrt(e) + (t < 0.006 ? 3000 : 0);
    // Los picos se doman en la nube de granos (antes de la cáscara): así no aparecen productos de
    // intermodulación por debajo de los 4 kHz, que es lo que pasa si se recorta el sonido ya filtrado.
    const x = domar(await granos(sr, Math.ceil(dur * sr), rnd, E, tasaDe, { variacion: 0.7 }), 0.99, 0.8);
    const out = await cascara(sr, x, rnd);
    // Sin recorte DESPUÉS de la cáscara: una tanh sobre el sonido ya filtrado genera diferencias de
    // frecuencia hasta 0 Hz (medido: −45 dBFS de grave en un shaker). Los picos ya están domados arriba.
    tomas.push(fundirFinal(escalarAPico(out, 0.92), 0.015));
  }
  return tomas;
}

// ── SONAJERO (capa continua) ──────────────────────────────────────────────────────────────────
// Dos texturas en bucle del mismo modelo granular con energía que deriva lento: "rala" (bolitas
// sueltas que se oyen de a una) y "densa" (el rumor continuo de un shaker sacudido). El motor las
// mezcla según el nivel: poco movimiento = granos sueltos, mucho movimiento = nube densa. Así el
// nivel cambia el CARÁCTER y no sólo el volumen.
function ruidoLento(rnd, hz, seg) {
  const puntos = Math.ceil(seg * hz) + 2;
  const v = Array.from({ length: puntos }, () => rnd());
  return t => {
    const x = t * hz;
    const i = Math.floor(x);
    const u = x - i;
    const s = (1 - Math.cos(Math.PI * u)) / 2;
    return v[i] * (1 - s) + v[i + 1] * s;
  };
}

async function texturaSonajero(sr, seg, semilla, tasaBase, variacion, pausa) {
  const cruce = 0.2;
  const rnd = azar(semilla);
  const total = seg + cruce;
  const deriva = ruidoLento(rnd, 2.2, total);
  const E = t => 0.45 + 0.55 * deriva(t);
  const x = await granos(sr, Math.ceil(total * sr), rnd, E, (t, e) => tasaBase * e, { variacion, pausa });
  const out = await cascara(sr, x, rnd, { f1: 5600, f2: 9200, corte: 3800 });
  // El filtro arranca "en frío": los primeros ms no son representativos, pero quedan dentro del cruce.
  return cerrarBucle(out, cruce);
}

export async function sintetizarSonajero(sr) {
  const pausa = repartidor(5);
  const ralo = await texturaSonajero(sr, 6.0, 501, 70, 0.9, pausa);
  const denso = await texturaSonajero(sr, 5.3, 733, 1400, 0.8, pausa);
  // Niveles por RMS (no por pico: la rala tiene picos sueltos altos con poca energía).
  ajustarRms(ralo, 0.05);
  ajustarRms(denso, 0.11);
  return { ralo, denso };
}

function ajustarRms(buffer, rms) {
  const r = rmsDe(buffer);
  if (r < 1e-7) return buffer;
  let g = rms / r;
  const p = picoDe(buffer) * g;
  if (p > 0.95) g *= 0.95 / p;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= g;
  }
  return buffer;
}

// ── RING (llamada entrante) ───────────────────────────────────────────────────────────────────
// Un arpegio suave tipo marimba/kalimba (La mayor: La4 Do#5 Mi5 · Do#5 Mi5 La5) con un poco de
// "aire" (una reverb corta y oscura), como los tonos de las apps de videollamada de ahora y no la
// campanilla del teléfono fijo. Un ciclo dura 2.8 s (frase de 0.8 s + silencio). La cola de la
// reverb que se pasa del ciclo se dobla sobre el principio: el bucle no tiene costura.
function tono(ctx, destino, t, f, vel) {
  // Parciales de una barra de marimba: fundamental, ≈ 4× (el "toc" de madera) y ≈ 10× brevísimo.
  const parciales = [[1, 1.0, 0.42], [2.0, 0.08, 0.2], [3.98, 0.16, 0.06], [9.9, 0.045, 0.018]];
  for (const [r, a, tau] of parciales) {
    const o = new OscillatorNode(ctx, { type: 'sine', frequency: f * r });
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(a * vel, t + 0.005);
    g.gain.setTargetAtTime(0, t + 0.005, tau);
    o.connect(g).connect(destino);
    o.start(t);
    o.stop(t + 0.005 + tau * 10);
  }
}

function respuestaSala(sr, seg, semilla) {
  const n = Math.ceil(seg * sr);
  const datos = [new Float32Array(n), new Float32Array(n)];
  for (let c = 0; c < 2; c++) {
    const rnd = azar(semilla + c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      // ruido que se oscurece mientras cae (sala chica y alfombrada, no catedral)
      const k = 0.5 * Math.exp(-t / 0.35) + 0.08;
      lp += k * ((rnd() * 2 - 1) - lp);
      datos[c][i] = lp * Math.exp(-t / 0.28) * (t < 0.008 ? t / 0.008 : 1);
    }
  }
  return datos;
}

export async function sintetizarRing(sr) {
  const ciclo = 2.8, cola = 2.0;
  const ctx = offline(sr, ciclo + cola, 2);
  const bus = new GainNode(ctx, { gain: 0.55 });
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5200, Q: BUTTER });
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 180, Q: BUTTER });
  const seco = new GainNode(ctx, { gain: 0.9 });
  const humedo = new GainNode(ctx, { gain: 0.35 });
  const conv = new ConvolverNode(ctx, { buffer: bufferDe(sr, respuestaSala(sr, 1.6, 91), 2) });
  bus.connect(hp).connect(lp);
  lp.connect(seco).connect(ctx.destination);
  lp.connect(conv).connect(humedo).connect(ctx.destination);
  const notas = [
    [0.00, 440.00, 1.0], [0.13, 554.37, 0.8], [0.26, 659.25, 0.8],
    [0.52, 554.37, 0.55], [0.65, 659.25, 0.7], [0.78, 880.00, 0.6],
  ];
  for (const [t, f, v] of notas) tono(ctx, bus, 0.01 + t, f, v);
  const render = await ctx.startRendering();
  const nCiclo = Math.round(ciclo * sr);
  const out = new AudioBuffer({ length: nCiclo, numberOfChannels: 2, sampleRate: sr });
  for (let c = 0; c < 2; c++) {
    const d = render.getChannelData(c);
    const o = out.getChannelData(c);
    o.set(d.subarray(0, nCiclo));
    for (let i = nCiclo; i < d.length && i - nCiclo < nCiclo; i++) o[i - nCiclo] += d[i];
  }
  return escalarAPico(out, 0.9);
}

// ── RUIDO ROSADO (para el pad) ────────────────────────────────────────────────────────────────
// Filtro de Paul Kellet (−3 dB/oct). Estéreo descorrelacionado y en bucle sin costura. 3 s: es un
// "aire" muy bajito debajo de las sierras (no se reconoce la vuelta) y se calcula en ~5 ms.
export function ruidoRosado(sr, seg = 3, semilla = 4242) {
  const n = Math.ceil((seg + 0.2) * sr);
  const datos = [new Float32Array(n), new Float32Array(n)];
  for (let c = 0; c < 2; c++) {
    const rnd = azar(semilla + c * 17);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    const d = datos[c];
    for (let i = 0; i < n; i++) {
      const w = rnd() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  }
  return cerrarBucle(bufferDe(sr, datos, 2), 0.2);
}

// Todo junto (en paralelo: cada OfflineAudioContext rinde en su propio hilo). Cada pieza por su
// cuenta: si una falla (null + su error en `errores`), las demás igual quedan. Una vez por frecuencia
// de muestreo: nada de esto se modifica después y un AudioBuffer sirve en cualquier contexto (las
// pruebas crean decenas de motores).
const memo = new Map();
export function sintetizarTodo(sr) {
  if (!memo.has(sr)) memo.set(sr, sintetizar(sr));
  return memo.get(sr);
}

async function sintetizar(sr) {
  const piezas = { bombo: sintetizarBombo, snare: sintetizarSnares, shaker: sintetizarShakers, sonajero: sintetizarSonajero, ring: sintetizarRing };
  const nombres = Object.keys(piezas);
  // Cada pieza arranca en su propia tarea (con una pausa entre una y otra): si arrancaran todas
  // juntas, sus partes en JS (antes del primer render) se sumarían en una sola tarea larga.
  const promesas = [];
  for (const k of nombres) { promesas.push(piezas[k](sr)); await ceder(); }
  const res = await Promise.allSettled(promesas);
  const out = { errores: {} };
  res.forEach((r, i) => {
    out[nombres[i]] = r.status === 'fulfilled' ? r.value : null;
    if (r.status === 'rejected') out.errores[nombres[i]] = r.reason;
  });
  return out;
}
