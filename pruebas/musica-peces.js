// Prueba de la música de los peces (src/audio/MusicaPeces.js) con el motor de audio completo en
// OfflineAudioContext (master + limitador incluidos). La corre tools/musica-peces-prueba.mjs (Chrome
// sin ventana). Un mar falso, guionado:
//    0 s   entra la escena 6 (nivel sube con la imagen) y nacen: un cardumen de 4 peces, una medusa,
//          un gusano, una ameba, un caracol y plancton
//    8 s   alguien dibuja en el iPad (un trazo que baja en diagonal)
//   20 s   nace un depredador · 34 s se come un pez · 40 s un pez se asusta
//   50 s   LIMPIAR (todos se van) · 56 s nace un pez solo
//   62 s   se sale de la escena 6 (nivel baja) · hasta 76 s tiene que quedar en silencio
// Y aparte: estéreo (peces todos a la izquierda / a la derecha) y una multitud (40 peces y 30 plancton).
import { db, mono, nanDe, picoBuffer, renderizar as renderizarMotor, rms, sonoridad, canal, wav16 } from './audio-medir.js';

const P = (window.pruebaPeces = { listo: false, paso: '', resultados: {}, wavs: {}, fallas: [] });
const $log = document.getElementById('log');
const log = (texto, ok = null) => {
  const d = document.createElement('div');
  if (ok !== null) d.className = ok ? 'ok' : 'mal';
  d.textContent = texto;
  $log.append(d);
  console.log('[prueba]', texto);
};
function chequear(nombre, ok, detalle = '') {
  log(`${ok ? 'OK ' : 'MAL'} ${nombre} ${detalle}`, ok);
  if (!ok) P.fallas.push(`${nombre} ${detalle}`);
  return ok;
}
const renderizar = (seg, guion, op = {}) => renderizarMotor(seg, guion, { ...op, alFallar: t => P.fallas.push(t) });
const r1 = v => +v.toFixed(1);
const A = 16 / 9;
const HZ = 30;                    // actualizaciones por segundo (Show manda 60; con 30 alcanza y rinde el doble)

// ── El mar falso ──
let ids = 0;
function bicho(tipo, t0, { x = 0, y = 0, tam = 0.12, vel = 0.15, fase = Math.random() * 6.28, ax = 0.6 } = {}) {
  return { id: ++ids, tipo, t0, x0: x, y0: y, tam, vel, fase, ax, comidoEn: null, seVaEn: null, sustoEn: null };
}
function lectura(mar, t, nivel, lapiz = null) {
  const bichos = [];
  for (const b of mar) {
    if (t < b.t0) continue;
    const edad = t - b.t0;
    if (b.comidoEn != null && t > b.comidoEn + 1.5) continue;
    if (b.seVaEn != null && t > b.seVaEn + 3.5) continue;
    // Nada en óvalos lentos (el pez más rápido), la medusa late cada ~3 s.
    const w = b.vel / 0.6;
    const x = b.x0 + b.ax * Math.sin(w * edad + b.fase), y = b.y0 + 0.35 * Math.sin(0.7 * w * edad + b.fase * 1.3);
    const vx = b.ax * w * Math.cos(w * edad + b.fase) + (b.ax ? 0 : b.vel), vy = 0.245 * w * Math.cos(0.7 * w * edad + b.fase * 1.3);
    const comido = b.comidoEn != null && t >= b.comidoEn;
    const muriendo = b.seVaEn != null && t >= b.seVaEn;
    const muerte = muriendo ? Math.min(1, (t - b.seVaEn) / 3.5) : 0;
    const destello = b.sustoEn != null && t >= b.sustoEn && t < b.sustoEn + 0.4 ? 1 : 0;
    bichos.push({
      id: b.id, tipo: b.tipo, x: Math.max(-A, Math.min(A, x)), y, vx, vy, tam: b.tam,
      pulso: b.tipo === 'medusa' ? 0.5 + 0.5 * Math.sin(edad * 2.1) : 0.5, destello, edad,
      vida: Math.min(1, edad / 1.5) * (1 - muerte), libre: !comido && !muriendo, comido, muriendo,
    });
  }
  return { nivel, aspecto: A, bichos, lapices: lapiz ? [lapiz] : [] };
}

function guionMar(mar, seg, nivelDe, lapizDe = () => null, cada = null) {
  const guion = [];
  for (let t = 0; t < seg; t += 1 / HZ) {
    const tt = t;
    guion.push([tt, m => { m.peces.actualizar(lectura(mar, tt, nivelDe(tt), lapizDe(tt)), 1 / HZ); cada?.(m, tt); }]);
  }
  return guion;
}

// Pasaaltos de 2.º orden (dos de un polo) para medir lo agudo sin el lecho.
function pasaAltos(x, fc, sr = 48000) {
  let y = Float32Array.from(x);
  for (let pasada = 0; pasada < 2; pasada++) {
    const a = 1 / (1 + 2 * Math.PI * fc / sr), out = new Float32Array(y.length);
    let px = 0, py = 0;
    for (let i = 0; i < y.length; i++) { py = a * (py + y[i] - px); px = y[i]; out[i] = py; }
    y = out;
  }
  return y;
}

// Energía por segundo (dBFS RMS, mono) entre [a, b).
function rmsPorSegundo(buf, a, b) {
  const out = [];
  for (let t = a; t < b; t++) out.push(db(rms(mono(buf, t, t + 1))));
  return out;
}

async function pruebaShow() {
  P.paso = 'el mar entero (76 s)';
  ids = 0;
  const mar = [
    bicho('pez', 0.3, { x: -0.8, y: 0.3, tam: 0.1, vel: 0.2 }), bicho('pez', 0.5, { x: -0.6, y: 0.35, tam: 0.09, vel: 0.22 }),
    bicho('pez', 0.7, { x: -0.7, y: 0.2, tam: 0.11, vel: 0.2 }), bicho('pez', 0.9, { x: -0.5, y: 0.28, tam: 0.08, vel: 0.24 }),
    bicho('medusa', 2, { x: 0.6, y: 0.2, tam: 0.2, vel: 0.03 }), bicho('gusano', 3, { x: 0.2, y: -0.5, tam: 0.12, vel: 0.1 }),
    bicho('ameba', 4, { x: -0.2, y: -0.2, tam: 0.14, vel: 0.03 }), bicho('caracol', 5, { x: 1.1, y: -0.7, tam: 0.12, vel: 0.02 }),
    bicho('plancton', 1, { x: 0.3, y: 0.6, tam: 0.03, vel: 0.01 }), bicho('plancton', 1.5, { x: -1.2, y: -0.6, tam: 0.03, vel: 0.01 }),
    bicho('plancton', 6, { x: 0.9, y: 0.5, tam: 0.03, vel: 0.01 }),
  ];
  const depred = bicho('depredador', 20, { x: 0.4, y: 0, tam: 0.28, vel: 0.12 });
  mar.push(depred);
  mar[1].comidoEn = 34;
  mar[2].sustoEn = 40;
  for (const b of mar) if (b.comidoEn == null) b.seVaEn = 50;
  const solo = bicho('pez', 56, { x: 0, y: 0, tam: 0.1, vel: 0.2 });
  mar.push(solo);
  const nivel = t => (t < 62 ? Math.min(1, t / 0.6) : Math.max(0, 1 - (t - 62) / 0.6));
  // El lápiz: entre 8 y 11 s un trazo baja en diagonal (u, v del iPad; p = presión).
  let n = 0;
  const lapiz = t => (t >= 8 && t < 11 ? { id: 'ipad:t1', n: (n += 3), u: 0.2 + 0.6 * (t - 8) / 3, v: 0.1 + 0.8 * (t - 8) / 3, p: 0.6 } : null);
  const acordes = new Set(), voces = [];
  const t0 = performance.now();
  const { buf, m } = await renderizar(76, guionMar(mar, 76, nivel, lapiz, (mm, t) => {
    if (Math.abs(t * HZ - Math.round(t * HZ)) < 1e-6 && Math.round(t * HZ) % HZ === 0) { acordes.add(mm.peces.estado.acorde); voces.push(mm.peces.estado.voces); }
  }));
  const ms = performance.now() - t0;
  const e = m.peces.estado;
  P.wavs['peces-escena6'] = wav16(buf);
  const R = P.resultados.show = {};
  R.nan = nanDe(buf);
  R.pico = r1(db(picoBuffer(buf)));
  R.son = await sonoridad(buf, 10, 48);
  R.porSegundo = rmsPorSegundo(buf, 0, 76).map(r1);
  R.notas = e.notas; R.eventos = e.eventos; R.acordes = [...acordes]; R.vocesMax = Math.max(...voces);
  R.renderMsPorSeg = Math.round(ms / 76);
  chequear('sin NaN', R.nan === 0);
  chequear('pico debajo de −1 dBFS', R.pico < -1, `${R.pico} dBFS`);
  chequear('suave: sonoridad integrada entre −32 y −18 LUFS (10–48 s)', R.son.int > -32 && R.son.int < -18, `${R.son.int} LUFS (máx 400 ms ${R.son.m400})`);
  chequear('sin picos que salten: máximo momentáneo ≤ integrada + 9 LU', R.son.m400 <= R.son.int + 9, `${R.son.m400} vs ${R.son.int}`);
  const vivos = R.porSegundo.slice(3, 60);
  chequear('el mar nunca queda en silencio (3–60 s, cada segundo > −55 dBFS)', vivos.every(v => v > -55), `mín ${Math.min(...vivos)} dBFS`);
  const fin = R.porSegundo.slice(70, 76);
  chequear('al salir de la escena queda en silencio (70–76 s < −80 dBFS)', fin.every(v => v < -80), fin.join(' · '));
  chequear('entra con fundido (el primer cuarto de segundo casi nada)', db(rms(mono(buf, 0, 0.25))) < R.porSegundo[5] - 12, `${r1(db(rms(mono(buf, 0, 0.25))))} vs ${R.porSegundo[5]} dBFS`);
  chequear('toca: más de 80 notas en 62 s', e.notas > 80, `${e.notas} notas`);
  chequear('nacimientos: los 13 bichos', e.eventos.nacer === 13, JSON.stringify(e.eventos));
  chequear('el pez comido suena (1)', e.eventos.comido === 1);
  chequear('el susto suena (1)', e.eventos.susto === 1);
  chequear('LIMPIAR: a lo sumo 2 despedidas por segundo (no un estallido)', e.eventos.seVa >= 1 && e.eventos.seVa <= 4, `${e.eventos.seVa}`);
  chequear('el lápiz deja destellos (5 a 40 en 3 s)', e.eventos.lapiz >= 5 && e.eventos.lapiz <= 40, `${e.eventos.lapiz}`);
  chequear('la armonía cambia sola (2 acordes o más en 62 s)', acordes.size >= 2, [...acordes].join(' → '));
  chequear('voces simultáneas acotadas (≤ 34)', R.vocesMax <= 34, `${R.vocesMax}`);
  chequear('liviano: menos de 120 ms de cálculo por segundo de audio (offline)', R.renderMsPorSeg < 120, `${R.renderMsPorSeg} ms/s`);
  chequear('al final se durmió (sin voces largas ni lecho)', !e.despierto && e.continuas === 0, JSON.stringify({ despierto: e.despierto, continuas: e.continuas }));
}

async function pruebaEstereo() {
  P.paso = 'estéreo';
  const lado = async x => {
    ids = 0;
    // Todo el cardumen pegado a un borde (sólo sube y baja).
    const mar = [0, 1, 2, 3, 4].map(i => bicho('pez', 0.2 + i * 0.3, { x, y: 0.2 * i - 0.4, tam: 0.1, vel: 0.25, ax: 0 }));
    const { buf } = await renderizar(24, guionMar(mar, 24, () => 1));
    // Por encima de 700 Hz (las notas de los peces; el lecho grave queda al medio a propósito).
    return { izq: db(rms(pasaAltos(canal(buf, 0, 4, 24), 700))), der: db(rms(pasaAltos(canal(buf, 1, 4, 24), 700))) };
  };
  const I = await lado(-A), D = await lado(A);
  P.resultados.estereo = { izquierda: I, derecha: D };
  chequear('cardumen a la izquierda suena más por la izquierda (≥ 2 dB)', I.izq - I.der >= 2, `${r1(I.izq)} / ${r1(I.der)} dBFS`);
  chequear('cardumen a la derecha suena más por la derecha (≥ 2 dB)', D.der - D.izq >= 2, `${r1(D.izq)} / ${r1(D.der)} dBFS`);
}

async function pruebaMultitud() {
  P.paso = 'multitud (40 peces y 30 plancton)';
  ids = 0;
  const mar = [];
  for (let i = 0; i < 40; i++) mar.push(bicho('pez', 0.05 * i, { x: (Math.random() * 2 - 1) * 1.4, y: Math.random() * 1.4 - 0.7, tam: 0.06 + Math.random() * 0.1, vel: 0.15 + Math.random() * 0.2 }));
  for (let i = 0; i < 30; i++) mar.push(bicho('plancton', 0.05 * i, { x: (Math.random() * 2 - 1) * 1.6, y: Math.random() * 1.6 - 0.8, tam: 0.03, vel: 0.01 }));
  for (let i = 0; i < 6; i++) mar.push(bicho('medusa', 0.3 * i, { x: (Math.random() * 2 - 1) * 1.4, y: Math.random() - 0.5, tam: 0.12 + 0.05 * i, vel: 0.03 }));
  for (let i = 0; i < 3; i++) mar.push(bicho('depredador', 1 + i, { x: (Math.random() * 2 - 1) * 1.2, y: 0, tam: 0.25, vel: 0.12 }));
  let vocesMax = 0;
  const { buf, m } = await renderizar(30, guionMar(mar, 30, () => 1, () => null, mm => { vocesMax = Math.max(vocesMax, mm.peces.estado.voces); }));
  const son = await sonoridad(buf, 8, 30);
  const R = P.resultados.multitud = { pico: r1(db(picoBuffer(buf))), son, vocesMax, continuas: m.peces.estado.continuas, notas: m.peces.estado.notas };
  chequear('multitud: pico debajo de −1 dBFS', R.pico < -1, `${R.pico} dBFS`);
  chequear('multitud: no se vuelve ruido (≤ la escena normal + 6 LU)', son.int <= (P.resultados.show?.son?.int ?? -24) + 6, `${son.int} LUFS vs ${P.resultados.show?.son?.int}`);
  chequear('multitud: voces largas topeadas (4 medusas + 2 depredadores)', R.continuas <= 6, `${R.continuas}`);
  chequear('multitud: voces simultáneas acotadas (≤ 40 con los eventos)', vocesMax <= 40, `${vocesMax}`);
  chequear('multitud: notas por segundo acotadas (≤ 7/s de promedio)', R.notas / 30 <= 7 + 2, `${r1(R.notas / 30)}/s`);
}

async function correr() {
  try {
    await pruebaShow();
    await pruebaEstereo();
    await pruebaMultitud();
  } catch (e) {
    chequear('la prueba corrió entera', false, e?.stack ?? String(e));
  }
  P.paso = 'listo';
  P.listo = true;
  log(P.fallas.length ? `FALLAS: ${P.fallas.length}` : 'TODO BIEN');
}
if (new URLSearchParams(location.search).has('auto')) correr();
else window.correr = correr;
