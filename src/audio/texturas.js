// LOS AMBIENTES SINTETIZADOS: agua, fuego, tierra, aire y vapor (escena 2) y la interferencia del
// final (escena 5). Bucles largos que se generan una vez al arrancar.
//
// Cómo se generan:
//  · Lo que es "por evento" (burbujas, chasquidos, granos, cortes) se calcula muestra a muestra en
//    JS, en tramos que ceden el hilo cada ~5 ms (ver utiles.repartidor): el visual sigue a 60 fps
//    mientras se sintetiza. Los filtros fijos de cada capa corren en un OfflineAudioContext (en el
//    hilo de audio, no en el principal).
//  · Deterministas (azar con semilla): lo que Manuel escuchó en el ensayo es lo que suena en la función.
//  · Cada ambiente son DOS bucles de largos distintos que suenan a la vez (agua: burbujeo de 9.1 s +
//    correntada de 6.3 s): el conjunto recién se repite al minuto y el oído no encuentra el patrón.
//  · Cada bucle es estéreo con los dos canales INDEPENDIENTES y del mismo RMS: la espacialización
//    (Ambientes.js) prende y apaga canales según dónde está la imagen, así que cada canal solo tiene
//    que ser una textura completa, y pantalla completa tiene que dar izquierda = derecha.
//  · Sin costura: se sintetiza CRUCE s de más y ese final se funde (potencia constante) sobre el
//    principio (utiles.cerrarBucle). Las capas periódicas (el zumbido) se cortan en un número entero
//    de períodos, sin fundido: un fundido de potencia constante sobre material idéntico sube 3 dB.
//  · Todo sale normalizado (RMS por canal, picos domados): el nivel lo deciden después la
//    calibración del motor (CAL) y la botonera.
import { azar, cerrarBucle, repartidor } from './utiles.js';

const DOS_PI = 2 * Math.PI;
const CRUCE = 0.4;       // s de fundido en la vuelta del bucle
const TRAMO = 4096;      // muestras por tramo entre pausas
const TECHO = 0.95;      // pico máximo de cualquier capa

// ── Herramientas ──────────────────────────────────────────────────────────────────────────────

const lienzo = (sr, seg) => { const n = Math.ceil((seg + CRUCE) * sr); return [new Float32Array(n), new Float32Array(n)]; };
const coefPolo = (f, sr) => 1 - Math.exp(-DOS_PI * f / sr);     // un polo: y += k·(x − y)
const logUniforme = (rnd, a, b) => a * Math.pow(b / a, rnd());

// Valores al azar cada 1/hz s unidos con smoothstep: una curva 0..1 que se mueve sola. Precalculada
// (el lazo caliente sólo lee un array).
function curva(rnd, hz, n, sr) {
  const out = new Float32Array(n);
  const du = hz / sr;
  let a = rnd(), b = rnd(), u = 0;
  for (let i = 0; i < n; i++) {
    out[i] = a + (b - a) * u * u * (3 - 2 * u);
    u += du;
    if (u >= 1) { u -= 1; a = b; b = rnd(); }
  }
  return out;
}

// Instantes de un proceso de Poisson de tasa tasaMax·dens(t) (dens 0..1), por adelgazamiento.
function instantes(rnd, seg, tasaMax, dens = () => 1) {
  const ts = [];
  let t = 0;
  for (;;) {
    t += -Math.log(1 - rnd() * 0.999999) / tasaMax;
    if (t >= seg) return ts;
    if (rnd() < dens(t)) ts.push(t);
  }
}

// Filtro de estado variable (TPT, Simper): estable aunque se module el corte muestra a muestra.
// paso() devuelve el pasabanda normalizado (0 dB en el centro); quedan .lp y .hp.
class SVF {
  constructor(sr, f = 1000, q = 0.7) { this.sr = sr; this.ic1 = 0; this.ic2 = 0; this.lp = 0; this.hp = 0; this.fijar(f, q); }
  fijar(f, q) {
    const g = Math.tan(Math.PI * Math.min(Math.max(f, 10), this.sr * 0.45) / this.sr);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  paso(x) {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.hp = x - this.k * v1 - v2;
    return this.k * v1;
  }
}

// Ruido rosado (Paul Kellet, −3 dB/oct).
function rosado(rnd) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const y = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
    return y;
  };
}

// Una burbuja (van den Doel): seno que decae con constante tau y cuyo tono sube linealmente
// (f = f0·(1 + σt)) mientras la burbuja sube y se achica. Ataque de 0.6 ms (sin clic).
function burbuja(L, R, i0, sr, f0, tau, sigma, amp, gL, gR) {
  if (i0 < 0 || i0 >= L.length) return;
  const n = Math.min(L.length - i0, Math.ceil(6 * tau * sr));
  const dDec = Math.exp(-1 / (tau * sr));
  const dAt = Math.exp(-1 / (0.0006 * sr));
  const df = f0 * sigma / sr;
  const lim = 0.45 * sr;
  const w = DOS_PI / sr;
  let dec = amp, at = 1, f = f0, fase = 0;
  for (let k = 0; k < n; k++) {
    fase += w * f;
    if (fase > DOS_PI) fase -= DOS_PI;
    const v = (1 - at) * dec * Math.sin(fase);
    at *= dAt; dec *= dDec;
    if (f < lim) f += df;
    L[i0 + k] += gL * v; R[i0 + k] += gR * v;
  }
}

// Un chasquido: ráfaga de ruido de `dur` s que cae exponencial, por un pasabanda resonante (RBJ,
// 0 dB en el centro) en f con Q (amplitud compensada por el ancho de banda: un Q alto no lo apaga).
function chasquido(L, R, i0, sr, rnd, dur, f, q, amp, gL, gR) {
  if (i0 < 0 || i0 >= L.length) return;
  const w0 = DOS_PI * Math.min(f, sr * 0.45) / sr;
  const alfa = Math.sin(w0) / (2 * q);
  const a0 = 1 + alfa;
  const b0 = alfa / a0, b2 = -alfa / a0, a1 = -2 * Math.cos(w0) / a0, a2 = (1 - alfa) / a0;
  const nB = Math.max(2, Math.round(dur * sr));
  const nCola = Math.ceil(7 * q / (Math.PI * f) * sr);
  const n = Math.min(L.length - i0, nB + nCola);
  const caida = Math.exp(-5 / nB);
  const g = amp * Math.sqrt(q);
  let e = 1, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let k = 0; k < n; k++) {
    const x = k < nB ? (rnd() * 2 - 1) * e : 0;
    e *= caida;
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    L[i0 + k] += gL * g * y; R[i0 + k] += gR * g * y;
  }
}

// Un "toc": seno que decae (tau) con el tono que cae de f0 a f1. La madera que se quiebra, la piedra
// que rueda.
function toc(L, R, i0, sr, f0, f1, tau, amp, gL, gR) {
  if (i0 < 0 || i0 >= L.length) return;
  const n = Math.min(L.length - i0, Math.ceil(7 * tau * sr));
  const dDec = Math.exp(-1 / (tau * sr));
  const dAt = Math.exp(-1 / (0.0008 * sr));
  const kF = 1 - Math.exp(-1 / (0.35 * tau * sr));
  const w = DOS_PI / sr;
  let dec = amp, at = 1, f = f0, fase = 0;
  for (let k = 0; k < n; k++) {
    fase += w * f;
    if (fase > DOS_PI) fase -= DOS_PI;
    const v = (1 - at) * dec * Math.sin(fase);
    at *= dAt; dec *= dDec; f += kF * (f1 - f);
    L[i0 + k] += gL * v; R[i0 + k] += gR * v;
  }
}

async function porTramos(n, pausa, fn) {
  for (let i0 = 0; i0 < n; i0 += TRAMO) {
    fn(i0, Math.min(n, i0 + TRAMO));
    await pausa();
  }
}

function rmsArr(d) { let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; return Math.sqrt(s / (d.length || 1)); }
function picoArr(d) { let p = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > p) p = a; } return p; }

// dest += src llevado a `rms` (src es un componente suelto: así las proporciones de la mezcla se
// escriben en RMS y no dependen de cuánto rinde cada generador).
function sumarA(dest, src, rms) {
  const r = rmsArr(src);
  if (!(r > 1e-9)) return;
  const g = rms / r;
  for (let i = 0; i < dest.length; i++) dest[i] += src[i] * g;
}

// Doma los picos de un canal: el percentil `p` de |x| pasa a `nivel` y todo por una tanh (la
// mayoría queda igual; los pocos picos que sobresalen se redondean). Percentil con un histograma
// logarítmico (sin ordenar 500 000 números en el hilo principal).
async function domar(d, p, nivel, pausa) {
  const max = picoArr(d);
  if (!(max > 1e-9)) return;
  const B = 640;
  const h = new Uint32Array(B);
  let m = 0;
  for (let i = 0; i < d.length; i += 3) {
    const a = Math.abs(d[i]) / max;
    const k = a > 1e-12 ? Math.min(B - 1, Math.max(0, Math.floor(B + 16 * Math.log2(a)))) : 0;
    h[k]++; m++;
  }
  let acum = 0, k = 0;
  for (; k < B; k++) { acum += h[k]; if (acum >= p * m) break; }
  const ref = max * Math.pow(2, (k + 1 - B) / 16);
  const g = nivel / ref;
  await porTramos(d.length, pausa, (i0, i1) => { for (let i = i0; i < i1; i++) d[i] = Math.tanh(d[i] * g); });
}

// Termina una capa: ecualización (OfflineAudioContext), picos domados, los dos canales al mismo RMS
// (o al pico, para capas ralas que son casi todo silencio) y el bucle cerrado.
//   eq(ctx, entrada) → último nodo de la cadena · cresta: [percentil, nivel] · rms | pico
//   periodo: s exactos de un material periódico (sin fundido: se queda con los últimos `periodo` s,
//   cuando los filtros ya se asentaron).
async function terminar(sr, [L, R], { eq = null, cresta = null, rms = 0.1, pico = null, periodo = null }, pausa) {
  let buf = new AudioBuffer({ length: L.length, numberOfChannels: 2, sampleRate: sr });
  buf.copyToChannel(L, 0);
  buf.copyToChannel(R, 1);
  if (eq) {
    const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: L.length, sampleRate: sr });
    const src = new AudioBufferSourceNode(ctx, { buffer: buf });
    eq(ctx, src).connect(ctx.destination);
    src.start(0);
    buf = await ctx.startRendering();
  }
  if (periodo) {
    const n = Math.round(periodo * sr);
    const out = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
    for (let c = 0; c < 2; c++) out.copyToChannel(buf.getChannelData(c).subarray(buf.length - n), c);
    buf = out;
  }
  const d = [buf.getChannelData(0), buf.getChannelData(1)];
  // Cada pasada por los canales en tramos (dos canales de 10 s son 1 M de muestras: ~10 ms de un tirón).
  const pasada = fn => porTramos(d[0].length, pausa, (i0, i1) => { for (const x of d) fn(x, i0, i1); });
  await pasada((x, i0, i1) => { for (let i = i0; i < i1; i++) if (!Number.isFinite(x[i])) x[i] = 0; });
  if (cresta) for (const x of d) await domar(x, cresta[0], cresta[1], pausa);
  const picos = [0, 0], sumas = [0, 0];
  await pasada((x, i0, i1) => {
    const c = x === d[0] ? 0 : 1;
    let p = picos[c], s = sumas[c];
    for (let i = i0; i < i1; i++) { const v = x[i]; s += v * v; const a = Math.abs(v); if (a > p) p = a; }
    picos[c] = p; sumas[c] = s;
  });
  const rmsC = sumas.map(s => Math.sqrt(s / (d[0].length || 1)));
  let g = [1, 1];
  if (pico) { const p = Math.max(picos[0], picos[1]); if (p > 1e-9) g = [pico / p, pico / p]; }
  else g = rmsC.map(r => (r > 1e-9 ? rms / r : 1));
  const p = Math.max(picos[0] * g[0], picos[1] * g[1]);
  if (p > TECHO) { g[0] *= TECHO / p; g[1] *= TECHO / p; }
  await pasada((x, i0, i1) => { const k = x === d[0] ? g[0] : g[1]; for (let i = i0; i < i1; i++) x[i] *= k; });
  return periodo ? buf : cerrarBucle(buf, CRUCE);
}

// Cadena de biquads: [['highpass', 120, 0.7], ['peaking', 650, 0.8, 3], ...] (Q lineal como Web Audio
// para peaking/bandpass; para lowpass/highpass el Q va en dB: se convierte).
function cadena(def) {
  return (ctx, entrada) => {
    let nodo = entrada;
    for (const [type, frequency, q = 0.7071, gain = 0] of def) {
      const Q = type === 'lowpass' || type === 'highpass' ? 20 * Math.log10(q) : q;
      const f = new BiquadFilterNode(ctx, { type, frequency: Math.min(frequency, ctx.sampleRate * 0.45), Q, gain });
      nodo = nodo.connect(f);
    }
    return nodo;
  };
}

// ── AGUA: arroyo ──────────────────────────────────────────────────────────────────────────────
// Lo que hace que suene a agua y no a ruido es el burbujeo: un arroyo es, casi todo, miles de
// burbujas que se forman y resuenan (van den Doel, "Physically based models for liquid sounds",
// 2005; Farnell, "Designing Sound", cap. Agua). Cada burbuja: f0 = 3.26/radio (Minnaert),
// amortiguación d = 0.043·f + 0.0014·f^1.5 (1/s), tono que sube σ = ξ·d. Radios con ley de potencia
// (muchas chicas y agudas, pocas grandes y graves: el "glu"), más fuertes cuanto más grandes, y la
// tasa sube y baja en racimos (el agua que choca contra una piedra). Debajo, la correntada: ruido
// rosado con forma de banda (150 Hz–3 kHz) que respira, y un formante que se pasea (el gorgoteo).
async function agua(sr, pausa) {
  // Burbujeo.
  const rnd = azar(7001);
  const [L, R] = lienzo(sr, 9.1);
  const n = L.length;
  const racimos = curva(rnd, 1.7, n, sr), lento = curva(rnd, 0.33, n, sr);
  const dens = t => { const i = Math.min(n - 1, (t * sr) | 0); return 0.2 + 0.8 * (0.55 * racimos[i] + 0.45 * lento[i]); };
  const rMin = 0.0009, rMax = 0.0095, e = -1.1;           // p(r) ∝ r^−2.1
  const aMin = Math.pow(rMin, e), aMax = Math.pow(rMax, e);
  let k = 0;
  for (const t of instantes(rnd, n / sr, 430, dens)) {
    const r = Math.pow(aMin + rnd() * (aMax - aMin), 1 / e);
    const f0 = 3.26 / r;
    const d = 0.043 * f0 + 0.0014 * Math.pow(f0, 1.5);
    const xi = 0.05 + 0.3 * rnd();
    const amp = Math.pow(r / rMax, 0.9) * (0.35 + 0.65 * rnd());
    const th = rnd() * Math.PI / 2;
    burbuja(L, R, Math.floor(t * sr), sr, f0, 1 / d, xi * d, amp, Math.cos(th), Math.sin(th));
    if ((++k & 15) === 0) await pausa();
  }
  const burbujas = await terminar(sr, [L, R], {
    eq: cadena([['highpass', 140, 0.7], ['highshelf', 6000, 0, -3]]),
    cresta: [0.9995, 0.9], rms: 0.1,
  }, pausa);

  // Correntada.
  const rnd2 = azar(7013);
  const C = lienzo(sr, 6.3);
  const m = C[0].length;
  // La respiración lenta es la misma en los dos canales (si no, la imagen "camina" de un parlante al
  // otro); la textura fina es independiente.
  const respira = curva(rnd2, 0.43, m, sr);
  for (let c = 0; c < 2; c++) {
    const rosa = rosado(rnd2);
    const ondas = curva(rnd2, 3.1, m, sr);
    const paseo = curva(rnd2, 0.9, m, sr), borbotones = curva(rnd2, 2.3, m, sr);
    const base = new Float32Array(m), gorgoteo = new Float32Array(m);
    const svf = new SVF(sr, 400, 2.5);
    await porTramos(m, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        base[i] = rosa() * (0.6 + 0.4 * respira[i]) * (0.88 + 0.12 * ondas[i]);
        if ((i & 31) === 0) svf.fijar(260 + 560 * paseo[i], 2.5);
        const b = borbotones[i];
        gorgoteo[i] = svf.paso(rnd2() * 2 - 1) * (0.3 + 0.7 * b * b);
      }
    });
    sumarA(C[c], base, 1);
    sumarA(C[c], gorgoteo, 0.45);
  }
  const correntada = await terminar(sr, C, {
    eq: cadena([['highpass', 150, 0.7], ['peaking', 650, 0.8, 3], ['lowpass', 5500, 0.7]]),
    rms: 0.045,
  }, pausa);
  return [burbujas, correntada];
}

// ── FUEGO: fogata ─────────────────────────────────────────────────────────────────────────────
// Los tres componentes de Farnell ("Designing Sound", cap. Fuego): el RUMOR (la llama que lame:
// ruido marrón grave que respira y parpadea), el SISEO (gases que escapan de la madera: ruido agudo
// que aletea) y los CHASQUIDOS (lo que lo hace fogata: ráfagas de 0.2–5 ms por un pasabanda que
// cambia en cada una, al azar, en racimos, muchas chicas y pocas fuertes; algunas con el "toc" de la
// madera que se parte, y de vez en cuando la savia que chisporrotea).
async function fuego(sr, pausa) {
  const rnd = azar(8101);
  const B = lienzo(sr, 6.1);
  const n = B[0].length;
  const respira = curva(rnd, 0.55, n, sr);
  for (let c = 0; c < 2; c++) {
    const parpadeo = curva(rnd, 5.5, n, sr);
    const lamidos = curva(rnd, 2.7, n, sr), forma = curva(rnd, 0.8, n, sr), aleteo = curva(rnd, 23, n, sr);
    const rumor = new Float32Array(n), lamido = new Float32Array(n), siseo = new Float32Array(n);
    const k170 = coefPolo(170, sr), k9k = coefPolo(9000, sr);
    const svfL = new SVF(sr, 400, 1.5), svfH = new SVF(sr, 2600, 0.7);
    let marron = 0, l1 = 0, l2 = 0, s1 = 0;
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        marron = 0.996 * marron + 0.05 * (rnd() * 2 - 1);
        l1 += k170 * (marron - l1); l2 += k170 * (l1 - l2);
        rumor[i] = l2 * (0.4 + 0.6 * respira[i]) * (0.85 + 0.3 * parpadeo[i]);
        if ((i & 31) === 0) svfL.fijar(230 + 330 * forma[i], 1.5);
        const lm = lamidos[i];
        lamido[i] = svfL.paso(rnd() * 2 - 1) * lm * lm * lm;
        svfH.paso(rnd() * 2 - 1);
        s1 += k9k * (svfH.hp - s1);
        const a = aleteo[i];
        siseo[i] = s1 * (0.2 + 0.8 * a * a);
      }
    });
    sumarA(B[c], rumor, 1);
    sumarA(B[c], lamido, 0.4);
    sumarA(B[c], siseo, 0.22);
  }
  const brasa = await terminar(sr, B, { eq: cadena([['highpass', 38, 0.7]]), rms: 0.08 }, pausa);

  const rnd2 = azar(8203);
  const [L, R] = lienzo(sr, 10.7);
  const m = L.length;
  const actividad = curva(rnd2, 0.3, m, sr);
  let k = 0;
  for (const t of instantes(rnd2, m / sr, 42, t => 0.3 + 0.7 * actividad[Math.min(m - 1, (t * sr) | 0)])) {
    let tt = t;
    const cuantos = 1 + Math.floor(-Math.log(1 - rnd2() * 0.999) * 1.4);
    for (let s = 0; s < cuantos; s++) {
      const fuerte = rnd2() < 0.1;
      const th = rnd2() * Math.PI / 2, gL = Math.cos(th), gR = Math.sin(th);
      const i0 = Math.floor(tt * sr);
      // Muchos medianos y pocos fuertes (y no tanto más fuertes): el chasquido se oye seguido sin que
      // un pico suelto haga actuar al limitador (que bajaría el agua y el vapor en el paso 8).
      const amp = fuerte ? 0.4 + 0.25 * rnd2() : 0.06 + 0.45 * Math.pow(rnd2(), 2);
      const dur = fuerte ? 0.001 + 0.003 * rnd2() : 0.0002 + 0.0018 * rnd2();
      const f = fuerte ? logUniforme(rnd2, 1500, 5000) : logUniforme(rnd2, 2000, 10000);
      chasquido(L, R, i0, sr, rnd2, dur, f, 0.5 + 1.0 * rnd2(), amp, gL, gR);
      // El cuerpo de la madera que se parte: corto y bajito (si no, el chasquido se vuelve un "bup").
      if (fuerte && rnd2() < 0.5) {
        const fT = logUniforme(rnd2, 350, 1100);
        toc(L, R, i0, sr, fT * 1.15, fT, 0.0025 + 0.004 * rnd2(), 0.12 * amp, gL, gR);
      }
      tt += 0.002 + 0.03 * rnd2() * rnd2();
    }
    if ((++k & 15) === 0) await pausa();
  }
  // La savia que chisporrotea: ráfagas de microchasquidos agudos.
  for (const t of instantes(rnd2, m / sr, 0.45)) {
    const dur = 0.08 + 0.17 * rnd2(), cuantos = 15 + Math.floor(25 * rnd2());
    const th = rnd2() * Math.PI / 2;
    for (let s = 0; s < cuantos; s++) {
      chasquido(L, R, Math.floor((t + dur * rnd2()) * sr), sr, rnd2, 0.0001 + 0.0003 * rnd2(), logUniforme(rnd2, 4000, 10000), 1.2, 0.05 + 0.15 * rnd2(), Math.cos(th), Math.sin(th));
    }
    await pausa();
  }
  const chasquidos = await terminar(sr, [L, R], {
    // Al pico y no al RMS: los chasquidos duran menos que el ataque del limitador (2 ms) y pasarían
    // derecho; con el pico fijo el fuego a pleno no pasa de ~−5 dBFS.
    eq: cadena([['highpass', 200, 0.7]]), cresta: [0.9995, 0.75], pico: 0.55,
  }, pausa);
  return [brasa, chasquidos];
}

// ── TIERRA: rumor grave granuloso ─────────────────────────────────────────────────────────────
// Un rumor grave que se hincha y se calma (ruido marrón bajo 100 Hz) con piedras que ruedan (tocs
// graves que caen de tono) y, aparte, la grava: granos de 0.4–2 ms por pasabandas de 220 Hz–1.5 kHz
// (más sordos que los chasquidos del fuego) que corren en hilos, como tierra que se desmorona.
async function tierra(sr, pausa) {
  const rnd = azar(9107);
  const A = lienzo(sr, 7.3);
  const n = A[0].length;
  const kG = coefPolo(95, sr);
  const hincha = curva(rnd, 0.21, n, sr);
  for (let c = 0; c < 2; c++) {
    const tiembla = curva(rnd, 1.7, n, sr);
    const base = new Float32Array(n);
    let marron = 0, l1 = 0, l2 = 0;
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        marron = 0.997 * marron + 0.05 * (rnd() * 2 - 1);
        l1 += kG * (marron - l1); l2 += kG * (l1 - l2);
        const h = hincha[i];
        base[i] = l2 * (0.45 + 0.55 * h * Math.sqrt(h)) * (0.85 + 0.3 * tiembla[i]);
      }
    });
    sumarA(A[c], base, 1);
  }
  const rodadas = new Float32Array(n), rodadasR = new Float32Array(n);
  for (const t of instantes(rnd, n / sr, 0.8)) {
    const th = rnd() * Math.PI / 2, f = 55 + 30 * rnd();
    toc(rodadas, rodadasR, Math.floor(t * sr), sr, f * 1.3, f, 0.18 + 0.22 * rnd(), Math.pow(rnd(), 1.5), Math.cos(th), Math.sin(th));
  }
  sumarA(A[0], rodadas, 0.35);
  sumarA(A[1], rodadasR, 0.35);
  await pausa();
  const rumor = await terminar(sr, A, { eq: cadena([['highpass', 30, 0.7], ['lowpass', 420, 0.7]]), cresta: [0.9995, 0.85], rms: 0.1 }, pausa);

  const rnd2 = azar(9203);
  const [L, R] = lienzo(sr, 8.9);
  const m = L.length;
  const hilos = curva(rnd2, 0.45, m, sr);
  const dens = t => { const h = hilos[Math.min(m - 1, (t * sr) | 0)]; return 0.12 + 0.88 * h * h; };
  let k = 0;
  for (const t of instantes(rnd2, m / sr, 900, dens)) {
    const th = rnd2() * Math.PI / 2;
    chasquido(L, R, Math.floor(t * sr), sr, rnd2, 0.0004 + 0.0016 * rnd2(), logUniforme(rnd2, 220, 1500), 1.5 + 3.5 * rnd2(), Math.pow(rnd2(), 2.5), Math.cos(th), Math.sin(th));
    if ((++k & 63) === 0) await pausa();
  }
  // La arena debajo de los granos: ruido sordo que sigue a los hilos.
  const kA = coefPolo(1200, sr);
  for (const [d, semilla] of [[L, 1], [R, 2]]) {
    const r3 = azar(9300 + semilla);
    const arena = new Float32Array(m);
    let a1 = 0;
    for (let i = 0; i < m; i++) { a1 += kA * ((r3() * 2 - 1) - a1); const h = hilos[i]; arena[i] = a1 * (0.1 + 0.9 * h * h); }
    sumarA(d, arena, rmsArr(d) * 0.35);
    await pausa();
  }
  const grano = await terminar(sr, [L, R], { eq: cadena([['highpass', 90, 0.7], ['lowpass', 3500, 0.7]]), cresta: [0.9995, 0.9], rms: 0.05 }, pausa);
  return [rumor, grano];
}

// ── AIRE: viento que silba y respira ──────────────────────────────────────────────────────────
// Farnell (cap. Viento): ruido por un pasabanda cuyo centro sube con la fuerza de la ráfaga (el
// viento "respira": ráfagas de 3–10 s), golpes graves contra los objetos, y aparte silbidos (pasabandas
// muy angostos que se pasean) que aparecen sólo cuando la ráfaga es fuerte. El canal derecho recibe
// la misma ráfaga 0.35 s después (el viento cruza).
async function aire(sr, pausa) {
  const rnd = azar(9901);
  const V = lienzo(sr, 11.3);
  const n = V[0].length;
  const g1 = curva(rnd, 0.09, n, sr), g2 = curva(rnd, 0.31, n, sr);
  const desfase = Math.round(0.35 * sr);
  const rafaga = i => { const j = Math.max(0, i); return 0.15 + 0.85 * Math.pow(0.6 * g1[j] + 0.4 * g2[j], 1.4); };
  for (let c = 0; c < 2; c++) {
    const aleteo = curva(rnd, 9, n, sr);
    const cuerpo = new Float32Array(n), golpes = new Float32Array(n);
    const svf = new SVF(sr, 500, 0.55);
    const k110 = coefPolo(110, sr);
    let marron = 0, l1 = 0;
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        const g = rafaga(i - c * desfase);
        if ((i & 31) === 0) svf.fijar(220 + 1000 * g, 0.55);
        cuerpo[i] = svf.paso(rnd() * 2 - 1) * (0.2 + 0.8 * g);
        marron = 0.995 * marron + 0.05 * (rnd() * 2 - 1);
        l1 += k110 * (marron - l1);
        golpes[i] = l1 * g * g * (0.7 + 0.6 * aleteo[i]);
      }
    });
    sumarA(V[c], cuerpo, 1);
    sumarA(V[c], golpes, 0.5);
  }
  const viento = await terminar(sr, V, { eq: cadena([['highpass', 55, 0.7], ['lowpass', 6000, 0.7]]), rms: 0.075 }, pausa);

  const rnd2 = azar(9917);
  const S = lienzo(sr, 8.3);
  const m = S[0].length;
  // Ráfagas: una lenta y una más rápida (en 8 s tiene que haber varias, si no los silbidos aparecen
  // una sola vez por vuelta y se reconoce el bucle).
  const f1 = curva(rnd2, 0.35, m, sr);
  await pausa();
  const f2 = curva(rnd2, 0.8, m, sr);
  await pausa();
  const fuerza = new Float32Array(m);
  for (let i = 0; i < m; i++) fuerza[i] = 0.65 * f1[i] + 0.35 * f2[i];
  const bases = [[540, 810, 1320], [600, 905, 1190]];
  for (let c = 0; c < 2; c++) {
    const lecho = new Float32Array(m), silbidos = new Float32Array(m);
    const svfL = new SVF(sr, 700, 0.6);
    const voces = [];
    for (const b of bases[c]) {
      voces.push({ b, svf: new SVF(sr, b, 35), paseo: curva(rnd2, 0.2, m, sr), vibra: curva(rnd2, 1.5, m, sr), vida: curva(rnd2, 0.6, m, sr) });
      await pausa();
    }
    await porTramos(m, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        const g = fuerza[i];
        if ((i & 31) === 0) svfL.fijar(300 + 700 * g, 0.6);
        lecho[i] = svfL.paso(rnd2() * 2 - 1) * (0.25 + 0.75 * g);
        const s = g < 0.3 ? 0 : g > 0.75 ? 1 : ((g - 0.3) / 0.45) * ((g - 0.3) / 0.45) * (3 - 2 * (g - 0.3) / 0.45);
        let v = 0;
        for (const vz of voces) {
          if ((i & 31) === 0) vz.svf.fijar(vz.b * (1 + 0.36 * (vz.paseo[i] - 0.5) + 0.03 * vz.vibra[i]), 35);
          v += vz.svf.paso(rnd2() * 2 - 1) * (0.5 + 0.5 * vz.vida[i]);
        }
        silbidos[i] = v * s;
      }
    });
    sumarA(S[c], lecho, 1);
    sumarA(S[c], silbidos, 0.7);
  }
  const silbido = await terminar(sr, S, { eq: cadena([['highpass', 120, 0.7], ['lowpass', 7000, 0.7]]), rms: 0.04 }, pausa);
  return [viento, silbido];
}

// ── VAPOR: el agua que apaga el fuego ─────────────────────────────────────────────────────────
// El siseo del agua sobre las brasas: ruido agudo que "frita" (aleteo rápido) con bocanadas de
// vapor (pfff de 0.2–0.8 s). Aparte el chisporroteo: una nube densa de microchasquidos agudos (la
// fritura), escupidas más fuertes y burbujitas de agua que hierve.
async function vapor(sr, pausa) {
  const rnd = azar(6101);
  const S = lienzo(sr, 5.3);
  const n = S[0].length;
  // Las bocanadas suenan en los dos canales a la vez (con distinto ruido): es una sola nube de vapor.
  const eventos = instantes(rnd, n / sr, 0.9).map(t => ({ i: Math.floor(t * sr), ataque: 0.04 + 0.05 * rnd(), tau: 0.15 + 0.25 * rnd(), a: 0.5 + 0.5 * rnd(), f: logUniforme(rnd, 1500, 3500) }));
  for (let c = 0; c < 2; c++) {
    const fritura = curva(rnd, 45, n, sr);
    const siseo = new Float32Array(n), bocanadas = new Float32Array(n);
    const hp = new SVF(sr, 2400, 0.7), pico = new SVF(sr, 6000, 0.9);
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        const w = rnd() * 2 - 1;
        hp.paso(w);
        const f = fritura[i];
        siseo[i] = (hp.hp + 0.5 * pico.paso(w)) * (0.45 + 0.55 * f * f);
      }
    });
    const bp = new SVF(sr, 2500, 0.7);
    let env = 0;
    let ev = 0, actual = null;
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        while (ev < eventos.length && eventos[ev].i <= i) { actual = eventos[ev++]; bp.fijar(actual.f, 0.7); }
        if (actual) {
          const t = (i - actual.i) / sr;
          env = actual.a * (t < actual.ataque ? t / actual.ataque : Math.exp(-(t - actual.ataque) / actual.tau));
        } else env = 0;
        bocanadas[i] = bp.paso(rnd() * 2 - 1) * env;
      }
    });
    sumarA(S[c], siseo, 1);
    sumarA(S[c], bocanadas, 0.6);
  }
  const siseo = await terminar(sr, S, { eq: cadena([['highpass', 800, 0.7], ['lowpass', 13000, 0.7]]), rms: 0.06 }, pausa);

  const rnd2 = azar(6203);
  const [L, R] = lienzo(sr, 6.9);
  const m = L.length;
  const dens = curva(rnd2, 0.8, m, sr);
  let k = 0;
  for (const t of instantes(rnd2, m / sr, 700, t => 0.3 + 0.7 * dens[Math.min(m - 1, (t * sr) | 0)])) {
    const th = rnd2() * Math.PI / 2;
    chasquido(L, R, Math.floor(t * sr), sr, rnd2, 0.00008 + 0.0003 * rnd2(), logUniforme(rnd2, 3500, 11000), 0.8 + 1.2 * rnd2(), 0.1 + 0.9 * Math.pow(rnd2(), 3), Math.cos(th), Math.sin(th));
    if ((++k & 127) === 0) await pausa();
  }
  for (const t of instantes(rnd2, m / sr, 22)) {
    const th = rnd2() * Math.PI / 2;
    chasquido(L, R, Math.floor(t * sr), sr, rnd2, 0.0008 + 0.0022 * rnd2(), logUniforme(rnd2, 1200, 3800), 1 + 2 * rnd2(), 0.5 + 0.5 * rnd2(), Math.cos(th), Math.sin(th));
  }
  await pausa();
  for (const t of instantes(rnd2, m / sr, 20)) {
    const th = rnd2() * Math.PI / 2;
    const f0 = logUniforme(rnd2, 900, 3000), tau = 0.0015 + 0.003 * rnd2();
    burbuja(L, R, Math.floor(t * sr), sr, f0, tau, 1 / (4 * tau), 0.08 + 0.1 * rnd2(), Math.cos(th), Math.sin(th));
  }
  await pausa();
  const chispas = await terminar(sr, [L, R], { eq: cadena([['highpass', 600, 0.7]]), cresta: [0.9995, 0.85], rms: 0.05 }, pausa);
  return [siseo, chispas];
}

// ── INTERFERENCIA ─────────────────────────────────────────────────────────────────────────────
// Cuatro capas que el motor va sumando a medida que crece (ver Interferencia.js) y una compuerta:
//  · estática: radio entre estaciones (ruido de banda ancha que se desvanece, crepitar de
//    descargas, un silbido heterodino que se pasea).
//  · zumbido: masa de 50 Hz (la red de Argentina) saturada + el "di-di-di" de 217 Hz de un celular
//    pegado a un parlante (las tramas de GSM). Periódico: 4 s exactos (200 ciclos de 50 Hz, 868 de 217).
//  · cortes: glitches digitales sueltos (módem, tartamudeos, bips, ruido triturado) sobre silencio.
//  · caos: lo mismo, denso y encimado, con barridos y un pitido de acople.
//  · compuerta (mono): 0 = pasa, −1 = corta. El motor la usa para meterle cortes al resto del sonido.
function glitch(L, R, i0, sr, rnd, tipo, escala = 1) {
  if (i0 < 0 || i0 >= L.length) return;
  const pan = 0.5 + (rnd() - 0.5) * 0.8;
  const gL = Math.cos(pan * Math.PI / 2), gR = Math.sin(pan * Math.PI / 2);
  const borde = Math.round(0.001 * sr);
  const poner = (k, n, v) => { const e = Math.min(1, k / borde, (n - k) / borde); L[i0 + k] += gL * v * e * escala; R[i0 + k] += gR * v * e * escala; };
  if (tipo === 'modem') {
    const n = Math.min(L.length - i0, Math.round((0.08 + 0.22 * rnd()) * sr));
    const fa = logUniforme(rnd, 900, 2600), fb = logUniforme(rnd, 900, 2600);
    let f = fa, fase = 0, cambio = 0;
    for (let k = 0; k < n; k++) {
      if (k >= cambio) { f = rnd() < 0.5 ? fa : fb; cambio = k + Math.round((0.003 + 0.009 * rnd()) * sr); }
      fase += f / sr; if (fase >= 1) fase -= 1;
      poner(k, n, (fase < 0.5 ? 0.5 : -0.5));
    }
  } else if (tipo === 'tartamudeo') {
    const grano = Math.round((0.008 + 0.022 * rnd()) * sr), veces = 3 + Math.floor(8 * rnd());
    const hueco = Math.round(0.005 * rnd() * sr), ft = logUniforme(rnd, 150, 900);
    const g = new Float32Array(grano);
    for (let k = 0; k < grano; k++) g[k] = 0.35 * (Math.round((rnd() * 2 - 1) * 4) / 4) + 0.35 * (((k * ft / sr) % 1) < 0.5 ? 1 : -1);
    const total = Math.min(L.length - i0, veces * (grano + hueco));
    for (let k = 0; k < total; k++) { const j = k % (grano + hueco); if (j < grano) poner(k, total, g[j] * Math.min(1, j / borde, (grano - j) / borde)); }
  } else if (tipo === 'bip') {
    const n = Math.min(L.length - i0, Math.round((0.015 + 0.035 * rnd()) * sr)), f = logUniforme(rnd, 1000, 4000);
    for (let k = 0; k < n; k++) poner(k, n, 0.45 * Math.sin(DOS_PI * f * k / sr));
  } else if (tipo === 'triturado') {
    const n = Math.min(L.length - i0, Math.round((0.03 + 0.13 * rnd()) * sr));
    const cada = Math.max(1, Math.round(sr / logUniforme(rnd, 1500, 6000))), niveles = 2 + Math.floor(4 * rnd());
    let v = 0;
    for (let k = 0; k < n; k++) { if (k % cada === 0) v = Math.round((rnd() * 2 - 1) * niveles) / niveles; poner(k, n, 0.5 * v); }
  } else if (tipo === 'barrido') {
    const n = Math.min(L.length - i0, Math.round((0.05 + 0.15 * rnd()) * sr));
    const f0 = logUniforme(rnd, 80, 600), f1 = logUniforme(rnd, 1500, 5000), sube = rnd() < 0.6;
    let fase = 0;
    for (let k = 0; k < n; k++) {
      const u = k / n, f = sube ? f0 * Math.pow(f1 / f0, u) : f1 * Math.pow(f0 / f1, u);
      fase += f / sr; if (fase >= 1) fase -= 1;
      poner(k, n, fase < 0.5 ? 0.4 : -0.4);
    }
  } else if (tipo === 'acople') {
    const n = Math.min(L.length - i0, Math.round((0.15 + 0.4 * rnd()) * sr)), f = logUniforme(rnd, 2500, 4200);
    let fase = 0;
    for (let k = 0; k < n; k++) {
      fase += f * (1 + 0.01 * Math.sin(DOS_PI * 6 * k / sr)) / sr; if (fase >= 1) fase -= 1;
      poner(k, n, 0.3 * Math.sin(DOS_PI * fase) * Math.min(1, k / (0.08 * sr)));
    }
  }
}

const TIPOS_GLITCH = ['modem', 'tartamudeo', 'bip', 'triturado'];

async function interferencia(sr, pausa) {
  // Estática.
  const rnd = azar(5101);
  const E = lienzo(sr, 5.3);
  const n = E[0].length;
  for (let c = 0; c < 2; c++) {
    const desvanece = curva(rnd, 4.5, n, sr), paseo = curva(rnd, 0.25, n, sr), vibra = curva(rnd, 3, n, sr), vida = curva(rnd, 0.7, n, sr);
    const ruido = new Float32Array(n), silbido = new Float32Array(n);
    const kH = coefPolo(250, sr), kL = coefPolo(6500, sr);
    let h1 = 0, l1 = 0, fase = 0;
    await porTramos(n, pausa, (i0, i1) => {
      for (let i = i0; i < i1; i++) {
        const w = rnd() * 2 - 1;
        h1 += kH * (w - h1);
        l1 += kL * ((w - h1) - l1);
        const d = desvanece[i];
        ruido[i] = l1 * (0.35 + 0.65 * d * Math.sqrt(d));
        fase += (1400 + 1800 * (paseo[i] - 0.5) + 60 * vibra[i]) / sr; if (fase >= 1) fase -= 1;
        silbido[i] = Math.sin(DOS_PI * fase) * (0.5 + 0.5 * vida[i]);
      }
    });
    const crepita = new Float32Array(n), nada = new Float32Array(n);
    for (const t of instantes(rnd, n / sr, 40)) chasquido(crepita, nada, Math.floor(t * sr), sr, rnd, 0.00005 + 0.00025 * rnd(), logUniforme(rnd, 1000, 6000), 0.5, Math.pow(rnd(), 2), 1, 0);
    sumarA(E[c], ruido, 1);
    sumarA(E[c], crepita, 0.35);
    sumarA(E[c], silbido, 0.1);
    await pausa();
  }
  const estatica = await terminar(sr, E, { eq: cadena([['highpass', 200, 0.7], ['peaking', 2500, 0.9, 3], ['lowpass', 8000, 0.7]]), cresta: [0.9995, 0.9], rms: 0.08 }, pausa);

  // Zumbido: se generan 2 períodos de 4 s y se queda el segundo (los filtros ya asentados).
  const P = 4;
  const nz = Math.round(2 * P * sr);
  const Z = [new Float32Array(nz), new Float32Array(nz)];
  // El patrón de GSM dentro de los 4 s: ráfagas largas y tandas de "di-di-di" (s de inicio, s de duración).
  const patron = [[0.1, 0.38], [0.7, 0.06], [0.82, 0.06], [0.94, 0.06], [1.06, 0.06], [1.6, 0.5], [2.35, 0.06], [2.47, 0.06], [2.59, 0.06], [3.1, 0.3], [3.55, 0.12]];
  const rampa = 0.003;
  const gsm = t => {
    const u = t % P;
    for (const [a, d] of patron) if (u >= a && u < a + d) return Math.min(1, (u - a) / rampa, (a + d - u) / rampa);
    return 0;
  };
  const kHz = coefPolo(150, sr), kLz = coefPolo(3000, sr);
  let hz = 0, lz = 0;
  await porTramos(nz, pausa, (i0, i1) => {
    for (let i = i0; i < i1; i++) {
      const t = i / sr;
      const masa = Math.tanh(2.5 * Math.sin(DOS_PI * 50 * t)) * 0.5 + 0.25 * Math.sin(DOS_PI * 100 * t);
      const fase217 = (217 * t) % 1;
      const pulso = fase217 < 0.125 ? 1 : -0.143;     // tren de pulsos sin continua
      hz += kHz * (pulso - hz);
      lz += kLz * ((pulso - hz) - lz);
      const v = 0.55 * masa + 0.9 * lz * gsm(t);
      Z[0][i] = v; Z[1][i] = v;
    }
  });
  const zumbido = await terminar(sr, Z, { eq: cadena([['highpass', 40, 0.7], ['lowpass', 4000, 0.7]]), rms: 0.08, periodo: P }, pausa);

  // Cortes (ralos) y caos (denso).
  const rnd3 = azar(5303);
  const K = lienzo(sr, 6.1);
  for (const t of instantes(rnd3, K[0].length / sr, 2.6)) {
    glitch(K[0], K[1], Math.floor(t * sr), sr, rnd3, TIPOS_GLITCH[Math.floor(rnd3() * TIPOS_GLITCH.length)]);
    await pausa();
  }
  const cortes = await terminar(sr, K, { eq: cadena([['highpass', 120, 0.7], ['lowpass', 9000, 0.7]]), pico: 0.8 }, pausa);

  const rnd4 = azar(5407);
  const X = lienzo(sr, 4.7);
  const nx = X[0].length;
  const todos = [...TIPOS_GLITCH, 'barrido', 'barrido', 'acople'];
  for (const t of instantes(rnd4, nx / sr, 15)) {
    glitch(X[0], X[1], Math.floor(t * sr), sr, rnd4, todos[Math.floor(rnd4() * todos.length)], 0.5 + 0.5 * rnd4());
    await pausa();
  }
  // Un lecho de ruido triturado que no para (el caos nunca está en silencio).
  for (let c = 0; c < 2; c++) {
    const r5 = azar(5500 + c);
    const cada = Math.round(sr / 3000);
    const lecho = new Float32Array(nx);
    let v = 0;
    for (let i = 0; i < nx; i++) { if (i % cada === 0) v = Math.round((r5() * 2 - 1) * 3) / 3; lecho[i] = v; }
    sumarA(X[c], lecho, rmsArr(X[c]) * 0.3);
    await pausa();
  }
  const caos = await terminar(sr, X, { eq: cadena([['highpass', 100, 0.7], ['lowpass', 10000, 0.7]]), cresta: [0.999, 0.9], rms: 0.11 }, pausa);

  // Compuertas: cortes con bordes de 4 ms (un corte digital se oye seco, pero sin el chasquido de un
  // escalón de ganancia). La común: 15–110 ms (la mayoría cortos), ~2.2 por segundo. La densa (sólo
  // para la interferencia, al final): 8–45 ms, ~7 por segundo, la señal que se rompe del todo.
  const compuerta = compuertaDe(sr, azar(5609), 6.7, 2.2, 0.015, 0.095);
  const compuertaDensa = compuertaDe(sr, azar(5711), 5.9, 7, 0.008, 0.037);
  return { estatica, zumbido, cortes, caos, compuerta, compuertaDensa };
}

// Mono, 0 = pasa, −1 = corta. Ningún corte cruza la vuelta del bucle (empieza y termina abierta).
function compuertaDe(sr, rnd, seg, tasa, durMin, durVar) {
  const nc = Math.round(seg * sr);
  const comp = new Float32Array(nc);
  const borde = Math.round(0.004 * sr);
  for (const t of instantes(rnd, seg - 0.2, tasa)) {
    const a = Math.floor(t * sr), d = Math.round((durMin + durVar * rnd() * rnd()) * sr);
    for (let k = 0; k < d + 2 * borde && a + k < nc; k++) {
      const e = k < borde ? 0.5 - 0.5 * Math.cos(Math.PI * k / borde) : k > d + borde ? 0.5 + 0.5 * Math.cos(Math.PI * (k - d - borde) / borde) : 1;
      comp[a + k] = Math.min(comp[a + k], -e);
    }
  }
  const b = new AudioBuffer({ length: nc, numberOfChannels: 1, sampleRate: sr });
  b.copyToChannel(comp, 0);
  return b;
}

// ── Todo junto ────────────────────────────────────────────────────────────────────────────────

const RECETAS = { agua, fuego, tierra, aire, vapor, interferencia };
export const NOMBRES_TEXTURAS = Object.keys(RECETAS);
const memo = new Map();

// { agua: [AudioBuffer, AudioBuffer], fuego, tierra, aire, vapor, interferencia: {...}, errores, ms }.
// Una receta que falla queda en null con su error; las demás igual. Se calcula una vez por
// frecuencia de muestreo (un AudioBuffer sirve para cualquier contexto: las pruebas crean muchos
// motores y no tienen por qué sintetizar cada vez).
export function sintetizarTexturas(sr) {
  if (!memo.has(sr)) {
    memo.set(sr, (async () => {
      const pausa = repartidor(4);
      const out = { errores: {}, ms: {} };
      for (const [nombre, receta] of Object.entries(RECETAS)) {
        const t0 = performance.now();
        try { out[nombre] = await receta(sr, pausa); }
        catch (e) { out[nombre] = null; out.errores[nombre] = e; }
        out.ms[nombre] = Math.round(performance.now() - t0);
        await pausa();
      }
      return out;
    })());
  }
  return memo.get(sr);
}
