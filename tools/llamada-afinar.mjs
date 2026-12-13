// Afinar el detector de shaker SIN navegador: vuelve a correr DetectorShaker (src/vision/manos-shaker.js)
// sobre las detecciones grabadas por la prueba (capturas/llamada/<video>-mano[-v0.5]-crudo.json) y
// las compara con la verdad del video (pruebas/medios/<video>.json).
//
//   node tools/llamada-afinar.mjs capturas/llamada/llamada-ritmos-mano-v0.5-crudo.json [cada=1] [clave=valor …]
//
//   cada=2      usa una de cada 2 detecciones (simula detectar a la mitad de cuadros por segundo)
//   azar=0.33   saltea cada detección con esa probabilidad (ritmo IRREGULAR, como la salida con YOLO
//               y el render: ~20 por segundo desparejas); semilla=1 para otra secuencia
//   sens=1.5    sensibilidad
//   umbral=3 minCorte=1.5 beta=1.5 …   cualquier parámetro de PARAMS
//   k=1.0       recalcula el tamaño de la mano con otro ANCHO_A_LARGO (tam = máx(largo, k · ancho))
import { readFileSync } from 'node:fs';
import { ANCHO_A_LARGO, DetectorShaker, PARAMS } from '../src/vision/manos-shaker.js';

const [, , archivo, ...resto] = process.argv;
const opciones = Object.fromEntries(resto.map(a => a.split('=')).map(([k, v]) => [k, Number(v)]));
const cada = opciones.cada ?? 1;
const azar = opciones.azar ?? 0;
let semilla = ((opciones.semilla ?? 1) * 2654435761) >>> 0;
const aleatorio = () => { semilla = (Math.imul(semilla, 1664525) + 1013904223) >>> 0; return semilla / 4294967296; };
const sens = opciones.sens ?? 1;
const params = Object.fromEntries(Object.entries(opciones).filter(([k]) => k in PARAMS));
const crudo = JSON.parse(readFileSync(archivo, 'utf8'));
// Las medidas grabadas traen largo y ancho (ya multiplicado por el ANCHO_A_LARGO de cuando se grabó:
// archivos viejos con 1.15). Con k= se recalcula el tamaño.
const kGrabado = opciones.kGrabado ?? 1.15;
if (opciones.k !== undefined) {
  for (const d of crudo.detecciones) for (const m of d.medidas ?? []) m.tam = Math.max(m.largo, (m.ancho / kGrabado) * opciones.k);
}
const nombreVideo = archivo.match(/(llamada-[a-z]+)-mano/)[1];
const verdad = JSON.parse(readFileSync(`pruebas/medios/${nombreVideo}.json`, 'utf8'));
const esSacudida = n => /lado|arriba|diagonal|por-s/.test(n);
const esQuieta = n => /quieta|lenta|gesticular|saludo/.test(n);
const tramoDe = t => verdad.tramos.find(tr => t >= tr.desde && t < tr.hasta)?.nombre ?? '—';
const tramoGolpe = t => {
  for (const tr of verdad.tramos) if (esSacudida(tr.nombre) && t >= tr.desde && t < tr.hasta + 0.25) return tr.nombre;
  return tramoDe(t);
};

const por = {};
for (const tr of verdad.tramos) por[tr.nombre] ??= { esperados: 0, golpes: 0, aciertos: 0, picos: [] };
let esp = 0, sac = 0, quietos = 0, aciertos = 0;
const lat = [];
for (const pasada of [1, 2]) {
  const det = crudo.detecciones.filter(d => d.pasada === pasada).filter((_, i) => i % cada === 0).filter(() => !(azar > 0 && aleatorio() < azar));
  const D = new DetectorShaker(params);
  D.setSensibilidad(sens);
  let t = 0, tPrev = null;
  const golpes = [];
  for (const d of det) {
    const dt = tPrev === null ? 1 / 30 : d.t - tPrev;
    tPrev = d.t;
    if (!(dt > 0.004 && dt < 0.5)) { D.reiniciar(); continue; }
    t += dt;
    for (const g of D.actualizar(d.medidas, t, dt)) golpes.push({ t: d.t, ...g });
    for (const p of D.visibles(t)) por[tramoDe(d.t)].picos.push(p.vel);
  }
  const usado = new Set();
  for (const c of verdad.cambios) {
    if (c.picoPrevio < 2.5) continue;
    por[c.tramo].esperados++; esp++;
    const i = golpes.findIndex((g, k) => !usado.has(k) && g.t >= c.t - 0.06 && g.t <= c.t + 0.22);
    if (i >= 0) { usado.add(i); por[c.tramo].aciertos++; aciertos++; lat.push(golpes[i].t - c.t); }
  }
  for (const g of golpes) {
    const n = tramoGolpe(g.t);
    por[n].golpes++;
    if (esSacudida(n)) sac++; else if (esQuieta(n)) quietos++;
  }
}
const hz = crudo.detecciones.length / 2 / verdad.duracion / cada;
console.log(`${archivo} · ${hz.toFixed(1)} Hz · sens ${sens} · k ${opciones.k ?? '(grabado)'} · ${JSON.stringify(params)}`);
for (const [n, x] of Object.entries(por)) {
  if (!x.esperados && !x.golpes && !/gesticular|saludo|lenta|quieta/.test(n)) continue;
  const v = x.picos.sort((a, b) => a - b);
  const p95 = v.length ? v[Math.floor(v.length * 0.95)].toFixed(1) : '-';
  console.log(`  ${n.padEnd(13)} esperados ${String(x.esperados).padStart(3)} golpes ${String(x.golpes).padStart(3)} aciertos ${String(x.aciertos).padStart(3)}   vel p95 ${p95} máx ${v.length ? v.at(-1).toFixed(1) : '-'}`);
}
console.log(`  sacudidas ${sac}/${esp} (${(100 * sac / esp).toFixed(0)} %) · aciertos ${aciertos} · quieta/lenta ${quietos} · latencia ${(1000 * lat.reduce((a, b) => a + b, 0) / Math.max(1, lat.length)).toFixed(0)} ms`);
