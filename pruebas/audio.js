// Pruebas del motor de audio, sin oír: se renderiza el motor completo (master + limitador incluido)
// en OfflineAudioContext y se mide. Lo corre tools/audio-prueba.mjs (Chrome sin ventana) con ?auto;
// sin ?auto la página es un banco para escuchar a mano.
import { AudioMotor } from '../src/audio/AudioMotor.js';
import { sintetizarTodo } from '../src/audio/sintesis.js';
import { CONFIG_DEFECTO, mezclar } from '../src/comun/config.js';

const SR = 48000;
const P = (window.pruebaAudio = { listo: false, paso: '', resultados: {}, wavs: {}, fallas: [], rafaga, tiempoReal: null });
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

// ── Análisis ──────────────────────────────────────────────────────────────────────────────────

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function mono(buffer, desde = 0, hasta = buffer.duration) {
  const i0 = Math.floor(desde * buffer.sampleRate), i1 = Math.min(buffer.length, Math.floor(hasta * buffer.sampleRate));
  const x = new Float32Array(Math.max(0, i1 - i0));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < x.length; i++) x[i] += d[i0 + i] / buffer.numberOfChannels;
  }
  return x;
}

function espectro(x, sr, n = 8192) {
  const pot = new Float64Array(n / 2 + 1);
  const re = new Float64Array(n), im = new Float64Array(n);
  const hop = n / 2;
  let cuadros = 0;
  for (let s = 0; s + n <= Math.max(x.length, n); s += hop) {
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
      re[i] = (x[s + i] ?? 0) * w; im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= n / 2; k++) pot[k] += re[k] * re[k] + im[k] * im[k];
    cuadros++;
    if (s + n >= x.length) break;
  }
  return { pot, df: sr / n };
}

function medir(x, sr) {
  let pico = 0, nan = 0, s = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (!Number.isFinite(v)) { nan++; continue; }
    const a = Math.abs(v); if (a > pico) pico = a;
    s += v * v;
  }
  // Envolvente RMS en ventanas de 2 ms.
  const w = Math.round(0.002 * sr);
  const env = [];
  for (let i = 0; i + w <= x.length; i += w) {
    let e = 0; for (let j = 0; j < w; j++) e += x[i + j] * x[i + j];
    env.push(Math.sqrt(e / w));
  }
  let iMax = 0; for (let i = 1; i < env.length; i++) if (env[i] > env[iMax]) iMax = i;
  const eMax = env[iMax] || 1e-12;
  const hastaDb = db => { const u = eMax * Math.pow(10, -db / 20); let k = 0; for (let i = 0; i < env.length; i++) if (env[i] > u) k = i; return +((k + 1) * 0.002).toFixed(3); };
  const { pot, df } = espectro(x, sr);
  let tot = 0, cen = 0, bajo = 0, kMax = 1, totM = 0, cenM = 0;
  const bandas = { sub: 0, grave: 0, medio: 0, agudo: 0, aire: 0 };
  for (let k = 1; k < pot.length; k++) {
    const f = k * df, p = pot[k];
    tot += p; cen += f * p;
    const mg = Math.sqrt(p); totM += mg; cenM += f * mg;
    if (f < 200) bajo += p;
    if (p > pot[kMax]) kMax = k;
    if (f < 60) bandas.sub += p; else if (f < 250) bandas.grave += p; else if (f < 2000) bandas.medio += p; else if (f < 6000) bandas.agudo += p; else bandas.aire += p;
  }
  for (const k in bandas) bandas[k] = +(bandas[k] / (tot || 1)).toFixed(3);
  return {
    pico: +pico.toFixed(4), picoDb: +(20 * Math.log10(pico || 1e-9)).toFixed(2), nan,
    rms: +Math.sqrt(s / (x.length || 1)).toFixed(4),
    ataqueMs: +(iMax * 2).toFixed(1), dur20: hastaDb(20), dur40: hastaDb(40),
    centroide: Math.round(cen / (tot || 1)), centroideMag: Math.round(cenM / (totM || 1)), bajo200: +(bajo / (tot || 1)).toFixed(3),
    dominante: +(kMax * df).toFixed(1), bandas,
  };
}

// Salto máximo entre muestras consecutivas en [desde, hasta) (s).
function saltoMax(x, sr, desde, hasta) {
  let m = 0;
  for (let i = Math.max(1, Math.floor(desde * sr)); i < Math.min(x.length, Math.floor(hasta * sr)); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

// Sonoridad aproximada (BS.1770: ponderación K = estante +4 dB arriba de 1.7 kHz + pasaaltos 38 Hz):
// máximo "momentáneo" en ventanas de 400 ms y de 100 ms, en LUFS. Sirve para balancear la mezcla
// (no para homologar): un golpe corto se compara bien con el de 100 ms.
async function sonoridad(buffer, desde = 0, hasta = buffer.duration) {
  const n = Math.floor((hasta - desde) * buffer.sampleRate);
  const ctx = new OfflineAudioContext({ numberOfChannels: buffer.numberOfChannels, length: n, sampleRate: buffer.sampleRate });
  const recorte = new AudioBuffer({ length: n, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < buffer.numberOfChannels; c++) recorte.copyToChannel(buffer.getChannelData(c).subarray(Math.floor(desde * buffer.sampleRate), Math.floor(desde * buffer.sampleRate) + n), c);
  const src = new AudioBufferSourceNode(ctx, { buffer: recorte });
  const est = new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 1681.97, gain: 4 });
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 38.13, Q: 20 * Math.log10(0.5003) });
  src.connect(est).connect(hp).connect(ctx.destination);
  src.start();
  const k = await ctx.startRendering();
  const ventana = async seg => {
    const w = Math.floor(seg * k.sampleRate), paso = Math.floor(w / 4);
    let max = 0;
    for (let i = 0; i + w <= k.length; i += paso) {
      let ms = 0;
      for (let c = 0; c < k.numberOfChannels; c++) { const d = k.getChannelData(c); for (let j = i; j < i + w; j++) ms += d[j] * d[j]; }
      max = Math.max(max, ms / w);
    }
    // Una señal mono en estéreo cuenta los dos canales (como en BS.1770).
    return +(-0.691 + 10 * Math.log10(max || 1e-12)).toFixed(1);
  };
  return { m400: await ventana(0.4), m100: await ventana(0.1) };
}

// ── Motor en OfflineAudioContext ──────────────────────────────────────────────────────────────

async function renderizar(seg, guion = [], { cfg = {}, antes = null } = {}) {
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(seg * SR), sampleRate: SR });
  const m = new AudioMotor();
  m.setConfig(mezclar(CONFIG_DEFECTO, cfg));
  await m.iniciar({ contexto: ctx, archivos: false });
  if (antes) antes(m, ctx);
  const grupos = new Map();
  for (const [t, fn] of guion) {
    const q = Math.round((t * SR) / 128) * 128 / SR;
    if (q <= 0) { fn(m, ctx); continue; }
    if (q >= seg) continue;
    if (!grupos.has(q)) grupos.set(q, []);
    grupos.get(q).push(fn);
  }
  for (const [q, fns] of grupos) ctx.suspend(q).then(() => { for (const f of fns) { try { f(m, ctx); } catch (e) { P.fallas.push('guion: ' + e.message); } } ctx.resume(); });
  const buf = await ctx.startRendering();
  return { buf, m };
}

// ── WAV ───────────────────────────────────────────────────────────────────────────────────────

function wav16(buffer) {
  const ch = buffer.numberOfChannels, n = buffer.length;
  const dv = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const txt = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  txt(0, 'RIFF'); dv.setUint32(4, 36 + n * ch * 2, true); txt(8, 'WAVE'); txt(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, buffer.sampleRate, true); dv.setUint32(28, buffer.sampleRate * ch * 2, true);
  dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true); txt(36, 'data'); dv.setUint32(40, n * ch * 2, true);
  const canales = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const d = (Math.random() - Math.random()) / 32768;        // dither TPDF
      const v = Math.max(-1, Math.min(1, canales[c][i] + d));
      dv.setInt16(o, Math.round(v * 32767), true); o += 2;
    }
  }
  const bytes = new Uint8Array(dv.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ── Pruebas ───────────────────────────────────────────────────────────────────────────────────

let rt = null;     // motor en tiempo real (prueba 1, 4, sink)

async function prueba1() {
  P.paso = 'tiempo real';
  rt = new AudioMotor();
  P.tiempoReal = rt;
  rt.setConfig(CONFIG_DEFECTO);
  const t0 = performance.now();
  await rt.iniciar();
  const ms = performance.now() - t0;
  await esperar(300);
  P.resultados.iniciar = { estado: rt.estado, ms: Math.round(ms), error: rt.error, sr: rt.ctx?.sampleRate, muestras: rt.muestras };
  chequear('1 iniciar() deja estado running', rt.estado === 'running', `(${rt.estado}, ${Math.round(ms)} ms, error=${rt.error})`);

  // nivelActual en vivo: lecturas durante 1.5 s a nivel 1 (cerrado y abierto) y tras bajar a 0.
  // Cada lectura es una ventana de 43 ms y el grave respira (batido, LFO): se mira el rango.
  const leer = async () => { const v = []; for (let i = 0; i < 30; i++) { v.push(rt.grave.nivelActual); await esperar(50); } return { min: Math.min(...v), max: Math.max(...v), media: v.reduce((a, b) => a + b, 0) / v.length }; };
  rt.grave.objetivo(1, 0.05);
  rt.grave.corte(0);
  await esperar(500);
  const cerrado = await leer();
  rt.grave.corte(1);
  await esperar(500);
  const abierto = await leer();
  rt.grave.objetivo(0, 0.1);
  await esperar(500);
  const cero = await leer();
  let llamadas = 0, t1 = performance.now();
  for (let i = 0; i < 1000; i++) llamadas += rt.grave.nivelActual;
  const usPorLectura = ((performance.now() - t1) / 1000) * 1000;
  rt.grave.objetivo(0, 0.2);
  const r3 = o => ({ min: +o.min.toFixed(3), max: +o.max.toFixed(3), media: +o.media.toFixed(3) });
  P.resultados.nivelActualVivo = { cerrado: r3(cerrado), abierto: r3(abierto), cero: r3(cero), usPorLectura: +usPorLectura.toFixed(1), grave_nivel: +rt.grave.nivel.toFixed(3) };
  chequear('nivelActual en vivo: en 0..1, vivo a nivel 1 (media 0.3–0.95), ~0 en silencio, lectura barata',
    cerrado.media > 0.3 && cerrado.max <= 1 && abierto.media > 0.3 && abierto.media < 0.95 && abierto.max <= 1 && cero.max < 0.01 && usPorLectura < 50 && Number.isFinite(llamadas),
    JSON.stringify(P.resultados.nivelActualVivo));
}

async function prueba2() {
  P.paso = 'muestras crudas';
  const crudas = await sintetizarTodo(SR);
  const res = {};
  res.bombo = medir(crudas.bombo.getChannelData(0), SR);
  res.snare = medir(crudas.snare[0].getChannelData(0), SR);
  res.snares = crudas.snare.map(b => medir(b.getChannelData(0), SR));
  res.shaker = crudas.shaker.map(b => medir(b.getChannelData(0), SR));
  res.sonajeroRalo = medir(mono(crudas.sonajero.ralo), SR);
  res.sonajeroDenso = medir(mono(crudas.sonajero.denso), SR);
  res.ring = medir(mono(crudas.ring), SR);
  P.resultados.crudas = res;

  P.paso = 'golpes por la cadena';
  const porCadena = {};
  for (const tipo of ['bombo', 'snare', 'shaker']) {
    const { buf } = await renderizar(1.6, [[0.5, m => m.golpe(tipo, 1)]]);
    porCadena[tipo] = medir(mono(buf, 0.5, 1.6), SR);
    porCadena[tipo].picoEstereo = +Math.max(...[0, 1].map(c => buf.getChannelData(c).reduce((a, v) => Math.max(a, Math.abs(v)), 0))).toFixed(4);
  }
  P.resultados.golpes = porCadena;
  {
    const guion = [];
    for (let i = 0; i < 12; i++) guion.push([0.5 + i * 0.12, m => m.golpe('shaker', 0.9)]);
    const { buf } = await renderizar(2.5, guion);
    const c = new OfflineAudioContext({ numberOfChannels: 2, length: buf.length, sampleRate: SR });
    const s = new AudioBufferSourceNode(c, { buffer: buf });
    const a1 = new BiquadFilterNode(c, { type: 'lowpass', frequency: 400, Q: -3 }), a2 = new BiquadFilterNode(c, { type: 'lowpass', frequency: 400, Q: -3 });
    s.connect(a1).connect(a2).connect(c.destination); s.start();
    const lf = await c.startRendering();
    let p = 0; for (let ch = 0; ch < 2; ch++) for (const v of lf.getChannelData(ch)) p = Math.max(p, Math.abs(v));
    P.resultados.shakerGraves = +(20 * Math.log10(p + 1e-12)).toFixed(1);
    chequear('2 shaker por la cadena: nada por debajo de 400 Hz (< −80 dBFS)', P.resultados.shakerGraves < -80, `(${P.resultados.shakerGraves} dBFS)`);
  }
  const b = porCadena.bombo, s = porCadena.snare, k = porCadena.shaker;
  chequear('2 bombo: pico<1, sin NaN, energía < 200 Hz dominante', b.pico < 1 && b.nan === 0 && b.bajo200 > 0.6 && b.dominante < 120, `(pico ${b.pico}, bajo200 ${b.bajo200}, dominante ${b.dominante} Hz, centroide ${b.centroide})`);
  chequear('2 bombo: duración razonable (−40 dB entre 0.25 y 0.75 s)', b.dur40 > 0.25 && b.dur40 < 0.75, `(dur40 ${b.dur40} s, ataque ${b.ataqueMs} ms)`);
  chequear('2 snare: pico<1, sin NaN, medios (centroide 700–5000 Hz)', s.pico < 1 && s.nan === 0 && s.centroide > 700 && s.centroide < 5000, `(pico ${s.pico}, centroide ${s.centroide}, bandas ${JSON.stringify(s.bandas)})`);
  chequear('2 snare: duración (−40 dB entre 0.12 y 0.45 s)', s.dur40 > 0.12 && s.dur40 < 0.45, `(dur40 ${s.dur40}, dur20 ${s.dur20})`);
  chequear('2 shaker: pico<1, sin NaN, agudo (centroide > 5 kHz)', k.pico < 1 && k.nan === 0 && k.centroide > 5000, `(pico ${k.pico}, centroide ${k.centroide})`);
  chequear('2 shaker: corto (−40 dB < 0.2 s, −20 dB 40–130 ms)', k.dur40 < 0.2 && k.dur20 > 0.04 && k.dur20 < 0.13, `(dur20 ${k.dur20}, dur40 ${k.dur40}, ataque ${k.ataqueMs} ms)`);
  chequear('2 snare: las 4 tomas sanas y parecidas', res.snares.every(x => x.nan === 0 && x.pico <= 0.93 && x.centroide > 700 && x.centroide < 5000 && Math.abs(x.dur40 - res.snare.dur40) < 0.06), `(centroides ${res.snares.map(x => x.centroide).join(', ')}; dur40 ${res.snares.map(x => x.dur40).join(', ')})`);
  const todasShaker = res.shaker.every(x => x.nan === 0 && x.pico <= 0.93 && x.centroide > 5000);
  chequear('2 shaker: las 8 tomas sanas', todasShaker, `(centroides ${res.shaker.map(x => x.centroide).join(', ')})`);

  // Ring por la cadena.
  const { buf: bRing } = await renderizar(7, [[0.5, m => m.ring(true)], [6.0, m => m.ring(false)]]);
  const r = medir(mono(bRing, 0.5, 7), SR);
  const cola = medir(mono(bRing, 6.4, 7), SR);
  P.resultados.ring = { ...r, picoDespuesDeApagar: cola.pico };
  chequear('2 ring: pico<1, sin NaN, se apaga al ring(false)', r.pico < 1 && r.nan === 0 && cola.pico < 0.005, `(pico ${r.pico}, centroide ${r.centroide}, después de apagar ${cola.pico})`);
  // Costura del bucle: el salto entre muestras alrededor del punto de bucle (2.8 s después de arrancar)
  // no es mayor que el de cualquier otro momento.
  const xr = mono(bRing);
  const tBucle = 0.5 + 2.8;
  const enCostura = saltoMax(xr, SR, tBucle - 0.01, tBucle + 0.01);
  const normal = saltoMax(xr, SR, 0.5, 6.0);
  chequear('2 ring: bucle sin costura', enCostura <= normal * 1.01, `(salto en el bucle ${enCostura.toFixed(4)}, máximo general ${normal.toFixed(4)})`);

  // Peor caso: todo a la vez con todos los volúmenes al máximo de la botonera (1) y al tope (1.5).
  for (const vol of [1, 1.5]) {
    const cfg = { audio: { master: vol, grave: vol, bombo: vol, snare: vol, shaker: vol, ring: vol } };
    const guion = [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(1); m.ring(true); m.sonajero(1); }]];
    for (let i = 0; i < 16; i++) {
      const t = 0.6 + i * 0.125;
      guion.push([t, m => { m.golpe('bombo', 1); m.golpe('snare', 1); m.golpe('shaker', 1); }]);
    }
    const { buf } = await renderizar(3, guion, { cfg });
    const x = medir(mono(buf, 0.5, 3), SR);
    let picoEst = 0;
    for (let c = 0; c < 2; c++) for (const v of buf.getChannelData(c)) if (Math.abs(v) > picoEst) picoEst = Math.abs(v);
    P.resultados['peorCaso' + vol] = { pico: +picoEst.toFixed(4), rms: x.rms, nan: x.nan };
    chequear(`2 peor caso (volúmenes ${vol}): limitador deja pico < 1`, picoEst < 1 && x.nan === 0, `(pico ${picoEst.toFixed(4)} = ${(20 * Math.log10(picoEst)).toFixed(2)} dBFS)`);
  }
}

async function prueba3() {
  P.paso = 'barrido del grave';
  const filas = [];
  for (let i = 0; i <= 10; i++) {
    const c = i / 10;
    const lect = [];
    const guionN = [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(c); }]];
    for (let t = 0.6; t < 3; t += 0.1) guionN.push([t, m => lect.push(m.grave.nivelActual)]);
    const { buf } = await renderizar(3, guionN);
    const x = medir(mono(buf, 0.6, 3), SR);
    const media = lect.reduce((a, b) => a + b, 0) / lect.length;
    const clavado = lect.filter(v => v >= 0.999).length / lect.length;
    filas.push({ c, centroide: x.centroide, centroideMag: x.centroideMag, rms: x.rms, pico: x.pico, nan: x.nan, nivelActual: +media.toFixed(3), nivelMin: +Math.min(...lect).toFixed(3), nivelMax: +Math.max(...lect).toFixed(3), clavado: +clavado.toFixed(2), bandas: x.bandas });
  }
  P.resultados.barrido = filas;
  // Centroide por magnitud (|X|, la definición más común): es el que sigue a los armónicos; el de
  // potencia (|X|²) queda dominado por la fundamental de 55 Hz y casi no se mueve abajo.
  let monotono = true, monotonoPot = true;
  for (let i = 1; i < filas.length; i++) {
    if (filas[i].centroideMag <= filas[i - 1].centroideMag) monotono = false;
    if (filas[i].centroide < filas[i - 1].centroide) monotonoPot = false;
  }
  chequear('3 corte 0→1: centroide (magnitud) del grave monótono creciente', monotono, `(${filas.map(f => f.centroideMag).join(' → ')} Hz)`);
  chequear('3 corte 0→1: centroide (potencia) no decrece', monotonoPot, `(${filas.map(f => f.centroide).join(' → ')} Hz)`);
  chequear('3 grave: sin NaN, pico < 1 en todo el barrido', filas.every(f => f.nan === 0 && f.pico < 1), `(picos ${filas.map(f => f.pico).join(', ')})`);
  chequear('3 nivelActual: media 0.3–0.9 en todo el barrido, en 1 menos del 25 % del tiempo', filas.every(f => f.nivelActual > 0.3 && f.nivelActual < 0.9 && f.clavado < 0.25 && f.nivelMin >= 0 && f.nivelMax <= 1), `(medias ${filas.map(f => f.nivelActual).join(', ')}; rangos ${filas.map(f => f.nivelMin + '–' + f.nivelMax).join(' ')})`);
  // nivelActual proporcional al nivel: mismo render (mismas fases de batido y LFO) a nivel 1 y 0.25.
  const lecturas = {};
  for (const nv of [1, 0.25]) {
    const v = [];
    await renderizar(3, [[0, m => { m.grave.objetivo(nv, 0); m.grave.corte(0.5); }], ...[1, 1.5, 2, 2.5].map(t => [t, m => v.push(m.grave.nivelActual)])]);
    lecturas[nv] = v;
  }
  const razones = lecturas[0.25].map((v, i) => v / lecturas[1][i]);
  chequear('3 nivelActual proporcional al nivel (0.25 → ×0.25)', razones.every(r => Math.abs(r - 0.25) < 0.01), `(a 1: ${lecturas[1].map(v => v.toFixed(3)).join(', ')}; razones ${razones.map(r => r.toFixed(3)).join(', ')})`);
  const rmsMin = Math.min(...filas.map(f => f.rms)), rmsMax = Math.max(...filas.map(f => f.rms));
  chequear('3 nivel del grave parejo en el barrido (±3 dB de RMS)', 20 * Math.log10(rmsMax / rmsMin) < 6, `(${filas.map(f => f.rms).join(', ')})`);

  // Fundido del grave: objetivo(1→0, 2 s) baja sin saltos y llega a silencio.
  const { buf } = await renderizar(5, [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(0.5); }], [1.5, m => m.grave.objetivo(0, 2)]]);
  const x = mono(buf);
  const antes = medir(x.slice(Math.floor(1.0 * SR), Math.floor(1.5 * SR)), SR).rms;
  const medio = medir(x.slice(Math.floor(2.4 * SR), Math.floor(2.6 * SR)), SR).rms;
  const despues = medir(x.slice(Math.floor(3.7 * SR), Math.floor(5 * SR)), SR).pico;
  chequear('3 grave.objetivo(0, 2 s): fundido gradual a silencio', medio < antes && medio > antes * 0.05 && despues < 1e-4, `(rms antes ${antes}, a mitad ${medio}, pico después ${despues})`);
  // El camino de ganancia del grave, exacto: se desconecta lo que suena y entra una constante 0.1
  // donde entraría la señal. La salida ES la curva de ganancia. Guion con las trampas conocidas:
  // quieto mucho tiempo y recién ahí fundidos; un cambio a mitad de otro fundido.
  const { buf: b2 } = await renderizar(10, [
    [0.5, m => m.grave.objetivo(1, 0.5)],
    [4, m => m.grave.objetivo(0, 2)],          // tras 3 s quieto
    [5, m => m.grave.objetivo(0.6, 1)],        // a mitad del anterior
    [8, m => m.grave.objetivo(0.2, 0)],        // "ya" (mínimo 20 ms)
  ], {
    antes: (m, ctx) => {
      const n = m.grave._n;
      n.resp.disconnect();
      const k = new ConstantSourceNode(ctx, { offset: 0.1 });
      k.connect(n.nivA);
      k.start(0);
    },
  });
  const y = mono(b2);
  let saltoMuestra = 0, iSalto = 0;
  for (let i = 1; i < y.length; i++) { const d = Math.abs(y[i] - y[i - 1]); if (d > saltoMuestra) { saltoMuestra = d; iSalto = i; } }
  const plenoG = Math.max(...y.subarray(Math.floor(2 * SR), Math.floor(3.9 * SR)));
  const enMitad = y[Math.floor(3.999 * SR)], tras5 = y[Math.floor(5.0 * SR)], fin = y[Math.floor(7.9 * SR)], fin2 = y[Math.floor(9.5 * SR)];
  P.resultados.fundidoGanancia = { saltoMuestraRel: +(saltoMuestra / plenoG).toExponential(2), tSalto: +(iSalto / SR).toFixed(3), pleno: +plenoG.toFixed(4), antesDeBajar: +(enMitad / plenoG).toFixed(3), a5s: +(tras5 / plenoG).toFixed(3), a7_9s: +(fin / plenoG).toFixed(3), a9_5s: +(fin2 / plenoG).toFixed(3) };
  // Rampas de 0.5–2 s: por muestra la ganancia cambia ~1e-4 del pleno; el "ya" (20 ms) ~2e-3. Un clic sería ≥ 0.05.
  chequear('3 fundidos del grave continuos (sin saltos, ni tras estar quieto ni a mitad de otro)',
    saltoMuestra / plenoG < 0.005 && Math.abs(enMitad / plenoG - 1) < 0.01 && Math.abs(tras5 / plenoG - 0.25) < 0.03 && Math.abs(fin / plenoG - 0.6) < 0.02 && Math.abs(fin2 / plenoG - 0.2) < 0.02,
    JSON.stringify(P.resultados.fundidoGanancia));
}

async function prueba5() {
  P.paso = 'sonajero sin clic';
  // (a) Envolvente pura: se reemplaza la textura por un seno de 1 kHz para ver la curva de ganancia
  // sin el ruido encima. Un clic sería un salto entre muestras mayor que el del seno solo.
  const amp = 0.25;
  const { buf } = await renderizar(2.5, [[0.5, m => m.sonajero(0.8)], [1.5, m => m.sonajero(0)]], {
    antes: (m, ctx) => {
      for (const capa of [m._son.ralo, m._son.denso]) {
        capa.src.disconnect();
        const o = new OscillatorNode(ctx, { frequency: 1000 });
        const g = new GainNode(ctx, { gain: amp });
        o.connect(g).connect(capa.g);
        o.start(0);
      }
    },
  });
  const x = mono(buf);
  const ralo = Math.min(1, 0.8 * 3) * (1 - 0.45 * 0.8), denso = Math.pow(0.8, 1.5);
  const ganBus = CONFIG_DEFECTO.audio.shaker * 0.75 * CONFIG_DEFECTO.audio.master;
  const aSeno = amp * (ralo + denso) * ganBus * 1.25;   // con margen por el makeup del limitador
  const deltaSeno = 2 * Math.PI * 1000 / SR * aSeno;    // salto máximo posible de un seno de esa amplitud
  const subida = saltoMax(x, SR, 0.45, 0.7), bajada = saltoMax(x, SR, 1.45, 1.9);
  // Curva de bajada: pico por ciclo de 1 ms, tiene que decrecer siempre.
  const picos = [];
  for (let t = 1.5; t < 2.2; t += 0.001) { let p = 0; for (let i = Math.floor(t * SR); i < Math.floor((t + 0.001) * SR); i++) p = Math.max(p, Math.abs(x[i])); picos.push(p); }
  let crece = 0; for (let i = 1; i < picos.length; i++) if (picos[i] > picos[i - 1] * 1.02 + 1e-6) crece++;
  const t40 = picos.findIndex(p => p < picos[0] * 0.01);
  P.resultados.sonajeroEnvolvente = { saltoSubida: +subida.toFixed(5), saltoBajada: +bajada.toFixed(5), saltoMaxSeno: +deltaSeno.toFixed(5), rebotesEnBajada: crece, msHasta40dB: t40 };
  chequear('5 sonajero(0.8)→sonajero(0): sin clic', subida <= deltaSeno && bajada <= deltaSeno && crece === 0 && t40 > 60, JSON.stringify(P.resultados.sonajeroEnvolvente));

  // (b) La textura real, con el nivel cambiando cada cuadro (60 Hz) como lo manda Manos.
  const guion = [];
  let n = 0;
  for (let t = 0.5; t < 6; t += 1 / 60) {
    n = Math.max(0, Math.min(1, n + (Math.random() - 0.45) * 0.08));
    const v = t > 5 ? 0 : n;
    guion.push([t, m => m.sonajero(v)]);
  }
  const { buf: b2 } = await renderizar(6.5, guion);
  const y = medir(mono(b2, 0.5, 6.5), SR);
  P.resultados.sonajeroTextura = y;
  chequear('5 sonajero real a 60 Hz: sin NaN, pico < 1, agudo', y.nan === 0 && y.pico < 1 && y.centroide > 4000, `(pico ${y.pico}, centroide ${y.centroide})`);
}

async function pruebaRobustez() {
  P.paso = 'robustez';
  // Basura en todas las entradas: nada lanza y no sale NaN.
  const basura = [NaN, Infinity, -Infinity, undefined, null, 'x', {}, [], -5, 99];
  const { buf, m } = await renderizar(2, [[0, mm => {
    for (const b of basura) {
      mm.golpe('bombo', b); mm.golpe('snare', b); mm.golpe('shaker', b); mm.golpe(b, 1);
      mm.sonajero(b); mm.grave.corte(b); mm.grave.objetivo(b, b); mm.ring(b);
      mm.setConfig(b); mm.setConfig({ audio: { master: b, grave: b, notas: b, midiCanal: b }, horizontal: { corteMin: b, corteMax: b, resonancia: b } });
    }
    mm.setConfig(CONFIG_DEFECTO);
    mm.grave.objetivo(1, 0.1); mm.grave.corte(0.5); mm.ring(false);
  }], [1.0, mm => mm.golpe('bombo', 1)]]);
  const x = medir(mono(buf), SR);
  chequear('robustez: entradas basura no lanzan ni dan NaN', x.nan === 0 && x.pico < 1 && x.rms > 0.01, `(nan ${x.nan}, pico ${x.pico}, rms ${x.rms}, error=${m.error})`);

  // Antes de iniciar: todo se puede llamar.
  const m2 = new AudioMotor();
  let lanzo = null;
  try {
    m2.golpe('bombo'); m2.sonajero(0.5); m2.ring(true); m2.ring(false); m2.grave.objetivo(1, 1); m2.grave.corte(0.3);
    void m2.grave.nivelActual; void m2.estado; void m2.error; m2.setConfig(CONFIG_DEFECTO); await m2.reanudar();
  } catch (e) { lanzo = e.message; }
  chequear('robustez: todo se puede llamar antes de iniciar()', !lanzo && m2.estado === 'sin-iniciar' && m2.grave.nivelActual === 0, `(${lanzo ?? 'sin excepción'}, estado ${m2.estado})`);

  // Contexto suspendido: los golpes no se encolan; al reanudar no sale una ráfaga.
  if (rt) {
    await rt.ctx.suspend();
    for (let i = 0; i < 50; i++) rt.golpe('bombo', 1);
    const voces = rt.voces;
    rt.grave.objetivo(0, 0.1); rt.sonajero(0.5); rt.sonajero(0);
    // Mientras está suspendido, 2000 cuadros de corte y sonajero: no se agenda nada; al reanudar se
    // aplica el último valor.
    const lp1 = rt.grave._n.lp1;
    const cents = c => 1200 * Math.log2(CONFIG_DEFECTO.horizontal.corteMax / CONFIG_DEFECTO.horizontal.corteMin) * c;
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) { rt.grave.corte(Math.random()); rt.sonajero(Math.random()); }
    rt.grave.corte(0.75); rt.sonajero(0);
    const msLlamadas = performance.now() - t0;
    await rt.reanudar();
    await esperar(400);
    const detune = lp1.detune.value;
    chequear('robustez: con el contexto suspendido los golpes no se encolan', voces === 0 && rt.estado === 'running', `(voces encoladas ${voces}, estado después de reanudar ${rt.estado})`);
    // Un fundido pedido con el contexto suspendido se hace al reanudar (y 500 pedidos no apilan nada).
    await rt.ctx.suspend();
    for (let i = 0; i < 500; i++) rt.grave.objetivo(Math.random(), 1);
    rt.grave.objetivo(1, 0.3);
    const antesNivel = rt.grave.nivel;
    await rt.reanudar();
    await esperar(600);
    const despuesNivel = rt.grave.nivel, pulso = rt.grave.nivelActual;
    rt.grave.objetivo(0, 0.1);
    await esperar(300);
    chequear('robustez: objetivo() con el contexto suspendido se aplica al reanudar', antesNivel < 0.01 && despuesNivel > 0.99 && pulso > 0.1 && rt.grave.nivel < 0.01, `(antes ${antesNivel.toFixed(3)}, después ${despuesNivel.toFixed(3)}, pulso ${pulso.toFixed(3)}, al bajar ${rt.grave.nivel.toFixed(3)})`);
    chequear('robustez: suspendido, corte/sonajero por cuadro no agendan y al reanudar vale el último', Math.abs(detune - cents(0.75)) < 5 && msLlamadas < 200, `(detune ${detune.toFixed(1)} vs ${cents(0.75).toFixed(1)} cents; 4000 llamadas en ${msLlamadas.toFixed(1)} ms)`);
  }
}

async function pruebaSalida() {
  P.paso = 'salida / midi';
  if (!rt) return;
  const lista = await rt.dispositivos();
  rt.setConfig(mezclar(CONFIG_DEFECTO, { audio: { salidaId: 'no-existe-12345' } }));
  await esperar(800);
  const errorMalo = rt.error;
  const sigue = rt.estado;
  rt.setConfig(CONFIG_DEFECTO);
  await esperar(500);
  const errorDespues = rt.error;
  P.resultados.salida = { dispositivos: lista, errorConIdMalo: errorMalo, estado: sigue, salidaIdActual: rt.salidaId, errorDespues };
  chequear('salida: id inexistente → error explicado y sigue sonando; "" lo limpia', !!errorMalo && /salida/i.test(errorMalo) && sigue === 'running' && rt.salidaId === '' && !errorDespues, JSON.stringify(P.resultados.salida));
  if (lista.length) {
    rt.setConfig(mezclar(CONFIG_DEFECTO, { audio: { salidaId: lista[0].id } }));
    await esperar(600);
    const ok = rt.salidaId === lista[0].id && !rt.error;
    P.resultados.salida.real = { pedido: lista[0], actual: rt.salidaId, error: rt.error };
    chequear('salida: un dispositivo real se aplica', ok, JSON.stringify(P.resultados.salida.real));
    rt.setConfig(CONFIG_DEFECTO);
    await esperar(400);
  }
  // Interfaz desenchufada: la salida elegida desaparece de la lista → pasa a la del sistema con aviso;
  // vuelve → vuelve a ella. (No se puede desenchufar nada en Chrome sin ventana: se simula la lista.)
  if (lista.length) {
    rt.setConfig(mezclar(CONFIG_DEFECTO, { audio: { salidaId: lista[1]?.id ?? lista[0].id } }));
    await esperar(500);
    const elegida = rt.salidaId;
    const original = rt.dispositivos;
    rt.dispositivos = async () => (await original.call(rt)).filter(d => d.id !== elegida);
    await rt._alCambiarDispositivos();
    await rt._colaSalida;
    const tras = { salida: rt.salidaId, error: rt.error };
    rt.dispositivos = original;
    await rt._alCambiarDispositivos();
    await rt._colaSalida;
    const vuelta = { salida: rt.salidaId, error: rt.error };
    P.resultados.salida.desenchufe = { elegida, tras, vuelta };
    chequear('salida: si la elegida desaparece pasa a la del sistema (con aviso) y vuelve sola', !!elegida && tras.salida === '' && /desapareció/.test(tras.error ?? '') && vuelta.salida === elegida && !vuelta.error, JSON.stringify(P.resultados.salida.desenchufe));
    rt.setConfig(CONFIG_DEFECTO);
    await esperar(400);
  }
  const t0 = performance.now();
  const midi = await rt.midiSalidas();
  const msMidi = Math.round(performance.now() - t0);
  P.resultados.midi = { salidas: midi, ms: msMidi };
  chequear('midi: midiSalidas() responde (sin colgarse)', Array.isArray(midi) && msMidi < 3500, `(${midi.length} salidas, ${msMidi} ms)`);
  // Con una salida MIDI configurada que no existe: error explicado, los golpes siguen sonando.
  rt.setConfig(mezclar(CONFIG_DEFECTO, { audio: { midiSalida: 'IAC inexistente' } }));
  await esperar(600);
  const errMidi = rt.error;
  rt.golpe('snare', 0.5);
  rt.setConfig(CONFIG_DEFECTO);
  await esperar(200);
  P.resultados.midi.errorConfigurada = errMidi;
  P.resultados.midi.errorDespues = rt.error;
  chequear('midi: salida configurada inexistente → error explicado; "" lo limpia', !!errMidi && /MIDI/.test(errMidi) && !rt.error, `(${errMidi})`);
}

// Ráfaga para la prueba 4 (la llama tools/audio-prueba.mjs entre recolecciones de basura).
async function rafaga(n = 200, cadaMs = 10) {
  const tipos = ['bombo', 'snare', 'shaker'];
  let maxVoces = 0;
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    rt.golpe(tipos[i % 3], Math.random());
    maxVoces = Math.max(maxVoces, rt.voces);
    if (cadaMs) await esperar(cadaMs);
  }
  const t1 = performance.now();
  // Esperar a que terminen las colas (bombo 0.7 s).
  let espera = 0;
  while (rt.voces > 0 && espera < 4000) { await esperar(50); espera += 50; }
  return { n, maxVoces, vocesAlFinal: rt.voces, msDisparo: Math.round(t1 - t0), msHastaCero: espera };
}

// ── WAVs para escuchar ────────────────────────────────────────────────────────────────────────

async function generarWavs() {
  P.paso = 'wavs';
  const golpes = tipo => [[0.5, m => m.golpe(tipo, 1)], [1.5, m => m.golpe(tipo, 0.6)], [2.5, m => m.golpe(tipo, 0.3)], [3.5, m => m.golpe(tipo, 1)], [3.75, m => m.golpe(tipo, 0.8)]];
  const piezas = {};
  piezas.bombo = await renderizar(4.6, golpes('bombo'));
  piezas.snare = await renderizar(4.4, golpes('snare'));
  // Shaker como lo tocaría una mano: ida y vuelta ~6 golpes por segundo, con acentos.
  const sh = [];
  for (let i = 0; i < 24; i++) sh.push([0.5 + i * 0.16 + (Math.random() - 0.5) * 0.015, m => m.golpe('shaker', i % 2 ? 0.55 : 0.95)]);
  piezas.shaker = await renderizar(4.8, sh);
  // Barrido del grave: entra en 2 s, corte 0 → 1 en 10 s, vuelve a 0 en 6 s, sale en 2 s.
  const gb = [[0, m => { m.grave.corte(0); m.grave.objetivo(1, 2); }]];
  for (let t = 2; t <= 12; t += 1 / 60) { const c = (t - 2) / 10; gb.push([t, m => m.grave.corte(c)]); }
  for (let t = 12; t <= 18; t += 1 / 60) { const c = 1 - (t - 12) / 6; gb.push([t, m => m.grave.corte(c)]); }
  gb.push([18, m => m.grave.objetivo(0, 2)]);
  piezas['grave-barrido'] = await renderizar(20.5, gb);
  // El grave quieto a media altura: para escuchar la respiración (LFOs).
  piezas['grave-respira'] = await renderizar(24, [[0, m => { m.grave.corte(0.35); m.grave.objetivo(1, 2); }], [21, m => m.grave.objetivo(0, 2.5)]]);
  // Sonajero: sube, baja, con golpes de shaker encima (escena 4b).
  const so = [];
  for (let t = 0.3; t < 8.5; t += 1 / 60) {
    const v = t < 2 ? (t - 0.3) / 1.7 * 0.3 : t < 4 ? 0.3 + (t - 2) / 2 * 0.6 : t < 6 ? 0.9 : t < 7 ? 0.9 - (t - 6) * 0.9 : 0;
    so.push([t, m => m.sonajero(Math.max(0, v))]);
  }
  for (let i = 0; i < 14; i++) so.push([4 + i * 0.15, m => m.golpe('shaker', 0.8)]);
  piezas.sonajero = await renderizar(9, so);
  piezas.ring = await renderizar(7.5, [[0.3, m => m.ring(true)], [6.2, m => m.ring(false)]]);
  // Escena 4a: saltos (bombo izq / snare der) a ~2 por segundo.
  const sa = [];
  for (let i = 0; i < 12; i++) sa.push([0.5 + i * 0.5, m => m.golpe(i % 2 ? 'snare' : 'bombo', 0.6 + 0.4 * Math.random())]);
  piezas['saltos-4a'] = await renderizar(7, sa);

  P.resultados.wavs = {};
  for (const [nombre, { buf }] of Object.entries(piezas)) {
    P.wavs[nombre] = wav16(buf);
    const x = medir(mono(buf), SR);
    P.resultados.wavs[nombre] = { seg: +buf.duration.toFixed(2), pico: x.pico, picoDb: x.picoDb, rms: x.rms, nan: x.nan };
  }
}

async function pruebaBalance() {
  P.paso = 'balance';
  const casos = {
    'grave c=0': [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(0); }]],
    'grave c=0.5': [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(0.5); }]],
    'grave c=1': [[0, m => { m.grave.objetivo(1, 0); m.grave.corte(1); }]],
    'bombo f=1': [[0.6, m => m.golpe('bombo', 1)]],
    'snare f=1': [[0.6, m => m.golpe('snare', 1)]],
    'shaker f=1': [[0.6, m => m.golpe('shaker', 1)]],
    'bombo f=0.5': [[0.6, m => m.golpe('bombo', 0.5)]],
    'sonajero 0.3': [[0, m => m.sonajero(0.3)]],
    'sonajero 1': [[0, m => m.sonajero(1)]],
    'ring': [[0, m => m.ring(true)]],
  };
  const tabla = {};
  for (const [nombre, guion] of Object.entries(casos)) {
    let crudo = null;
    const medirCrudo = m => { const an = m.grave._n.an, d = new Float32Array(an.fftSize * 4); let s = 0; an.getFloatTimeDomainData(d.subarray(0, an.fftSize)); for (let i = 0; i < an.fftSize; i++) s += d[i] * d[i]; crudo = +Math.sqrt(s / an.fftSize).toFixed(4); };
    const { buf, m } = await renderizar(4, [...guion, [3.5, medirCrudo]]);
    const x = medir(mono(buf, 0.6, 4), SR);
    tabla[nombre] = { ...(await sonoridad(buf, 0.6, 4)), picoDb: x.picoDb, nivelActual: +m.grave.nivelActual.toFixed(3), rmsCrudo: crudo };
  }
  P.resultados.balance = tabla;
  log('balance (LUFS momentáneo 400 ms / 100 ms, pico dBFS): ' + Object.entries(tabla).map(([k, v]) => `${k}: ${v.m400}/${v.m100} (${v.picoDb})`).join(' · '));
}

async function todo() {
  const t0 = performance.now();
  for (const f of [prueba1, prueba2, prueba3, prueba5, pruebaRobustez, pruebaSalida, pruebaBalance, generarWavs]) {
    try { await f(); } catch (e) { chequear(`excepción en ${f.name}`, false, e.stack ?? e.message); }
  }
  P.resultados.msTotal = Math.round(performance.now() - t0);
  P.paso = 'listo';
  P.listo = true;
  log(`listo en ${P.resultados.msTotal} ms; fallas: ${P.fallas.length}`, P.fallas.length === 0);
}

// ── Banco manual ──────────────────────────────────────────────────────────────────────────────

let manual = null, graveOn = false, ringOn = false;
document.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', async () => {
  const a = b.dataset.a;
  if (!manual) { manual = P.manual = rt ?? new AudioMotor(); manual.setConfig(CONFIG_DEFECTO); await manual.iniciar(); }
  await manual.reanudar();
  if (a === 'grave') { graveOn = !graveOn; manual.grave.objetivo(graveOn ? 1 : 0, 1.5); }
  if (a === 'ring') { ringOn = !ringOn; manual.ring(ringOn); }
  if (['bombo', 'snare', 'shaker'].includes(a)) manual.golpe(a, 1);
}));
document.getElementById('corte').addEventListener('input', e => manual?.grave.corte(+e.target.value));
document.getElementById('son').addEventListener('input', e => manual?.sonajero(+e.target.value));

if (new URLSearchParams(location.search).has('auto')) todo();
