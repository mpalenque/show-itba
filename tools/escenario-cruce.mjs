// Reproduce en Node las detecciones que guardó una prueba de Chrome (tools/escenario-prueba.mjs
// cruce → capturas/escenario/dets-cruce.json) a través del Tracker y del detector de saltos, y mide lo
// mismo que la prueba (intercambios de id, fantasmas, aterrizajes). Sirve para cambiar el tracker y ver
// el efecto en segundos, sin volver a correr el video: las detecciones son las mismas cada vez.
//
//   node tools/escenario-cruce.mjs [capturas/escenario/dets-cruce.json] [--sinApariencia] [--detalle]
//   node tools/escenario-cruce.mjs capturas/escenario/dets-pantalla-con-zona.json   → la llamada en la
//       pantalla: aplica la zona ignorada (Zonas.js) a las detecciones guardadas que habían quedado
//       (las que la zona de esa corrida ya había sacado no están: sólo se puede sacar más, no menos)
//   node tools/escenario-cruce.mjs --saltear=0.35 --semillas=200   → robustez: se tira al azar esa
//       fracción de las inferencias (como con la máquina cargada: ~20 por segundo), con 200 semillas, y
//       se cuenta en cuántas corridas hubo intercambios (las pasadas del video son idénticas entre sí:
//       sin esto, una sola corrida no dice cuán cerca se estuvo de equivocarse).
//
// Lo que NO reproduce: el tiempo real (la latencia de los saltos sale de la hora en que terminó cada
// inferencia en la corrida original) y el suavizado de la salida de Escenario (sólo hace falta id y x).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tracker } from '../src/vision/Tracker.js';
import { DetectorSalto, observacion, ladoDe } from '../src/vision/Saltos.js';
import { CONFIG_DEFECTO } from '../src/comun/config.js';
import { analizarCruce, analizarPantalla, analizarSaltos } from './escenario-analisis.mjs';
import { zonasEnCamara, filtrarZonas } from '../src/vision/Zonas.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const archivo = args.find(a => !a.startsWith('--')) ?? join(RAIZ, 'capturas', 'escenario', 'dets-cruce.json');
const sinApariencia = args.includes('--sinApariencia');
const detalle = args.includes('--detalle');
const opNum = (k, d) => { const a = args.find(x => x.startsWith(`--${k}=`)); return a ? Number(a.split('=')[1]) : d; };
const saltear = opNum('saltear', 0), semillas = opNum('semillas', 1);

// Azar con semilla (mulberry32): las corridas se pueden repetir.
function azar(semilla) {
  let a = semilla >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function reproducir(dets, v, { sinApariencia = false, cfg = CONFIG_DEFECTO, saltear = 0, semilla = 1 } = {}) {
  const tr = new Tracker();
  const r = azar(semilla);
  const c = { ...cfg.camara, ...v.calibracion };
  const zonas = dets.zona ? zonasEnCamara([dets.zona], c) : [];
  const saltosCfg = { ...cfg.saltos, disparo: 'caida' };
  const inferencias = [], saltos = [];
  for (const inf of dets.inferencias) {
    if (!inf.crudas) continue;
    if (saltear > 0 && r() < saltear) continue;
    const ds = inf.crudas.map(d => ({ ...d, kp: Float32Array.from(d.kp), apariencia: !sinApariencia && d.apariencia ? Float32Array.from(d.apariencia) : null }));
    const t = inf.t;
    const aspecto = inf.aspecto ?? 16 / 9;
    const { quedan, descartadas } = filtrarZonas(ds, zonas, tr.pistas, t);
    const vistas = tr.actualizar(quedan, t, { confianza: c.confianza, alturaMin: c.alturaMin, pisoMin: c.pisoMin, exigirPiernas: true, aspecto });
    const vistasSet = new Set();
    for (const { pista, det, disputada } of vistas) {
      vistasSet.add(pista);
      if (!pista.salto) pista.salto = new DetectorSalto();
      const ev = pista.salto.actualizar(t, observacion(det, aspecto, disputada), saltosCfg);
      if (ev && pista.confirmada) {
        const xP = (pista.x - c.xIzq) / (c.xDer - c.xIzq);
        saltos.push({ id: pista.id, lado: ladoDe(xP, saltosCfg), xPantalla: xP, ahora: inf.ahora, cuadro: inf.cuadro, tipo: ev.tipo });
      }
    }
    for (const p of tr.pistas) if (!vistasSet.has(p)) p.salto?.perder(t);
    const personas = tr.pistas.filter(p => p.confirmada).map(p => {
      const pred = p.vista ? null : p.prediccion(t);
      const ox = pred ? pred.dx : 0;
      const cx = p.caja.cx + ox;
      return {
        id: p.id, x: p.x + ox, xPantalla: (p.x + ox - c.xIzq) / (c.xDer - c.xIzq), perdida: p.vista ? 0 : t - p.tVisto,
        caja: { x0: cx - p.caja.w / 2, y0: p.caja.cy - p.caja.h / 2, x1: cx + p.caja.w / 2, y1: p.caja.cy + p.caja.h / 2 },
      };
    });
    inferencias.push({ cuadro: inf.cuadro, ahora: inf.ahora, t, personas, descartadas: descartadas + (inf.fuera?.length ?? 0) });
  }
  return { inferencias, saltos, presentados: dets.presentados };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dets = JSON.parse(readFileSync(archivo, 'utf8'));
  const v = JSON.parse(readFileSync(join(RAIZ, 'tools', 'medios', `${dets.video ?? 'cruce'}.json`), 'utf8'));
  if (semillas > 1 || saltear > 0) {
    let conIntercambio = 0, intercambios = 0, cambios = 0, fantasmas = 0, ordenMal = 0, saltosMal = 0;
    for (let k = 1; k <= semillas; k++) {
      const d = reproducir(dets, v, { sinApariencia, saltear, semilla: k });
      const a = analizarCruce(d, v), s = analizarSaltos(d, v, { momento: 'aterrizaje' });
      if (a.intercambios.length) conIntercambio++;
      intercambios += a.intercambios.length; cambios += a.cambios.length; fantasmas += a.fantasmas; ordenMal += a.enfrentados.ordenMal;
      saltosMal += s.verdaderos - s.detectados + s.falsos;
    }
    console.log(JSON.stringify({ archivo, sinApariencia, saltear, semillas, corridasConIntercambio: conIntercambio, intercambios, cambios, fantasmas, ordenMalEnfrentados: ordenMal, saltosMalOFalsos: saltosMal }));
    process.exit(0);
  }
  const d = reproducir(dets, v, { sinApariencia });
  if (dets.video === 'pantalla') {
    const a = analizarPantalla(d, v), s = analizarSaltos(d, v, { momento: 'aterrizaje' });
    console.log(JSON.stringify({ archivo, zona: dets.zona, conLlamante: a.conLlamante, idsLlamante: a.idsLlamante, cobertura: a.cobertura, delante: a.delante, cambios: a.cambios.length, fantasmas: a.fantasmas,
      saltos: { verdaderos: s.verdaderos, detectados: s.detectados, falsos: s.falsos, perdidos: s.perdidos } }, null, 1));
    process.exit(0);
  }
  const a = analizarCruce(d, v);
  const s = analizarSaltos(d, v, { momento: 'aterrizaje' });
  const r = {
    archivo, sinApariencia, inferencias: a.inferencias, pasadas: a.pasadas,
    intercambios: a.intercambios.length, cambios: a.cambios.length, fantasmas: a.fantasmas,
    enfrentados: a.enfrentados, cruce: a.cruce, cobertura: a.cobertura, errorXPantalla: a.errorXPantalla,
    saltos: { verdaderos: s.verdaderos, detectados: s.detectados, falsos: s.falsos, ladoMal: s.ladoEquivocado, perdidos: s.perdidos },
  };
  if (detalle) Object.assign(r, { intercambiosDetalle: a.intercambios, cambiosDetalle: a.cambios, fantasmasDetalle: a.fantasmasDetalle, falsosDetalle: s.falsosDetalle });
  console.log(JSON.stringify(r, null, 1));
}
