// Pruebas del audio v3 (la escaleta): pad con tono, ambientes espacializados, interferencia y apagón.
// Lo corre tools/audio-prueba.mjs (Chrome sin ventana) con ?auto. Todo se mide sin oír: el motor
// completo en OfflineAudioContext (master + limitador + apagón incluidos), salvo el arranque y el
// contexto suspendido, que son en tiempo real.
import { AudioMotor } from '../src/audio/AudioMotor.js';
import { CANALES, gananciasLR } from '../src/audio/Ambientes.js';
import { sintetizarTexturas } from '../src/audio/texturas.js';
import { CONFIG_DEFECTO, mezclar } from '../src/comun/config.js';
import { SR, canal, db, envolvente, fft, fundamental, mono, nanDe, pico, picoBuffer, renderizar as renderizarMotor, rms, saltoMax, sonoridad, wav16 } from './audio-medir.js';

const P = (window.pruebaV3 = { listo: false, paso: '', resultados: {}, wavs: {}, fallas: [] });
const D = CONFIG_DEFECTO;
const $log = document.getElementById('log');
const log = (texto, ok = null) => {
  const d = document.createElement('div');
  if (ok !== null) d.className = ok ? 'ok' : 'mal';
  d.textContent = texto;
  $log.append(d);
  console.log('[prueba]', texto);
};
const esperar = ms => new Promise(r => setTimeout(r, ms));
function chequear(nombre, ok, detalle = '') {
  log(`${ok ? 'OK ' : 'MAL'} ${nombre} ${detalle}`, ok);
  if (!ok) P.fallas.push(`${nombre} ${detalle}`);
  return ok;
}
const renderizar = (seg, guion, op = {}) => renderizarMotor(seg, guion, { ...op, alFallar: t => P.fallas.push(t) });
const r1 = v => +v.toFixed(1), r2 = v => +v.toFixed(2), r3 = v => +v.toFixed(3);

// Llamadas cada cuadro (60 Hz) entre t0 y t1, como las manda Show: fn(m, u, t) con u 0..1.
function cadaCuadro(guion, t0, t1, fn) {
  for (let t = t0; t <= t1 + 1e-9; t += 1 / 60) {
    const u = t1 > t0 ? Math.min(1, (t - t0) / (t1 - t0)) : 1;
    guion.push([t, m => fn(m, u, t)]);
  }
}
const IZQ = el => x => ({ el, lo: 0, hi: x, nivel: 1 });      // territorio que entró por la izquierda
const DER = el => x => ({ el, lo: x, hi: 1, nivel: 1 });      // por la derecha

// Hueco más largo del hilo principal (MessageChannel en ronda: sin el mínimo de 4 ms de setTimeout).
function latido() {
  let max = 0, ultimo = performance.now(), vivo = true;
  const mc = new MessageChannel();
  mc.port1.onmessage = () => { const a = performance.now(); max = Math.max(max, a - ultimo); ultimo = a; if (vivo) mc.port2.postMessage(0); };
  mc.port2.postMessage(0);
  return () => { vivo = false; return max; };
}

let rt = null;      // motor en tiempo real

// ── 1. Arranque en tiempo real ────────────────────────────────────────────────────────────────

async function pruebaArranque() {
  P.paso = 'arranque en tiempo real';
  // Lo que importa para el visual (60 fps) es cuánto tarda en llegar el próximo cuadro: se miden los
  // intervalos de requestAnimationFrame mientras el motor arranca y sintetiza. Crear el AudioContext
  // (Chrome abre el dispositivo de audio: ~60 ms seguidos, una sola vez) se mide aparte: el motor lo
  // crea en la primera línea de iniciar() y no se puede partir.
  const cuadros = [];
  let vivo = true, ultimo = 0;
  const cuadro = t => { if (ultimo) cuadros.push(t - ultimo); ultimo = t; if (vivo) requestAnimationFrame(cuadro); };
  requestAnimationFrame(cuadro);
  await esperar(300);
  const t00 = performance.now();
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const msContexto = performance.now() - t00;
  await esperar(100);
  const largas = [];
  let obs = null;
  try { obs = new PerformanceObserver(l => { for (const e of l.getEntries()) largas.push(Math.round(e.duration)); }); obs.observe({ type: 'longtask' }); } catch { /* sin longtask */ }
  const desde = cuadros.length;
  const parar = latido();
  rt = new AudioMotor();
  rt.setConfig(D);
  const t0 = performance.now();
  await rt.iniciar({ contexto: ctx });
  const ms = performance.now() - t0;
  const hueco = parar();
  await esperar(100);
  vivo = false;
  obs?.disconnect();
  const durante = cuadros.slice(desde);
  const peor = Math.max(...durante), perdidos = durante.filter(d => d > 25).length;
  const t = await sintetizarTexturas(rt.ctx.sampleRate);
  P.resultados.arranque = {
    estado: rt.estado, ms: Math.round(ms), msCrearAudioContext: r1(msContexto), cuadros: durante.length, peorCuadroMs: r1(peor), cuadrosDeMasDe25ms: perdidos,
    colaMaxMs: r1(hueco), tareasLargas: largas, error: rt.error, muestras: rt.muestras, msPorTextura: t.ms, sr: rt.ctx.sampleRate,
  };
  chequear('arranque: running, sin error, todo sintetizado', rt.estado === 'running' && !rt.error && CANALES.every(k => rt.muestras[k] === 'sintetizado') && rt.muestras.interferencia === 'sintetizado',
    `(${rt.estado}, ${Math.round(ms)} ms, error=${rt.error}, muestras ${JSON.stringify(rt.muestras)})`);
  chequear('arranque: la síntesis no traba la página (ningún cuadro de más de 25 ms mientras arranca, ninguna tarea > 50 ms)', perdidos === 0 && largas.length === 0 && durante.length > 10,
    `(${durante.length} cuadros, el peor ${r1(peor)} ms; tareas largas ${JSON.stringify(largas)}; crear el AudioContext ${r1(msContexto)} ms aparte; ms por textura ${JSON.stringify(t.ms)})`);
}

// ── 2. Las texturas: niveles, canales parejos, sin NaN, bucles sin costura ────────────────────

function percentil(arr, p) { const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }

// La vuelta del bucle: el salto entre la última y la primera muestra contra los saltos de todo el
// resto, y el nivel en la ventana de 20 ms que cruza la vuelta contra el de todas las demás.
function costura(buffer) {
  const out = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = buffer.getChannelData(c), L = x.length;
    const saltos = [];
    for (let i = 1; i < L; i += 3) saltos.push(Math.abs(x[i] - x[i - 1]));
    const enVuelta = Math.abs(x[0] - x[L - 1]);
    const w = Math.round(0.02 * SR);
    const vRms = [];
    for (let i = 0; i + w <= L; i += w) vRms.push(rms(x.subarray(i, i + w)));
    const cruce = new Float32Array(w);
    cruce.set(x.subarray(L - w / 2), 0); cruce.set(x.subarray(0, w / 2), w / 2);
    const rc = rms(cruce);
    out.push({ saltoVuelta: enVuelta, salto999: percentil(saltos, 0.999), rmsCruce: rc, rmsP01: percentil(vRms, 0.01), rmsP99: percentil(vRms, 0.99), rmsMediana: percentil(vRms, 0.5) });
  }
  return out;
}

async function pruebaTexturas() {
  P.paso = 'texturas';
  const t = await sintetizarTexturas(SR);
  const filas = {};
  const lista = [];
  for (const k of ['agua', 'fuego', 'tierra', 'aire', 'vapor']) (t[k] ?? []).forEach((b, i) => lista.push([`${k}${i}`, b]));
  for (const k of ['estatica', 'zumbido', 'cortes', 'caos']) if (t.interferencia?.[k]) lista.push([k, t.interferencia[k]]);
  let ok = true, okCostura = true;
  for (const [nombre, b] of lista) {
    const L = b.getChannelData(0), R = b.getChannelData(1);
    const cs = costura(b);
    const f = { seg: r2(b.duration), rmsL: r3(rms(L)), rmsR: r3(rms(R)), difLR_dB: r2(db(rms(L)) - db(rms(R))), pico: r3(picoBuffer(b)), nan: nanDe(b) };
    f.costura = cs.map(c => ({ salto: +c.saltoVuelta.toExponential(2), salto999: +c.salto999.toExponential(2), rmsCruce: r3(c.rmsCruce), rango: [r3(c.rmsP01), r3(c.rmsP99)] }));
    filas[nombre] = f;
    const rala = nombre === 'cortes';
    if (f.nan || f.pico > 0.96 || (!rala && Math.abs(f.difLR_dB) > 0.5)) ok = false;
    // Sin costura: el salto en la vuelta no es mayor que el 0.1 % más grande de los saltos, y el nivel
    // de la ventana que cruza está dentro del rango normal de la textura.
    for (const c of cs) if (c.saltoVuelta > c.salto999 || c.rmsCruce > c.rmsP99 * 1.05 || (!rala && c.rmsCruce < c.rmsP01 * 0.95)) okCostura = false;
  }
  P.resultados.texturas = filas;
  chequear('texturas: sin NaN, pico ≤ 0.96, izquierda = derecha (±0.5 dB)', ok, JSON.stringify(Object.fromEntries(Object.entries(filas).map(([k, f]) => [k, { rms: [f.rmsL, f.rmsR], pico: f.pico, nan: f.nan }]))));
  chequear('texturas: bucles sin costura (salto y nivel en la vuelta dentro de lo normal)', okCostura, JSON.stringify(Object.fromEntries(Object.entries(filas).map(([k, f]) => [k, f.costura]))));
}

// ── 3. Sonoridad y picos ──────────────────────────────────────────────────────────────────────

async function medirCaso(seg, guion, desde, op = {}) {
  const { buf } = await renderizar(seg, guion, op);
  const s = await sonoridad(buf, desde, seg);
  return { ...s, picoDb: r1(db(picoBuffer(buf))), nan: nanDe(buf), buf };
}

async function pruebaSonoridad() {
  P.paso = 'sonoridad';
  const tabla = {};
  const caso = async (nombre, seg, guion, desde = 1, op) => { const r = await medirCaso(seg, guion, desde, op); delete r.buf; tabla[nombre] = r; return r; };
  for (const [el, nombre] of [[1, 'agua'], [0, 'fuego'], [2, 'tierra'], [3, 'aire']]) {
    await caso(nombre, 9, [[0, m => m.ambiente({ capas: [{ el, lo: 0, hi: 1, nivel: 1 }] })]]);
  }
  await caso('vapor', 9, [[0, m => m.ambiente({ capas: [], vapor: 1 })]]);
  for (const n of [0.25, 0.5, 0.75, 1]) await caso(`interferencia ${n}`, 8, [[0, m => m.interferencia(n)]]);
  for (const a of [0, 0.5, 1]) await caso(`pad altura ${a}`, 6, [[0, m => { m.grave.objetivo(1, 0.05); m.grave.tono(a); }]], 2);
  // Todo junto.
  await caso('paso 8 (agua + fuego + vapor a pleno)', 9, [[0, m => m.ambiente({ capas: [{ el: 1, lo: 0, hi: 1 }, { el: 0, lo: 0, hi: 1 }], vapor: 1 })]]);
  const final = [[0, m => { m.interferencia(1); m.sonajero(1); m.ring(true); }]];
  for (let i = 0; i < 24; i++) final.push([0.5 + i * 0.25, m => m.golpe(i % 2 ? 'snare' : 'bombo', 1)]);
  await caso('final (interferencia 1 + saltos + maracas + ring)', 7, final, 0.5);
  for (const vol of [1, 1.5]) {
    const a = Object.fromEntries(['master', 'grave', 'agua', 'fuego', 'tierra', 'aire', 'vapor', 'bombo', 'snare', 'shaker', 'ring', 'interferencia'].map(k => [k, vol]));
    const g = [[0, m => {
      m.grave.objetivo(1, 0); m.grave.tono(1);
      m.ambiente({ capas: [0, 1, 2, 3].map(el => ({ el, lo: 0, hi: 1 })), vapor: 1 });
      m.interferencia(1); m.sonajero(1); m.ring(true);
    }]];
    for (let i = 0; i < 40; i++) g.push([0.5 + i * 0.125, m => { m.golpe('bombo', 1); m.golpe('snare', 1); m.golpe('shaker', 1); }]);
    await caso(`peor caso (todo, volúmenes ${vol})`, 6, g, 0.3, { cfg: { audio: a } });
  }
  P.resultados.sonoridad = tabla;
  log('sonoridad (LUFS integrada / máx. 400 ms, pico dBFS): ' + Object.entries(tabla).map(([k, v]) => `${k}: ${v.int}/${v.m400} (${v.picoDb})`).join(' · '));
  const todos = Object.values(tabla);
  chequear('sonoridad: ningún caso con NaN ni pico ≥ 0 dBFS (ni el peor caso a 1.5)', todos.every(v => v.nan === 0 && v.picoDb < 0), `(picos ${todos.map(v => v.picoDb).join(', ')})`);
  const interf = [0.25, 0.5, 0.75, 1].map(n => tabla[`interferencia ${n}`].int);
  chequear('sonoridad: la interferencia crece con n', interf.every((v, i) => i === 0 || v > interf[i - 1] + 1), `(${interf.join(' → ')} LUFS)`);
}

// ── 4. Espacialización ────────────────────────────────────────────────────────────────────────

async function pruebaEspacio() {
  P.paso = 'espacialización';
  const filas = {};
  let ok = true;
  // 12.5 s: más de una vuelta de cada bucle (el más largo, 11.3 s): izquierda y derecha se comparan
  // en promedio, no en un momento en que una ráfaga cayó de un lado.
  const medirLR = async p => {
    const { buf } = await renderizar(12.5, [[0, m => m.ambiente(p)]]);
    const l = rms(canal(buf, 0, 0.8, 12.5)), r = rms(canal(buf, 1, 0.8, 12.5));
    return { l, r, lDb: r1(db(l)), rDb: r1(db(r)) };
  };
  for (const nombre of CANALES) {
    const el = CANALES.indexOf(nombre);
    const p = (lo, hi) => (nombre === 'vapor' ? { capas: [], vapor: { nivel: 1, lo, hi } } : { capas: [{ el, lo, hi, nivel: 1 }] });
    const izq = await medirLR(p(0, 0.15)), todo = await medirLR(p(0, 1)), der = await medirLR(p(0.85, 1));
    const f = {
      'izq [0,0.15]': `${izq.lDb}/${izq.rDb} dB (der ${r1(db(izq.r) - db(izq.l))} dB)`,
      'todo [0,1]': `${todo.lDb}/${todo.rDb} dB (dif ${r2(db(todo.l) - db(todo.r))})`,
      'der [0.85,1]': `${der.lDb}/${der.rDb} dB (izq ${r1(db(der.l) - db(der.r))} dB)`,
      'franja vs pleno': `${r1(db(izq.l) - db(todo.l))} dB`,
    };
    filas[nombre] = f;
    if (!(db(izq.r) <= db(izq.l) - 30 && Math.abs(db(todo.l) - db(todo.r)) <= 1 && db(der.l) <= db(der.r) - 30)) ok = false;
    // "Bien audible": una franja del 15 % suena a menos de 3 dB de su parlante a pantalla completa.
    if (db(izq.l) < db(todo.l) - 3 || db(der.r) < db(todo.r) - 3) ok = false;
  }
  const vNum = await medirLR({ capas: [], vapor: 1 });
  filas['vapor (número)'] = `${vNum.lDb}/${vNum.rDb} dB`;
  if (Math.abs(vNum.lDb - vNum.rDb) > 1) ok = false;
  P.resultados.espacio = filas;
  chequear('espacio: [0,0.15] → derecha ≥ 30 dB abajo; [0,1] → L≈R ±1 dB; [0.85,1] al revés; la franja angosta a < 3 dB del pleno', ok, JSON.stringify(filas));
  // La ley, pura (lo que se manda), para el informe.
  P.resultados.ley = Object.fromEntries([[0, 0.02], [0, 0.05], [0, 0.15], [0, 0.3], [0, 0.5], [0, 0.55], [0, 0.75], [0, 1], [0.4, 0.6], [0.85, 1]].map(([a, b]) => [`[${a},${b}]`, gananciasLR(a, b).map(r3)]));

  // Una región que crece cada cuadro (la persona cruza) y vuelve: sin clics ni zipper. Se reemplaza la
  // textura por un seno de 1 kHz: el salto entre muestras no puede superar al de un seno de la
  // amplitud máxima (un escalón de ganancia sí lo superaría).
  const amp = 0.25;
  const g = [];
  cadaCuadro(g, 0.3, 3.3, (m, u) => m.ambiente({ capas: [IZQ(1)(u)] }));
  cadaCuadro(g, 3.3, 4.3, (m, u) => m.ambiente({ capas: [IZQ(1)(1 - 0.85 * u)] }));
  g.push([4.5, m => m.ambiente({ capas: [] })]);
  const { buf } = await renderizar(5.2, g, {
    antes: (m, ctx) => {
      const n = m._amb._n.agua;
      for (const f of n.fuentes) f.src.disconnect();
      const o = new OscillatorNode(ctx, { frequency: 1000 });
      const k = new GainNode(ctx, { gain: amp });
      o.connect(k).connect(n.suma);
      o.start(0);
    },
  });
  const ganMax = amp * D.audio.agua * D.audio.master * 1.3;   // con margen por el limitador
  const limite = 2 * Math.PI * 1000 / SR * ganMax;
  const sL = saltoMax(buf.getChannelData(0), SR, 0.2, 5.2), sR = saltoMax(buf.getChannelData(1), SR, 0.2, 5.2);
  const antesDeLaMitad = rms(canal(buf, 1, 0.3, 0.3 + 3 * 0.45));        // la región no llegó a 0.5: derecha muda
  const despues = pico(canal(buf, 0, 4.9, 5.2));
  P.resultados.espacioMovil = { saltoL: +sL.toExponential(2), saltoR: +sR.toExponential(2), limite: +limite.toExponential(2), derechaAntesDeLaMitad: +antesDeLaMitad.toExponential(2), picoAlVaciar: +despues.toExponential(2) };
  chequear('espacio: región que cruza y vuelve, cada cuadro: sin clics, derecha muda hasta la mitad, se vacía', sL <= limite && sR <= limite && antesDeLaMitad < 1e-4 && despues < 1e-4, JSON.stringify(P.resultados.espacioMovil));

  // Suavizado: un escalón de 0 a pantalla completa (y de vuelta a 0) llega al 90 % en 80–120 ms.
  const { buf: bs } = await renderizar(2, [[0.5, m => m.ambiente({ capas: [IZQ(1)(1)] })], [1.2, m => m.ambiente({ capas: [] })]], {
    antes: (m, ctx) => {
      const n = m._amb._n.agua;
      for (const f of n.fuentes) f.src.disconnect();
      const k = new ConstantSourceNode(ctx, { offset: 0.2 });
      k.connect(n.suma);
      k.start(0);
    },
  });
  const y = bs.getChannelData(0);
  const final = y[Math.floor(1.15 * SR)];
  const i90 = y.findIndex((v, i) => i > 0.5 * SR && v >= 0.9 * final);
  const j10 = y.findIndex((v, i) => i > 1.2 * SR && v <= 0.1 * final);
  P.resultados.espacioSuavizado = { msAl90: r1((i90 / SR - 0.5) * 1000), msAl10AlBajar: r1((j10 / SR - 1.2) * 1000) };
  chequear('espacio: suavizado de 80–120 ms (escalón al 90 %, y al bajar al 10 %)', P.resultados.espacioSuavizado.msAl90 >= 75 && P.resultados.espacioSuavizado.msAl90 <= 120 && P.resultados.espacioSuavizado.msAl10AlBajar >= 75 && P.resultados.espacioSuavizado.msAl10AlBajar <= 120, JSON.stringify(P.resultados.espacioSuavizado));
}

// ── 5. Tono del pad ───────────────────────────────────────────────────────────────────────────

async function pruebaTono() {
  P.paso = 'tono';
  const filas = {};
  let ok = true;
  const rangos = [[D.horizontal.tonoMin, D.horizontal.tonoMax, null], [55, 220, { horizontal: { tonoMin: 55, tonoMax: 220 } }]];
  for (const [fMin, fMax, cfg] of rangos) {
    for (const a of [0, 0.5, 1]) {
      const { buf } = await renderizar(5, [[0, m => { m.grave.objetivo(1, 0.05); m.grave.tono(a); }]], { cfg: cfg ?? {} });
      const f0 = fundamental(mono(buf, 1.5, 5), SR, 25, 500);
      const esperado = fMin * Math.pow(fMax / fMin, a);
      const err = (f0 / esperado - 1) * 100;
      filas[`${fMin}-${fMax} altura ${a}`] = { esperado: r2(esperado), medido: r2(f0), errorPct: r2(err) };
      if (Math.abs(err) > 3) ok = false;
    }
  }
  P.resultados.tono = filas;
  chequear('tono: fundamental medida en altura 0 / 0.5 / 1 = tonoMin / media geométrica / tonoMax (±3 %)', ok, JSON.stringify(filas));
}

// ── 6. Barrido de altura en 128 pasos (CC de 7 bits) ──────────────────────────────────────────

// El parámetro de tono en cents, tal cual: se desconecta el pad de la salida y se saca el
// ConstantSource del tono (÷ 2400) por la salida.
const tapTono = (m, ctx) => {
  const n = m.grave._n;
  n.vol.disconnect();
  n.humedo.disconnect();
  const g = new GainNode(ctx, { gain: 1 / 2400 });
  n.tono.connect(g).connect(ctx.destination);
};

async function pruebaBarrido() {
  P.paso = 'barrido 128 pasos';
  const rango = 1200 * Math.log2(D.horizontal.tonoMax / D.horizontal.tonoMin);
  // (a) Lento: 128 pasos en 20 s (6.4 por segundo, el fader despacio), crudo (sin el suavizado de la
  // línea de Show: el peor caso). Después rápido: 0 → 127 en 1 s.
  const g = [[0, m => { m.grave.tono(0); }]];
  cadaCuadro(g, 1, 21, (m, u) => m.grave.tono(Math.floor(127 * u + 1e-9) / 127));
  cadaCuadro(g, 21.5, 22.5, (m, u) => m.grave.tono(1 - Math.floor(127 * u + 1e-9) / 127));
  const { buf } = await renderizar(23.5, g, { antes: tapTono });
  const c = buf.getChannelData(0);
  const cents = i => c[i] * 2400;
  const paso = Math.round(0.005 * SR);
  const pend = [];
  let lagMax = 0;
  for (let i = Math.floor(3 * SR); i < Math.floor(19 * SR); i += paso) {
    pend.push((cents(i + paso) - cents(i)) / 0.005);
    const ideal = rango * ((i / SR) - 1) / 20;
    lagMax = Math.max(lagMax, Math.abs(cents(i) - ideal));
  }
  const media = pend.reduce((a, b) => a + b, 0) / pend.length;
  const maxPend = Math.max(...pend);
  const escalera = maxPend / media;
  // Escalera sin adaptar (para comparar): un deslizamiento fijo de 15 ms con escalones de 19 cents.
  const pasoCents = rango / 127;
  const escaleraFija = (pasoCents / 0.015 * Math.exp(-0.005 / 0.015 / 2)) / media;
  // Rápido: cuánto tarda en llegar a 5 cents del final después del último paso (en 22.5 s).
  let llega = NaN;
  for (let i = Math.floor(22.5 * SR); i < c.length; i++) if (Math.abs(cents(i)) < 5) { llega = (i / SR - 22.5) * 1000; break; }
  // Durante el barrido rápido, cuánto se atrasa respecto de lo pedido (en ms equivalentes).
  let atraso = 0;
  for (let t = 21.7; t < 22.4; t += 0.01) {
    const pedido = rango * (1 - Math.floor(127 * (t - 21.5) + 1e-9) / 127);
    const real = cents(Math.floor(t * SR));
    atraso = Math.max(atraso, Math.abs(real - pedido) / (rango / 1.0) * 1000);
  }
  P.resultados.barridoControl = { pasoCents: r1(pasoCents), pendienteMedia: r1(media), pendienteMax: r1(maxPend), escalera: r2(escalera), escaleraConDeslizamientoFijo: r2(escaleraFija), atrasoMaxCentsLento: r1(lagMax), msHastaElFinalRapido: r1(llega), atrasoMsRapido: r1(atraso) };
  chequear('barrido lento 128 pasos: el tono sube como rampa (pendiente máx < 2.5× la media) con atraso ≤ 2 pasos', escalera < 2.5 && lagMax <= 2 * pasoCents + 1, JSON.stringify(P.resultados.barridoControl));
  chequear('barrido rápido (127 pasos en 1 s): sigue al fader (llega al final en < 60 ms, atraso < 50 ms)', llega < 60 && atraso < 50, JSON.stringify(P.resultados.barridoControl));

  // (b) El audio del pad durante el barrido escalonado no tiene clics: la derivada segunda (lo que
  // delata un clic) no es mayor que con el mismo barrido continuo.
  const gEsc = [[0, m => { m.grave.objetivo(1, 0.05); m.grave.tono(0); }]];
  const gCont = [[0, m => { m.grave.objetivo(1, 0.05); m.grave.tono(0); }]];
  cadaCuadro(gEsc, 1, 9, (m, u) => m.grave.tono(Math.floor(127 * u + 1e-9) / 127));
  cadaCuadro(gCont, 1, 9, (m, u) => m.grave.tono(u));
  const derivada = buf2 => {
    let max = 0;
    for (let ch = 0; ch < 2; ch++) {
      const x = buf2.getChannelData(ch);
      for (let i = Math.floor(1 * SR) + 2; i < Math.floor(9.5 * SR); i++) max = Math.max(max, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]));
    }
    return max;
  };
  const { buf: bE } = await renderizar(10, gEsc);
  const { buf: bC } = await renderizar(10, gCont);
  const dE = derivada(bE), dC = derivada(bC);
  P.resultados.barridoAudio = { derivada2Escalonado: +dE.toExponential(3), derivada2Continuo: +dC.toExponential(3), razon: r3(dE / dC), nan: nanDe(bE) + nanDe(bC), pico: r3(picoBuffer(bE)) };
  P.wavs['pad-128-pasos'] = wav16(bE);
  chequear('barrido en 128 pasos: sin clics en el audio (derivada 2.ª ≤ 1.15× la del barrido continuo), sin NaN', dE <= dC * 1.15 && P.resultados.barridoAudio.nan === 0, JSON.stringify(P.resultados.barridoAudio));
}

// ── 7. Apagón ─────────────────────────────────────────────────────────────────────────────────

async function pruebaApagar() {
  P.paso = 'apagón';
  // Todo sonando (pad, agua, fuego, interferencia, sonajero) → apagar(true) a los 3 s → apagar(false) a los 4.5 s.
  let midi = 0, vocesApagado = -1;
  const g = [[0, m => {
    m._midi.puerto = { send: () => { midi++; } };
    m.grave.objetivo(1, 0.05); m.grave.tono(0.6);
    m.ambiente({ capas: [{ el: 1, lo: 0, hi: 0.6 }, { el: 0, lo: 0.4, hi: 1 }], vapor: 0.5 });
    m.interferencia(0.6); m.sonajero(0.5);
  }]];
  g.push([3, m => m.apagar(true)]);
  g.push([3.5, m => { const antes = midi; m.golpe('bombo', 1); m.golpe('snare', 1); vocesApagado = m.voces + (midi - antes); }]);
  g.push([4.5, m => m.apagar(false)]);
  const { buf } = await renderizar(6, g);
  const golpesDuranteElApagon = vocesApagado;
  // La misma escena sin el apagón: al volver, el sonido tiene que ser el mismo que si no hubiera pasado nada.
  const { buf: ref } = await renderizar(6, g.filter(([t]) => t !== 3 && t !== 4.5));
  const x = mono(buf);
  const tA = 3, tV = 4.5;
  const nivelAntes = rms(x.subarray(Math.floor(2.5 * SR), Math.floor(2.95 * SR)));
  const env = envolvente(x.subarray(Math.floor(tA * SR)), SR, 1);
  const msA80 = env.findIndex(v => v < nivelAntes * 1e-4);
  const resto = pico(x.subarray(Math.floor((tA + 0.03) * SR), Math.floor((tV - 0.01) * SR)));
  const saltoNormal = saltoMax(x, SR, 2.5, 2.98), saltoCorte = saltoMax(x, SR, 2.995, 3.03);
  const nivelVuelta = rms(x.subarray(Math.floor((tV + 0.6) * SR), Math.floor((tV + 1.4) * SR)));
  const nivelRef = rms(mono(ref).subarray(Math.floor((tV + 0.6) * SR), Math.floor((tV + 1.4) * SR)));
  const envV = envolvente(x.subarray(Math.floor(tV * SR), Math.floor((tV + 0.5) * SR)), SR, 10);
  P.resultados.apagar = {
    msHastaMenos80dB: msA80, picoDuranteElApagon: +resto.toExponential(2), saltoAlCortar: r3(saltoCorte), saltoNormal: r3(saltoNormal),
    vuelveDbContraSinApagon: r2(db(nivelVuelta) - db(nivelRef)), subidaEn10ms: envV.map(v => r2(db(v) - db(nivelAntes))).slice(0, 8),
    golpesDuranteElApagon, nan: nanDe(buf),
  };
  chequear('apagar(true): −80 dB en < 30 ms, sin escalón, mudo hasta volver; golpes ni suenan ni salen por MIDI',
    msA80 >= 0 && msA80 < 30 && resto < 1e-6 && saltoCorte <= saltoNormal * 1.05 && golpesDuranteElApagon === 0 && P.resultados.apagar.nan === 0, JSON.stringify(P.resultados.apagar));
  // Al volver: los ambientes y la interferencia quedaron en 0 durante el apagón y vuelven a lo pedido
  // (siguen pedidos: nadie los bajó), el pad sigue: medio segundo después suena igual que si no
  // hubiera habido apagón (±0.5 dB).
  chequear('apagar(false): vuelve en ~0.3 s a lo mismo que sin apagón (±0.5 dB)', Math.abs(db(nivelVuelta) - db(nivelRef)) < 0.5, JSON.stringify(P.resultados.apagar));

  // Lo de la escena 0 al salir del apagón: se pide silencio y se des-apaga en el mismo cuadro: no se
  // cuela nada de lo de antes. Y apagar(true) → apagar(false) a los 5 ms (dentro del corte) vuelve bien.
  const g2 = [[0, m => { m.ambiente({ capas: [{ el: 1, lo: 0, hi: 1 }] }); m.interferencia(1); }], [2, m => m.apagar(true)],
    [3, m => { m.ambiente({ capas: [] }); m.interferencia(0); m.apagar(false); }],
    [5, m => { m.ambiente({ capas: [{ el: 1, lo: 0, hi: 1 }] }); m.apagar(true); }], [5.005, m => m.apagar(false)]];
  const { buf: b2 } = await renderizar(6.5, g2);
  const y = mono(b2);
  const cuela = pico(y.subarray(Math.floor(3 * SR), Math.floor(4.9 * SR)));
  const vuelveRapido = rms(y.subarray(Math.floor(5.6 * SR), Math.floor(6.4 * SR)));
  const pleno = rms(y.subarray(Math.floor(1 * SR), Math.floor(1.9 * SR)));
  P.resultados.apagarEscena0 = { picoAlVolverEnSilencio: +cuela.toExponential(2), apagarYVolver5ms: r2(db(vuelveRapido)), referenciaAguaSola: r2(db(rms(y.subarray(Math.floor(5.6 * SR), Math.floor(6.4 * SR))))), pleno: r2(db(pleno)) };
  chequear('apagón → escena 0: no se cuela nada; apagar y volver a los 5 ms deja el sonido andando', cuela < 1e-4 && vuelveRapido > 1e-3, JSON.stringify(P.resultados.apagarEscena0));
}

// ── 8. Entradas basura ────────────────────────────────────────────────────────────────────────

async function pruebaBasura() {
  P.paso = 'basura';
  const basura = [NaN, Infinity, -Infinity, undefined, null, 'x', {}, [], -5, 99, true];
  let lanzo = null;
  const { buf, m } = await renderizar(3, [[0, mm => {
    try {
      for (const b of basura) {
        mm.ambiente(b); mm.ambiente({ capas: b, vapor: b }); mm.ambiente({ capas: [b, { el: b, lo: b, hi: b, nivel: b }, { el: 1, lo: b, hi: 0.5 }] });
        mm.interferencia(b); mm.grave.tono(b); mm.grave.corte(b); mm.grave.objetivo(b, b);
        mm.setConfig({ audio: { agua: b, fuego: b, vapor: b, interferencia: b }, horizontal: { tonoMin: b, tonoMax: b, corteMin: b, corteMax: b } });
        if (b !== true) mm.apagar(b);
      }
      mm.apagar('true'); mm.apagar({}); mm.apagar(2);
      mm.setConfig(D);
      mm.grave.objetivo(1, 0.1); mm.grave.tono(0.5);
      mm.ambiente({ capas: [{ el: 1, lo: 0, hi: 1 }] }); mm.interferencia(0.3);
      void mm.sonido; void mm.grave.tonoHz; void mm.muestras;
    } catch (e) { lanzo = e.message; }
  }]]);
  const x = mono(buf, 1, 3);
  const r = rms(x);
  P.resultados.basura = { lanzo, nan: nanDe(buf), rms: r3(r), apagado: m.apagado, sonido: m.sonido, tonoHz: m.grave.tonoHz };
  chequear('basura en ambiente/interferencia/tono/apagar/config: no lanza, sin NaN, sigue sonando, no apaga', !lanzo && P.resultados.basura.nan === 0 && r > 0.01 && !m.apagado && Number.isFinite(m.grave.tonoHz), JSON.stringify(P.resultados.basura));

  const m2 = new AudioMotor();
  try {
    m2.ambiente({ capas: [{ el: 1, lo: 0, hi: 1 }] }); m2.interferencia(0.5); m2.apagar(true); m2.apagar(false); m2.grave.tono(0.3);
    void m2.sonido; void m2.grave.tonoHz;
  } catch (e) { lanzo = e.message; }
  chequear('antes de iniciar(): la API nueva se puede llamar', !lanzo, `(${lanzo ?? 'sin excepción'})`);
}

// ── 9. Contexto suspendido ────────────────────────────────────────────────────────────────────

async function pruebaSuspendido() {
  P.paso = 'suspendido';
  if (!rt) return;
  await rt.reanudar();
  rt.grave.objetivo(0, 0.05);
  await rt.ctx.suspend();
  // Se cuentan las llamadas reales a la línea de tiempo de cualquier AudioParam mientras está
  // suspendido: tienen que ser 0 (cada una sería un evento más que se apila en el mismo instante).
  const metodos = ['setValueAtTime', 'setTargetAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'cancelAndHoldAtTime', 'cancelScheduledValues', 'setValueCurveAtTime'];
  const originales = {};
  let agendados = 0;
  for (const k of metodos) { originales[k] = AudioParam.prototype[k]; AudioParam.prototype[k] = function (...a) { agendados++; return originales[k].apply(this, a); }; }
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    rt.ambiente({ capas: [{ el: 1, lo: 0, hi: Math.random() }], vapor: Math.random() });
    rt.interferencia(Math.random());
    rt.grave.tono(Math.random());
    if (i % 100 === 0) rt.apagar(i % 200 === 0);
  }
  rt.apagar(false);
  rt.ambiente({ capas: [{ el: 1, lo: 0, hi: 0.15 }], vapor: 0 });
  rt.interferencia(0.75);
  rt.grave.tono(0.25);
  const ms = performance.now() - t0;
  for (const k of metodos) AudioParam.prototype[k] = originales[k];
  await rt.reanudar();
  await esperar(500);
  const n = rt._amb._n.agua, ni = rt._interf._n;
  const lEsperado = gananciasLR(0, 0.15)[0];
  const tono = rt.grave._n.tono.offset.value, tonoEsperado = 0.25 * 1200 * Math.log2(D.horizontal.tonoMax / D.horizontal.tonoMin);
  const res = {
    eventosAgendadosSuspendido: agendados, msPor8000Llamadas: r1(ms), estado: rt.estado, gL: r3(n.gL.gain.value), gLEsperado: r3(lEsperado), gR: r3(n.gR.gain.value),
    estatica: r3(ni.capas.estatica.gain.value), estaticaEsperada: r3(Math.pow(0.75, 0.9)), tonoCents: r1(tono), tonoEsperado: r1(tonoEsperado),
    apagonA: r3(rt._apA.gain.value), apagado: rt.apagado,
  };
  P.resultados.suspendido = res;
  chequear('suspendido: 8000 llamadas por cuadro no agendan nada (0 eventos en los AudioParam) y al reanudar vale lo último pedido',
    agendados === 0 && ms < 400 && rt.estado === 'running' && Math.abs(res.gL - lEsperado) < 0.01 && res.gR < 0.001 && Math.abs(res.estatica - res.estaticaEsperada) < 0.01 && Math.abs(tono - tonoEsperado) < 3 && res.apagonA > 0.99 && !rt.apagado,
    JSON.stringify(res));
  rt.ambiente({ capas: [] }); rt.interferencia(0);
  // apagar(true) suspendido → al reanudar queda apagado (y ahí sí se corta).
  await rt.ctx.suspend();
  rt.apagar(true);
  await rt.reanudar();
  await esperar(200);
  const apagadoOk = rt._apA.gain.value < 1e-6 && rt.apagado;
  rt.apagar(false);
  await esperar(500);
  chequear('suspendido: apagar(true) se aplica al reanudar; apagar(false) vuelve', apagadoOk && rt._apA.gain.value > 0.99, `(apA al reanudar ${apagadoOk}, después ${r3(rt._apA.gain.value)})`);
  // Un pad de archivo: si tonoMin/tonoMax cambian con el contexto parado, al reanudar el centro del
  // archivo (detune = −rango/2) tiene que quedar con el rango nuevo (si no, suena corrido).
  const sr = rt.ctx.sampleRate;
  const seno = new AudioBuffer({ length: sr, numberOfChannels: 1, sampleRate: sr });
  seno.getChannelData(0).forEach((_, i, d) => { d[i] = 0.3 * Math.sin(2 * Math.PI * 82.4 * i / sr); });
  await rt._usarArchivo('pad', seno, 'prueba');
  await rt.ctx.suspend();
  rt.setConfig(mezclar(D, { horizontal: { tonoMin: 55, tonoMax: 440 } }));
  await rt.reanudar();
  await esperar(300);
  const detune = rt.grave._n.archivo.src.detune.value, esperado = -1200 * Math.log2(440 / 55) / 2;
  rt.setConfig(D);
  chequear('suspendido: el pad de archivo toma un rango de tono nuevo pedido con el contexto parado', Math.abs(detune - esperado) < 5, `(detune ${r1(detune)} cents, esperado ${r1(esperado)})`);
}

// ── 10. Interferencia: crece y se vuelve caótica ──────────────────────────────────────────────

// Flujo espectral: cuánto cambia (en dB, promedio por banda) la energía en 12 bandas de octava
// entre ventanas de 21 ms seguidas. Un ruido quieto da poco; glitches, barridos y cortes, mucho.
function flujoEspectral(x) {
  const n = 1024, bandas = 12;
  const re = new Float64Array(n), im = new Float64Array(n);
  let previo = null, total = 0, cuadros = 0;
  for (let s = 0; s + n <= x.length; s += n) {
    for (let i = 0; i < n; i++) { re[i] = x[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))); im[i] = 0; }
    fft(re, im);
    const e = new Float64Array(bandas);
    for (let k = 1; k < n / 2; k++) { const b = Math.min(bandas - 1, Math.floor(Math.log2(k))); e[b] += re[k] * re[k] + im[k] * im[k]; }
    const d = Array.from(e, v => 10 * Math.log10(v + 1e-12));
    if (previo) { let f = 0; for (let b = 1; b < bandas; b++) f += Math.abs(d[b] - previo[b]); total += f / (bandas - 1); cuadros++; }
    previo = d;
  }
  return total / (cuadros || 1);
}

async function pruebaInterferencia() {
  P.paso = 'interferencia';
  const niveles = [0.1, 0.3, 0.5, 0.7, 0.9, 1];
  const g = niveles.map((n, i) => [i * 2, m => m.interferencia(n)]);
  const { buf } = await renderizar(niveles.length * 2, g);
  const filas = [];
  for (let i = 0; i < niveles.length; i++) {
    const s = await sonoridad(buf, i * 2 + 0.4, i * 2 + 2);
    // Caos: cuánto varía la energía en ventanas de 10 ms (coeficiente de variación) y el "flujo"
    // espectral grueso (cambio de la energía por bandas entre ventanas de 23 ms).
    const x = mono(buf, i * 2 + 0.4, i * 2 + 2);
    const e = envolvente(x, SR, 10);
    const med = e.reduce((a, b) => a + b, 0) / e.length;
    const cv = Math.sqrt(e.reduce((a, b) => a + (b - med) * (b - med), 0) / e.length) / (med || 1);
    filas.push({ n: niveles[i], lufs: s.int, cv: r2(cv), flujo: r2(flujoEspectral(x)) });
  }
  P.resultados.interferencia = filas;
  const crece = filas.every((f, i) => i === 0 || f.lufs > filas[i - 1].lufs);
  chequear('interferencia: la sonoridad crece con n en todo el rango y arriba es caótica (más cortes y más cambio espectral que a n=0.3)', crece && filas[5].cv > filas[1].cv * 1.3 && filas[5].flujo > filas[1].flujo * 1.3, JSON.stringify(filas));
  // Los cortes que la interferencia mete en el resto escalan con su volumen: con el volumen en 0 (la
  // operadora la apagó) el resto no tiene pozos. El pad se reemplaza por una constante.
  const pozo = async vol => {
    const { buf: b } = await renderizar(6, [[0, m => { m.grave.objetivo(1, 0); m.interferencia(1); }]], {
      cfg: { audio: { interferencia: vol } },
      antes: (m, ctx) => { const n = m.grave._n; n.resp.disconnect(); n.humedo.disconnect(); const k = new ConstantSourceNode(ctx, { offset: 0.1 }); k.connect(n.nivA); k.start(0); },
    });
    const e = envolvente(canal(b, 0, 1.5, 6), SR, 5);
    return r1(db(Math.min(...e)) - db(Math.max(...e)));
  };
  const pozos = { volumen0: await pozo(0), volumenDeFabrica: await pozo(D.audio.interferencia) };
  P.resultados.interferenciaCortes = pozos;
  chequear('interferencia: con su volumen en 0 no quedan cortes en el resto (y con el de fábrica sí)', pozos.volumen0 > -0.5 && pozos.volumenDeFabrica < -6, JSON.stringify(pozos));
}

// ── 11. WAVs para escuchar ────────────────────────────────────────────────────────────────────

// La altura de la línea como la arma Show: sigue al fader con suavizado exponencial (horizontal.suavizado).
function lineaQueSigue(guion, t0, t1, fader, { suavizado = D.horizontal.suavizado, cc = true } = {}) {
  let a = fader(0);
  for (let t = t0; t <= t1; t += 1 / 60) {
    const objetivo = cc ? Math.round(fader((t - t0)) * 127) / 127 : fader(t - t0);
    a += (objetivo - a) * (1 - Math.exp(-(1 / 60) / suavizado));
    const v = a;
    guion.push([t, m => { m.grave.tono(v); }]);
  }
}

async function generarWavs() {
  P.paso = 'wavs';
  const piezas = {};
  // Pad: se despliega (1.6 s), el fader sube y baja primero lento, después cada vez más rápido y
  // exagerado (paso 2 de la escaleta), queda abajo de todo (paso 3) y se va al apretar 2.
  {
    const g = [[0, m => { m.grave.tono(0.5); m.grave.objetivo(1, 1.6); }]];
    const fader = t => {
      if (t < 8) return 0.5 + 0.3 * Math.sin(2 * Math.PI * t / 8);                         // lento
      if (t < 16) return 0.5 + 0.4 * Math.sin(2 * Math.PI * (8 / 4 + (t - 8) / 2.5));      // más rápido
      if (t < 22) return 0.5 + 0.48 * Math.sign(Math.sin(2 * Math.PI * (t - 16) / 1.2)) * Math.min(1, Math.abs(Math.sin(2 * Math.PI * (t - 16) / 1.2)) * 3);   // exagerado
      return Math.max(0, 0.5 - (t - 22) / 2);                                                // baja y queda abajo
    };
    lineaQueSigue(g, 1.6, 30, fader);
    g.push([30, m => m.grave.objetivo(0, 1.6)]);
    piezas['pad-barriendo'] = (await renderizar(33, g)).buf;
  }
  // Agua: el performer 1 entra por la izquierda, va y viene, cruza toda la pantalla (los dos
  // parlantes), vuelve a la izquierda y se queda (pasos 4 y 5).
  {
    const g = [];
    const x = t => t < 1 ? 0 : t < 4 ? 0.3 * (t - 1) / 3 : t < 6 ? 0.3 - 0.15 * Math.sin(Math.PI * (t - 4) / 2) : t < 10 ? 0.3 + 0.75 * (t - 6) / 4 : t < 13 ? 1.05 : t < 17 ? 1.05 - 0.9 * (t - 13) / 4 : 0.15;
    cadaCuadro(g, 0, 20, (m, u, t) => m.ambiente({ capas: [IZQ(1)(Math.min(1, Math.max(0, x(t))))] }));
    piezas['agua-izq-a-der'] = (await renderizar(20, g)).buf;
  }
  // Fuego: el performer 2 entra por la derecha, va y viene, cruza casi toda la pantalla y vuelve al medio (paso 6).
  {
    const g = [];
    const x = t => t < 1 ? 1 : t < 4 ? 1 - 0.3 * (t - 1) / 3 : t < 8 ? 0.7 - 0.55 * (t - 4) / 4 : t < 11 ? 0.15 + 0.35 * (t - 8) / 3 : 0.5;
    cadaCuadro(g, 0, 15, (m, u, t) => m.ambiente({ capas: [DER(0)(Math.min(1, Math.max(0, x(t))))] }));
    piezas['fuego-desde-la-der'] = (await renderizar(15, g)).buf;
  }
  // Vapor solo (a pleno 6 s, después se apaga).
  piezas.vapor = (await renderizar(10, [[0, m => m.ambiente({ capas: [], vapor: 1 })], [7, m => m.ambiente({ capas: [], vapor: 0 })]])).buf;
  piezas.tierra = (await renderizar(10, [[0, m => m.ambiente({ capas: [{ el: 2, lo: 0, hi: 1 }] })], [8.5, m => m.ambiente({ capas: [] })]])).buf;
  piezas.aire = (await renderizar(14, [[0, m => m.ambiente({ capas: [{ el: 3, lo: 0, hi: 1 }] })], [12.5, m => m.ambiente({ capas: [] })]])).buf;
  // Interferencia: crece con una curva que acelera (el quiebre de la escena 5, final.seg = 10 s) y apagón.
  {
    const g = [];
    cadaCuadro(g, 0.5, 10.5, (m, u) => m.interferencia(Math.pow(u, 1.6)));
    // Los saltos siguen durante el quiebre (son parte del caos).
    for (let i = 0; i < 18; i++) g.push([1 + i * 0.5, m => m.golpe(i % 2 ? 'snare' : 'bombo', 0.8)]);
    g.push([10.5, m => m.apagar(true)]);
    piezas['interferencia-crece'] = (await renderizar(12, g)).buf;
  }
  // El paso 8 completo: agua a la izquierda hasta el medio, fuego desde la derecha hasta el medio
  // (pantalla dividida, paso 7), se cruzan (la zona mezclada crece), la mezcla termina sola a toda la
  // pantalla (mezclaSeg) con el vapor que sube fuerte, y en silencioSeg todo llega a silencio.
  {
    const g = [];
    const mezclaSeg = D.entrada.mezclaSeg, silencioSeg = D.entrada.silencioSeg;
    const tCruce = 4, tMezcla = 6.5;
    cadaCuadro(g, 0, 22, (m, u, t) => {
      let xi, xd;                         // borde del agua (entra por la izq) y del fuego (por la der)
      if (t < tCruce) { xi = 0.5; xd = 0.5; }
      else if (t < tMezcla) { const k = (t - tCruce) / (tMezcla - tCruce); xi = 0.5 + 0.15 * k; xd = 0.5 - 0.15 * k; }
      else { const k = Math.min(1, (t - tMezcla) / mezclaSeg); const e = 1 - Math.pow(1 - k, 3); xi = 0.65 + 0.43 * e; xd = 0.35 - 0.43 * e; }
      const w = Math.max(0, Math.min(1, Math.min(xi, 1) - Math.max(xd, 0)));          // ancho mezclado visible
      const s = t < tMezcla ? 1 : Math.max(0, 1 - (t - tMezcla) / silencioSeg);       // hacia el silencio
      const subida = t < tMezcla ? 0 : Math.min(1, (t - tMezcla) / mezclaSeg);        // la envolvente extra del vapor
      const vapor = Math.min(1, w * (0.6 + 0.8 * subida)) * Math.pow(s, 0.7);
      m.ambiente({ capas: [{ el: 1, lo: 0, hi: Math.min(1, xi), nivel: s }, { el: 0, lo: Math.max(0, xd), hi: 1, nivel: s }], vapor });
    });
    piezas['paso8-completo'] = (await renderizar(16, g)).buf;
  }
  P.resultados.wavs = {};
  for (const [nombre, buf] of Object.entries(piezas)) {
    P.wavs[nombre] = wav16(buf);
    const s = await sonoridad(buf);
    P.resultados.wavs[nombre] = { seg: r2(buf.duration), picoDb: r1(db(picoBuffer(buf))), lufsInt: s.int, lufsMax400: s.m400, nan: nanDe(buf) };
  }
  chequear('wavs: sin NaN, pico < 0 dBFS', Object.values(P.resultados.wavs).every(w => w.nan === 0 && w.picoDb < 0), JSON.stringify(P.resultados.wavs));
}

async function todo() {
  const t0 = performance.now();
  for (const f of [pruebaArranque, pruebaTexturas, pruebaSonoridad, pruebaEspacio, pruebaTono, pruebaBarrido, pruebaApagar, pruebaBasura, pruebaSuspendido, pruebaInterferencia, generarWavs]) {
    try { await f(); } catch (e) { chequear(`excepción en ${f.name}`, false, e.stack ?? e.message); }
  }
  try { await rt?.cerrar(); } catch { /* nada */ }
  P.resultados.msTotal = Math.round(performance.now() - t0);
  P.paso = 'listo';
  P.listo = true;
  log(`listo en ${P.resultados.msTotal} ms; fallas: ${P.fallas.length}`, P.fallas.length === 0);
}

const q = new URLSearchParams(location.search);
if (q.has('auto')) todo();
else if (q.has('solo')) {
  // ?solo=pruebaTono,pruebaBarrido: algunas (para afinar).
  const todas = { pruebaArranque, pruebaTexturas, pruebaSonoridad, pruebaEspacio, pruebaTono, pruebaBarrido, pruebaApagar, pruebaBasura, pruebaSuspendido, pruebaInterferencia, generarWavs };
  (async () => {
    for (const k of q.get('solo').split(',')) { try { await todas[k]?.(); } catch (e) { chequear(`excepción en ${k}`, false, e.stack ?? e.message); } }
    P.paso = 'listo'; P.listo = true;
  })();
}
