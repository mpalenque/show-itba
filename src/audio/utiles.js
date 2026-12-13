// Ayudas chicas del audio: números seguros, rampas sin clic, azar con semilla y manejo de buffers.
// Todo acá es defensivo: en un show en vivo un NaN que llega a un AudioParam o una excepción
// adentro de un callback de audio son silencio (o peor, un estallido), así que nada de esto lanza.

export const limitar = (v, a, b) => Math.min(b, Math.max(a, v));

// Un número utilizable o el valor por defecto (null, undefined, NaN, Infinity, strings → def).
export const num = (v, def) => (typeof v === 'number' && Number.isFinite(v) ? v : def);

// Azar con semilla (mulberry32): las muestras sintetizadas salen idénticas en cada arranque, así lo
// que Manuel escuchó en el ensayo es exactamente lo que suena en la función.
export function azar(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lleva un AudioParam a `valor` en ~`seg` segundos (llega al 99 %) arrancando SIEMPRE desde donde
// esté ahora, aunque haya otra rampa a medio camino.
//
// Ojo, trampa de Web Audio (la pisamos en las pruebas): cancelAndHoldAtTime(t) sólo congela algo si
// hay un evento EN CURSO en t; si el parámetro está quieto no agrega ningún punto, y una
// linearRampToValueAtTime posterior arranca desde el ÚLTIMO evento (que puede ser de hace minutos):
// el valor salta de golpe = clic. setTargetAtTime en cambio parte del valor que el parámetro tiene en
// t, haya lo que haya antes: con cancelAndHold (que corta lo que estuviera en curso) es continuo en
// todos los casos. Curva exponencial: para volúmenes suena natural (lineal en dB al bajar).
export function rampa(param, valor, seg, ctx) {
  if (!param || !ctx || !Number.isFinite(valor)) return;
  const t = ctx.currentTime;
  const tau = Math.max(num(seg, 0.02), 0.004) / 4.6;
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
    else param.cancelScheduledValues(t);
    param.setTargetAtTime(valor, t, tau);
  } catch {
    try { param.setTargetAtTime(valor, t, tau); } catch { /* nada */ }
  }
}

// Rampa LINEAL desde un valor conocido con exactitud (quien llama lleva la cuenta de su parámetro):
// se ancla con setValueAtTime en t y recién ahí la rampa. Para el fundido del grave, que tiene que
// durar lo que dice y no "casi".
export function rampaLineal(param, desde, hasta, seg, ctx) {
  if (!param || !ctx || !Number.isFinite(desde) || !Number.isFinite(hasta)) return;
  const t = ctx.currentTime;
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
    else param.cancelScheduledValues(t);
    param.setValueAtTime(desde, t);
    param.linearRampToValueAtTime(hasta, t + Math.max(num(seg, 0.02), 0.005));
  } catch {
    rampa(param, hasta, seg, ctx);
  }
}

// Sigue un valor con constante de tiempo `tau` (para cosas que se mandan cada cuadro: no hace falta
// cancelar nada, cada llamada arranca desde el valor del momento). Nunca lanza.
export function seguir(param, valor, tau, ctx) {
  if (!param || !ctx || !Number.isFinite(valor)) return;
  try { param.setTargetAtTime(valor, ctx.currentTime, Math.max(num(tau, 0.02), 0.001)); } catch { /* nada */ }
}

// Pico absoluto de un AudioBuffer (todos los canales).
export function picoDe(buffer) {
  let p = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > p) p = v; }
  }
  return p;
}

// RMS de un AudioBuffer (todos los canales juntos).
export function rmsDe(buffer) {
  let s = 0, n = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) s += d[i] * d[i];
    n += d.length;
  }
  return n ? Math.sqrt(s / n) : 0;
}

// Escala un buffer (en el lugar) para que su pico sea `pico`, sin subir más de `maxGanancia` (así un
// archivo casi mudo no se convierte en un soplido de ruido). Limpia NaN/Infinity de paso.
export function escalarAPico(buffer, pico = 0.9, maxGanancia = 8) {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) d[i] = 0;
  }
  const p = picoDe(buffer);
  if (p < 1e-6) return buffer;
  const g = Math.min(pico / p, maxGanancia);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= g;
  }
  return buffer;
}

// Doma los picos sueltos de una muestra percusiva (en el lugar): lleva el percentil `percentil` de
// |x| a `nivel` y pasa todo por una tanh. Lo normal casi no cambia; los pocos picos que sobresalen
// (un grano suelto del shaker, el palo del snare) se redondean. Resultado: con el mismo pico, la
// muestra suena más fuerte y se banca mejor en la mezcla (menos factor de cresta).
// Acepta un AudioBuffer o un Float32Array.
export function domar(buffer, percentil = 0.999, nivel = 0.7) {
  const canales = buffer instanceof Float32Array
    ? [buffer]
    : Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const todos = [];
  for (const d of canales) for (let i = 0; i < d.length; i += 4) todos.push(Math.abs(d[i]));   // muestreo: alcanza
  todos.sort((a, b) => a - b);
  const ref = todos[Math.min(todos.length - 1, Math.floor(todos.length * percentil))] || 0;
  if (ref < 1e-6) return buffer;
  const g = nivel / ref;
  for (const d of canales) for (let i = 0; i < d.length; i++) d[i] = Math.tanh(d[i] * g);
  return buffer;
}

// Cierre suave del final de una muestra (los últimos `seg` a cero, curva coseno): una muestra que
// termina en un valor distinto de cero hace clic al cortarse.
export function fundirFinal(buffer, seg = 0.01) {
  const n = Math.min(buffer.length, Math.max(1, Math.round(seg * buffer.sampleRate)));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) d[d.length - n + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / n);
  }
  return buffer;
}

// Un buffer que se puede reproducir en bucle sin costura: los últimos `seg` se funden (con potencia
// constante) sobre el principio y el resultado queda `seg` más corto. Sirve para cualquier material
// (ruido, un drone grabado), no hace falta que el archivo original "cierre".
export function cerrarBucle(buffer, seg = 0.1) {
  const sr = buffer.sampleRate;
  const L = buffer.length;
  const X = Math.max(1, Math.min(Math.round(seg * sr), Math.floor(L / 4)));
  const out = new AudioBuffer({ length: L - X, numberOfChannels: buffer.numberOfChannels, sampleRate: sr });
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const a = buffer.getChannelData(c);
    const o = out.getChannelData(c);
    o.set(a.subarray(0, L - X));
    for (let i = 0; i < X; i++) {
      const u = (i + 0.5) / X;
      o[i] = a[i] * Math.sin(u * Math.PI / 2) + a[L - X + i] * Math.cos(u * Math.PI / 2);
    }
  }
  return out;
}

// Curva de saturación suave (tanh normalizada) para un WaveShaperNode. Largo impar: el 0 cae justo
// en una muestra y el silencio sigue siendo silencio.
export function curvaTanh(k = 1.5, n = 2049) {
  const c = new Float32Array(n);
  const norma = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / norma;
  }
  return c;
}

// Recorte suave de seguridad para el final de la cadena. El WaveShaper lee su curva con la entrada en
// [−1, 1]; antes se le pone una ganancia de 0.5, así la curva cubre x ∈ [−2, 2] (+6 dBFS de exceso).
// Identidad exacta hasta |x| = `codo` (no toca nada del programa normal) y por encima una tanh que
// arranca con pendiente 1 (sin quiebre) y se acerca a `techo` sin llegar nunca a 1.0.
export function curvaSeguridad(codo = 0.9, techo = 0.99, n = 8193) {
  const c = new Float32Array(n);
  const ancho = techo - codo;
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(x);
    c[i] = a <= codo ? x : Math.sign(x) * (codo + ancho * Math.tanh((a - codo) / ancho));
  }
  return c;
}

// Q de un biquad pasabajos de Web Audio: para lowpass/highpass el Q se expresa en dB (no es el Q
// lineal de los libros). Esta ayuda convierte: Q lineal → dB.
export const qDb = qLineal => 20 * Math.log10(Math.max(qLineal, 1e-4));

// Paso suave (smoothstep) de 0 a 1 entre a y b.
export function suave(a, b, x) {
  const t = limitar((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Cede el hilo principal un instante. Con MessageChannel y no con setTimeout: Chrome lleva los
// temporizadores de una pestaña de fondo a uno por segundo (la síntesis tardaría minutos) y anida
// setTimeout(0) a 4 ms como mínimo.
let canalCeder = null;
const colaCeder = [];
export function ceder() {
  return new Promise(r => {
    if (typeof MessageChannel !== 'function') { setTimeout(r, 0); return; }
    if (!canalCeder) {
      canalCeder = new MessageChannel();
      canalCeder.port1.onmessage = () => { const f = colaCeder.shift(); if (f) f(); };
    }
    colaCeder.push(r);
    canalCeder.port2.postMessage(0);
  });
}

// Para trabajos largos en el hilo principal (síntesis al arrancar): devuelve una función que cede el
// hilo cuando ya se trabajó `ms` seguidos. Así el visual sigue a 60 fps mientras se sintetiza.
export function repartidor(ms = 5) {
  const ahora = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let t0 = ahora();
  return async () => {
    if (ahora() - t0 < ms) return;
    await ceder();
    t0 = ahora();
  };
}
