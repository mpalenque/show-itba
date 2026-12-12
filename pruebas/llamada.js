// Prueba de Llamada (fuente 'archivo') + Manos sobre un video de prueba con la verdad conocida.
//
//   /pruebas/llamada.html?modo=mano|movimiento&video=pruebas/medios/llamada-mano.mp4&pasadas=2&sens=1
//
// Reproduce el video en bucle por la Llamada, corre Manos cada cuadro, dibuja landmarks, centro,
// velocidad y golpes encima del video, y una línea de tiempo con la velocidad, el sonajero, los
// cambios de sentido verdaderos (del .json del video) y los golpes. Al terminar deja el resultado en
// window.prueba.resultado (lo lee tools/llamada-probar.mjs).
import { Llamada } from '../src/vision/Llamada.js';
import { Manos } from '../src/vision/Manos.js';
import { PARAMS } from '../src/vision/manos-shaker.js';
import { PARAMS_MOV } from '../src/vision/manos-movimiento.js';

const q = new URLSearchParams(location.search);
const MODO = q.get('modo') === 'movimiento' ? 'movimiento' : 'mano';
const VIDEO = q.get('video') || 'pruebas/medios/llamada-mano.mp4';
const PASADAS = Math.max(1, Number(q.get('pasadas')) || 2);
const SENS = Number(q.get('sens')) || 1;
// vel < 1 reproduce el video más lento: así se procesa CADA cuadro aunque la máquina esté cargada
// (los detectores usan el tiempo del video, no el del reloj) y se mide el algoritmo, no la máquina.
const VEL = Math.min(1, Math.max(0.1, Number(q.get('vel')) || 1));
const ESPERADO_DESDE = 2.5;     // tam/s: un cambio de sentido "de sacudida" (el trazo previo fue rápido)
const VENTANA = [-0.06, 0.22];  // s: un golpe acierta a un cambio de sentido si cae en esta ventana

const $ = id => document.getElementById(id);
const vista = $('vista'), cv = vista.getContext('2d');
const linea = $('linea'), cl = linea.getContext('2d');

const prueba = window.prueba = {
  listo: false, terminado: false, pasada: 0, tVideo: 0, resultado: null,
  golpes: [], detecciones: [], muestras: [], errores: [],
};
addEventListener('error', e => prueba.errores.push(String(e.message)));
addEventListener('unhandledrejection', e => prueba.errores.push(String(e.reason?.message ?? e.reason)));

const verdad = await (await fetch(new URL(VIDEO.replace(/\.mp4$/, '.json'), document.baseURI))).json();
const DUR = verdad.duracion;
const flashes = [];

const ll = new Llamada({ enviar: () => false });
ll.setConfig({ llamada: { fuente: 'archivo', archivo: VIDEO } });

const manos = new Manos({
  alGolpe: g => {
    if (prueba.pasada < 1 || prueba.pasada > PASADAS) return;
    prueba.golpes.push({ pasada: prueba.pasada, t: g.tVideo, fuerza: g.fuerza, x: g.x, y: g.y, pico: g.pico });
    flashes.push({ x: g.x, y: g.y, f: g.fuerza, t0: performance.now() });
  },
  alDeteccion: d => {
    if (prueba.pasada < 1 || prueba.pasada > PASADAS) return;
    prueba.detecciones.push({ pasada: prueba.pasada, t: d.tVideo, dt: d.dt, ms: d.ms, medidas: d.medidas, energia: d.energia });
  },
});
manos.setConfig({ shaker: { modo: MODO, sensibilidad: SENS } });
manos.iniciar();

const fotos = [1.0, 3.3, 6.3, 8.0].map(t => ({ t, hecha: false }));
let tPrevio = -1, tPreparado = 0;

function bucle(ahora) {
  requestAnimationFrame(bucle);
  try { cuadro(ahora); } catch (e) { prueba.errores.push(`bucle: ${e.message}`); }
}
requestAnimationFrame(bucle);

function cuadro(ahora) {
  const v = ll.video;
  manos.procesar(v, ahora);
  if (!v) { hud(); return; }
  const tv = v.currentTime;
  prueba.tVideo = tv;

  // Arranque: con el modelo listo y un segundo de calentamiento, vuelvo al principio y grabo.
  if (prueba.pasada === 0 && manos.estado.modelo !== 'cargando') {
    if (!tPreparado) tPreparado = ahora;
    else if (ahora - tPreparado > 1000) { v.playbackRate = VEL; v.currentTime = 0; prueba.pasada = 1; tPrevio = 0; prueba.listo = true; }
  } else if (prueba.pasada >= 1 && prueba.pasada <= PASADAS) {
    if (tv < tPrevio - 1) {               // dio la vuelta el bucle
      prueba.pasada++;
      if (prueba.pasada > PASADAS) terminar();
    }
    tPrevio = tv;
    if (prueba.pasada <= PASADAS) {
      const m = manos.manos;
      prueba.muestras.push({
        pasada: prueba.pasada, t: tv, sonajero: manos.sonajero,
        vel: m.length ? Math.max(...m.map(h => h.velocidad)) : null, n: m.length,
      });
    }
  }

  dibujarVista(v, ahora);
  if (prueba.pasada === 1) {
    for (const f of fotos) if (!f.hecha && tv >= f.t && tv < f.t + 0.3) { f.hecha = true; foto(f.t); }
  }
  dibujarLinea();
  hud();
}

function dibujarVista(v, ahora) {
  const W = vista.width, H = vista.height;
  cv.drawImage(v, 0, 0, W, H);
  // landmarks
  const C = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
  cv.lineWidth = 2;
  for (const lm of manos.landmarks) {
    cv.strokeStyle = 'rgba(80,255,140,0.9)';
    cv.beginPath();
    for (const [a, b] of C) { cv.moveTo(lm[a].x * W, lm[a].y * H); cv.lineTo(lm[b].x * W, lm[b].y * H); }
    cv.stroke();
    cv.fillStyle = '#fff';
    for (const p of lm) { cv.beginPath(); cv.arc(p.x * W, p.y * H, 3, 0, 7); cv.fill(); }
  }
  // centro, tamaño y velocidad
  for (const m of manos.manos) {
    const r = Math.max(6, m.tam * H);
    cv.strokeStyle = 'rgba(255,220,60,0.9)';
    cv.beginPath(); cv.arc(m.x * W, m.y * H, r, 0, 7); cv.stroke();
    cv.fillStyle = 'rgba(255,220,60,1)';
    cv.font = 'bold 16px Menlo, monospace';
    const etiqueta = MODO === 'mano' ? `${m.velocidad.toFixed(1)} tam/s` : `e ${m.velocidad.toFixed(4)}`;
    cv.fillText(etiqueta, m.x * W + r + 6, m.y * H);
  }
  // golpes: anillo que se expande
  for (let i = flashes.length - 1; i >= 0; i--) {
    const f = flashes[i];
    const e = (ahora - f.t0) / 350;
    if (e > 1) { flashes.splice(i, 1); continue; }
    cv.strokeStyle = `rgba(255,70,70,${1 - e})`;
    cv.lineWidth = 3 + 6 * f.f;
    cv.beginPath(); cv.arc(f.x * W, f.y * H, 20 + 90 * e, 0, 7); cv.stroke();
  }
  // sonajero
  cv.fillStyle = 'rgba(0,0,0,0.55)'; cv.fillRect(10, H - 34, 220, 24);
  cv.fillStyle = '#4af'; cv.fillRect(14, H - 30, 212 * manos.sonajero, 16);
  cv.fillStyle = '#fff'; cv.font = '13px Menlo, monospace';
  cv.fillText(`sonajero ${manos.sonajero.toFixed(2)}`, 240, H - 17);
  const tr = tramoDe(prueba.tVideo);
  cv.fillText(`t ${prueba.tVideo.toFixed(2)} s · ${tr} · pasada ${prueba.pasada}/${PASADAS} · ${MODO}`, 10, 20);
}

function foto(t) {
  const c = document.createElement('canvas');
  c.width = 320; c.height = 180;
  c.getContext('2d').drawImage(vista, 0, 0, 320, 180);
  const fig = document.createElement('figure');
  const cap = document.createElement('figcaption');
  cap.textContent = `t=${t.toFixed(1)} s · ${tramoDe(t)}`;
  fig.append(c, cap);
  $('fotos').append(fig);
}

function tramoDe(t) {
  return verdad.tramos.find(tr => t >= tr.desde && t < tr.hasta)?.nombre ?? '—';
}

function dibujarLinea() {
  const W = linea.width, H = linea.height;
  const X = t => (t / DUR) * W;
  const VMAX = MODO === 'mano' ? 14 : 0.05;
  const filas = PASADAS;
  const h = H / filas;
  cl.fillStyle = '#000'; cl.fillRect(0, 0, W, H);
  for (let p = 1; p <= filas; p++) {
    const y0 = (p - 1) * h;
    const Y = v => y0 + h - 4 - (Math.min(v, VMAX) / VMAX) * (h - 16);
    // tramos
    verdad.tramos.forEach((tr, i) => {
      cl.fillStyle = /sacud|lado|arriba|diagonal|por-s/.test(tr.nombre) ? 'rgba(255,255,255,0.07)' : (i % 2 ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0)');
      cl.fillRect(X(tr.desde), y0, X(tr.hasta) - X(tr.desde), h);
      if (p === 1) { cl.fillStyle = '#777'; cl.font = '10px Menlo'; cl.fillText(tr.nombre, X(tr.desde) + 2, y0 + 10); }
    });
    // umbral
    const U = MODO === 'mano' ? PARAMS.umbral / SENS : PARAMS_MOV.umbral / SENS;
    cl.strokeStyle = 'rgba(255,80,80,0.5)'; cl.setLineDash([4, 4]);
    cl.beginPath(); cl.moveTo(0, Y(U)); cl.lineTo(W, Y(U)); cl.stroke(); cl.setLineDash([]);
    // cambios de sentido verdaderos
    for (const c of verdad.cambios) {
      cl.strokeStyle = c.picoPrevio >= ESPERADO_DESDE ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.25)';
      cl.beginPath(); cl.moveTo(X(c.t), y0 + 12); cl.lineTo(X(c.t), y0 + 24); cl.stroke();
    }
    // sonajero y velocidad
    const ms = prueba.muestras.filter(m => m.pasada === p);
    cl.strokeStyle = 'rgba(70,170,255,0.9)'; cl.beginPath();
    ms.forEach((m, i) => { const y = y0 + h - 4 - m.sonajero * (h - 16); i ? cl.lineTo(X(m.t), y) : cl.moveTo(X(m.t), y); });
    cl.stroke();
    cl.strokeStyle = 'rgba(255,220,60,0.95)'; cl.beginPath();
    let antes = false;
    for (const m of ms) {
      if (m.vel === null) { antes = false; continue; }
      antes ? cl.lineTo(X(m.t), Y(m.vel)) : cl.moveTo(X(m.t), Y(m.vel));
      antes = true;
    }
    cl.stroke();
    // golpes
    for (const g of prueba.golpes.filter(g => g.pasada === p)) {
      cl.fillStyle = `rgba(255,70,70,${0.5 + 0.5 * g.fuerza})`;
      cl.beginPath(); cl.arc(X(g.t), y0 + 30, 4 + 3 * g.fuerza, 0, 7); cl.fill();
    }
    cl.fillStyle = '#aaa'; cl.font = '10px Menlo';
    cl.fillText(`pasada ${p}  (amarillo: ${MODO === 'mano' ? 'velocidad tam/s' : 'energía'} · azul: sonajero · rojo: golpes · blanco: cambios reales)`, 4, y0 + h - 6);
    cl.strokeStyle = '#333'; cl.beginPath(); cl.moveTo(0, y0 + h - 0.5); cl.lineTo(W, y0 + h - 0.5); cl.stroke();
  }
}

function hud() {
  const e = manos.estado;
  $('hud').textContent = [
    `modo ${e.modo} · modelo ${e.modelo}${e.delegado ? ' (' + e.delegado + ')' : ''} · ${e.ms.toFixed(1)} ms · manos ${e.n}`,
    `llamada: ${ll.estado.detalle}`,
    `pasada ${prueba.pasada}/${PASADAS} · golpes ${prueba.golpes.length}`,
    e.error ? `error: ${e.error}` : '',
  ].filter(Boolean).join('\n');
}

function terminar() {
  const r = evaluar();
  prueba.resultado = r;
  prueba.terminado = true;
  const lineas = [`RESULTADO (${MODO}, sensibilidad ${SENS}, velocidad del video ${VEL})`, ''];
  for (const t of r.tramos) {
    lineas.push(`${t.tramo.padEnd(14)} esperados ${String(t.esperados).padStart(3)} · golpes ${String(t.golpes).padStart(3)} · aciertos ${String(t.aciertos).padStart(3)} · sonajero media ${t.sonajeroMedia.toFixed(2)} máx ${t.sonajeroMax.toFixed(2)}`);
  }
  lineas.push('', `sacudidas: ${r.golpesSacudida} golpes / ${r.esperados} cambios (${(100 * r.golpesSacudida / Math.max(1, r.esperados)).toFixed(0)} %)`);
  lineas.push(`quieta + lenta: ${r.golpesQuietos} golpes`);
  lineas.push(`latencia media ${(1000 * r.latenciaMedia).toFixed(0)} ms · detección ${r.ms.media.toFixed(1)} ms (p95 ${r.ms.p95.toFixed(1)})`);
  $('resumen').textContent = lineas.join('\n');
}

function evaluar() {
  const esSacudida = n => /lado|arriba|diagonal|por-s/.test(n);
  const esQuieta = n => /quieta|lenta|gesticular/.test(n);
  const tramos = [...new Set(verdad.tramos.map(t => t.nombre))];
  const porTramo = Object.fromEntries(tramos.map(n => [n, { tramo: n, esperados: 0, golpes: 0, aciertos: 0, son: [] }]));
  // un golpe "pertenece" al tramo donde cae, salvo que caiga hasta 0.25 s después del fin de una
  // sacudida (latencia): ése es de la sacudida.
  const tramoGolpe = t => {
    for (const tr of verdad.tramos) if (esSacudida(tr.nombre) && t >= tr.desde && t < tr.hasta + 0.25) return tr.nombre;
    return tramoDe(t);
  };
  const latencias = [];
  let esperadosTot = 0, golpesSac = 0, golpesQuietos = 0;
  for (let p = 1; p <= PASADAS; p++) {
    const gs = prueba.golpes.filter(g => g.pasada === p).sort((a, b) => a.t - b.t);
    const usado = new Set();
    for (const c of verdad.cambios) {
      if (c.picoPrevio < ESPERADO_DESDE) continue;
      porTramo[c.tramo].esperados++;
      esperadosTot++;
      const i = gs.findIndex((g, k) => !usado.has(k) && g.t >= c.t + VENTANA[0] && g.t <= c.t + VENTANA[1]);
      if (i >= 0) { usado.add(i); porTramo[c.tramo].aciertos++; latencias.push(gs[i].t - c.t); }
    }
    for (const g of gs) {
      const n = tramoGolpe(g.t);
      porTramo[n].golpes++;
      if (esSacudida(n)) golpesSac++;
      else if (esQuieta(n)) golpesQuietos++;
    }
  }
  for (const m of prueba.muestras) {
    const tr = verdad.tramos.find(x => m.t >= x.desde + 0.3 && m.t < x.hasta);
    if (tr) porTramo[tr.nombre].son.push(m.sonajero);
  }
  const ms = prueba.detecciones.map(d => d.ms).filter(Number.isFinite).sort((a, b) => a - b);
  const pct = p => ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] : 0;
  return {
    modo: MODO, sensibilidad: SENS, video: VIDEO, pasadas: PASADAS, vel: VEL,
    hz: prueba.detecciones.length / Math.max(1, PASADAS * DUR),   // detecciones por segundo de video
    delegado: manos.estado.delegado, modelo: manos.estado.modelo, error: manos.estado.error,
    tramos: Object.values(porTramo).map(t => ({
      tramo: t.tramo, esperados: t.esperados, golpes: t.golpes, aciertos: t.aciertos,
      sonajeroMedia: t.son.length ? t.son.reduce((a, b) => a + b, 0) / t.son.length : 0,
      sonajeroMax: t.son.length ? Math.max(...t.son) : 0,
    })),
    esperados: esperadosTot, golpesSacudida: golpesSac, golpesQuietos,
    aciertos: latencias.length,
    latenciaMedia: latencias.length ? latencias.reduce((a, b) => a + b, 0) / latencias.length : 0,
    ms: { media: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0, p50: pct(0.5), p95: pct(0.95), n: ms.length },
    detecciones: prueba.detecciones.length,
    errores: prueba.errores,
  };
}
