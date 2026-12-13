// Prueba de la visión del escenario (src/vision/Escenario.js) con Chrome sin ventana y los videos
// sintéticos de tools/medios/ como cámara falsa. Mide contra la verdad de los .json:
//
//   node tools/escenario-prueba.mjs                 → todo (~15 min)
//   node tools/escenario-prueba.mjs caminata saltos → sólo esas partes
//   PASADAS=6 node tools/escenario-prueba.mjs caminata   → más vueltas del video de la caminata
//   CARGA=120 node tools/escenario-prueba.mjs caminata-carga   → más carga simulada (ms por inferencia)
//
// Partes: caminata · caminata-carga · saltos · saltos-carga · llamada · bucle · arranque · rendimiento ·
// banco · config · fallas · cruce · cruce-s · cruce-igual · cruce-carga · pantalla · exposicion.
// Escribe el informe en capturas/escenario/informe[-partes].json y las capturas en
// capturas/escenario/*.png. Las partes 'cruce*' guardan además las detecciones crudas en
// capturas/escenario/dets-<parte>.json (tools/escenario-cruce.mjs las reproduce en Node).
//
// Corre contra un servidor estático PROPIO (tools/escenario-servidor.mjs, puerto 5214), no contra el
// Vite del 5190: así ninguna recarga de HMR (otro agente guardando un archivo) corta una prueba.
//
// Los videos traen su número de cuadro en binario (ver tools/escenario-medios.py); la página de
// prueba (pruebas/escenario.html) lo lee en la imagen que entró a la red, así cada inferencia y cada
// salto quedan atados al cuadro exacto del archivo aunque Chrome lo repita en bucle o saltee cuadros.
import { abrirChrome, sleep } from './cdp.mjs';
import { levantarServidor } from './escenario-servidor.mjs';
import { pasadas, tiempoEnPasada, analizarSaltos as analizarSaltosV3, analizarCruce, analizarPantalla } from './escenario-analisis.mjs';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const MEDIOS = join(RAIZ, 'tools', 'medios');
const CAPT = join(RAIZ, 'capturas', 'escenario');
const PUERTO = Number(process.env.PUERTO) || 5214;
const PASADAS = Math.max(1, Number(process.env.PASADAS) || 4);
const FPS = 30;
mkdirSync(CAPT, { recursive: true });

const partes = process.argv.slice(2);
const toca = p => !partes.length || partes.includes(p);
const informe = {};
const verdad = n => JSON.parse(readFileSync(join(MEDIOS, `${n}.json`), 'utf8'));
const med = (xs, q = 0.5) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(2); };
const prom = xs => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4) : null);
const log = (...a) => console.log('[prueba]', ...a);

const srv = await levantarServidor(PUERTO);
const PAGINA = `${srv.base}/pruebas/escenario.html`;

// Chrome SIN las banderas que apagan el freno de temporizadores de las páginas ocultas (cdp.mjs las
// pone siempre): un envoltorio que las saca, y una instancia aparte de cdp.mjs que lo usa.
async function abrirChromeSinBanderas(op) {
  const real = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const envoltorio = join(mkdtempSync(join(tmpdir(), 'itba-escenario-')), 'chrome.sh');
  writeFileSync(envoltorio, `#!/bin/bash
args=()
for a in "$@"; do case "$a" in --disable-background-timer-throttling|--disable-renderer-backgrounding|--disable-backgrounding-occluded-windows) ;; *) args+=("$a") ;; esac; done
exec ${JSON.stringify(real)} "\${args[@]}"
`, { mode: 0o755 });
  const previo = process.env.CHROME_PATH;
  process.env.CHROME_PATH = envoltorio;
  try {
    const { abrirChrome: abrirSin } = await import(`./cdp.mjs?sin-banderas=${Date.now()}`);
    return await abrirSin(op);
  } finally {
    if (previo === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = previo;
  }
}

async function abrir(video, params = '', { sinBanderas = false } = {}) {
  const op = { camara: video ? join(MEDIOS, `${video}.y4m`) : null, ancho: 1600, alto: 760 };
  const chrome = sinBanderas ? await abrirChromeSinBanderas(op) : await abrirChrome(op);
  // Primero una dirección vacía del mismo origen (para los permisos) y recién después la prueba.
  const p = await chrome.pagina(`${srv.base}/pruebas/vacia`, { anchoP: 1600, altoP: 760 });
  await p.send('Page.navigate', { url: `${PAGINA}?${params}` });
  await sleep(300);
  await p.esperar('window.prueba?.listo === true', 60000);
  return { chrome, p };
}
const listos = p => p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.estado.modelo === "ok" && prueba.esc.modeloActivo', 90000);
const datos = p => p.ev(`({ inferencias: prueba.inferencias, saltos: prueba.saltos, presentados: prueba.presentados, estado: prueba.esc.estado, metricas: prueba.esc.metricas, errores: prueba.errores, modelo: prueba.esc.modeloActivo })`);
async function capturaEn(p, cuadros, ruta, ms = 20000) {
  // Espera a que la página muestre alguno de esos cuadros del archivo y captura.
  await p.esperar(`[${cuadros.join(',')}].includes(prueba.cuadroActual)`, ms);
  await p.captura(ruta);
  log('captura', ruta);
}
function erroresDe(p, d) {
  const e = [...(p.errores ?? []), ...(d?.errores ?? [])];
  return e.length ? e : 0;
}
// Avisos del módulo (console.warn '[escenario] …'): no son errores, pero conviene verlos.
const avisosDe = p => [...new Set((p.logs ?? []).filter(l => l.includes('[escenario]')).map(l => l.slice(0, 160)))];

// pasadas() y tiempoEnPasada(): ver escenario-analisis.mjs.

// ── (a) caminata ───────────────────────────────────────────────────────────────────────────────
// Por pasada: A entra por la izquierda y camina hasta x 0.80 (cuadros 60–210) y se queda; B entra
// (270) y cruza por DELANTE de A (≈ 360–405) hasta salir por la derecha. Se mide: un id por persona
// en cada pasada (cambios de id = 0), que A y B tengan ids distintos, xPantalla que nunca retrocede
// mientras la persona camina, error de x, fantasmas y saltos (tiene que haber CERO).
function analizarCaminata(d, v) {
  const gt = v.personas;
  const visible = g => g && g.caja[0] > 0.02 && g.caja[2] < 0.98;
  const nueva = () => ({ visibles: 0, detectadas: 0, ids: {}, errX: [], cambiosId: 0, tramos: [] });
  const res = { A: nueva(), B: nueva(), fantasmas: 0, inferencias: 0, sinCuadro: 0, pasadas: 0 };
  let ult = { A: null, B: null }, cuadroPrev = -1, pasada = 0, vistasPasada = 0;
  const tramo = { A: null, B: null };
  const idsDe = {};     // pasada → { A: Set, B: Set }
  const cerrarPasada = () => { for (const k of ['A', 'B']) { if (tramo[k]) res[k].tramos.push(tramo[k]); tramo[k] = null; } };
  for (const inf of d.inferencias) {
    if (inf.cuadro == null || inf.cuadro >= v.cuadros) { res.sinCuadro++; continue; }
    if (inf.cuadro < cuadroPrev - 30) { if (vistasPasada) pasada++; vistasPasada = 0; ult = { A: null, B: null }; cerrarPasada(); }
    cuadroPrev = inf.cuadro;
    vistasPasada++;
    res.inferencias++;
    const g = gt[inf.cuadro];
    const libres = new Set(inf.personas);
    const pares = [];
    for (const k of ['A', 'B']) if (g[k]) for (const p of inf.personas) pares.push([Math.abs(p.x - g[k].x), k, p]);
    pares.sort((a, b) => a[0] - b[0]);
    const asig = {};
    for (const [dx, k, p] of pares) if (!asig[k] && libres.has(p) && dx < 0.08) { asig[k] = p; libres.delete(p); }
    // Fantasma: alguien visto en este cuadro (no una pista perdida que se arrastra) lejos de toda
    // persona verdadera.
    for (const p of libres) if (p.perdida === 0 && !['A', 'B'].some(k => g[k] && Math.abs(p.x - g[k].x) < 0.15)) res.fantasmas++;
    // Con las dos superpuestas, "quién es quién" por la x es ambiguo para el análisis (no para el
    // tracker): ese tramo no cuenta para los ids.
    const ambiguo = g.A && g.B && Math.abs(g.A.x - g.B.x) < 0.12;
    for (const k of ['A', 'B']) {
      if (!visible(g[k])) continue;
      const r = res[k];
      r.visibles++;
      const p = asig[k];
      if (!p) continue;
      r.detectadas++;
      if (!ambiguo) {
        r.ids[`${pasada}:${p.id}`] = (r.ids[`${pasada}:${p.id}`] ?? 0) + 1;
        if (ult[k] != null && ult[k] !== p.id) r.cambiosId++;
        ult[k] = p.id;
        ((idsDe[pasada] ??= { A: new Set(), B: new Set() })[k]).add(p.id);
      }
      r.errX.push(p.xPantalla - g[k].x);
      if (!tramo[k]) tramo[k] = { pasada, id: p.id, desde: inf.cuadro, xPdesde: p.xPantalla, retrocesos: 0, retrocesoMax: 0, xPmax: p.xPantalla };
      const t = tramo[k];
      if (g[k].camina && p.perdida === 0) {
        const atras = t.xPmax - p.xPantalla;
        if (atras > 0.015) t.retrocesos++;
        t.retrocesoMax = Math.max(t.retrocesoMax, atras);
      }
      t.xPmax = Math.max(t.xPmax, p.xPantalla);
      t.hasta = inf.cuadro; t.xPhasta = p.xPantalla;
    }
  }
  cerrarPasada();
  res.pasadas = pasada + 1;
  // A y B con el mismo id en una pasada = se intercambiaron.
  const mezclados = Object.entries(idsDe).filter(([, s]) => [...s.A].some(i => s.B.has(i))).map(([k]) => +k);
  const out = {
    pasadas: res.pasadas, inferencias: res.inferencias, inferenciasSinCuadro: res.sinCuadro, fantasmas: res.fantasmas,
    saltosFalsos: d.saltos.length,
    saltosDetalle: d.saltos.map(e => ({ id: e.id, lado: e.lado, cuadro: e.cuadro, xP: e.xPantalla, fuerza: e.fuerza })),
    pasadasConIdsMezclados: mezclados,
  };
  for (const k of ['A', 'B']) {
    const r = res[k];
    out[k] = {
      cobertura: +(r.detectadas / Math.max(1, r.visibles)).toFixed(3),
      idsPorPasada: r.ids,
      cambiosDeId: r.cambiosId,
      errorXPantalla: { medio: prom(r.errX.map(Math.abs)), max: r.errX.length ? +Math.max(...r.errX.map(Math.abs)).toFixed(3) : null, sesgo: prom(r.errX) },
      tramos: r.tramos.map(t => ({ ...t, xPdesde: +t.xPdesde.toFixed(3), xPhasta: +t.xPhasta?.toFixed(3), xPmax: +t.xPmax.toFixed(3), retrocesoMax: +t.retrocesoMax.toFixed(3) })),
    };
  }
  out.ok = out.saltosFalsos === 0 && out.fantasmas === 0 && out.A.cambiosDeId === 0 && out.B.cambiosDeId === 0 && !mezclados.length
    && [...out.A.tramos, ...out.B.tramos].every(t => t.retrocesos === 0);
  return out;
}

// ── (b) saltos ─────────────────────────────────────────────────────────────────────────────────
function analizarSaltos(d, v, { tDesde, tHasta, invertidoPorEspejo = false } = {}) {
  const pres = d.presentados;
  const usados = new Set();
  const filas = [];
  // Cada salto verdadero, en cada pasada observada.
  const t0 = pres[0]?.tCap ?? pres[0]?.tPres, t1 = pres.at(-1)?.tCap ?? pres.at(-1)?.tPres;
  for (const pas of pasadas(pres)) {
    for (const s of v.saltos) {
      const tReal = tiempoEnPasada(pas, s.cuadroDespegue);
      if (tReal == null || tReal < (tDesde ?? t0) + 300 || tReal > (tHasta ?? t1) - 800) continue;
      const ladoEsperado = invertidoPorEspejo ? (s.lado === 'bombo' ? 'snare' : 'bombo') : s.lado;
      const ev = d.saltos.find((e, i) => !usados.has(i) && e.lado === ladoEsperado && e.ahora >= tReal - 60 && e.ahora <= tReal + 700 && usados.add(i));
      filas.push({
        salto: s, tReal, persona: s.persona, lado: ladoEsperado, cuadro: s.cuadroDespegue,
        detectado: !!ev, ladoOk: ev ? ev.lado === ladoEsperado : null,
        latenciaMs: ev ? +(ev.ahora - tReal).toFixed(1) : null,
        cuadrosTarde: ev && ev.cuadro != null ? ev.cuadro - s.cuadroDespegue : null,
        fuerza: ev?.fuerza ?? null,
      });
    }
  }
  // Un golpe sobrante es falso sólo si no hay NINGÚN despegue verdadero (aunque haya quedado fuera
  // de la ventana evaluada) del mismo lado en los 700 ms anteriores.
  const todos = [];
  for (const pas of pasadas(pres)) for (const s of v.saltos) {
    const t = tiempoEnPasada(pas, s.cuadroDespegue);
    if (t != null) todos.push({ t, lado: invertidoPorEspejo ? (s.lado === 'bombo' ? 'snare' : 'bombo') : s.lado });
  }
  const sobrantes = d.saltos.filter((e, i) => !usados.has(i) && e.ahora >= (tDesde ?? t0) && e.ahora <= (tHasta ?? t1)
    && !todos.some(g => g.lado === e.lado && e.ahora >= g.t - 60 && e.ahora <= g.t + 700));
  // Golpes del lado equivocado: un evento cerca de un despegue verdadero pero con el otro lado.
  const ladoMal = d.saltos.filter((e, i) => !usados.has(i) && todos.some(g => g.lado !== e.lado && e.ahora >= g.t - 60 && e.ahora <= g.t + 700)).length;
  const lat = filas.filter(f => f.detectado).map(f => f.latenciaMs);
  const cdr = filas.filter(f => f.cuadrosTarde != null).map(f => f.cuadrosTarde);
  const out = {
    verdaderos: filas.length,
    detectados: filas.filter(f => f.detectado).length,
    ladoCorrecto: filas.filter(f => f.ladoOk).length,
    ladoEquivocado: ladoMal,
    falsos: sobrantes.length,
    falsosDetalle: sobrantes.map(e => ({ lado: e.lado, id: e.id, cuadro: e.cuadro, xP: e.xPantalla })),
    latenciaMs: { mediana: med(lat), p90: med(lat, 0.9), max: lat.length ? Math.max(...lat) : null, min: lat.length ? Math.min(...lat) : null },
    cuadrosDespuesDelDespegue: { mediana: med(cdr), max: cdr.length ? Math.max(...cdr) : null, min: cdr.length ? Math.min(...cdr) : null },
    perdidos: filas.filter(f => !f.detectado).map(f => ({ persona: f.persona, cuadro: f.cuadro })),
    fuerzas: filas.filter(f => f.detectado).map(f => f.fuerza),
  };
  out.ok = out.verdaderos > 0 && out.detectados === out.verdaderos && out.ladoCorrecto === out.verdaderos && out.falsos === 0 && out.ladoEquivocado === 0;
  return out;
}

function resumenRendimiento(d, seg) {
  const ms = d.inferencias.map(i => i.ms);
  return {
    backend: d.estado.backend, modelo: d.modelo, estadoMs: d.estado.ms, estadoFps: d.estado.fps,
    inferenciasPorSeg: +(d.inferencias.length / seg).toFixed(1),
    cuadrosPorSeg: +(d.presentados.length / seg).toFixed(1),
    msTotal: { p50: med(ms), p90: med(ms, 0.9), p99: med(ms, 0.99) },
    etapas: { pre: d.metricas.msPre, red: d.metricas.msModelo, post: d.metricas.msPost },
    salteados: d.metricas.salteados, errores: d.metricas.errores, gpu: d.metricas.gpu,
  };
}

async function correr(nombre, video, params, seg, alFinal) {
  for (let intento = 0; intento < 2; intento++) {
    const { chrome, p } = await abrir(video, params);
    try {
      await listos(p);
      // Que las personas se confirmen antes de empezar a medir.
      await sleep(1500);
      await p.ev('prueba.limpiar()');
      const tDesde = await p.ev('performance.now()');
      const extra = alFinal ? await alFinal(p, 'durante') : null;
      await sleep(Math.max(0, seg * 1000 - ((await p.ev('performance.now()')) - tDesde)));
      const tHasta = await p.ev('performance.now()');
      const d = await datos(p);
      const fin = alFinal ? await alFinal(p, 'final') : null;
      return { d, tDesde, tHasta, p, chrome, extra, fin };
    } catch (e) {
      log(nombre, 'falló:', e.message);
      await chrome.cerrar();
      if (intento) throw e;
    }
  }
  throw new Error(`${nombre}: no pude correrla`);
}

// Inferencias por segundo durante `seg` segundos (serie), con las llamadas de rVFC y cuántos cuadros
// tomó el reloj.
async function serieBucle(p, seg) {
  await p.ev(`(() => {
    const e = prueba.esc;
    window.__serie = []; let n0 = e.metricas.inferencias, s0 = e.metricas.salteados, r = 0;
    const o = e._alRvfc.bind(e); e._alRvfc = m => { r++; return o(m); };
    window.__iv = setInterval(() => { __serie.push({ inf: e.metricas.inferencias - n0, sal: e.metricas.salteados - s0, rvfc: r, vis: document.visibilityState });
      n0 = e.metricas.inferencias; s0 = e.metricas.salteados; r = 0; }, 1000);
  })()`);
  await sleep(seg * 1000);
  const s = await p.ev('(() => { clearInterval(__iv); return __serie; })()');
  const infs = s.slice(1).map(x => x.inf);
  return { infPorSeg: { min: Math.min(...infs), mediana: med(infs), max: Math.max(...infs) }, rvfcPorSeg: med(s.slice(1).map(x => x.rvfc)), serie: s.map(x => `${x.vis[0]}:${x.inf}/${x.rvfc}`).join(' ') };
}

// ── Partes ─────────────────────────────────────────────────────────────────────────────────────

if (toca('caminata')) {
  const v = verdad('caminata');
  for (const modelo of ['yolo11n-pose', 'yolo11s-pose']) {
    log('caminata', modelo, `${PASADAS} pasadas`);
    const r = await correr('caminata', 'caminata', `modelo=${modelo}`, PASADAS * v.cuadros / FPS + 3, async (p, cuando) => {
      if (cuando !== 'durante' || modelo !== 'yolo11n-pose') return;
      // Capturas: A caminando, B cruzando por delante de A, B saliendo.
      await capturaEn(p, [120, 121, 122, 123], join(CAPT, 'caminata-a.png'), 25000).catch(e => log(e.message));
      await capturaEn(p, [380, 381, 382, 383, 384], join(CAPT, 'caminata-cruce.png'), 25000).catch(e => log(e.message));
      await capturaEn(p, [400, 401, 402, 403], join(CAPT, 'caminata-b-sale.png'), 25000).catch(e => log(e.message));
    });
    informe[`caminata ${modelo}`] = { ...analizarCaminata(r.d, v), rendimiento: resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), errores: erroresDe(r.p, r.d), avisos: avisosDe(r.p) };
    log(JSON.stringify(informe[`caminata ${modelo}`]));
    await r.chrome.cerrar();
  }
}

if (toca('caminata-carga')) {
  // Lo mismo con la máquina cargada: cada inferencia tarda 10–CARGA ms de más, al azar (con 50,
  // ≈ 20 inferencias por segundo, salteando cuadros distintos en cada pasada). Es lo que antes hacía
  // cambiar los ids en el cruce de vez en cuando.
  const v = verdad('caminata');
  const carga = Math.max(10, Number(process.env.CARGA) || 50);
  for (const modelo of ['yolo11n-pose', 'yolo11s-pose']) {
    log('caminata con carga', modelo, `${PASADAS} pasadas`);
    const r = await correr('caminata-carga', 'caminata', `modelo=${modelo}`, PASADAS * v.cuadros / FPS + 3, async (p, cuando) => {
      if (cuando !== 'durante') return;
      await p.ev(`(() => { const m = prueba.esc._modelo; const orig = m.correr.bind(m);
        m.correr = async () => { const r = await orig(); await new Promise(ok => setTimeout(ok, 10 + ${carga - 10} * Math.random())); return r; }; })()`);
    });
    informe[`caminata con carga ${modelo}`] = { ...analizarCaminata(r.d, v), rendimiento: resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), errores: erroresDe(r.p, r.d), avisos: avisosDe(r.p) };
    const c = informe[`caminata con carga ${modelo}`];
    log(JSON.stringify({ ok: c.ok, pasadas: c.pasadas, saltosFalsos: c.saltosFalsos, fantasmas: c.fantasmas, mezclados: c.pasadasConIdsMezclados, A: c.A.idsPorPasada, B: c.B.idsPorPasada, cambios: [c.A.cambiosDeId, c.B.cambiosDeId], retrocesos: [...c.A.tramos, ...c.B.tramos].map(t => t.retrocesos), infPorSeg: c.rendimiento.inferenciasPorSeg, errores: c.errores }));
    await r.chrome.cerrar();
  }
}

if (toca('saltos')) {
  const v = verdad('saltos');
  for (const modelo of ['yolo11n-pose', 'yolo11s-pose']) {
    log('saltos', modelo);
    const r = await correr('saltos', 'saltos', `modelo=${modelo}`, 3 * v.cuadros / FPS + 1, async (p, cuando) => {
      if (cuando !== 'durante' || modelo !== 'yolo11n-pose') return;
      await capturaEn(p, [64, 65, 66], join(CAPT, 'saltos-bombo.png'), 25000).catch(e => log(e.message));
      await capturaEn(p, [161, 162, 163], join(CAPT, 'saltos-snare.png'), 25000).catch(e => log(e.message));
      await capturaEn(p, [333, 334, 335], join(CAPT, 'saltos-simultaneo.png'), 25000).catch(e => log(e.message));
    });
    informe[`saltos ${modelo}`] = { ...analizarSaltos(r.d, v, { tDesde: r.tDesde, tHasta: r.tHasta }), rendimiento: resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), errores: erroresDe(r.p, r.d), avisos: avisosDe(r.p) };
    log(JSON.stringify(informe[`saltos ${modelo}`]));
    await r.chrome.cerrar();
  }
  // Disparo al caer: los golpes tienen que llegar cerca del aterrizaje.
  log('saltos disparo=caida');
  const r = await correr('caida', 'saltos', 'disparo=caida', v.cuadros / FPS + 1);
  const conCuadro = r.d.saltos.filter(e => e.cuadro != null);
  const desdeAterrizaje = conCuadro.map(e => {
    const s = v.saltos.filter(s => (s.lado === e.lado)).map(s => e.cuadro - s.cuadroAterrizaje).filter(x => x >= -3 && x < 20);
    return s.length ? Math.min(...s.map(Math.abs)) * Math.sign(s[0]) : null;
  }).filter(x => x != null);
  informe['saltos disparo=caida'] = { eventos: r.d.saltos.length, cuadrosDesdeAterrizaje: { mediana: med(desdeAterrizaje), min: Math.min(...desdeAterrizaje), max: Math.max(...desdeAterrizaje) }, tipos: [...new Set(r.d.saltos.map(e => e.tipo))], errores: erroresDe(r.p, r.d) };
  log(JSON.stringify(informe['saltos disparo=caida']));
  await r.chrome.cerrar();
}

if (toca('saltos-carga')) {
  // Los saltos con la máquina cargada (10–CARGA ms de más por inferencia, como en caminata-carga).
  const v = verdad('saltos');
  const carga = Math.max(10, Number(process.env.CARGA) || 50);
  log('saltos con carga', carga);
  const r = await correr('saltos-carga', 'saltos', 'modelo=yolo11n-pose', 3 * v.cuadros / FPS + 1, async (p, cuando) => {
    if (cuando !== 'durante') return;
    await p.ev(`(() => { const m = prueba.esc._modelo; const orig = m.correr.bind(m);
      m.correr = async () => { const r = await orig(); await new Promise(ok => setTimeout(ok, 10 + ${carga - 10} * Math.random())); return r; }; })()`);
  });
  informe['saltos con carga'] = { carga, ...analizarSaltos(r.d, v, { tDesde: r.tDesde, tHasta: r.tHasta }), rendimiento: resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), errores: erroresDe(r.p, r.d) };
  log(JSON.stringify(informe['saltos con carga']));
  await r.chrome.cerrar();
}

if (toca('llamada')) {
  // Una persona de medio cuerpo EN la pantalla de atrás: no tiene que contar.
  const v = verdad('llamada');
  log('llamada');
  const r = await correr('llamada', 'llamada', '', 2 * v.cuadros / FPS, async (p, cuando) => {
    if (cuando === 'durante') await capturaEn(p, [78, 79, 80, 81], join(CAPT, 'llamada-pantalla.png'), 20000).catch(e => log(e.message));
  });
  const enPantalla = r.d.inferencias.filter(i => i.personas.some(p => p.x > 0.35 && p.x < 0.65)).length;
  const ids = new Set(r.d.inferencias.flatMap(i => i.personas.map(p => p.id)));
  informe.llamada = {
    inferencias: r.d.inferencias.length, inferenciasConLaDeLaPantalla: enPantalla, ids: [...ids],
    saltos: analizarSaltos(r.d, v, { tDesde: r.tDesde, tHasta: r.tHasta }),
    errores: erroresDe(r.p, r.d),
  };
  log(JSON.stringify(informe.llamada));
  await r.chrome.cerrar();
}

if (toca('bucle')) {
  // El bucle no puede depender de requestVideoFrameCallback: con rVFC normal, muerto (no llama
  // nunca), lento (4 Hz, lo que se vio de forma intermitente con el <video> fuera del DOM) y con la
  // página OCULTA (otra pestaña al frente; ahí rVFC y rAF quedan en 0), tiene que seguir a ~30
  // inferencias por segundo. La página oculta se prueba también SIN las banderas del lanzador que
  // apagan el freno de temporizadores de Chrome (el reloj del bucle es un Worker).
  const res = {};
  const casos = [['normal'], ['muerto'], ['lento'], ['oculta'], ['oculta-sin-banderas']];
  for (const [caso] of casos) {
    log('bucle', caso);
    const sinBanderas = caso === 'oculta-sin-banderas';
    const { chrome, p } = await abrir('saltos', 'modelo=yolo11n-pose', { sinBanderas });
    try {
      await listos(p);
      await sleep(1000);
      if (caso === 'muerto' || caso === 'lento') {
        await p.ev(`(() => { const v = prueba.esc.video; const orig = v.requestVideoFrameCallback.bind(v);
          prueba.esc._cancelarRvfc();
          if (${caso === 'muerto'}) v.requestVideoFrameCallback = () => 999999;
          else { let ult = 0; v.requestVideoFrameCallback = cb => orig((a, m) => { setTimeout(() => { ult = performance.now(); cb(performance.now(), m); }, Math.max(0, 250 - (performance.now() - ult))); }); }
          v.cancelVideoFrameCallback = () => {}; })()`);
      }
      let tab = null;
      if (caso.startsWith('oculta')) {
        tab = await fetch(`http://127.0.0.1:${chrome.puerto}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
        await fetch(`http://127.0.0.1:${chrome.puerto}/json/activate/${tab.id}`);
        await sleep(500);
      }
      const s = await serieBucle(p, 10);
      const d = await p.ev('({ vis: document.visibilityState, est: prueba.esc.estado, personas: prueba.esc.personas.length })');
      res[caso] = { ...s, visibilidad: d.vis, personas: d.personas, estado: `${d.est.camara}/${d.est.modelo}`, errores: erroresDe(p), avisos: avisosDe(p) };
      res[caso].ok = res[caso].infPorSeg.mediana >= 25 && d.personas === 2 && !res[caso].errores;
      if (tab) {
        // Vuelve a la vista: rVFC tiene que volver a tomar los cuadros.
        await fetch(`http://127.0.0.1:${chrome.puerto}/json/close/${tab.id}`);
        await fetch(`http://127.0.0.1:${chrome.puerto}/json/activate/${p.targetId}`);
        await sleep(1000);
        res[caso].alVolver = (await serieBucle(p, 4)).serie;
      }
    } catch (e) { res[caso] = { falla: e.message }; }
    log(caso, JSON.stringify(res[caso]));
    await chrome.cerrar();
  }
  informe.bucle = res;
}

if (toca('arranque')) {
  // Show.setConfig llama a esc.setConfig ANTES de esc.iniciar (apenas llega la config de la sala):
  // eso sólo tiene que guardar la config (ni cámara ni modelo). Después iniciar(cfg) arranca todo, y
  // un setConfig con la misma config (la sala la reparte cada vez que alguien cambia cualquier cosa)
  // no reabre la cámara ni recarga el modelo.
  log('arranque');
  const res = {};
  const { chrome, p } = await abrir('saltos', 'manual=1');
  try {
    const foto = () => p.ev('({ gum: prueba.gum, onnx: prueba.onnx, camara: prueba.esc.estado.camara, modelo: prueba.esc.estado.modelo, src: !!prueba.esc.video.srcObject, genCamara: prueba.esc._genCamara, genModelo: prueba.esc._genModelo, activo: prueba.esc.modeloActivo, personas: prueba.esc.personas.length, espejo: prueba.esc.cfg.camara.espejo })');
    await p.ev('prueba.setConfig({ camara: { espejo: true, xIzq: 0.05 } })');
    await sleep(2500);
    res.setConfigAntes = await foto();
    res.setConfigAntes.ok = res.setConfigAntes.gum === 0 && res.setConfigAntes.onnx === 0 && !res.setConfigAntes.src && res.setConfigAntes.espejo === true;
    // iniciar() sin argumento usa la guardada; acá, como Show, con la config completa.
    await p.ev('prueba.esc.iniciar(prueba.config)');
    await listos(p);
    await p.esperar('prueba.esc.personas.length === 2', 15000);
    res.iniciar = await foto();
    res.iniciar.ok = res.iniciar.gum === 1 && res.iniciar.onnx === 1 && res.iniciar.camara === 'ok' && res.iniciar.modelo === 'ok' && res.iniciar.espejo === true;
    // La misma config 20 veces (objetos nuevos, como los que manda la sala).
    await p.ev('(() => { for (let i = 0; i < 20; i++) prueba.esc.setConfig(JSON.parse(JSON.stringify(prueba.config))); })()');
    await sleep(2000);
    res.mismaConfig = await foto();
    res.mismaConfig.ok = res.mismaConfig.gum === 1 && res.mismaConfig.onnx === 1 && res.mismaConfig.genCamara === res.iniciar.genCamara && res.mismaConfig.genModelo === res.iniciar.genModelo && res.mismaConfig.personas === 2;
    // Un cambio que no es de cámara ni de modelo (umbral, espejo, calibración): al instante, sin reabrir.
    await p.ev('prueba.setConfig({ saltos: { umbral: 0.09 }, camara: { espejo: false, xIzq: 0 } })');
    await sleep(800);
    res.cambioMenor = await foto();
    res.cambioMenor.ok = res.cambioMenor.gum === 1 && res.cambioMenor.onnx === 1 && res.cambioMenor.espejo === false;
    // iniciar() otra vez (ya iniciado) = setConfig: tampoco reabre.
    await p.ev('prueba.esc.iniciar(prueba.config)');
    await sleep(800);
    res.iniciarDeNuevo = await foto();
    res.iniciarDeNuevo.ok = res.iniciarDeNuevo.gum === 1 && res.iniciarDeNuevo.onnx === 1;
    // Cambio de resolución: reabre la cámara (una vez) y sigue.
    await p.ev('prueba.setConfig({ camara: { ancho: 640, alto: 360 } })');
    await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.estado.ancho === 640', 20000);
    await p.esperar('prueba.esc.personas.length === 2', 15000);
    res.cambioResolucion = await foto();
    res.cambioResolucion.ok = res.cambioResolucion.gum === 2 && res.cambioResolucion.onnx === 1;
    // detener() y volver a iniciar.
    await p.ev('prueba.esc.detener()');
    await sleep(500);
    res.detenido = await foto();
    await p.ev('prueba.esc.iniciar(prueba.config)');
    await listos(p);
    await p.esperar('prueba.esc.personas.length === 2', 15000);
    res.reiniciado = await foto();
    res.reiniciado.ok = res.reiniciado.camara === 'ok' && res.reiniciado.modelo === 'ok' && res.reiniciado.personas === 2;
    res.errores = erroresDe(p, await datos(p));
    res.ok = ['setConfigAntes', 'iniciar', 'mismaConfig', 'cambioMenor', 'iniciarDeNuevo', 'cambioResolucion', 'reiniciado'].every(k => res[k].ok) && !res.errores;
  } catch (e) { res.falla = e.message; }
  informe.arranque = res;
  log(JSON.stringify(res));
  await chrome.cerrar();
}

if (toca('rendimiento')) {
  for (const [modelo, backend] of [['yolo11n-pose', 'webgpu'], ['yolo11s-pose', 'webgpu'], ['yolo11n-pose', 'wasm'], ['yolo11s-pose', 'wasm']]) {
    log('rendimiento', modelo, backend);
    const r = await correr('rendimiento', 'saltos', `modelo=${modelo}&backend=${backend}`, 12);
    // Bloqueo del hilo principal: sonda de MessageChannel durante 4 s.
    const bloqueo = await r.p.ev(`new Promise(res => {
      const ch = new MessageChannel(); let ult = performance.now(), n0 = prueba.esc.metricas.inferencias; const huecos = [];
      const t0 = performance.now();
      ch.port1.onmessage = () => { const a = performance.now(); if (a - ult > 1) huecos.push(a - ult); ult = a;
        if (a - t0 < 4000) ch.port2.postMessage(0); else { const n = prueba.esc.metricas.inferencias - n0; huecos.sort((x, y) => y - x);
          res({ porInferencia: +(huecos.reduce((x, y) => x + y, 0) / Math.max(1, n)).toFixed(2), max: +(huecos[0] ?? 0).toFixed(1), p99: +(huecos[Math.floor(huecos.length / 100)] ?? 0).toFixed(1) }); } };
      ch.port2.postMessage(0);
    })`);
    informe[`rendimiento ${modelo} ${backend}`] = { ...resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), bloqueoHiloMs: bloqueo, saltos: analizarSaltos(r.d, verdad('saltos'), { tDesde: r.tDesde, tHasta: r.tHasta }), errores: erroresDe(r.p, r.d) };
    log(JSON.stringify(informe[`rendimiento ${modelo} ${backend}`]));
    await r.chrome.cerrar();
  }
}

if (toca('banco')) {
  // La red sola, sin cámara (pruebas/escenario-banco.html): ms por corrida de cada modelo con WebGPU
  // (lo que usa el show) y con wasm (el respaldo sin GPU). Techo de inferencias por segundo = 1000/ms.
  log('banco');
  const chrome = await abrirChrome({ ancho: 800, alto: 600 });
  const p = await chrome.pagina(`${srv.base}/pruebas/escenario-banco.html?v=webgpu,wasm`, { anchoP: 800, altoP: 600 });
  try {
    await p.esperar('window.banco?.listo === true', 240000);
    const b = await p.ev('window.banco');
    delete b.listo;
    for (const k of Object.keys(b)) if (b[k]?.mediana) b[k].techoFps = Math.round(1000 / b[k].mediana);
    informe.banco = { ...b, errores: erroresDe(p) };
  } catch (e) { informe.banco = { falla: e.message }; }
  log(JSON.stringify(informe.banco));
  await chrome.cerrar();
}

if (toca('config')) {
  // Todo sobre el video de saltos: A quieta en x≈0.25, B en x≈0.75.
  log('config');
  const { chrome, p } = await abrir('saltos', '');
  const res = {};
  try {
    await listos(p);
    await p.esperar('prueba.esc.personas.length === 2', 20000);
    await sleep(500);
    const foto = () => p.ev('prueba.esc.personas.map(x => ({ id: x.id, x: x.x, xP: x.xPantalla, kp0: x.kp?.[0]?.[0], caja: x.caja }))');
    const antes = await foto();
    // Espejo: xPantalla y x se invierten, los ids siguen.
    await p.ev('prueba.setConfig({ camara: { espejo: true } })');
    await sleep(400);
    const espejo = await foto();
    await capturaEn(p, Array.from({ length: 400 }, (_, i) => i), join(CAPT, 'config-espejo.png')).catch(() => {});
    const miniEspejo = await p.ev('(() => { const u = prueba.esc.miniatura(320); return u && { largo: u.length, inicio: u.slice(0, 23) }; })()');
    res.espejo = {
      antes: antes.map(a => ({ id: a.id, xP: a.xP })), despues: espejo.map(a => ({ id: a.id, xP: a.xP })),
      ok: antes.length === 2 && espejo.length === 2 && antes.every(a => { const b = espejo.find(e => e.id === a.id); return b && Math.abs(b.xP - (1 - a.xP)) < 0.02 && Math.abs(b.caja.x0 - (1 - a.caja.x1)) < 0.02; }),
      miniatura: miniEspejo,
    };
    // Un salto con espejo: A (que ahora aparece a la derecha) tiene que dar snare.
    await p.ev('prueba.limpiar()');
    const tE0 = await p.ev('performance.now()');
    await sleep(14000);
    const dE = await datos(p);
    res.espejo.saltos = analizarSaltos(dE, verdad('saltos'), { tDesde: tE0, tHasta: await p.ev('performance.now()'), invertidoPorEspejo: true });
    await p.ev('prueba.setConfig({ camara: { espejo: false } })');

    // Calibración: xIzq 0.1, xDer 0.6 → A (0.25) ≈ 0.3, B (0.75) ≈ 1.3.
    await p.ev('prueba.setConfig({ camara: { xIzq: 0.1, xDer: 0.6 } })');
    await sleep(300);
    const cal = await foto();
    res.calibracion = { personas: cal.map(a => ({ id: a.id, x: a.x, xP: a.xP, esperado: +((a.x - 0.1) / 0.5).toFixed(4) })), ok: cal.every(a => Math.abs(a.xP - (a.x - 0.1) / 0.5) < 0.005) && cal.some(a => a.xP > 1.2) };
    await p.ev('prueba.setConfig({ camara: { xIzq: 0, xDer: 1 } })');

    // División e invertir: con division 0.8 los dos dan bombo; con invertir, A da snare.
    await p.ev('prueba.setConfig({ saltos: { division: 0.8 } }); prueba.limpiar()');
    await sleep(7000);
    const ladosDiv = await p.ev('[...new Set(prueba.saltos.map(s => s.lado))]');
    await p.ev('prueba.setConfig({ saltos: { division: 0.5, invertir: true } }); prueba.limpiar()');
    await sleep(7000);
    const ladosInv = await p.ev('prueba.saltos.map(s => ({ x: s.xPantalla, lado: s.lado }))');
    await p.ev('prueba.setConfig({ saltos: { invertir: false } })');
    res.lados = { 'division 0.8': ladosDiv, invertir: ladosInv, ok: ladosDiv.length === 1 && ladosDiv[0] === 'bombo' && ladosInv.length > 0 && ladosInv.every(s => (s.x < 0.5) === (s.lado === 'snare')) };

    // Umbral: con 0.6 no salta nadie; de vuelta a 0.07, sí.
    await p.ev('prueba.setConfig({ saltos: { umbral: 0.6 } }); prueba.limpiar()');
    await sleep(6000);
    const conUmbralAlto = await p.ev('prueba.saltos.length');
    await p.ev('prueba.setConfig({ saltos: { umbral: 0.07 } }); prueba.limpiar()');
    await sleep(6000);
    const conUmbralNormal = await p.ev('prueba.saltos.length');
    res.umbral = { 'saltos en 6 s con umbral 0.6': conUmbralAlto, 'saltos en 6 s con umbral 0.07': conUmbralNormal, ok: conUmbralAlto === 0 && conUmbralNormal >= 3 };

    // Cambio de modelo en vivo: n → s → n sin cortar la detección ni los ids.
    const ids0 = (await foto()).map(a => a.id).join(',');
    await p.ev('prueba.limpiar(); prueba.setConfig({ camara: { modelo: "yolo11s-pose" } })');
    const tCambio = await p.ev('performance.now()');
    const estados = [];
    for (let i = 0; i < 40; i++) {
      estados.push(await p.ev('({ m: prueba.esc.estado.modelo, a: prueba.esc.modeloActivo, n: prueba.esc.personas.length, b: prueba.esc.estado.backend })'));
      if (estados.at(-1).a === 'yolo11s-pose') break;
      await sleep(100);
    }
    await sleep(2000);
    const infs = await p.ev('prueba.inferencias.map(i => i.ahora)');
    let hueco = 0; for (let i = 1; i < infs.length; i++) hueco = Math.max(hueco, infs[i] - infs[i - 1]);
    const ids1 = (await foto()).map(a => a.id).join(',');
    const s1 = await p.ev('({ ...prueba.esc.estado, activo: prueba.esc.modeloActivo })');
    await p.ev('prueba.setConfig({ camara: { modelo: "yolo11n-pose" } })');
    await p.esperar('prueba.esc.modeloActivo === "yolo11n-pose"', 30000);
    res.modeloEnVivo = {
      estadosDuranteLaCarga: [...new Set(estados.map(e => `${e.m}/${e.a}/${e.n}p`))],
      msHastaCambiar: +((await p.ev('performance.now()')) - tCambio).toFixed(0),
      huecoMaximoEntreInferenciasMs: +hueco.toFixed(1),
      estadoConS: s1, idsAntes: ids0, idsDespues: ids1,
      ok: s1.activo === 'yolo11s-pose' && s1.modelo === 'ok' && ids0 === ids1 && hueco < 400,
    };
    // Modelo que no existe: sigue el anterior y avisa.
    await p.ev('prueba.setConfig({ camara: { modelo: "no-existe" } })');
    await p.esperar('prueba.esc.estado.modeloError', 15000);
    res.modeloInexistente = await p.ev('({ ...prueba.esc.estado, activo: prueba.esc.modeloActivo, personas: prueba.esc.personas.length })');
    res.modeloInexistente.ok = res.modeloInexistente.modelo === 'ok' && res.modeloInexistente.activo === 'yolo11n-pose' && res.modeloInexistente.personas === 2;
    await p.ev('prueba.setConfig({ camara: { modelo: "yolo11n-pose" } })');
    await p.esperar('prueba.esc.estado.modelo === "ok" && !prueba.esc.estado.modeloError', 30000);

    // Confianza alta: nadie (0.99); las pistas que ya estaban siguen un rato con detecciones flojas
    // (≥ 0.6·confianza, hasta 3 s) y se van. Vuelve.
    await p.ev('prueba.setConfig({ camara: { confianza: 0.99 } })');
    await sleep(4500);
    const conf99 = await p.ev('prueba.esc.personas.length');
    await p.ev('prueba.setConfig({ camara: { confianza: 0.35 } })');
    await sleep(1500);
    const conf35 = await p.ev('prueba.esc.personas.length');
    res.confianza = { 'personas con 0.99': conf99, 'personas con 0.35': conf35, ok: conf99 === 0 && conf35 === 2 };

    // pisoMin por encima de los pies: nadie; alturaMin enorme: nadie.
    await p.ev('prueba.setConfig({ camara: { pisoMin: 0.95 } })');
    await sleep(500);
    const piso = await p.ev('prueba.esc.personas.length');
    await p.ev('prueba.setConfig({ camara: { pisoMin: 0, alturaMin: 0.9 } })');
    await sleep(500);
    const altura = await p.ev('prueba.esc.personas.length');
    await p.ev('prueba.setConfig({ camara: { alturaMin: 0.12 } })');
    await sleep(800);
    const vuelta = await p.ev('prueba.esc.personas.length');
    res.filtros = { 'personas con pisoMin 0.95': piso, 'personas con alturaMin 0.9': altura, 'personas de vuelta': vuelta, ok: piso === 0 && altura === 0 && vuelta === 2 };

    // Resolución en vivo: reabre la cámara.
    await p.ev('prueba.setConfig({ camara: { ancho: 640, alto: 360 } })');
    await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.estado.ancho === 640', 20000).catch(() => {});
    await sleep(1500);
    res.resolucion = await p.ev('({ camara: prueba.esc.estado.camara, ancho: prueba.esc.estado.ancho, alto: prueba.esc.estado.alto, personas: prueba.esc.personas.length })');
    res.resolucion.ok = res.resolucion.camara === 'ok' && res.resolucion.ancho === 640 && res.resolucion.personas === 2;
    await p.ev('prueba.setConfig({ camara: { ancho: 1280, alto: 720 } })');
    await p.esperar('prueba.esc.estado.ancho === 1280', 20000).catch(() => {});

    res.camaras = await p.ev('prueba.esc.camaras()');
    res.miniatura = await p.ev('(() => { const u = prueba.esc.miniatura(); const i = new Image(); return new Promise(r => { i.onload = () => r({ ancho: i.width, alto: i.height, kb: +(u.length * 0.75 / 1024).toFixed(1) }); i.src = u; }); })()');
    res.errores = erroresDe(p, await datos(p));
  } catch (e) {
    res.falla = e.message;
  }
  informe.config = res;
  log(JSON.stringify(res));
  await chrome.cerrar();
}

if (toca('fallas')) {
  const res = {};
  // Cámara inexistente: estado 'error' con un mensaje claro, sin excepciones; al volver a la de
  // siempre, anda.
  log('fallas');
  {
    const { chrome, p } = await abrir('saltos', 'deviceId=no-existe-esta-camara');
    try {
      await p.esperar('prueba.esc.estado.camara === "error"', 30000);
      await sleep(4000);    // que pase al menos un reintento
      res.sinCamara = await p.ev('({ ...prueba.esc.estado, personas: prueba.esc.personas.length, miniatura: prueba.esc.miniatura() })');
      await p.ev('prueba.setConfig({ camara: { deviceId: "" } })');
      await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.personas.length === 2', 30000);
      res.sinCamara.recupera = true;
      // Cámara que se desconecta (evento 'ended' de la pista): error y reconexión sola.
      await p.ev('prueba.esc._stream.getVideoTracks()[0].dispatchEvent(new Event("ended"))');
      await sleep(300);
      res.desconexion = { durante: await p.ev('({ camara: prueba.esc.estado.camara, error: prueba.esc.estado.camaraError, personas: prueba.esc.personas.length })') };
      await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.personas.length > 0', 20000);
      res.desconexion.reconecta = true;
      // Video pausado (no debería pasar): la vigilancia lo vuelve a poner en marcha sola.
      await p.ev('prueba.esc.video.pause()');
      await sleep(1500);
      res.pausa = await p.ev('({ pausado: prueba.esc.video.paused, camara: prueba.esc.estado.camara, personas: prueba.esc.personas.length })');
      res.pausa.ok = !res.pausa.pausado && res.pausa.camara === 'ok';
      // Cámara trabada (deja de mandar cuadros sin avisar): se detecta y se reabre.
      await p.ev(`(() => { const c = document.createElement('canvas'); c.width = c.height = 16; c.getContext('2d').fillRect(0, 0, 16, 16); prueba.esc.video.srcObject = c.captureStream(0); })()`);
      await p.esperar('prueba.esc.estado.camara === "error"', 8000);
      res.trabada = { durante: await p.ev('prueba.esc.estado.camaraError') };
      await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.personas.length > 0', 20000);
      res.trabada.reabre = true;
      // Inferencia que falla 3 veces: se recarga el modelo y sigue.
      await p.ev(`(() => { const m = prueba.esc._modelo; const orig = m.correr.bind(m); let n = 0; m.correr = () => (n++ < 3 ? Promise.reject(new Error('falla simulada')) : orig()); })()`);
      await p.esperar('prueba.esc.metricas.recargas >= 1', 10000);
      await p.esperar('prueba.esc.estado.modelo === "ok" && prueba.esc.personas.length > 0 && !prueba.esc.estado.modeloError', 30000);
      res.inferenciaFalla = { recargas: await p.ev('prueba.esc.metricas.recargas'), backend: await p.ev('prueba.esc.estado.backend'), ok: true };
      // Inferencia colgada (la GPU no vuelve): a los 5 s de arrancar se abandona y se recarga (la
      // carga nueva espera que la cola de ORT la suelte: 8 s).
      await p.ev(`(() => { const m = prueba.esc._modelo; m.sesion.run = () => new Promise(() => {}); })()`);
      await p.esperar('prueba.esc.metricas.recargas >= 2', 12000);
      await p.esperar('prueba.esc.estado.modelo === "ok" && prueba.esc.personas.length > 0', 30000);
      res.inferenciaColgada = { recargas: await p.ev('prueba.esc.metricas.recargas'), backend: await p.ev('prueba.esc.estado.backend'), ok: true };
      // detener(): todo quieto, sin excepciones, sin reloj ni rVFC.
      await p.ev('prueba.esc.detener()');
      await sleep(600);
      res.detener = await p.ev('({ ...prueba.esc.estado, personas: prueba.esc.personas.length, srcObject: !!prueba.esc.video.srcObject, reloj: !!prueba.esc._reloj, rvfc: prueba.esc._rvfc })');
      res.errores = erroresDe(p, await datos(p));
      await p.captura(join(CAPT, 'fallas-final.png'));
    } catch (e) { res.falla = e.message; res.estado = await p.ev('prueba.esc.estado').catch(() => null); }
    await chrome.cerrar();
  }
  informe.fallas = res;
  log(JSON.stringify(res));
}

// ── v3 (la escaleta): cruce, la llamada en la pantalla, exposición ─────────────────────────────

const calib = v => `xIzq=${v.calibracion.xIzq}&xDer=${v.calibracion.xDer}&yArriba=${v.calibracion.yArriba}&yAbajo=${v.calibracion.yAbajo}`;
const cargar = (p, carga) => p.ev(`(() => { const m = prueba.esc._modelo; const orig = m.correr.bind(m);
  m.correr = async () => { const r = await orig(); await new Promise(ok => setTimeout(ok, 10 + ${carga - 10} * Math.random())); return r; }; })()`);

// (d) cruce: los pasos 4–11 (P1 entra por la izquierda, P2 por la derecha, se enfrentan quietos 2 s y
// se cruzan; después saltan). Se mide: intercambios y cambios de id (meta 0), orden de los ids durante
// los enfrentados, fantasmas por los cambios de brillo de la pantalla (meta 0) y los aterrizajes
// (disparo 'caida', como en el show) contra la verdad, con su latencia.
//   cruce-s: con yolo11s · cruce-igual: sin colores (dos performers vestidos igual) · cruce-carga:
//   10–CARGA ms de más por inferencia (≈ 20 inferencias por segundo).
for (const [caso, modelo, extra] of [
  ['cruce', 'yolo11n-pose', ''], ['cruce-s', 'yolo11s-pose', ''],
  ['cruce-igual', 'yolo11n-pose', '&sinApariencia=1'], ['cruce-carga', 'yolo11n-pose', ''],
]) {
  if (!partes.includes(caso) && !(caso === 'cruce' && !partes.length)) continue;
  const v = verdad('cruce');
  log(caso, modelo, `${PASADAS} pasadas`);
  const r = await correr(caso, 'cruce', `modelo=${modelo}&${calib(v)}&disparo=caida&dets=1${extra}`, PASADAS * v.cuadros / FPS + 3, async (p, cuando) => {
    if (cuando !== 'durante') return;
    if (caso === 'cruce-carga') await cargar(p, Math.max(10, Number(process.env.CARGA) || 50));
    if (caso === 'cruce') {
      await capturaEn(p, [525, 526, 527, 528], join(CAPT, 'cruce-enfrentados.png'), 45000).catch(e => log(e.message));
      await capturaEn(p, [570, 571, 572, 573], join(CAPT, 'cruce-cruzando.png'), 45000).catch(e => log(e.message));
      await capturaEn(p, [697, 698, 699, 700], join(CAPT, 'cruce-salto.png'), 45000).catch(e => log(e.message));
    }
  });
  const a = analizarCruce(r.d, v);
  const sal = analizarSaltosV3(r.d, v, { tDesde: r.tDesde, tHasta: r.tHasta, momento: 'aterrizaje' });
  const errores = erroresDe(r.p, r.d);
  informe[caso] = { modelo, ...a, saltos: sal, rendimiento: resumenRendimiento(r.d, (r.tHasta - r.tDesde) / 1000), errores, avisos: avisosDe(r.p) };
  informe[caso].ok = a.ok && sal.ok && !errores;
  writeFileSync(join(CAPT, `dets-${caso}.json`), JSON.stringify({ video: 'cruce', saltos: r.d.saltos, presentados: r.d.presentados, inferencias: r.d.inferencias }));
  const c = informe[caso];
  log(JSON.stringify({ ok: c.ok, pasadas: c.pasadas, intercambios: c.intercambios, cambios: c.cambios, fantasmas: c.fantasmas, enfrentados: c.enfrentados, cruce: c.cruce, cobertura: c.cobertura,
    saltos: { verdaderos: sal.verdaderos, detectados: sal.detectados, falsos: sal.falsos, ladoMal: sal.ladoEquivocado, latenciaMs: sal.latenciaMs, cuadros: sal.cuadrosDespues, perdidos: sal.perdidos, falsosDetalle: sal.falsosDetalle },
    infPorSeg: c.rendimiento.inferenciasPorSeg, errores }));
  await r.chrome.cerrar();
}

// (e) la llamada EN la pantalla: con la zona ignorada (la ventana, en norm de pantalla, como la pasa
// Show), la persona de la llamada no aparece nunca entre las personas y los performers sí (también P1
// parado delante de la ventana, y sus saltos); sin zona, la de la llamada SÍ aparece (si no, la prueba
// no probaría nada). 'en vivo': se pone la zona a mitad de camino (como cuando se abre la llamada).
if (toca('pantalla')) {
  const v = verdad('pantalla');
  const zona = v.ventana.pantalla.join(',');
  for (const [caso, extra] of [['con zona', `&zona=${zona}`], ['sin zona', '']]) {
    log('pantalla', caso);
    const r = await correr(`pantalla ${caso}`, 'pantalla', `modelo=yolo11n-pose&${calib(v)}&disparo=caida&dets=1${extra}`, PASADAS * v.cuadros / FPS + 2, async (p, cuando) => {
      if (cuando === 'durante') await capturaEn(p, [440, 441, 442, 443], join(CAPT, `pantalla-${caso.replace(' ', '-')}.png`), 30000).catch(e => log(e.message));
      if (cuando === 'final') return p.ev('({ zonasIgnoradas: prueba.esc.estado.zonasIgnoradas, descartadas: prueba.esc.estado.descartadas })');
    });
    const a = analizarPantalla(r.d, v);
    const sal = analizarSaltosV3(r.d, v, { tDesde: r.tDesde, tHasta: r.tHasta, momento: 'aterrizaje' });
    informe[`pantalla ${caso}`] = { ...a, saltos: sal, estadoFinal: r.fin, errores: erroresDe(r.p, r.d), avisos: avisosDe(r.p) };
    writeFileSync(join(CAPT, `dets-pantalla-${caso.replace(' ', '-')}.json`), JSON.stringify({ video: 'pantalla', zona: extra ? v.ventana.pantalla : null, saltos: r.d.saltos, presentados: r.d.presentados, inferencias: r.d.inferencias }));
    log(JSON.stringify({ caso, conLlamante: a.conLlamante, fraccion: a.fraccionConLlamante, ids: a.idsLlamante, cobertura: a.cobertura, delante: a.delante, cambios: a.cambios.length, fantasmas: a.fantasmas, descartadas: a.descartadasMedia,
      saltos: { verdaderos: sal.verdaderos, detectados: sal.detectados, falsos: sal.falsos, perdidos: sal.perdidos, latenciaMs: sal.latenciaMs } }));
    await r.chrome.cerrar();
  }
  // En vivo: 6 s sin zona (la de la llamada tiene su pista), se pone la zona: su pista se va en < 1 s
  // y no vuelve; los ids de P1 y P2 no cambian. A los 9 s se apaga camara.ignorarLlamada (no se
  // descarta nada aunque la zona siga puesta) y a los 13 s se vuelve a prender; a los 17 s se saca la
  // zona. (Que la de la llamada vuelva a APARECER sin zona depende de en qué parte del video esté: de
  // cerca, sin piernas a la vista, no crea pista; por eso con el interruptor se mira el contador de
  // descartadas.)
  {
    log('pantalla en vivo');
    const r = await correr('pantalla en vivo', 'pantalla', `modelo=yolo11n-pose&${calib(v)}&disparo=caida`, 20, async (p, cuando) => {
      if (cuando !== 'durante') return null;
      await sleep(6000);
      const tPone = await p.ev(`(() => { prueba.esc.setZonasIgnoradas([{ x0: ${v.ventana.pantalla[0]}, y0: ${v.ventana.pantalla[1]}, x1: ${v.ventana.pantalla[2]}, y1: ${v.ventana.pantalla[3]} }]); return performance.now(); })()`);
      await sleep(3000);
      const tApaga = await p.ev('(() => { prueba.setConfig({ camara: { ignorarLlamada: false } }); return performance.now(); })()');
      const zonasApagado = await p.ev('prueba.esc.estado.zonasIgnoradas.length');
      await sleep(4000);
      const tPrende = await p.ev('(() => { prueba.setConfig({ camara: { ignorarLlamada: true } }); return performance.now(); })()');
      await sleep(4000);
      const tSaca = await p.ev('(() => { prueba.esc.setZonasIgnoradas([]); return performance.now(); })()');
      return { tPone, tApaga, tPrende, tSaca, zonasApagado };
    });
    const { tPone, tApaga, tPrende, tSaca, zonasApagado } = r.extra;
    const filtro = (a, b) => r.d.inferencias.filter(i => i.ahora >= a && i.ahora < b);
    const tramo = (a, b) => analizarPantalla({ ...r.d, inferencias: filtro(a, b) }, v);
    const antes = tramo(0, tPone), despues = tramo(tPone + 1000, tApaga), conInterruptor = tramo(tPrende + 1000, tSaca);
    const conL = filtro(tPone, tApaga).filter(i => analizarPantalla({ inferencias: [i] }, v).conLlamante);
    const idsTodo = analizarPantalla({ ...r.d, inferencias: filtro(0, tSaca) }, v);
    const descartadas = (a, b) => filtro(a, b).reduce((n, i) => n + (i.descartadas ?? 0), 0);
    informe['pantalla en vivo'] = {
      antes: { conLlamante: antes.conLlamante, inferencias: antes.inferencias, descartadas: descartadas(0, tPone) },
      despues: { conLlamante: despues.conLlamante, inferencias: despues.inferencias, cobertura: despues.cobertura, descartadas: descartadas(tPone, tApaga) },
      msHastaQueSeVa: conL.length ? +(conL.at(-1).ahora - tPone).toFixed(0) : 0,
      ignorarLlamadaApagado: { zonasEnEstado: zonasApagado, descartadas: descartadas(tApaga + 100, tPrende) },
      ignorarLlamadaPrendido: { conLlamante: conInterruptor.conLlamante, descartadas: descartadas(tPrende + 100, tSaca) },
      sinZona: { descartadas: descartadas(tSaca + 100, Infinity) },
      cambiosDeIdP1P2: idsTodo.cambios,
      errores: erroresDe(r.p, r.d),
    };
    log(JSON.stringify(informe['pantalla en vivo']));
    await r.chrome.cerrar();
  }
  const con = informe['pantalla con zona'], sin = informe['pantalla sin zona'], vivo = informe['pantalla en vivo'];
  informe.pantalla = {
    ok: con.conLlamante === 0 && con.delante.fraccion >= 0.95 && con.cobertura.P1 >= 0.95 && con.cobertura.P2 >= 0.95 && con.saltos.ok && !con.errores
      && sin.conLlamante > 0 && vivo.antes.conLlamante > 0 && vivo.despues.conLlamante === 0 && vivo.msHastaQueSeVa < 1200 && !vivo.cambiosDeIdP1P2.length
      && vivo.ignorarLlamadaApagado.zonasEnEstado === 0 && vivo.ignorarLlamadaApagado.descartadas === 0 && vivo.ignorarLlamadaPrendido.descartadas > 0
      && vivo.ignorarLlamadaPrendido.conLlamante === 0 && vivo.sinZona.descartadas === 0,
  };
  log('pantalla ok:', informe.pantalla.ok);
}

// (f) exposición: 'fija' con la cámara falsa de patrón de Chrome (tiene exposureMode manual/continuous
// y exposureTime), con la de archivo (no tiene controles: 'no-soportada') y con cámaras simuladas que
// ignoran o rechazan la restricción.
if (toca('exposicion')) {
  const res = {};
  const espiar = p => p.ev(`(() => { window.__ac = []; const o = MediaStreamTrack.prototype.applyConstraints;
    MediaStreamTrack.prototype.applyConstraints = function (c) { __ac.push(JSON.stringify(c)); return o.call(this, c); }; })()`);
  const foto = p => p.ev(`(() => { const t = prueba.esc._stream?.getVideoTracks()[0]; const s = t?.getSettings() ?? {};
    return { estado: prueba.esc.estado.exposicion, modo: s.exposureMode ?? null, tiempo: s.exposureTime ?? null, restricciones: __ac.slice(), camara: prueba.esc.estado.camara, ancho: prueba.esc.estado.ancho }; })()`);
  log('exposicion: cámara de patrón');
  {
    const { chrome, p } = await abrir(null, 'modelo=yolo11n-pose');
    try {
      await p.esperar('prueba.esc.estado.camara === "ok"', 30000);
      await espiar(p);
      await sleep(1500);
      res.auto = await foto(p);
      res.auto.ok = res.auto.estado === 'auto' && res.auto.restricciones.length === 0;
      // La automática "dejó" la exposición en 80: al pedir 'fija' se traba ESE valor.
      await p.ev(`(async () => { const t = prueba.esc._stream.getVideoTracks()[0]; await t.applyConstraints({ advanced: [{ exposureMode: 'manual', exposureTime: 80 }] });
        await t.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] }); __ac.length = 0; })()`);
      await p.ev('prueba.setConfig({ camara: { exposicion: "fija" } })');
      await p.esperar('prueba.esc.estado.exposicion === "fija"', 5000);
      res.fija = await foto(p);
      res.fija.ok = res.fija.modo === 'manual' && res.fija.tiempo === 80;
      // Reabrir la cámara (cambio de resolución): se vuelve a trabar sola, con el MISMO tiempo.
      await p.ev('__ac.length = 0; prueba.setConfig({ camara: { ancho: 640, alto: 360 } })');
      await p.esperar('prueba.esc.estado.camara === "ok" && prueba.esc.estado.ancho === 640', 20000);
      await p.esperar('prueba.esc.estado.exposicion === "fija" && prueba.esc._stream.getVideoTracks()[0].getSettings().exposureTime === 80', 5000).catch(() => {});
      res.reabierta = await foto(p);
      res.reabierta.ok = res.reabierta.estado === 'fija' && res.reabierta.modo === 'manual' && res.reabierta.tiempo === 80 && res.reabierta.restricciones.length >= 1;
      // La cámara se desconecta ('ended') y vuelve: también.
      await p.ev('__ac.length = 0; prueba.esc._stream.getVideoTracks()[0].dispatchEvent(new Event("ended"))');
      await p.esperar('prueba.esc.estado.camara === "error"', 3000);
      await p.esperar('prueba.esc.estado.camara === "ok"', 20000);
      await p.esperar('prueba.esc.estado.exposicion === "fija" && prueba.esc._stream.getVideoTracks()[0].getSettings().exposureTime === 80', 5000).catch(() => {});
      res.reconectada = await foto(p);
      res.reconectada.ok = res.reconectada.estado === 'fija' && res.reconectada.tiempo === 80;
      // Se RECARGA la salida (la cámara falsa vuelve a sus valores de fábrica): se repone el 80 guardado
      // (no se traba lo que diga la automática con la pantalla en negro), y 'auto' después de recargar
      // sí la devuelve a continua (el módulo recuerda que la trabó él).
      await p.send('Page.navigate', { url: `${PAGINA}?modelo=yolo11n-pose&exposicion=fija` });
      await sleep(300);
      await p.esperar('window.prueba?.listo === true', 60000);
      await p.esperar('prueba.esc.estado.camara === "ok"', 30000);
      await espiar(p);
      const tOk = await p.ev('performance.now()');
      await p.esperar('prueba.esc.estado.exposicion === "fija" && prueba.esc._stream.getVideoTracks()[0].getSettings().exposureTime === 80', 5000).catch(() => {});
      res.recargada = await foto(p);
      res.recargada.ms = Math.round(await p.ev('performance.now()') - tOk);
      res.recargada.ok = res.recargada.estado === 'fija' && res.recargada.modo === 'manual' && res.recargada.tiempo === 80;
      // De vuelta a 'auto': la cámara vuelve a continua.
      await p.ev('__ac.length = 0; prueba.setConfig({ camara: { exposicion: "auto" } })');
      await p.esperar('prueba.esc.estado.exposicion === "auto"', 5000);
      await sleep(300);
      res.vueltaAuto = await foto(p);
      // La cámara falsa de Chrome acepta 'continuous' pero sigue diciendo 'manual' en getSettings: lo
      // que se puede verificar es que se pidió.
      res.vueltaAuto.ok = res.vueltaAuto.estado === 'auto' && res.vueltaAuto.restricciones.some(r => r.includes('"exposureMode":"continuous"'));
      res.patronErrores = erroresDe(p);
    } catch (e) { res.falla = e.message; }
    await chrome.cerrar();
  }
  log('exposicion: cámara de archivo y simuladas');
  {
    const { chrome, p } = await abrir('saltos', 'modelo=yolo11n-pose&exposicion=fija');
    try {
      await listos(p);
      await p.esperar('prueba.esc.estado.exposicion === "no-soportada"', 5000).catch(() => {});
      await espiar(p);
      await p.esperar('prueba.esc.personas.length === 2', 15000).catch(() => {});
      res.archivo = await foto(p);
      res.archivo.personas = await p.ev('prueba.esc.personas.length');
      res.archivo.ok = res.archivo.estado === 'no-soportada' && res.archivo.personas === 2;
      // Una cámara que dice tener exposición manual pero ignora la restricción (sigue en continua).
      await p.ev(`(() => { const P = MediaStreamTrack.prototype; const gc = P.getCapabilities, gs = P.getSettings;
        P.getCapabilities = function () { return { ...gc.call(this), exposureMode: ['manual', 'continuous'], exposureTime: { min: 1, max: 1000 } }; };
        P.getSettings = function () { return { ...gs.call(this), exposureMode: 'continuous', exposureTime: 333 }; };
        P.applyConstraints = function (c) { __ac.push(JSON.stringify(c)); return Promise.resolve(); }; })()`);
      await p.ev('prueba.setConfig({ camara: { exposicion: "auto" } }); prueba.setConfig({ camara: { exposicion: "fija" } })');
      await sleep(600);
      res.ignora = await foto(p);
      res.ignora.ok = res.ignora.estado === 'no-soportada' && res.ignora.restricciones.some(r => r.includes('"exposureTime":333'));
      // Una que la rechaza.
      await p.ev(`(() => { MediaStreamTrack.prototype.applyConstraints = function (c) { __ac.push(JSON.stringify(c)); return Promise.reject(Object.assign(new Error('no'), { name: 'OverconstrainedError' })); }; })()`);
      await p.ev('prueba.setConfig({ camara: { exposicion: "auto" } }); prueba.setConfig({ camara: { exposicion: "fija" } })');
      await sleep(600);
      res.rechaza = await foto(p);
      res.rechaza.personas = await p.ev('prueba.esc.personas.length');
      res.rechaza.ok = res.rechaza.estado === 'no-soportada' && res.rechaza.camara === 'ok' && res.rechaza.personas === 2;
      res.archivoErrores = erroresDe(p);
    } catch (e) { res.falla2 = e.message; }
    await chrome.cerrar();
  }
  res.ok = ['auto', 'fija', 'reabierta', 'reconectada', 'recargada', 'vueltaAuto', 'archivo', 'ignora', 'rechaza'].every(k => res[k]?.ok) && !res.patronErrores && !res.archivoErrores;
  informe.exposicion = res;
  log(JSON.stringify(res));
}

const ruta = join(CAPT, partes.length ? `informe-${partes.join('-')}.json` : 'informe.json');
writeFileSync(ruta, JSON.stringify(informe, null, 2));
log('informe →', ruta);
await srv.bajar();
