// Pruebas de la LLAMADA (Llamada + Manos + WebRTC) en Chrome sin ventana.
//
//   node tools/llamada-probar.mjs                 todo
//   node tools/llamada-probar.mjs manos [mano|movimiento] [video] [sens] [vel]
//                                                 (vel < 1: el video más lento → cada cuadro se procesa;
//                                                  mide el algoritmo y no la carga de la máquina)
//   node tools/llamada-probar.mjs fuentes         fuentes de la Llamada + robustez de Manos
//   node tools/llamada-probar.mjs rtc             EmisorRTC → salida de prueba por la sala
//   node tools/llamada-probar.mjs salida [video]  integración con la SALIDA DE VERDAD (index.html + Show);
//                                                 video = pruebas/medios/llamada-mano.mp4 por defecto
//   node tools/llamada-probar.mjs banco           ms por detección de MediaPipe: hilo principal vs worker,
//                                                 1 vs 2 manos, y cuánto se traba el rAF de la página
//
// Corre contra un servidor AISLADO propio (tools/llamada-servidor.mjs, puerto 5198, sin HMR): si otro
// agente guarda un archivo, el Vite del 5190 recarga las páginas y corta las mediciones. Con
// ITBA_URL=http://localhost:5190 usa ése.
// Deja capturas y resultados en capturas/llamada/. Termina con código 1 si algo no cumple.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './llamada-servidor.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const SALIDA = join(RAIZ, 'capturas', 'llamada');
mkdirSync(SALIDA, { recursive: true });
const srv = process.env.ITBA_URL ? null : await levantarServidor(Number(process.env.ITBA_PUERTO) || 5198);
const BASE = process.env.ITBA_URL ?? srv.base;

const [, , que = 'todo', ...args] = process.argv;
const fallas = [];
const chequear = (ok, texto) => { console.log(`${ok ? '  ok ' : '  MAL'} ${texto}`); if (!ok) fallas.push(texto); };
const guardar = (nombre, datos) => writeFileSync(join(SALIDA, nombre), JSON.stringify(datos, null, 1));

const chrome = await abrirChrome({ ancho: 1400, alto: 1000 });
try {
  if (que === 'todo' || que === 'manos') {
    if (que === 'manos') await probarManos(args[0] ?? 'mano', args[1] ?? 'pruebas/medios/llamada-mano.mp4', Number(args[2] ?? 1), Number(args[3] ?? 1));
    else {
      await probarManos('mano', 'pruebas/medios/llamada-mano.mp4', 1);
      await probarManos('movimiento', 'pruebas/medios/llamada-mano.mp4', 1);
      await probarManos('mano', 'pruebas/medios/llamada-ritmos.mp4', 1);
    }
  }
  if (que === 'todo' || que === 'fuentes') await probarFuentes();
  if (que === 'todo' || que === 'rtc') await probarRtc();
  if (que === 'todo' || que === 'salida') await probarSalida(que === 'salida' && args[0] ? args[0] : 'pruebas/medios/llamada-mano.mp4');
  if (que === 'banco') await banco();
} catch (e) {
  fallas.push(`excepción: ${e.stack ?? e}`);
  console.error(e);
} finally {
  await chrome.cerrar();
  await srv?.bajar();
}
console.log(fallas.length ? `\n${fallas.length} FALLAS:\n - ${fallas.join('\n - ')}` : '\nTODO OK');
process.exit(fallas.length ? 1 : 0);

// ── (1) y (2): Manos sobre un video con la verdad conocida ───────────────────────────────────────

async function probarManos(modo, video, sens, vel = 1) {
  const nombre = `${video.split('/').pop().replace('.mp4', '')}-${modo}${sens !== 1 ? '-s' + sens : ''}${vel !== 1 ? '-v' + vel : ''}`;
  console.log(`\n== Manos · ${nombre} ==`);
  const p = await chrome.pagina(`${BASE}/pruebas/llamada.html?modo=${modo}&video=${encodeURIComponent(video)}&pasadas=2&sens=${sens}&vel=${vel}`);
  await p.esperar('window.prueba?.listo === true', 60000);
  // Capturas en vivo en momentos elegidos de la primera pasada.
  for (const [t, etiqueta] of [[3.4, 'sacudiendo'], [8.05, 'arriba-abajo']]) {
    try {
      await p.esperar(`window.prueba.pasada === 1 && window.prueba.tVideo >= ${t}`, 60000);
      await p.captura(join(SALIDA, `${nombre}-${etiqueta}.png`));
    } catch { /* el video ritmos tiene otros tramos: no importa */ }
  }
  await p.esperar('window.prueba.terminado === true', 400000);
  await sleep(300);
  const r = await p.ev('window.prueba.resultado');
  const crudo = await p.ev('({ detecciones: window.prueba.detecciones, golpes: window.prueba.golpes })');
  await p.captura(join(SALIDA, `${nombre}.png`));
  guardar(`${nombre}.json`, r);
  guardar(`${nombre}-crudo.json`, crudo);
  for (const t of r.tramos) {
    console.log(`  ${t.tramo.padEnd(14)} esperados ${String(t.esperados).padStart(3)}  golpes ${String(t.golpes).padStart(3)}  aciertos ${String(t.aciertos).padStart(3)}  sonajero ${t.sonajeroMedia.toFixed(2)} (máx ${t.sonajeroMax.toFixed(2)})`);
  }
  console.log(`  ${r.hz.toFixed(1)} detecciones por s de video · modelo ${r.modelo} ${r.delegado ?? ''} · detección ${r.ms.media.toFixed(1)} ms (p50 ${r.ms.p50.toFixed(1)}, p95 ${r.ms.p95.toFixed(1)}, n ${r.ms.n}) · latencia ${(r.latenciaMedia * 1000).toFixed(0)} ms`);
  const cociente = r.golpesSacudida / Math.max(1, r.esperados);
  chequear(r.golpesSacudida >= 0.8 * r.esperados && r.golpesSacudida <= 1.2 * r.esperados,
    `${nombre}: golpes en sacudidas ${r.golpesSacudida} vs ${r.esperados} cambios reales (${(cociente * 100).toFixed(0)} %, ±20 %)`);
  chequear(r.golpesQuietos === 0, `${nombre}: golpes con la mano quieta/lenta = ${r.golpesQuietos}`);
  const son = n => r.tramos.find(t => t.tramo === n);
  // El sonajero es la VELOCIDAD de la mano por encima de un umbral bajo (SPEC): alto en las sacudidas
  // amplias; en las chicas y rápidas (6–8 cambios/s, ~4.5 tam/s de verdad) es más bajo y lo que suena
  // son sobre todo los golpes. Se exige alto en las amplias (pico verdadero ≥ 5 tam/s) y presente en todas.
  const verdad = JSON.parse(readFileSync(join(RAIZ, video.replace(/\.mp4$/, '.json')), 'utf8'));
  const picoDe = n => {
    const a = verdad.cambios.filter(c => c.tramo === n && c.picoPrevio >= 2.5).map(c => c.picoPrevio).sort((x, y) => x - y);
    return a.length ? a[a.length >> 1] : 0;
  };
  const sacudidas = r.tramos.filter(t => /lado|arriba|diagonal|por-s/.test(t.tramo));
  const amplias = sacudidas.filter(t => picoDe(t.tramo) >= 5);
  const minAmplias = Math.min(...amplias.map(t => t.sonajeroMedia));
  const minTodas = Math.min(...sacudidas.map(t => t.sonajeroMedia));
  chequear(minAmplias > 0.35, `${nombre}: sonajero alto en las sacudidas amplias (${amplias.map(t => t.tramo).join(', ')}: media mínima ${minAmplias.toFixed(2)})`);
  chequear(minTodas > 0.1, `${nombre}: sonajero presente en todas las sacudidas (media mínima ${minTodas.toFixed(2)})`);
  if (son('quieta')) chequear(son('quieta').sonajeroMax < 0.05, `${nombre}: sonajero ~0 con la mano quieta (máx ${son('quieta').sonajeroMax.toFixed(3)})`);
  const errores = [...p.errores, ...(r.errores ?? [])];
  chequear(errores.length === 0, `${nombre}: sin errores de consola${errores.length ? ': ' + errores.slice(0, 3).join(' | ') : ''}`);
  const avisos = p.logs.filter(l => /warn|error/i.test(l.slice(0, 12)));
  if (avisos.length) console.log('  consola:', avisos.slice(0, 6).join('\n           '));
  await cerrarPagina(p);
}

// ── Fuentes de la Llamada y robustez de Manos ──────────────────────────────────────────────────

async function probarFuentes() {
  console.log('\n== Fuentes de la llamada + robustez ==');
  const p = await chrome.pagina(`${BASE}/pruebas/llamada-fuentes.html`, { anchoP: 700, altoP: 900 });
  await p.esperar('window.fuentes?.terminado === true', 120000);
  const r = await p.ev('window.fuentes');
  for (const x of r.pasos) chequear(x.ok, `${x.nombre}${x.detalle ? ' · ' + x.detalle.slice(0, 160) : ''}`);
  const errores = [...p.errores, ...r.errores];
  chequear(errores.length === 0, `fuentes: sin errores de consola${errores.length ? ': ' + errores.slice(0, 3).join(' | ') : ''}`);
  await p.captura(join(SALIDA, 'fuentes.png'));
  guardar('fuentes.json', r);
  await cerrarPagina(p);
}

// ── (3) WebRTC: botonera (EmisorRTC) → salida (Llamada 'rtc') por la sala real ─────────────────

async function probarRtc() {
  console.log('\n== WebRTC ==');
  const salida = await chrome.pagina(`${BASE}/pruebas/llamada-salida.html`, { anchoP: 960, altoP: 600 });
  await salida.esperar('window.prueba?.enlace?.conectado === true', 15000);
  const t0 = Date.now();
  let emisor = await chrome.pagina(`${BASE}/pruebas/llamada-emisor.html?auto=1`, { anchoP: 960, altoP: 600 });
  await salida.esperar('window.prueba.hayVideo === true', 15000);
  const tConexion = Date.now() - t0;
  chequear(true, `video en la salida a los ${tConexion} ms de abrir la botonera`);
  const a = await salida.ev('window.prueba.medir()');
  await sleep(2000);
  const b = await salida.ev('window.prueba.medir()');
  console.log('  salida:', JSON.stringify(b));
  chequear(b.ancho > 0 && b.alto > 0, `videoWidth ${b.ancho}×${b.alto}`);
  // ≥ 10 cuadros/s: con la máquina cargada el codificador baja cuadros (maintain-resolution) en vez de nitidez.
  chequear(b.cuadros - a.cuadros >= 20, `cuadros avanzan: ${b.cuadros - a.cuadros} en 2 s (${((b.cuadros - a.cuadros) / 2).toFixed(0)} cuadros/s)`);
  chequear(b.contador !== null && b.contador !== a.contador, `el contenido cambia (contador ${a.contador} → ${b.contador})`);
  chequear(b.latencia !== null && b.latencia < 250, `latencia de punta a punta ${b.latencia} ms`);
  chequear(b.estado.conectada === true, `estado: ${JSON.stringify(b.estado)}`);
  await emisor.captura(join(SALIDA, 'rtc-emisor.png'));
  await salida.captura(join(SALIDA, 'rtc-salida.png'));
  const estEmisor = await emisor.ev('window.prueba.emisor.estado');
  console.log('  emisor:', JSON.stringify(estEmisor));
  const params = await emisor.ev('window.prueba.parametros()');
  console.log('  parámetros de envío:', JSON.stringify(params));
  chequear(params.some(x => x.maxBitrate === 8_000_000 && x.degradationPreference === 'maintain-resolution' && x.contentHint === 'motion'),
    'parámetros: 8 Mbps, maintain-resolution, contentHint motion');

  // Oferta repetida y oferta vieja: no rompen la conexión.
  const antes = await salida.ev('window.prueba.medir()');
  await emisor.ev('window.prueba.repetirOfertas()');
  await sleep(1500);
  const despues = await salida.ev('window.prueba.medir()');
  chequear(despues.hayVideo && despues.cuadros - antes.cuadros > 12 && despues.cambiosStream === antes.cambiosStream && despues.nulos === antes.nulos,
    `ofertas repetidas/viejas ignoradas (cuadros +${despues.cuadros - antes.cuadros}, cambios de stream ${antes.cambiosStream}→${despues.cambiosStream})`);

  // Recargar la salida: vuelve sola.
  const origen = await salida.ev('performance.timeOrigin');
  const t1 = Date.now();
  await salida.send('Page.reload', {});
  // que sea el documento NUEVO el que tiene video (no el viejo antes de descargarse)
  await salida.esperar(`performance.timeOrigin > ${origen} && window.prueba?.hayVideo === true`, 10000);
  const tRecarga = Date.now() - t1;
  chequear(tRecarga < 5000, `salida recargada: video de vuelta en ${tRecarga} ms (< 5 s)`);
  const c0 = await salida.ev('window.prueba.medir()');
  await sleep(2000);
  const c = await salida.ev('window.prueba.medir()');
  chequear(c.cuadros - c0.cuadros >= 20, `después de recargar los cuadros avanzan (${c.cuadros - c0.cuadros} en 2 s)`);

  // La botonera suelta el stream (setStream(null) → 'cortar') y lo vuelve a poner.
  await emisor.ev('window.prueba.cortar()');
  const t2 = Date.now();
  await salida.esperar('window.prueba.hayVideo === false', 5000);
  chequear(true, `setStream(null): la salida sin video en ${Date.now() - t2} ms`);
  await emisor.ev('window.prueba.iniciar()');
  const t3 = Date.now();
  await salida.esperar('window.prueba.hayVideo === true', 10000);
  chequear(Date.now() - t3 < 5000, `setStream(nuevo): video de vuelta en ${Date.now() - t3} ms`);

  // Cambiar de ventana con la conexión andando (replaceTrack): la salida no pierde el video.
  const d0 = await salida.ev('window.prueba.medir()');
  await emisor.ev('window.prueba.otraVentana()');
  await sleep(1500);
  const d1 = await salida.ev('window.prueba.medir()');
  chequear(d1.hayVideo && d1.nulos === d0.nulos && d1.ancho === 1024, `cambio de ventana sin corte (${d0.ancho}×${d0.alto} → ${d1.ancho}×${d1.alto}, cortes ${d0.nulos}→${d1.nulos})`);

  // Cerrar la botonera (pestaña): alStream(null) enseguida (avisa 'cortar' en pagehide).
  const nulos = (await salida.ev('window.prueba.medir()')).nulos;
  await emisor.send('Page.close', {});
  const t4 = Date.now();
  await salida.esperar(`window.prueba.hayVideo === false && window.prueba.nulos > ${nulos}`, 15000);
  const e1 = await salida.ev('window.prueba.medir()');
  chequear(Date.now() - t4 < 3000, `botonera cerrada: la salida sin video en ${Date.now() - t4} ms · estado ${JSON.stringify(e1.estado)}`);
  chequear(e1.estado.conectada === false, 'estado.conectada === false');
  const pedidos0 = e1.pedidos;
  await sleep(4000);
  const e2 = await salida.ev('window.prueba.medir()');
  console.log(`  la salida sigue pidiendo: ${e2.pedidos - pedidos0} pedidos en 4 s (con ${e2.controles} botoneras en la sala)`);

  // Botonera que desaparece SIN avisar (se cierran sus conexiones sin 'cortar'): ICE.
  emisor = await chrome.pagina(`${BASE}/pruebas/llamada-emisor.html?auto=1`, { anchoP: 960, altoP: 600 });
  const t5 = Date.now();
  await salida.esperar('window.prueba.hayVideo === true', 10000);
  chequear(Date.now() - t5 < 5000, `botonera nueva: video en ${Date.now() - t5} ms`);
  const n2 = (await salida.ev('window.prueba.medir()')).nulos;
  await emisor.ev('window.prueba.desaparecer()');
  const t6 = Date.now();
  try { await salida.esperar(`window.prueba.hayVideo === false && window.prueba.nulos > ${n2}`, 40000); }
  catch (e) { console.log((await salida.ev('window.prueba.linea')).slice(-25).join('\n')); throw e; }
  const tIce = Date.now() - t6;
  chequear(tIce < 12000, `botonera muda (sin 'cortar'): la salida lo nota en ${tIce} ms`);
  await emisor.ev('window.prueba.volver()');
  const t7 = Date.now();
  await salida.esperar('window.prueba.hayVideo === true', 15000);
  chequear(true, `y vuelve sola en ${Date.now() - t7} ms cuando la botonera ofrece de nuevo`);

  const errores = [...salida.errores, ...emisor.errores];
  chequear(errores.length === 0, `rtc: sin errores de consola${errores.length ? ': ' + errores.slice(0, 4).join(' | ') : ''}`);
  await salida.captura(join(SALIDA, 'rtc-salida-final.png'));
  guardar('rtc.json', { tConexion, tRecarga, tIce, salida: await salida.ev('window.prueba.medir()'), emisor: await emisor.ev('window.prueba.emisor.estado') });
  await cerrarPagina(emisor);
  await cerrarPagina(salida);
}

// ── (4) Integración: la SALIDA DE VERDAD (index.html: main.js + Show) con la llamada ─────────────
// Show crea la Llamada y le da la configuración antes de tener el enlace; la llamada tiene que llegar
// igual enseguida (también al recargar la salida), abrirse en la escena 4 (después del ring), y la mano del video sonar como shaker.

async function probarSalida(video) {
  console.log('\n== Integración con la salida de verdad (index.html) ==');
  const control = await clienteSala('control', BASE);      // botonera falsa: manda órdenes, lee estado y eventos
  control.enviar({ t: 'config-reset', seccion: 'llamada' });
  control.enviar({ t: 'config-reset', seccion: 'shaker' });
  await sleep(300);
  const salida = await chrome.pagina(`${BASE}/?limpio`, { anchoP: 1280, altoP: 720 });
  await salida.esperar('window.itba?.enlace?.conectado === true', 60000);
  await sleep(1500);
  const t0 = Date.now();
  let emisor = await chrome.pagina(`${BASE}/pruebas/llamada-emisor.html?auto=1`, { anchoP: 800, altoP: 500 });
  await salida.esperar('!!window.itba.llamada.video', 15000);
  const tConexion = Date.now() - t0;
  chequear(tConexion < 2500, `botonera que comparte → video en la salida real en ${tConexion} ms`);

  // Recargar la salida con la botonera compartiendo: Show crea la Llamada antes que el enlace.
  const origen = await salida.ev('performance.timeOrigin');
  const t1 = Date.now();
  await salida.send('Page.reload', {});
  await salida.esperar(`performance.timeOrigin > ${origen} && !!window.itba?.llamada?.video`, 15000);
  const tRecarga = Date.now() - t1;
  chequear(tRecarga < 3000, `salida real recargada: video de la llamada de vuelta en ${tRecarga} ms (incluye cargar la página)`);
  const cuando = await salida.ev('(() => { const n = performance.getEntriesByType("navigation")[0]; return { dom: Math.round(n?.domContentLoadedEventEnd ?? 0), ahora: Math.round(performance.now()) }; })()');
  console.log(`  (página lista a los ${cuando.dom} ms del documento nuevo)`);

  // Escena 4 (la llamada) por WebRTC: suena el ring (llamada.ringSeg) y se abre.
  control.enviar({ t: 'escena', id: '4' });
  await salida.esperar('itba.show.abre.v > 0.97 && !!itba.render.rectLlamada', 20000);
  await sleep(500);
  await salida.captura(join(SALIDA, 'salida-4b-rtc.png'));
  const e1 = await control.esperar(m => m.t === 'estado' && m.escena === '4' && m.llamada?.conectada && m.llamada?.abierta, 5000);
  chequear(e1.llamada.fuente === 'rtc' && e1.llamada.ancho === 1280, `estado.llamada (lo que ve la botonera): ${JSON.stringify(e1.llamada)}`);

  // Fuente 'archivo' con la mano sacudiéndose: la mano suena (golpes alineados con la verdad del video).
  control.enviar({ t: 'config', cambios: { llamada: { fuente: 'archivo', archivo: video } } });
  await salida.esperar(`itba.llamada.estado.fuente === 'archivo' && !!itba.llamada.video && itba.manos.estado.modelo === 'ok'`, 30000);
  await salida.ev(`(() => {
    window.__golpes = []; window.__det = [];
    const orig = itba.show.golpeMano.bind(itba.show);
    itba.show.golpeMano = g => { __golpes.push({ tv: g.tVideo, f: g.fuerza, vale: itba.show._shakerVale() }); return orig(g); };
    itba.manos.alDeteccion = d => { __det.push({ tv: d.tVideo, ms: d.ms, medidas: d.medidas }); };
    // cuadros sin video (p. ej. en la vuelta del bucle) y cuadros en los que Show empezó a cerrar la ventana
    window.__sinVideo = 0; window.__cierra = 0;
    (function mirar() { requestAnimationFrame(mirar); if (!itba.llamada.video) __sinVideo++; if (itba.show.abre.hacia < 1) __cierra++; })();
    return true;
  })()`);
  // Medir dos pasadas completas del video (de t=0 a t=0).
  await salida.esperar('itba.llamada.video.currentTime < 0.5', 15000);
  await salida.esperar('itba.llamada.video.currentTime > 1', 5000);
  const ev0 = control.recibidos.length;
  await salida.ev('(__golpes.length = 0, __det.length = 0, __sinVideo = 0, __cierra = 0, true)');
  let vueltas = 0, antes = 0;
  const tMed = Date.now();
  const verdad = JSON.parse(readFileSync(join(RAIZ, video.replace(/\.mp4$/, '.json')), 'utf8'));
  while (vueltas < 2 && Date.now() - tMed < 2 * verdad.duracion * 1000 + 20000) {
    const tv = await salida.ev('itba.llamada.video?.currentTime ?? null');
    if (tv === null) { await sleep(40); continue; }
    if (tv < antes - 1) vueltas++;
    antes = tv;
    if (vueltas === 0 && tv > 3.3 && tv < 3.5) await salida.captura(join(SALIDA, 'salida-4b-shaker.png'));
    await sleep(40);
  }
  const datos = await salida.ev('({ golpes: __golpes, det: __det, sinVideo: __sinVideo, cierra: __cierra })');
  // Las detecciones de la salida real (con YOLO y el render corriendo) en el formato de
  // tools/llamada-afinar.mjs: para afinar el shaker con el ritmo de detección de verdad.
  {
    let pasada = 1, antes = -1;
    const detecciones = [];
    for (const d of datos.det) {
      if (!Number.isFinite(d.tv)) continue;
      if (d.tv < antes - 1) pasada++;
      antes = d.tv;
      if (pasada <= 2) detecciones.push({ pasada, t: d.tv, medidas: d.medidas ?? [] });
    }
    guardar(`salida-${video.split('/').pop().replace(/\.mp4$/, '')}-mano-crudo.json`, { detecciones });
  }
  chequear(datos.sinVideo === 0 && datos.cierra === 0, `salida real: el archivo en bucle nunca deja a Show sin video (${datos.sinVideo} cuadros sin video, ${datos.cierra} cerrando la ventana, en 2 vueltas)`);
  const estado = control.ultimo('estado');
  const eventosShaker = control.recibidos.slice(ev0).filter(m => m.t === 'evento' && m.tipo === 'shaker').length;
  const esSacudida = n => /lado|arriba|diagonal|por-s/.test(n);
  const enSacudida = t => verdad.tramos.some(tr => esSacudida(tr.nombre) && t >= tr.desde && t < tr.hasta + 0.25);
  const enQuieta = t => verdad.tramos.some(tr => /quieta|lenta|gesticular|saludo/.test(tr.nombre) && t >= tr.desde && t < tr.hasta);
  // por tramo (para ver qué ritmos se pierden con la máquina cargada)
  const porTramo = {};
  for (const c of verdad.cambios) if (c.picoPrevio >= 2.5) (porTramo[c.tramo] ??= { esperados: 0, golpes: 0 }).esperados += 2;
  for (const g of datos.golpes) {
    const tr = verdad.tramos.find(x => esSacudida(x.nombre) && g.tv >= x.desde && g.tv < x.hasta + 0.25);
    if (tr) (porTramo[tr.nombre] ??= { esperados: 0, golpes: 0 }).golpes++;
  }
  console.log('  ' + Object.entries(porTramo).map(([n, x]) => `${n} ${x.golpes}/${x.esperados}`).join(' · '));
  const esperados = 2 * verdad.cambios.filter(c => c.picoPrevio >= 2.5).length;
  const gSac = datos.golpes.filter(g => enSacudida(g.tv)).length;
  const gQuietos = datos.golpes.filter(g => !enSacudida(g.tv) && enQuieta(g.tv)).length;
  const ms = datos.det.map(d => d.ms).filter(Number.isFinite).sort((a, b) => a - b);
  const hz = datos.det.length / (2 * verdad.duracion);
  const msMedia = ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length);
  console.log(`  manos en la salida real: ${hz.toFixed(1)} detecciones/s · ${msMedia.toFixed(1)} ms (p50 ${ms[ms.length >> 1]?.toFixed(1)}, p95 ${ms[Math.floor(ms.length * 0.95)]?.toFixed(1)}) · render ${estado?.render?.fps} fps · YOLO ${estado?.camara?.fps} inf/s (${estado?.camara?.ms} ms)`);
  chequear(gSac >= 0.8 * esperados && gSac <= 1.2 * esperados, `salida real: golpes de shaker en las sacudidas ${gSac} vs ${esperados} cambios reales`);
  const quietos = datos.golpes.filter(g => !enSacudida(g.tv) && enQuieta(g.tv))
    .map(g => `${g.tv.toFixed(2)} s (${verdad.tramos.find(tr => g.tv >= tr.desde && g.tv < tr.hasta)?.nombre}, fuerza ${g.f.toFixed(2)})`);
  chequear(gQuietos === 0, `salida real: golpes con la mano quieta/lenta = ${gQuietos}${quietos.length ? ` → ${quietos.join(' · ')}` : ''}`);
  chequear(datos.golpes.every(g => g.vale) && eventosShaker > 0, `salida real: Show los acepta (llamada abierta) y avisa a la botonera (${eventosShaker} eventos 'shaker')`);
  chequear(estado?.manos?.modelo === 'ok' && !estado?.manos?.error, `estado.manos: ${JSON.stringify(estado?.manos)}`);
  guardar(`salida-${video.split('/').pop().replace('.mp4', '')}.json`, { porTramo, tConexion, tRecarga, hz, ms: { media: msMedia, p50: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], n: ms.length }, esperados, gSac, gQuietos, eventosShaker, estado });

  // De vuelta a 'rtc': el video de la botonera vuelve solo.
  control.enviar({ t: 'config', cambios: { llamada: { fuente: 'rtc' } } });
  const t2 = Date.now();
  await salida.esperar(`itba.llamada.estado.fuente === 'rtc' && !!itba.llamada.video`, 10000);
  chequear(Date.now() - t2 < 3000, `archivo → rtc en caliente: video de la botonera en ${Date.now() - t2} ms`);
  // Se cierra la botonera: sin video y la ventana se cierra.
  await emisor.send('Page.close', {});
  emisor.cerrar();
  const t3 = Date.now();
  await salida.esperar('!itba.llamada.video && itba.show.abre.v < 0.05', 8000);
  chequear(Date.now() - t3 < 3000, `botonera cerrada: la salida real cierra la ventana en ${Date.now() - t3} ms`);
  await salida.captura(join(SALIDA, 'salida-4b-sin-botonera.png'));

  const propios = salida.errores.filter(e => /llamada|manos|rtc|mediapipe/i.test(e));
  if (salida.errores.length) console.log('  errores de consola de la salida:', salida.errores.slice(0, 6).join(' | '));
  chequear(propios.length === 0, `salida real: sin errores de consola de llamada/manos/rtc${propios.length ? ': ' + propios.slice(0, 3).join(' | ') : ''}`);
  control.enviar({ t: 'escena', id: '0' });
  control.cerrar();
  await cerrarPagina(salida);
}

// ── Banco: ms por detección (no es una prueba: mide) ─────────────────────────────────────────────

async function banco() {
  console.log('\n== Banco de MediaPipe (5 s por variante, video 1280×720 con una mano) ==');
  const p = await chrome.pagina(`${BASE}/pruebas/llamada-banco3.html`, { anchoP: 800, altoP: 500 });
  await p.esperar('Array.isArray(window.banco)', 120000);
  const r = await p.ev('window.banco');
  for (const x of r) {
    console.log(`  ${x.nombre.padEnd(20)} ${String(x.detPorS).padStart(5)} det/s · ms p50 ${String(x.msP50).padStart(5)} p90 ${String(x.msP90).padStart(5)} · rAF p50 ${x.rafP50} p95 ${x.rafP95} máx ${x.rafMax} ms · cuadros > 25 ms: ${x.trabas}`);
  }
  guardar('banco.json', r);
  await cerrarPagina(p);
}

async function cerrarPagina(p) {
  try { await p.send('Page.close', {}); } catch { /* ya cerrada */ }
  p.cerrar();
}
