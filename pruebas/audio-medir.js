// Herramientas de medición de las pruebas de audio (las usan pruebas/audio.js y pruebas/audio-v3.js):
// FFT, medidas de un sonido, sonoridad aproximada (BS.1770), render del motor completo en
// OfflineAudioContext y WAV de 16 bits para escuchar.
import { AudioMotor } from '../src/audio/AudioMotor.js';
import { CONFIG_DEFECTO, mezclar } from '../src/comun/config.js';

export const SR = 48000;

// ── Análisis ──────────────────────────────────────────────────────────────────────────────────

export function fft(re, im) {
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

export function mono(buffer, desde = 0, hasta = buffer.duration) {
  const i0 = Math.floor(desde * buffer.sampleRate), i1 = Math.min(buffer.length, Math.floor(hasta * buffer.sampleRate));
  const x = new Float32Array(Math.max(0, i1 - i0));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < x.length; i++) x[i] += d[i0 + i] / buffer.numberOfChannels;
  }
  return x;
}

export function espectro(x, sr, n = 8192) {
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

export function medir(x, sr) {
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
export function saltoMax(x, sr, desde, hasta) {
  let m = 0;
  for (let i = Math.max(1, Math.floor(desde * sr)); i < Math.min(x.length, Math.floor(hasta * sr)); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

// Sonoridad aproximada (BS.1770: ponderación K = estante +4 dB arriba de 1.7 kHz + pasaaltos 38 Hz):
// máximo "momentáneo" en ventanas de 400 ms y de 100 ms, en LUFS. Sirve para balancear la mezcla
// (no para homologar): un golpe corto se compara bien con el de 100 ms.
export async function sonoridad(buffer, desde = 0, hasta = buffer.duration) {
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
  // Integrada: la energía media de toda la ventana (para texturas que fluctúan, el máximo momentáneo
  // exagera; sin compuerta: es para comparar sonidos continuos entre sí).
  let total = 0;
  for (let c = 0; c < k.numberOfChannels; c++) { const d = k.getChannelData(c); for (let j = 0; j < d.length; j++) total += d[j] * d[j]; }
  const integrada = +(-0.691 + 10 * Math.log10(total / (k.length || 1) || 1e-12)).toFixed(1);
  return { m400: await ventana(0.4), m100: await ventana(0.1), int: integrada };
}

// ── Motor en OfflineAudioContext ──────────────────────────────────────────────────────────────

// Renderiza el motor completo (master + limitador + apagón) `seg` segundos. guion = [[t, fn(m, ctx)]]:
// cada fn corre en su instante (cuantizado a 128 muestras, el bloque de render). Devuelve { buf, m }.
export async function renderizar(seg, guion = [], { cfg = {}, antes = null, alFallar = null, canales = 2 } = {}) {
  const ctx = new OfflineAudioContext({ numberOfChannels: canales, length: Math.ceil(seg * SR), sampleRate: SR });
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
  for (const [q, fns] of grupos) ctx.suspend(q).then(() => { for (const f of fns) { try { f(m, ctx); } catch (e) { alFallar?.('guion: ' + e.message); } } ctx.resume(); });
  const buf = await ctx.startRendering();
  return { buf, m };
}

// ── WAV ───────────────────────────────────────────────────────────────────────────────────────

export function wav16(buffer) {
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

// ── Más medidas (v3) ──────────────────────────────────────────────────────────────────────────

export const db = v => 20 * Math.log10(Math.max(v, 1e-12));

// Un canal entre dos instantes (s).
export function canal(buffer, c, desde = 0, hasta = buffer.duration) {
  const i0 = Math.floor(desde * buffer.sampleRate), i1 = Math.min(buffer.length, Math.floor(hasta * buffer.sampleRate));
  return buffer.getChannelData(c).subarray(i0, Math.max(i0, i1));
}

export function rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / (x.length || 1)); }
export function pico(x) { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; }
export function nanDe(buffer) { let n = 0; for (let c = 0; c < buffer.numberOfChannels; c++) for (const v of buffer.getChannelData(c)) if (!Number.isFinite(v)) n++; return n; }
export function picoBuffer(buffer) { let p = 0; for (let c = 0; c < buffer.numberOfChannels; c++) p = Math.max(p, pico(buffer.getChannelData(c))); return p; }

// Envolvente RMS en ventanas de `ms` (array de valores lineales).
export function envolvente(x, sr, ms = 1) {
  const w = Math.max(1, Math.round(ms * sr / 1000));
  const out = [];
  for (let i = 0; i + w <= x.length; i += w) { let s = 0; for (let j = 0; j < w; j++) s += x[i + j] * x[i + j]; out.push(Math.sqrt(s / w)); }
  return out;
}

// Fundamental por producto armónico (HPS, 3 armónicos) entre fMin y fMax, refinada con interpolación
// parabólica sobre el pico de la propia fundamental. Sin "pista" del valor esperado.
export function fundamental(x, sr, fMin = 25, fMax = 400) {
  const n = 1 << 16;
  const { pot, df } = espectro(x, sr, n);
  const mag = Array.from(pot, v => Math.sqrt(v));
  let mejor = -1, kMejor = 0;
  for (let k = Math.ceil(fMin / df); k <= Math.floor(fMax / df); k++) {
    if (3 * k + 1 >= mag.length) break;
    // cada armónico: el máximo de su vecindad (la desafinación ensancha los picos)
    const h = m => Math.max(mag[m * k - 1] ?? 0, mag[m * k], mag[m * k + 1] ?? 0);
    const v = Math.log(h(1) + 1e-12) + Math.log(h(2) + 1e-12) + Math.log(h(3) + 1e-12);
    if (v > mejor) { mejor = v; kMejor = k; }
  }
  let k = kMejor;
  for (const j of [k - 1, k + 1]) if (mag[j] > mag[k]) k = j;
  const a = mag[k - 1], b = mag[k], c = mag[k + 1];
  const delta = (a - 2 * b + c) !== 0 ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
  return (k + delta) * df;
}
