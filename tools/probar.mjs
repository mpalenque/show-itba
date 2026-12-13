// PRUEBA DE PUNTA A PUNTA del show ITBA v3 (la escaleta), sin cámara, controlador ni personas reales:
//   · servidor AISLADO en el 5240 (tools/botonera-servidor.mjs: no toca config.local.json ni el 5190),
//   · la SALIDA real (index.html) en Chrome sin ventana a 1920×1080, con una CÁMARA FALSA hecha de un
//     video (tools/medios/cruce.y4m: la coreografía de los pasos 4–11, verdad en cruce.json),
//   · una BOTONERA simulada por la sala (clienteSala) que manda config, escenas y acciones,
//   · un CONTROLADOR MIDI simulado: navigator.requestMIDIAccess falso inyectado antes de cargar la
//     página (Page.addScriptToEvaluateOnNewDocument) con una entrada que la prueba dispara, y
//     navigator.permissions.query({name:'midi'}) → 'granted',
//   · un "micrófono" en la salida de audio (analizadores L/R detrás del limitador) para medir lo que
//     de verdad suena por cada parlante.
// Afirma cada paso con números y saca capturas de los momentos clave en capturas/e2e-v3/.
//
//   node tools/probar.mjs                     todas las pasadas (escaleta, medios, pantalla, pages)
//   node tools/probar.mjs --solo escaleta     una sola: escaleta | pantalla | pages
//   PUERTO=5240 PUERTO_PAGES=5241             (por defecto)
//
// Pasada "escaleta" (cruce.y4m): 0 → 1 (la línea se despliega; el CC del fader mueve la altura y el
//   tono; la nota asignada dispara la escena 2) → 2 (con el video: A entra por la izquierda, llega al
//   otro lado y vuelve; B entra por la derecha; una sola línea en el contacto; cruce → mezcla →
//   silencio; los saltos suenan con trasMezcla del lado correcto y con su color de flash) → 3 → 4
//   (ring ringSeg y la llamada se abre sobre la mezcla; maracas con el video de una mano, fuente
//   'archivo') → 5 (quiebre → apagón: fundido 1, audio apagado, nada suena) → 0 → 1. Después, los
//   medios del equipo (videos agua/fuego y sonidos m4a) en territorios, contacto, superposición y
//   mezcla, y los fps a 1920×1080.
// Pasada "pantalla" (pantalla.y4m, salida 3:2): la persona de la llamada que se ve EN la pantalla no
//   cuenta como persona con la llamada abierta (zona ignorada); una real que pasa delante sí.
// Pasada "pages": npm run build:pages a una carpeta temporal, servida estática en el 5241, salida +
//   botonera en el mismo Chrome (sala local): las escenas cambian y los videos/sonidos cargan.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';
import { servidorRender } from './render-servidor.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(RAIZ);
const PUERTO = Number(process.env.PUERTO ?? 5240);
const PUERTO_PAGES = Number(process.env.PUERTO_PAGES ?? 5241);
const args = process.argv.slice(2);
const solo = args.includes('--solo') ? args[args.indexOf('--solo') + 1] : null;
const OUT = join('capturas', 'e2e-v3');
mkdirSync(OUT, { recursive: true });
const VERDAD = JSON.parse(readFileSync('tools/medios/cruce.json', 'utf8'));
const MANO = ['pruebas/medios/llamada-mano.mp4'].find(f => existsSync(f)) ?? null;

// ── Afirmaciones e informe ─────────────────────────────────────────────────────────────────────
const informe = { fecha: new Date().toISOString(), pasadas: {}, fallas: [], ok: 0 };
let pasadaActual = '';
const log = (...a) => console.log(...a);
function afirmar(cond, msg, dato) {
  const txt = dato === undefined ? msg : `${msg} — ${typeof dato === 'string' ? dato : JSON.stringify(dato)}`;
  (informe.pasadas[pasadaActual] ??= { afirmaciones: [] }).afirmaciones.push({ ok: !!cond, txt });
  if (cond) { informe.ok++; log(`  ✓ ${txt}`); } else { informe.fallas.push(`[${pasadaActual}] ${txt}`); log(`  ✗ ${txt}`); }
  return !!cond;
}
const anotar = (k, v) => { (informe.pasadas[pasadaActual] ??= { afirmaciones: [] })[k] = v; };
const f2 = v => (Number.isFinite(v) ? +v.toFixed(2) : v);
const f3 = v => (Number.isFinite(v) ? +v.toFixed(3) : v);

// ── Controlador MIDI falso (corre en la página antes que su código) ────────────────────────────
const MIDI_FALSO = `(() => {
  const entrada = { id: 'falso-1', name: 'Controlador de prueba', manufacturer: 'probar.mjs', type: 'input',
    state: 'connected', connection: 'open', onmidimessage: null, onstatechange: null,
    addEventListener() {}, removeEventListener() {}, open() { return Promise.resolve(this); }, close() { return Promise.resolve(this); } };
  const acceso = { inputs: new Map([[entrada.id, entrada]]), outputs: new Map(), sysexEnabled: false, onstatechange: null,
    addEventListener() {}, removeEventListener() {} };
  navigator.requestMIDIAccess = () => Promise.resolve(acceso);
  const consultar = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = d => (d && d.name === 'midi')
    ? Promise.resolve({ name: 'midi', state: 'granted', onchange: null, addEventListener() {}, removeEventListener() {} })
    : consultar(d);
  window.__midi = {
    enviar(bytes) { const e = { data: new Uint8Array(bytes), timeStamp: performance.now() }; try { entrada.onmidimessage && entrada.onmidimessage(e); } catch (x) { console.error(x); } },
    // El fader siguiendo una curva v(t) 0..127 durante seg s, un CC por cuadro (como uno de verdad
    // que manda sólo cuando cambia): devuelve lo que mandó, para comparar con la línea.
    barrido(seg, curva) {
      return new Promise(ok => {
        const t0 = performance.now(), hechos = []; let ult = -1;
        const paso = () => {
          const t = (performance.now() - t0) / 1000;
          if (t > seg) { ok(hechos); return; }
          const v = Math.max(0, Math.min(127, Math.round(curva(t))));
          if (v !== ult) { ult = v; this.enviar([0xB0, 7, v]); hechos.push([performance.now(), v]); }
          requestAnimationFrame(paso);
        };
        paso();
      });
    },
  };
})();`;

// ── Instrumentos en la salida (después de cargar) ──────────────────────────────────────────────
const INSTRUMENTAR = `(() => {
  if (window.__e2e) return 'ya';
  const E = window.__e2e = { flashes: [], grabarFlash: 0, traza: null, cuadros: [] };
  const r = itba.render, dib = r.dibujar.bind(r), cv = r.canvas;
  const chico = document.createElement('canvas'); chico.width = 960; chico.height = 540;
  const g = chico.getContext('2d', { willReadFrequently: true });
  let previo = null;
  r.dibujar = ev => {
    dib(ev);
    const ahora = performance.now();
    E.cuadros.push(ahora); if (E.cuadros.length > 4000) E.cuadros.splice(0, 2000);
    // Cada flash nuevo: su color (lo que manda Show) y, si se pide, el cuadro tal cual se dibujó
    // (leído en el mismo cuadro, antes de que se presente) con su color medio.
    if (ev.flash && !previo) {
      const reg = { t: ahora, color: ev.flash.color, escena: itba.show.escena };
      if (E.grabarFlash > 0) {
        try {
          g.drawImage(cv, 0, 0, 960, 540);
          const d = g.getImageData(0, 0, 960, 540).data; let R = 0, G = 0, B = 0;
          for (let i = 0; i < d.length; i += 16) { R += d[i]; G += d[i + 1]; B += d[i + 2]; }
          const n = d.length / 16; reg.rgb = [R / n, G / n, B / n].map(Math.round);
          reg.img = chico.toDataURL('image/jpeg', 0.9); E.grabarFlash--;
        } catch (e) { reg.error = String(e); }
      }
      E.flashes.push(reg);
    }
    previo = ev.flash;
    if (E.traza) E.traza.push({ t: ahora, alt: ev.horizontal.altura, desp: ev.horizontal.despliegue, fader: itba.midi.fader,
      hz: itba.audio.grave ? itba.audio.grave.tonoHz : null, ll: ev.llamada ? { abre: ev.llamada.abre, ring: ev.llamada.ring } : null });
  };
  // "Micrófono": analizadores L/R al final de la cadena (detrás del limitador y del apagón).
  const a = itba.audio, ctx = a.ctx, fin = a._seguro || a._apB || a._master;
  const sp = ctx.createChannelSplitter(2); fin.connect(sp);
  E.anL = ctx.createAnalyser(); E.anR = ctx.createAnalyser(); E.anL.fftSize = E.anR.fftSize = 4096;
  sp.connect(E.anL, 0); sp.connect(E.anR, 1);
  E.buf = new Float32Array(4096);
  E.db = () => [E.anL, E.anR].map(an => { an.getFloatTimeDomainData(E.buf); let s = 0; for (const v of E.buf) s += v * v; return Math.max(-120, 10 * Math.log10(s / E.buf.length + 1e-15)); });
  E.foto = () => {
    const s = itba.show.estado(), ev = itba.show.ultimoEv || {};
    return {
      escena: s.escena, base: s.base, h: s.horizontal, en: s.entrada, saltos: s.saltosActivos, final: s.final, midi: s.midi,
      sonido: s.sonido, llamada: { abierta: s.llamada.abierta, ring: s.llamada.ring, conectada: s.llamada.conectada, detalle: s.llamada.detalle },
      personas: (itba.esc.personas || []).filter(Boolean).map(p => ({ id: p.id, x: +(+p.xPantalla).toFixed(3), perdida: p.perdida })),
      zonas: (itba.esc.estado && itba.esc.estado.zonasIgnoradas || []).length, descartadas: itba.esc.estado && itba.esc.estado.descartadas,
      ev: { fundido: ev.fundido, quiebre: ev.quiebre, terr: ev.territorios, ll: ev.llamada ? { abre: ev.llamada.abre, ring: ev.llamada.ring } : null,
        flash: ev.flash, desp: ev.horizontal && ev.horizontal.despliegue, alt: ev.horizontal && ev.horizontal.altura },
      audio: { db: E.db(), apagado: a.apagado, son: a.sonido, hz: a.grave ? a.grave.tonoHz : null, pad: a.grave ? a.grave.nivelActual : null },
      manos: { modelo: itba.manos.estado && itba.manos.estado.modelo, n: (itba.manos.manos || []).length, son: itba.manos.sonajero },
      hud: document.getElementById('hud').hidden ? null : document.getElementById('hud').textContent.slice(0, 60),
    };
  };
  E.fps = (ms) => { const c = E.cuadros, fin = c[c.length - 1], ds = []; for (let i = c.length - 1; i > 0 && fin - c[i - 1] <= ms; i--) ds.push(c[i] - c[i - 1]);
    ds.sort((x, y) => x - y); const prom = ds.reduce((x, y) => x + y, 0) / ds.length;
    return { fps: +(1000 / prom).toFixed(2), p50: +ds[Math.floor(ds.length * 0.5)].toFixed(1), p95: +ds[Math.floor(ds.length * 0.95)].toFixed(1), max: +ds[ds.length - 1].toFixed(1),
      masDe20ms: +(ds.filter(d => d > 20).length / ds.length).toFixed(3), n: ds.length }; };
  return 'ok';
})()`;

// ── Servidor, botonera simulada y salida ───────────────────────────────────────────────────────
let srv = null;
async function servidor() { srv ??= await levantarServidor(PUERTO, { enlaces: ['pruebas'] }); return srv; }

async function botonera() {
  const ctl = await clienteSala('control', srv.base);
  ctl.eventos = [];
  ctl.desde = () => ctl.eventos.length;
  const oyente = setInterval(() => {
    while (ctl.recibidos.length) {
      const m = ctl.recibidos.shift();
      if (m.t === 'evento') ctl.eventos.push({ ...m, ts: Date.now() });
      if (m.t === 'estado') ctl.estado = m;
      if (m.t === 'config') ctl.config = m.config;
    }
  }, 10);
  const cerrar = ctl.cerrar;
  ctl.cerrar = () => { clearInterval(oyente); cerrar(); };
  ctl.escena = id => ctl.enviar({ t: 'escena', id });
  ctl.accion = (a, extra = {}) => ctl.enviar({ t: 'accion', a, ...extra });
  ctl.cfg = cambios => ctl.enviar({ t: 'config', cambios });
  ctl.avisos = desde => ctl.eventos.slice(desde).filter(e => e.tipo === 'aviso').map(e => e.texto);
  ctl.golpes = (desde, tipos = ['bombo', 'snare']) => ctl.eventos.slice(desde).filter(e => tipos.includes(e.tipo));
  return ctl;
}

async function salida(chrome, { ancho = 1920, alto = 1080 } = {}) {
  const p = await chrome.pagina(`${srv.base}/`, { anchoP: ancho, altoP: alto, antes: MIDI_FALSO });
  await p.esperar('window.itba?.show && window.itba.enlace?.conectado', 30000);
  // El panel (HUD) queda PRENDIDO toda la prueba (así se prueba que no tira errores con el estado v3)
  // pero invisible para las capturas.
  await p.ev("document.getElementById('hud').style.opacity = '0'");
  await p.esperar("itba.audio.ctx && itba.audio.estado === 'running'", 30000);
  await p.ev(INSTRUMENTAR);
  p.foto = () => p.ev('__e2e.foto()');
  p.midi = bytes => p.ev(`__midi.enviar(${JSON.stringify(bytes)})`);
  p.cap = async nombre => { const r = await p.captura(join(OUT, `${nombre}.png`)); log(`    captura ${r}`); return r; };
  return p;
}

// Muestrea la salida cada `cada` ms durante `seg` s; fn(foto, t) puede devolver true para cortar.
async function muestrear(p, seg, fn, cada = 100) {
  const t0 = Date.now(), fotos = [];
  while (Date.now() - t0 < seg * 1000) {
    const f = await p.foto();
    f.t = (Date.now() - t0) / 1000;
    fotos.push(f);
    if (await fn?.(f, f.t, fotos)) break;
    await sleep(Math.max(0, cada - ((Date.now() - t0) % cada)));
  }
  return fotos;
}

async function guardarFlash(reg, nombre) {
  if (!reg?.img) return null;
  const ruta = join(OUT, `${nombre}.jpg`);
  writeFileSync(ruta, Buffer.from(reg.img.split(',')[1], 'base64'));
  log(`    captura ${ruta} (cuadro del flash, color medio ${JSON.stringify(reg.rgb)})`);
  return ruta;
}

const una = (en) => { const [a, b] = en.territorios; return a.lado && b.lado && Math.abs(a.xVis - b.xVis) < 1e-6; };
const minimo = xs => xs.reduce((m, v) => Math.min(m, v), Infinity);
const maximo = xs => xs.reduce((m, v) => Math.max(m, v), -Infinity);
const tonoEsperado = (h, lo = 41.2, hi = 164.8) => lo * Math.pow(hi / lo, h);

// ════════════════════════════════════════════════════════════════════════════════════════════════
async function pasadaEscaleta() {
  pasadaActual = 'escaleta';
  log('\n══ pasada escaleta · cámara falsa tools/medios/cruce.y4m · salida 1920×1080');
  await servidor();
  const ctl = await botonera();
  // Calibración del video (dónde cae la pantalla en la imagen) y tiempos cortos para la prueba. El
  // fader del controlador es el CC 7 del canal 1 y la nota 60 dispara la escena 2.
  ctl.cfg({
    camara: { xIzq: VERDAD.calibracion.xIzq, xDer: VERDAD.calibracion.xDer, yArriba: VERDAD.calibracion.yArriba, yAbajo: VERDAD.calibracion.yAbajo },
    llamada: { ringSeg: 2, ...(MANO ? { fuente: 'archivo', archivo: MANO } : {}) },
    final: { seg: 5 },
    midi: { fader: 'cc:1:7', escenas: { 2: 'nota:1:60' } },
  });
  await sleep(400);
  const chrome = await abrirChrome({ camara: 'tools/medios/cruce.y4m', ancho: 1920, alto: 1080 });
  let p = null;
  try {
    p = await salida(chrome);
    log('  salida cargada; esperando cámara + modelo, audio y medios…');
    await p.esperar("itba.esc.estado.camara === 'ok' && itba.esc.estado.modelo === 'ok'", 120000);
    await p.esperar("/^audio\\//.test(itba.audio.muestras.agua) && /^audio\\//.test(itba.audio.muestras.fuego)", 30000).catch(() => {});
    await p.esperar('itba.render.estadoElementos.slice(0, 2).every(e => e.ok && !e.cargando)', 30000).catch(() => {});
    const cam = await p.ev('({ ...itba.esc.estado, zonasIgnoradas: undefined })');
    anotar('camara', { backend: cam.backend, ms: cam.ms, fps: cam.fps, modelo: cam.modelo });
    log(`  YOLO: ${cam.backend} ${f2(cam.ms)} ms · ${f2(cam.fps)} inf/s`);

    // ── Medios del equipo ────────────────────────────────────────────────────────────────────
    const elems = await p.ev('itba.render.estadoElementos');
    const mus = await p.ev('itba.audio.muestras');
    anotar('medios', { elementos: elems.slice(0, 2), muestras: { agua: mus.agua, fuego: mus.fuego } });
    afirmar(elems[0].tipo === 'video' && elems[0].ok && /fuego\.mp4$/.test(elems[0].archivo), 'render: Fuego es public/elementos/fuego.mp4 (video ok)', elems[0]);
    afirmar(elems[1].tipo === 'video' && elems[1].ok && /agua\.mp4$/.test(elems[1].archivo), 'render: Agua es public/elementos/agua.mp4 (video ok)', elems[1]);
    afirmar(/agua\.m4a$/.test(mus.agua) && /fuego\.m4a$/.test(mus.fuego), 'audio: agua y fuego desde public/audio/*.m4a', { agua: mus.agua, fuego: mus.fuego });

    // ── 0 · Negro ────────────────────────────────────────────────────────────────────────────
    log('\n── 0 · Negro');
    let f = await p.foto();
    afirmar(f.escena === '0' && f.ev.fundido >= 0.999, 'arranca en 0 con fundido 1', { escena: f.escena, fundido: f.ev.fundido });
    afirmar(f.midi.permiso === 'granted' && f.midi.entradas.length === 1 && !f.midi.error, 'MIDI: permiso dado sin pedirlo y la entrada simulada enganchada', f.midi);
    afirmar(typeof f.hud === 'string' && f.hud.includes('ITBA'), 'el HUD de la salida se pinta con el estado v3', f.hud);

    // ── 1 · Línea ────────────────────────────────────────────────────────────────────────────
    log('\n── 1 · Línea (despliegue, fader MIDI, tono)');
    const e0 = ctl.desde();
    ctl.escena('1');
    let capDesp = null;
    const despl = await muestrear(p, 2.2, async g => {
      if (capDesp == null && g.ev.desp > 0.35 && g.ev.desp < 0.75) { capDesp = g.ev.desp; await p.cap('01-linea-desplegandose'); }
    }, 50);
    const dMed = despl.find(g => g.t >= 0.7)?.ev.desp, dFin = despl.at(-1).ev.desp;
    const monotona = despl.every((g, i) => i === 0 || g.ev.desp >= despl[i - 1].ev.desp - 1e-9);
    afirmar(dMed > 0.15 && dMed < 0.95 && dFin >= 0.999 && monotona, 'la línea se despliega desde el centro: crece sin volver atrás y llega a 1 en despliegueSeg (1.6 s)',
      { a07s: f3(dMed), final: f3(dFin), capturaEn: f3(capDesp) });
    f = await p.foto();
    afirmar(f.base === 'horizontal' && f.audio.pad > 0.2 && maximo(f.audio.db) > -40, 'pad sonando con la línea', { pad: f3(f.audio.pad), dB: f.audio.db.map(f2) });
    await p.cap('02-linea-completa');

    // CC del fader → altura y TONO (audio.grave.tonoHz).
    const ccs = [];
    for (const v of [0, 127, 64, 20]) {
      await p.midi([0xB0, 7, v]);
      await sleep(350);
      const g = await p.foto();
      ccs.push({ cc: v, altura: f3(g.ev.alt), tonoHz: g.audio.hz, esperado: f2(tonoEsperado(v / 127)), fader: f3(g.midi.fader) });
      if (v === 127) await p.cap('03-linea-arriba-cc127');
      // La línea entera adentro de la pantalla también con el fader en los topes (no media línea cortada).
      if (v === 0 || v === 127) ccs.at(-1).filas = await p.ev(`new Promise(ok => requestAnimationFrame(() => {
        const cv = itba.render.canvas, H = cv.height, c = document.createElement('canvas'); c.width = 1; c.height = H;
        const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, cv.width / 2, 0, 1, H, 0, 0, 1, H);
        const d = g.getImageData(0, 0, 1, H).data, filas = []; for (let y = 0; y < H; y++) if (d[y * 4] > 140) filas.push(y);
        ok({ H, de: filas[0] ?? -1, a: filas.at(-1) ?? -1, n: filas.length });
      }))`);
    }
    const tope = ccs.filter(c => c.filas);
    afirmar(tope.length === 2 && tope.every(c => c.filas.n >= 4 && c.filas.de >= 1 && c.filas.a <= c.filas.H - 2), 'con el fader en los topes la línea queda entera adentro de la pantalla', tope.map(c => ({ cc: c.cc, ...c.filas })));
    anotar('fader', ccs);
    afirmar(ccs.every(c => Math.abs(c.altura - c.cc / 127) < 0.01 && Math.abs(c.tonoHz / c.esperado - 1) < 0.01),
      'CC 7 → altura = valor/127 y tono del pad 41.2·4^altura Hz (±1 %)', ccs);
    await p.midi([0xB0, 8, 120]);
    await sleep(250);
    f = await p.foto();
    afirmar(Math.abs(f.ev.alt - 20 / 127) < 0.01, 'otro CC (8) no mueve la línea (fader asignado cc:1:7)', { altura: f3(f.ev.alt) });
    const midiEv = ctl.eventos.slice(e0).filter(e => e.tipo === 'midi');
    afirmar(midiEv.some(e => e.midi?.tipo === 'cc' && e.midi.num === 7 && e.midi.valor === 127), 'los mensajes MIDI llegan a la botonera como eventos \'midi\'', { n: midiEv.length });

    // El fader primero lento y después cada vez más rápido: la línea y el tono lo siguen sin retraso visible.
    await p.ev('__e2e.traza = []');
    const mandados = await p.ev(`__midi.barrido(6, t => t < 3 ? 63.5 + 60 * Math.sin(2 * Math.PI * 0.3 * t) : 63.5 + 63.5 * Math.sin(2 * Math.PI * (0.3 * 3 + 0.3 * (t - 3) + 0.5 * (t - 3) * (t - 3))))`);
    const traza = await p.ev('(() => { const x = __e2e.traza; __e2e.traza = null; return x; })()');
    const faderEn = t => { let v = mandados[0][1]; for (const [tm, x] of mandados) { if (tm <= t) v = x; else break; } return v / 127; };
    let mejor = { d: 0, err: Infinity };
    for (let d = 0; d <= 200; d += 4) {
      const errs = traza.filter(c => c.t - d > mandados[0][0] + 100).map(c => Math.abs(c.alt - faderEn(c.t - d)));
      const e = errs.reduce((a, b) => a + b, 0) / errs.length;
      if (e < mejor.err) mejor = { d, err: e };
    }
    const errTono = maximo(traza.filter(c => c.hz).map(c => Math.abs(c.hz / tonoEsperado(c.alt) - 1)));
    const rapido = traza.filter(c => c.t > mandados[0][0] + 4500);
    const velMax = maximo(rapido.map((c, i) => (i ? Math.abs(c.alt - rapido[i - 1].alt) / ((c.t - rapido[i - 1].t) / 1000) : 0)));
    anotar('barrido', { ccMandados: mandados.length, retrasoMs: mejor.d, errorMedio: f3(mejor.err), errTonoMax: f3(errTono), velMaxAlturaPorSeg: f2(velMax) });
    afirmar(mejor.d <= 60 && mejor.err < 0.03, 'barrido lento → rápido: la línea sigue al fader con ≤ 60 ms de retraso (suavizado 40 ms)', { retrasoMs: mejor.d, errorMedio: f3(mejor.err), velMax: f2(velMax), cc: mandados.length });
    afirmar(errTono < 0.002, 'el tono del pad sigue a la altura de la línea en cada cuadro', { errMax: f3(errTono) });
    await p.midi([0xB0, 7, 6]);   // la línea queda abajo, muy grave
    await sleep(400);
    f = await p.foto();
    afirmar(f.ev.alt < 0.06 && f.audio.hz < 45, 'la línea queda abajo con el pad muy grave', { altura: f3(f.ev.alt), tonoHz: f.audio.hz });

    // ── 2 · Entrada con el video ─────────────────────────────────────────────────────────────
    log('\n── 2 · Entrada (video real por YOLO + tracker) — espero el comienzo del video');
    let visto = false;
    const tEsp = Date.now();
    while (Date.now() - tEsp < 60000) {
      const n = await p.ev('itba.esc.personas.filter(Boolean).length');
      if (n >= 1) visto = true;
      if (visto && n === 0) break;
      await sleep(60);
    }
    const e2 = ctl.desde();
    await p.midi([0x90, 60, 100]);      // la nota asignada (midi.escenas.2) dispara la escena 2
    await sleep(30);
    await p.midi([0x80, 60, 0]);
    await p.esperar("itba.show.escena === '2'", 1000);
    afirmar(true, 'la nota MIDI asignada (nota:1:60) dispara la escena 2');
    await p.ev('__e2e.grabarFlash = 0; __e2e.flashes.length = 0');
    const capt = {};
    let tMezcla = null, tCompleta = null, tsCompleta = null, armado = false;
    const fotos2 = await muestrear(p, 31, async (g, t) => {
      const [A, B] = g.en.territorios;
      if (!capt.agua && A.lado && !B.lado && A.xVis > 0.28 && A.xVis < 0.45) { capt.agua = t; await p.cap('04-agua-entra-por-la-izquierda'); }
      if (!capt.aguaLejos && A.lado && !B.lado && A.xVis > 0.86) { capt.aguaLejos = t; await p.cap('05-agua-cruza-la-pantalla'); }
      if (!capt.fuego && B.lado && B.xVis < 0.75 && B.xVis > 0.35) { capt.fuego = t; await p.cap('06-fuego-entra-por-la-derecha'); }
      if (una(g.en) && !g.en.mezclado && A.xVis > 0.3 && A.xVis < 0.7) {
        capt.unaN = (capt.unaN ?? 0) + 1;
        if (capt.unaN === 8) { capt.una = t; await p.cap('07-contacto-una-sola-linea'); }
      }
      if (!capt.cruzando && !g.en.mezclado && g.en.mezcla > 0.03) { capt.cruzando = t; await p.cap('08-cruzando-superpuestos'); }
      if (g.en.mezclado && tMezcla == null) tMezcla = t;
      if (tMezcla != null && tCompleta == null && g.ev.terr.length === 2 && g.ev.terr.every(x => (x.lado > 0 ? x.x >= 1.079 : x.x <= -0.079))) { tCompleta = t; tsCompleta = Date.now(); }
      if (tCompleta != null && !capt.mezcla && t > tCompleta + 0.5) { capt.mezcla = t; await p.cap('09-mezcla-completa'); }
      if (tCompleta != null && !armado) { armado = true; await p.ev('__e2e.grabarFlash = 6'); }
    });
    writeFileSync(join(OUT, 'traza-escena2.json'), JSON.stringify(fotos2.map(g => ({ t: g.t, personas: g.personas, A: g.en.territorios[0], B: g.en.territorios[1], mezcla: g.en.mezcla, mezclado: g.en.mezclado, silencio: g.en.silencio, sonido: g.sonido, dB: g.audio.db.map(f2) })), null, 1));
    const conA = fotos2.filter(g => g.en.territorios[0].lado);
    const ent = conA[0];
    afirmar(ent && ent.en.territorios[0].lado === 1 && ent.en.territorios[0].capa === 'e1', 'A (agua, e1) entra por la IZQUIERDA', ent && { t: ent.t, A: ent.en.territorios[0] });
    // Mientras está A sola: el borde sigue a P1 (va, llega al otro lado y vuelve) y el agua suena de su lado.
    const soloA = fotos2.filter(g => g.en.territorios[0].lado && !g.en.territorios[1].lado);
    const iMax = soloA.reduce((m, g, i) => (g.en.territorios[0].xVis > soloA[m].en.territorios[0].xVis ? i : m), 0);
    const xMax = soloA[iMax]?.en.territorios[0].xVis;
    const xVuelta = minimo(soloA.slice(iMax).map(g => g.en.territorios[0].xVis));
    afirmar(xMax >= 0.85 && xVuelta <= 0.3, 'A va con P1 hasta el otro lado (P1 llega a 0.85 en el video) y vuelve con él', { xMax: f3(xMax), xVuelta: f3(xVuelta), tMax: soloA[iMax]?.t });
    // (la angosta, mientras entra: a la vuelta el suavizado de 88 ms todavía arrastra algo a la derecha)
    const angosta = soloA.slice(0, iMax).filter(g => g.en.territorios[0].xVis > 0.15 && g.en.territorios[0].xVis < 0.4);
    const ancha = soloA.filter(g => g.en.territorios[0].xVis > 0.85);
    // L − R con la potencia media de las muestras (cada lectura es una ventana de 85 ms de la textura).
    const lMenosR = gs => { const pot = i => gs.reduce((s, g) => s + 10 ** (g.audio.db[i] / 10), 0) / gs.length; return 10 * Math.log10(pot(0) / pot(1)); };
    const dbAng = angosta.length ? [lMenosR(angosta)] : [];
    const dbAncha = ancha.length ? [lMenosR(ancha)] : [];
    const sonAng = angosta.map(g => g.audio.son?.agua ?? [0, 0]);
    anotar('aguaLR', { angosta: { n: angosta.length, LmenosR_dB: dbAng.map(f2), motor: sonAng.slice(0, 3) }, ancha: { n: ancha.length, LmenosR_dB: dbAncha.map(f2) } });
    afirmar(angosta.length && sonAng.every(([l, r]) => l > 0.4 && r === 0) && minimo(dbAng) > 10, 'agua angosta a la izquierda: suena sólo por el parlante IZQUIERDO (motor: R = 0; medido L − R > 10 dB)',
      { LmenosR_dB_min: f2(minimo(dbAng)), motor: sonAng[0] });
    afirmar(ancha.length && dbAncha.every(d => Math.abs(d) < 4), 'agua casi en toda la pantalla: suena por los dos parlantes (|L − R| < 4 dB)', { LmenosR_dB: dbAncha.map(f2) });
    // B: el fuego por la derecha.
    const conB = fotos2.filter(g => g.en.territorios[1].lado);
    const entB = conB[0];
    afirmar(entB && entB.en.territorios[1].lado === -1 && entB.en.territorios[1].capa === 'e0', 'B (fuego, e0) entra por la DERECHA', entB && { t: entB.t, B: entB.en.territorios[1] });
    // (adentro de la pantalla: con el borde todavía afuera, 1.08, la región tiene ancho 0 y no suena)
    const fuegoDer = conB.filter(g => g.en.territorios[1].xVis > 0.55 && g.en.territorios[1].xVis < 0.95 && !g.en.mezclado).map(g => g.audio.son?.fuego ?? [0, 0]);
    afirmar(fuegoDer.length && fuegoDer.every(([l, r]) => r > 0.4 && l === 0), 'el fuego suena sólo por el parlante DERECHO mientras está a la derecha (motor)', { n: fuegoDer.length, ej: fuegoDer[0] });
    // Contacto: UNA sola línea, sin franja mezclada.
    const contacto = fotos2.filter(g => una(g.en) && !g.en.mezclado);
    const xsC = contacto.map(g => g.en.territorios[0].xVis);
    afirmar(contacto.length >= 8 && contacto.every(g => g.en.mezcla === 0), 'enfrentados: una sola línea (bordes visibles en la misma x, ancho mezclado 0)',
      { muestras: contacto.length, desde: contacto[0]?.t, hasta: contacto.at(-1)?.t, x: [f3(minimo(xsC)), f3(maximo(xsC))] });
    const lrContacto = contacto.map(g => [g.sonido.agua, g.sonido.fuego]);
    anotar('contactoSonido', lrContacto.slice(0, 3));
    // Cruce → mezcla → silencio.
    afirmar(tMezcla != null && tCompleta != null, 'se cruzan y se mezclan solos a toda la pantalla', { tMezcla, tCompleta });
    const vaporMax = maximo(fotos2.filter(g => g.en.mezclado).map(g => g.sonido.vapor?.[0] ?? 0));
    const sil = fotos2.find(g => g.en.silencio >= 1);
    afirmar(vaporMax > 0.3 && sil && sil.t - tMezcla <= 6.6, 'el vapor sube al mezclarse y en silencioSeg (6 s) queda en silencio', { vaporMax: f3(vaporMax), silencioEn: sil && f2(sil.t - tMezcla) });
    const trasSil = fotos2.filter(g => sil && g.t > sil.t + 0.3);
    const ambiente = minimo(trasSil.map(g => maximo(g.audio.db)));
    afirmar(trasSil.length && trasSil.every(g => ['agua', 'fuego', 'vapor'].every(k => (g.sonido[k] ?? [0, 0]).every(v => v === 0))) && ambiente < -60,
      'silencio: agua, fuego y vapor en 0 (entre golpes, la salida medida < −60 dBFS)', { pisoMedido: f2(ambiente) });
    // Saltos con trasMezcla: del lado correcto y con su color de flash.
    const golpes2 = ctl.golpes(e2);
    const flashes2 = (await p.ev('__e2e.flashes.map(({ img, ...r }) => r)')).filter(x => x.escena === '2');
    const flashesImg = await p.ev('__e2e.flashes.filter(x => x.img).map(x => ({ color: x.color, rgb: x.rgb, img: x.img }))');
    // (con 150 ms de margen: el muestreo ve la mezcla completa hasta 100 ms tarde)
    const antesDeMezcla = golpes2.filter(e => tsCompleta == null || e.ts < tsCompleta - 150);
    const bombos = golpes2.filter(e => e.tipo === 'bombo'), snares = golpes2.filter(e => e.tipo === 'snare');
    anotar('saltos2', { golpes: golpes2.map(e => [e.tipo, f3(e.x), e.texto]), flashes: flashes2.map(x => x.color.map(f3)) });
    afirmar(antesDeMezcla.length === 0, 'antes de la mezcla completa los saltos no suenan', { n: antesDeMezcla.length });
    afirmar(bombos.length >= 2 && snares.length >= 2 && bombos.every(e => e.x < 0.5) && snares.every(e => e.x > 0.5),
      'mezclados (trasMezcla): P2 a la izquierda → BOMBO, P1 a la derecha → SNARE', { bombos: bombos.map(e => f3(e.x)), snares: snares.map(e => f3(e.x)) });
    const blanco = c => c.every(v => Math.abs(v - 1) < 1e-3), rojo = c => Math.abs(c[0] - 1) < 1e-3 && Math.abs(c[1] - 42 / 255) < 1e-3 && Math.abs(c[2] - 42 / 255) < 1e-3;
    const secG = golpes2.map(e => e.tipo).join(','), secF = flashes2.map(x => (blanco(x.color) ? 'bombo' : rojo(x.color) ? 'snare' : '?')).join(',');
    afirmar(secG.length && secG === secF, 'cada golpe con su flash: bombo = blanco (#ffffff), snare = rojo (#ff2a2a)', { golpes: secG, flashes: secF });
    const imgB = flashesImg.find(x => blanco(x.color)), imgS = flashesImg.find(x => rojo(x.color));
    await guardarFlash(imgB, '10-flash-bombo-blanco');
    await guardarFlash(imgS, '11-flash-snare-rojo');
    afirmar(imgS && imgS.rgb[0] > 1.6 * imgS.rgb[1] && imgS.rgb[0] > 1.6 * imgS.rgb[2], 'el cuadro del flash del snare es un negativo teñido de rojo', { rgbMedio: imgS?.rgb, bombo: imgB?.rgb });

    // ── 3 · Saltos ───────────────────────────────────────────────────────────────────────────
    log('\n── 3 · Saltos (sobre la mezcla)');
    const e3 = ctl.desde();
    ctl.escena('3');
    await sleep(500);
    f = await p.foto();
    afirmar(f.escena === '3' && f.saltos && f.ev.terr.length === 2 && f.en.mezclado, 'escena 3: saltos activos y el fondo es la mezcla', { saltos: f.saltos, terr: f.ev.terr.map(x => [x.capa, f3(x.x)]) });
    await sleep(2500);
    await p.cap('12-saltos-sobre-la-mezcla');
    const fps3 = await (async () => { await sleep(3500); return p.ev('__e2e.fps(5000)'); })();
    const g3 = ctl.golpes(e3);
    anotar('fpsMezclaDosVideos', fps3);
    afirmar(g3.length >= 5 && g3.every(e => (e.tipo === 'bombo' ? e.x < 0.5 : e.x > 0.5)), 'escena 3: los saltos del video suenan del lado correcto', { n: g3.length, golpes: g3.map(e => `${e.tipo}@${f2(e.x)}`) });
    afirmar(fps3.fps > 55, 'fps de la salida a 1920×1080 con la mezcla de los dos videos (+ YOLO + audio en la misma página)', fps3);

    // ── 4 · Llamada ──────────────────────────────────────────────────────────────────────────
    log('\n── 4 · Llamada (ring y después la ventana, maracas con el video de la mano)');
    const e4 = ctl.desde();
    await p.ev('__e2e.traza = []');
    ctl.escena('4');
    let capRing = false, capLl = false;
    const fotos4 = await muestrear(p, 2 + 9.5, async (g, t) => {
      if (!capRing && t > 0.8 && g.ev.ll?.ring > 0.4) { capRing = true; await p.cap('13-ring-sobre-la-mezcla'); }
      if (!capLl && g.ev.ll?.abre >= 0.999) { capLl = true; await p.cap('14-llamada-sobre-la-mezcla'); }
    });
    const traza4 = await p.ev('(() => { const x = __e2e.traza; __e2e.traza = null; return x; })()');
    const durRing = fotos4.filter(g => g.llamada.ring);
    const abierta = fotos4.find(g => g.llamada.abierta);
    afirmar(durRing.length && durRing.every(g => !g.llamada.abierta && g.ev.ll?.ring > 0 && g.ev.ll.abre === 0) && abierta && Math.abs(abierta.t - 2) < 0.35,
      'ring durante ringSeg (2 s) con la línea latiendo, y después la llamada abierta', { ringHasta: durRing.at(-1)?.t, abiertaEn: abierta?.t });
    // Sin parpadeo entre el ring y la ventana: ningún cuadro con la llamada en null y la línea (como la
    // arma el render: máx(abierta·0.95, ring·0.78)) sin caer.
    const i0 = traza4.findIndex(c => c.ll?.ring > 0);
    const trans = traza4.slice(i0).filter(c => !(c.ll?.abre >= 0.999));
    const nulos = trans.filter(c => !c.ll).length;
    const linea = trans.filter(c => c.ll).map(c => { const k = Math.min(1, c.ll.abre / 0.04); return Math.max(k * k * (3 - 2 * k) * 0.95, c.ll.ring * 0.78); });
    afirmar(nulos === 0 && minimo(linea) > 0.3, 'del ring a la ventana sin parpadeo (ningún cuadro sin llamada; la línea no cae)', { cuadros: trans.length, nulos, lineaMin: f3(minimo(linea)) });
    const abre1 = fotos4.find(g => g.ev.ll?.abre >= 0.999);
    afirmar(abre1 && abre1.t - abierta.t < 1.8, 'la ventana termina de abrirse en ~1.4 s', { en: abre1 && f2(abre1.t - abierta.t) });
    const conZona = fotos4.filter(g => g.llamada.abierta && g.ev.ll?.abre > 0.5);
    afirmar(conZona.length && conZona.every(g => g.zonas === 1), 'con la llamada abierta la visión ignora la zona de la ventana', { zonas: conZona[0]?.zonas, descartadas: conZona.at(-1)?.descartadas });
    const maracas = ctl.golpes(e4, ['shaker']);
    anotar('maracas', { fuente: fotos4.at(-1).llamada.detalle, modelo: fotos4.at(-1).manos.modelo, eventos: maracas.length, sonajeroMax: f3(maximo(fotos4.map(g => g.manos.son ?? 0))) });
    if (MANO) afirmar(maracas.length >= 2, 'maracas: la mano que se sacude en la llamada (fuente archivo) suena', { eventos: maracas.length, video: MANO, manos: fotos4.at(-1).manos });

    // ── 5 · Final ────────────────────────────────────────────────────────────────────────────
    log('\n── 5 · Final (quiebre → apagón)');
    const e5 = ctl.desde();
    ctl.escena('5');
    let capQ = 0;
    const fotos5 = await muestrear(p, 5.6, async (g, t) => {
      if (capQ === 0 && t >= 2.6) { capQ = 1; await p.cap('15-quiebre-mitad'); }
      if (capQ === 1 && t >= 4.3) { capQ = 2; await p.cap('16-quiebre-casi-final'); }
    });
    const mitad = fotos5.find(g => g.t >= 2.5);
    afirmar(mitad && mitad.ev.quiebre > 0.15 && mitad.ev.quiebre < 0.45 && mitad.audio.son?.interferencia > 0.2, 'a la mitad: la imagen se quiebra y crece la interferencia', { t: mitad?.t, quiebre: f3(mitad?.ev.quiebre), interferencia: mitad?.audio.son?.interferencia });
    await sleep(300);
    f = await p.foto();
    await p.cap('17-apagon');
    afirmar(f.final?.apagado && f.ev.fundido === 1 && f.audio.apagado === true && !f.ev.ll && !f.llamada.ring, 'apagón: fundido 1, audio apagado, llamada cerrada, ring apagado', { final: f.final, fundido: f.ev.fundido, apagado: f.audio.apagado });
    const dbApagon = [];
    for (let i = 0; i < 8; i++) { dbApagon.push(maximo((await p.foto()).audio.db)); await sleep(60); }
    afirmar(maximo(dbApagon) < -90, 'en el apagón no suena nada (salida medida < −90 dBFS)', { dBmax: f2(maximo(dbApagon)) });
    const nFl = await p.ev('__e2e.flashes.length');
    ctl.accion('golpe', { s: 'bombo' });
    await sleep(300);
    f = await p.foto();
    afirmar((await p.ev('__e2e.flashes.length')) === nFl && maximo(f.audio.db) < -90 && ctl.avisos(e5).some(a => /Apagón/.test(a)), 'un golpe en el apagón no suena ni destella (avisa)', { dB: f.audio.db.map(f2) });

    // ── 0 → 1 ────────────────────────────────────────────────────────────────────────────────
    log('\n── 0 → 1');
    ctl.escena('0');
    await sleep(800);
    f = await p.foto();
    afirmar(f.escena === '0' && f.audio.apagado === false && f.ev.fundido >= 0.999 && maximo(f.audio.db) < -60, '0 después del apagón: audio des-apagado pero en negro y en silencio', { apagado: f.audio.apagado, fundido: f.ev.fundido, dB: f.audio.db.map(f2) });
    ctl.escena('1');
    await sleep(2200);
    f = await p.foto();
    afirmar(f.escena === '1' && f.ev.desp >= 0.999 && f.base === 'horizontal' && f.ev.terr.length === 0 && maximo(f.audio.db) > -45, 'y 1 otra vez: la línea se despliega con el pad, sin territorios', { desp: f.ev.desp, dB: f.audio.db.map(f2), terr: f.ev.terr.length });

    // ── Medios del equipo en primer plano (territorios a mano) y fps ─────────────────────────
    log('\n── Medios del equipo: agua y fuego DE VIDEO en territorios, contacto, superposición, mezcla');
    ctl.escena('2');
    ctl.accion('territorio', { cual: 'A', x: 0.42 });
    ctl.accion('territorio', { cual: 'B', x: 0.58 });
    await sleep(1600);
    await p.cap('20-video-separados');
    const fpsSep = await p.ev('__e2e.fps(1200)');
    ctl.accion('territorio', { cual: 'A', x: 0.5 }); ctl.accion('territorio', { cual: 'B', x: 0.5 });
    await sleep(900);
    f = await p.foto();
    afirmar(una(f.en) && f.en.mezcla === 0, 'a mano en 0.5/0.5: una sola línea', { A: f.en.territorios[0].xVis, B: f.en.territorios[1].xVis });
    await p.cap('21-video-contacto');
    ctl.accion('territorio', { cual: 'A', x: 0.62 }); ctl.accion('territorio', { cual: 'B', x: 0.38 });
    await sleep(900);
    f = await p.foto();
    afirmar(!f.en.mezclado && f.en.mezcla > 0.15, 'a mano superpuestos 0.38–0.62: franja mezclada sin mezclarse del todo', { mezcla: f3(f.en.mezcla) });
    await p.cap('22-video-superpuestos');
    const fpsSup = await p.ev('__e2e.fps(800)');
    ctl.accion('mezclar');
    await sleep(3200);
    await p.cap('23-video-mezcla-completa');
    await sleep(2000);
    const fpsMez = await p.ev('__e2e.fps(2000)');
    const ms = await p.ev('itba.render.ms');
    anotar('fps1920', { separados: fpsSep, superpuestos: fpsSup, mezcla: fpsMez, mezclaEscena3: fps3, renderMs: f2(ms) });
    afirmar(fpsSup.fps > 55 && fpsMez.fps > 55, 'fps con dos videos: superpuestos y mezcla completa', { superpuestos: fpsSup, mezcla: fpsMez, renderMs: f2(ms) });
    // La mezcla en una pantalla 3:2 (la LED de 3×2 m).
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false });
    await sleep(800);
    await p.cap('24-video-mezcla-3x2');
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    // Vuelta del bucle de los videos (agua 9.5 s, fuego 10 s): ningún cuadro negro en la mezcla.
    const negros = await p.ev(`new Promise(ok => {
      const r = itba.render, cv = r.canvas, c = document.createElement('canvas'); c.width = 64; c.height = 36;
      const g = c.getContext('2d', { willReadFrequently: true }), dib = r.dibujar.bind(r); let n = 0, malos = 0, minL = 1e9; const t0 = performance.now();
      r.dibujar = ev => { dib(ev); if (n++ % 2) return; g.drawImage(cv, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
        const L = s / (d.length / 4) / 3; minL = Math.min(minL, L); if (L < 8) malos++;
        if (performance.now() - t0 > 11000) { r.dibujar = dib; ok({ cuadros: n, malos, minLuma: +minL.toFixed(1) }); } };
    })`);
    afirmar(negros.malos === 0, 'mezcla de los dos videos durante 11 s (una vuelta de cada bucle): ningún cuadro negro', negros);

    const errores = [...p.errores];
    anotar('erroresConsola', errores.slice(0, 20));
    afirmar(errores.length === 0, 'salida: cero errores de consola (HUD prendido toda la prueba)', errores.slice(0, 5));
    anotar('avisos', [...new Set(ctl.avisos(0))]);
  } catch (e) {
    afirmar(false, `la pasada se cortó: ${e?.stack ?? e}`);
    try { await p?.cap('fallo-escaleta'); } catch { /* nada */ }
  } finally {
    ctl.cerrar();
    await chrome.cerrar();
  }
}

// ════════════════════════════════════════════════════════════════════════════════════════════════
async function pasadaPantalla() {
  pasadaActual = 'pantalla';
  log('\n══ pasada pantalla · cámara falsa tools/medios/pantalla.y4m · salida 3:2 (1800×1200)');
  const V = JSON.parse(readFileSync('tools/medios/pantalla.json', 'utf8'));
  await servidor();
  const ctl = await botonera();
  ctl.cfg({
    camara: { xIzq: V.calibracion.xIzq, xDer: V.calibracion.xDer, yArriba: V.calibracion.yArriba, yAbajo: V.calibracion.yAbajo, ignorarLlamada: true },
    llamada: { ringSeg: 0, ...(MANO ? { fuente: 'archivo', archivo: MANO } : {}) },
  });
  await sleep(400);
  const chrome = await abrirChrome({ camara: 'tools/medios/pantalla.y4m', ancho: 1800, alto: 1200 });
  let p = null;
  try {
    p = await salida(chrome, { ancho: 1800, alto: 1200 });
    await p.esperar("itba.esc.estado.camara === 'ok' && itba.esc.estado.modelo === 'ok'", 120000);
    // Control: sin la llamada abierta (escena 3) la persona que se ve en la pantalla SÍ aparece.
    ctl.escena('3');
    const sin = await muestrear(p, 4, null, 100);
    const conTercera = sin.filter(g => g.personas.some(q => q.x > 0.38 && q.x < 0.62)).length;
    afirmar(conTercera / sin.length > 0.6, 'control: sin la llamada abierta, la persona de la pantalla aparece como persona', { muestras: sin.length, conPersonaEnElMedio: conTercera, maxPersonas: maximo(sin.map(g => g.personas.length)) });
    // Llamada abierta (ringSeg 0): su zona se ignora.
    ctl.escena('4');
    await p.esperar('itba.show.ultimoEv.llamada?.abre > 0.5', 8000);
    await sleep(1200);
    let capP1 = false;
    const con = await muestrear(p, V.cuadros / V.fps + 1, async g => {
      const medio = g.personas.find(q => q.x > 0.4 && q.x < 0.68), izq = g.personas.find(q => q.x < 0.3);
      if (!capP1 && medio && izq) {
        capP1 = true;
        await p.cap('30-pantalla-p1-delante-de-la-llamada');
        const img = await p.ev('itba.esc.miniatura(640)');
        if (img) writeFileSync(join(OUT, '31-pantalla-camara-p1-delante.jpg'), Buffer.from(img.split(',')[1], 'base64'));
      }
    });
    const zonas = con.filter(g => g.zonas === 1).length;
    const max = maximo(con.map(g => g.personas.length));
    const lados = con.filter(g => g.personas.some(q => q.x < 0.3) && g.personas.some(q => q.x > 0.75));
    const fantasma = lados.filter(g => g.personas.some(q => q.x > 0.38 && q.x < 0.62)).length;
    const delante = con.filter(g => g.personas.some(q => q.x > 0.4 && q.x < 0.68) && g.personas.some(q => q.x < 0.3));
    anotar('pantalla', { muestras: con.length, conZona: zonas, maxPersonas: max, conLosDosALosLados: lados.length, fantasmaEnElMedio: fantasma, p1Delante: delante.length, descartadas: maximo(con.map(g => g.descartadas ?? 0)) });
    afirmar(zonas === con.length, 'con la llamada abierta la zona ignorada está puesta todo el tiempo', { conZona: zonas, de: con.length });
    afirmar(lados.length > 20 && fantasma === 0 && max <= 2, 'la persona de la llamada (en la pantalla) NO aparece como persona', { muestrasConLosDosALosLados: lados.length, conPersonaEnElMedio: fantasma, maxPersonas: max });
    afirmar(delante.length >= 5, 'una persona REAL que camina delante de la ventana sí se ve', { muestras: delante.length });
    afirmar(p.errores.length === 0, 'salida: cero errores de consola', p.errores.slice(0, 5));
  } catch (e) {
    afirmar(false, `la pasada se cortó: ${e?.stack ?? e}`);
    try { await p?.cap('fallo-pantalla'); } catch { /* nada */ }
  } finally {
    ctl.cerrar();
    await chrome.cerrar();
  }
}

// ════════════════════════════════════════════════════════════════════════════════════════════════
async function pasadaPages() {
  pasadaActual = 'pages';
  log('\n══ pasada pages · npm run build:pages → servido estático en el ' + PUERTO_PAGES);
  const dist = mkdtempSync(join(tmpdir(), 'itba-pages-'));
  let est = null, chrome = null;
  try {
    const b = spawnSync('npm', ['run', 'build:pages', '--', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { encoding: 'utf8' });
    afirmar(b.status === 0, 'npm run build:pages anda', (b.stderr || '').slice(-400));
    const lista = c => { try { return JSON.parse(readFileSync(join(dist, c, 'lista.json'), 'utf8')); } catch { return null; } };
    const le = lista('elementos'), la = lista('audio');
    afirmar(le?.includes('agua.mp4') && le.includes('fuego.mp4') && la?.includes('agua.m4a') && la.includes('fuego.m4a'), 'las listas del build incluyen los medios del equipo', { elementos: le, audio: la });
    est = await servidorRender(PUERTO_PAGES, dist);
    chrome = await abrirChrome({ camara: null, ancho: 1280, alto: 720 });   // patrón de Chrome: sin personas que tomen los territorios
    const sal = await chrome.pagina(`${est.base}/index.html?limpio`, { antes: MIDI_FALSO });   // (el servidor estático no sirve index.html por la carpeta)
    const bot = await chrome.pagina(`${est.base}/control.html`, { anchoP: 1440, altoP: 900 });
    await sal.esperar('window.itba?.show', 30000);
    await bot.esperar('window.botonera?.enlace', 30000);
    await sal.esperar('itba.show.controles > 0', 15000);
    await sal.esperar("/^audio\\//.test(itba.audio.muestras.agua) && /^audio\\//.test(itba.audio.muestras.fuego)", 30000).catch(() => {});
    await sal.esperar('itba.render.estadoElementos.slice(0, 2).every(e => e.ok && !e.cargando && e.tipo === "video")', 30000).catch(() => {});
    const envia = m => bot.ev(`botonera.enlace.enviar(${JSON.stringify(m)})`);
    const vistos = [];
    for (const id of ['1', '2', '3']) {
      await envia({ t: 'escena', id });
      await sleep(id === '2' ? 300 : 900);
      if (id === '2') { await envia({ t: 'accion', a: 'paso' }); await sleep(2500); await envia({ t: 'accion', a: 'paso' }); await sleep(4500); }
      vistos.push(await sal.ev('itba.show.escena'));
      if (id === '2') {
        const en = await sal.ev('itba.show.estado().entrada');
        afirmar(en.territorios[0].lado === 1 && en.territorios[1].lado === -1, 'sin servidor: PASO AUTO desde la botonera mete agua y fuego', en.territorios.map(t => [t.capa, t.lado, f3(t.xVis)]));
        await sal.captura(join(OUT, '40-pages-escena2.png'));
      }
    }
    afirmar(vistos.join() === '1,2,3', 'sin servidor: la botonera (mismo Chrome) cambia las escenas de la salida', vistos);
    const elems = await sal.ev('itba.render.estadoElementos');
    const mus = await sal.ev('itba.audio.muestras');
    afirmar(elems[0].tipo === 'video' && elems[0].ok && elems[1].tipo === 'video' && elems[1].ok, 'sin servidor: los videos fuego.mp4 y agua.mp4 cargan', elems.slice(0, 2));
    afirmar(/agua\.m4a$/.test(mus.agua) && /fuego\.m4a$/.test(mus.fuego), 'sin servidor: los sonidos agua.m4a y fuego.m4a cargan', { agua: mus.agua, fuego: mus.fuego });
    const estBot = await bot.ev('botonera.S.salida ? JSON.stringify(botonera.S.salida).slice(0, 120) : null');
    anotar('botoneraVeSalida', estBot);
    await sal.captura(join(OUT, '41-pages-escena3.png'));
    afirmar(sal.errores.length === 0 && bot.errores.length === 0, 'sin servidor: cero errores de consola en salida y botonera', [...sal.errores, ...bot.errores].slice(0, 5));
  } catch (e) {
    afirmar(false, `la pasada se cortó: ${e?.stack ?? e}`);
  } finally {
    await chrome?.cerrar();
    await est?.cerrar();
    rmSync(dist, { recursive: true, force: true });
  }
}

// ════════════════════════════════════════════════════════════════════════════════════════════════
try {
  if (!solo || solo === 'escaleta') await pasadaEscaleta();
  if (!solo || solo === 'pantalla') await pasadaPantalla();
  if (!solo || solo === 'pages') await pasadaPages();
} finally {
  await srv?.bajar();
}
writeFileSync(join(OUT, 'informe.json'), JSON.stringify(informe, null, 2));
log(`\n${informe.ok} bien, ${informe.fallas.length} fallas · informe en ${join(OUT, 'informe.json')}`);
for (const x of informe.fallas) log(`  ✗ ${x}`);
process.exit(informe.fallas.length ? 1 : 0);
