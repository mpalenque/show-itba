// Corre las pruebas del audio en Chrome sin ventana, con un servidor estático propio (puerto 5213 por
// defecto, ITBA_AUDIO_PUERTO para otro; no usa el 5190 ni la sala):
//   1. pruebas/audio.html?auto      golpes, ring, sonajero, pad (antes grave), robustez, salida, MIDI
//                                    → capturas/audio/ (WAV + espectrogramas + resultados.json)
//   2. fugas: 200 y 1000 golpes con recolección de basura en el medio, contando AudioNodes
//      creados/destruidos con el dominio WebAudio de DevTools, y la carga del hilo de audio con todo
//      sonando (pad, ambientes, interferencia).
//   3. pruebas/audio-archivos.htm   archivos opcionales de public/audio/ (con una carpeta de prueba)
//   4. pruebas/audio-v3.html?auto   pad con tono, ambientes espacializados, interferencia, apagón
//                                    → capturas/audio-v3/ (WAV para escuchar + espectrogramas + resultados.json)
//
//   node tools/audio-prueba.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { levantarServidorAudio } from './audio-servidor.mjs';
import { abrirChrome, sleep } from './cdp.mjs';

const PUERTO = Number(process.env.ITBA_AUDIO_PUERTO) || 5213;
const SALIDA = join(process.cwd(), 'capturas', 'audio');
const SALIDA_V3 = join(process.cwd(), 'capturas', 'audio-v3');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
mkdirSync(SALIDA, { recursive: true });
mkdirSync(SALIDA_V3, { recursive: true });
// Archivos de prueba para la carga de public/audio/ (en una carpeta propia: public/audio/ es de Manuel).
function wav16(ruta, sr, canales) {
  const n = canales[0].length, ch = canales.length;
  const b = Buffer.alloc(44 + n * ch * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * ch * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * ch * 2, 28); b.writeUInt16LE(ch * 2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * ch * 2, 40);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, canales[c][i])) * 32767), 44 + (i * ch + c) * 2);
  writeFileSync(ruta, b);
}
const FIX = join(process.cwd(), 'pruebas', 'audio-archivos', 'audio');
mkdirSync(FIX, { recursive: true });
{
  // bombo.wav: 30 ms de silencio y un golpe de 120 Hz a media escala (tiene que recortarse y normalizarse).
  const sr = 48000, n = Math.round(0.5 * sr), d = new Float32Array(n);
  for (let i = Math.round(0.03 * sr); i < n; i++) { const t = i / sr - 0.03; d[i] = 0.5 * Math.sin(2 * Math.PI * 120 * t) * Math.exp(-t / 0.08); }
  wav16(join(FIX, 'bombo.wav'), sr, [d]);
  // grave.wav: 2 s estéreo a 44.1 kHz de una sierra de 82.4 Hz que NO cierra el bucle (el motor tiene que fundirlo).
  const sr2 = 44100, n2 = 2 * sr2, l = new Float32Array(n2), r = new Float32Array(n2);
  for (let i = 0; i < n2; i++) { const t = i / sr2; let v = 0; for (let k = 1; k < 40; k++) v += Math.sin(2 * Math.PI * 82.4 * k * t) / k; l[i] = 0.25 * v; r[i] = 0.25 * v * 0.9; }
  wav16(join(FIX, 'grave.wav'), sr2, [l, r]);
  // snare.wav roto: tiene que caer al sintetizado con el error explicado.
  writeFileSync(join(FIX, 'snare.wav'), Buffer.from('RIFF\x00\x00\x00\x00WAVEbasura que no es audio'));
  // agua.wav MONO (3 s de ruido filtrado): se espacializa igual que el sintetizado.
  // interferencia.wav (2 s de ruido): reemplaza a las capas de la interferencia.
  let s = 12345;
  const azar = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  const agua = new Float32Array(3 * sr);
  let lp = 0;
  for (let i = 0; i < agua.length; i++) { lp += 0.2 * (azar() - lp); agua[i] = 0.5 * lp; }
  wav16(join(FIX, 'agua.wav'), sr, [agua]);
  const intf = [new Float32Array(2 * sr), new Float32Array(2 * sr)];
  for (const c of intf) for (let i = 0; i < c.length; i++) c[i] = 0.3 * azar();
  wav16(join(FIX, 'interferencia.wav'), sr, intf);
  // fuego.wav ESTÉREO como los de Manuel (public/audio/fuego.m4a): un canal 9.5 dB más bajo que el otro
  // y un silencio largo en el medio (7 s de ruido, 5 s de silencio, 2 s de ruido). El motor tiene que
  // usar el tramo de 7 s y sonar igual por los dos parlantes.
  const fL = new Float32Array(14 * sr), fR = new Float32Array(14 * sr);
  let l1 = 0, l2 = 0;
  for (let i = 0; i < fL.length; i++) {
    l1 += 0.3 * (azar() - l1); l2 += 0.3 * (azar() - l2);
    if (i < 7 * sr || i >= 12 * sr) { fL[i] = 0.6 * l1; fR[i] = 0.2 * l2; }
  }
  wav16(join(FIX, 'fuego.wav'), sr, [fL, fR]);
}
// (La copia .htm es de cuando se servía con Vite: así la página no trae el cliente de recarga.)
copyFileSync(join(process.cwd(), 'pruebas', 'audio.html'), join(process.cwd(), 'pruebas', 'audio.htm'));

// Segunda conexión CDP a la misma página: eventos del dominio WebAudio.
async function espiaWebAudio(puerto, targetId) {
  const s = new WebSocket(`ws://127.0.0.1:${puerto}/devtools/page/${targetId}`, { perMessageDeflate: false });
  await new Promise((r, x) => { s.once('open', r); s.once('error', x); });
  let n = 0;
  const pend = new Map();
  const cuenta = { creados: 0, destruidos: 0, contextos: new Set() };
  s.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? { __error: m.error }); pend.delete(m.id); return; }
    if (m.method === 'WebAudio.audioNodeCreated') cuenta.creados++;
    if (m.method === 'WebAudio.audioNodeWillBeDestroyed') cuenta.destruidos++;
    if (m.method === 'WebAudio.contextCreated') cuenta.contextos.add(m.params.context.contextId + ':' + m.params.context.contextType);
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++n; pend.set(i, r); s.send(JSON.stringify({ id: i, method, params })); });
  return { send, cuenta, cerrar: () => s.close() };
}

async function esperarListo(p, global, ms = 600000) {
  const t0 = Date.now();
  let ultimoPaso = '';
  while (true) {
    const estado = await p.ev(`({ listo: window.${global}?.listo, paso: window.${global}?.paso })`).catch(() => ({}));
    if (estado?.paso && estado.paso !== ultimoPaso) { ultimoPaso = estado.paso; console.log(`  … ${ultimoPaso}`); }
    if (estado?.listo) return;
    if (Date.now() - t0 > ms) throw new Error(`timeout de ${global}`);
    await sleep(250);
  }
}

async function bajarWavs(p, global, carpeta, logEn = () => false) {
  const nombres = await p.ev(`Object.keys(window.${global}.wavs)`);
  for (const nombre of nombres) {
    const b64 = await p.ev(`window.${global}.wavs[${JSON.stringify(nombre)}]`);
    const wav = join(carpeta, `${nombre}.wav`);
    writeFileSync(wav, Buffer.from(b64, 'base64'));
    try {
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-lavfi', 'showspectrumpic=s=900x320:legend=1', join(carpeta, `${nombre}.png`)]);
      // Lo grave se ve en escala logarítmica (en la lineal todo queda aplastado contra el piso).
      if (logEn(nombre)) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-lavfi', 'showspectrumpic=s=900x320:legend=1:fscale=log:start=20:stop=16000', join(carpeta, `${nombre}-log.png`)]);
    } catch (e) { console.log(`  ffmpeg falló con ${nombre}: ${e.message}`); }
  }
}

const srv = await levantarServidorAudio(PUERTO);
const BASE = srv.base;
const chrome = await abrirChrome({ camara: null });
let salidaCodigo = 0;
try {
  // ── 1. Suite general ──
  const p = await chrome.pagina(`${BASE}/pruebas/audio.html?auto`);
  const espia = await espiaWebAudio(chrome.puerto, p.targetId);
  await espia.send('WebAudio.enable');
  await esperarListo(p, 'pruebaAudio');
  const res = await p.ev('window.pruebaAudio.resultados');
  const fallas = await p.ev('window.pruebaAudio.fallas');
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));
  await bajarWavs(p, 'pruebaAudio', SALIDA, n => n.startsWith('grave'));

  // ── 2. Fugas ──
  const gc = async () => { for (let i = 0; i < 3; i++) { await p.send('HeapProfiler.collectGarbage'); await sleep(300); } };
  const heap = async () => (await p.send('Runtime.getHeapUsage')).usedSize;
  const fugas = {};
  await gc();
  const h0 = await heap();
  const c0 = { ...espia.cuenta };
  fugas.r200 = await p.ev('window.pruebaAudio.rafaga(200, 10)');
  await gc(); await sleep(1500); await gc();
  const h1 = await heap();
  const c1 = { ...espia.cuenta };
  fugas.r1000 = await p.ev('window.pruebaAudio.rafaga(1000, 2)');
  await gc(); await sleep(1500); await gc();
  const h2 = await heap();
  const c2 = { ...espia.cuenta };
  fugas.heap = { antes: h0, tras200: h1, tras1000: h2, bytesPorGolpe1000: Math.round((h2 - h1) / 1000) };
  fugas.nodos = {
    golpes200: { creados: c1.creados - c0.creados, destruidos: c1.destruidos - c0.destruidos },
    golpes1000: { creados: c2.creados - c1.creados, destruidos: c2.destruidos - c1.destruidos },
  };
  // Carga del hilo de audio con TODO sonando a la vez (pad, 4 ambientes, vapor, interferencia,
  // sonajero, ring): WebAudio.getRealtimeData del contexto en tiempo real, 3 s después. Y 600 cuadros
  // de ambiente()/interferencia()/tono() no crean nodos.
  const cAntes = { ...espia.cuenta };
  await p.ev(`(async () => {
    const m = window.pruebaAudio.tiempoReal;
    m.grave.objetivo(1, 0.2);
    for (let i = 0; i < 600; i++) {
      m.grave.tono((i % 120) / 120);
      m.ambiente({ capas: [{ el: 1, lo: 0, hi: (i % 100) / 100 }, { el: 0, lo: 0.5, hi: 1 }, { el: 2, lo: 0, hi: 1 }, { el: 3, lo: 0, hi: 1 }], vapor: 0.5 });
      m.interferencia(0.8); m.sonajero(0.5);
      if (i % 30 === 0) await new Promise(r => setTimeout(r, 16));
    }
    m.ring(true);
    await new Promise(r => setTimeout(r, 3000));
  })()`);
  const cTodo = { ...espia.cuenta };
  fugas.nodosPorCuadros = cTodo.creados - cAntes.creados;
  const reales = [...espia.cuenta.contextos].filter(c => c.endsWith(':realtime')).map(c => c.split(':')[0]);
  for (const id of reales) {
    const d = await espia.send('WebAudio.getRealtimeData', { contextId: id });
    if (d?.realtimeData) fugas.tiempoRealTodoSonando = { contextId: id, ...d.realtimeData };
  }
  await p.ev(`(() => { const m = window.pruebaAudio.tiempoReal; m.grave.objetivo(0, 0.2); m.ambiente({ capas: [] }); m.interferencia(0); m.sonajero(0); m.ring(false); })()`);
  res.fugas = fugas;
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));

  const v200 = fugas.r200.vocesAlFinal === 0, v1000 = fugas.r1000.vocesAlFinal === 0;
  const pendientes = (fugas.nodos.golpes1000.creados - fugas.nodos.golpes1000.destruidos);
  const okNodos = pendientes <= 40;
  const okHeap = fugas.heap.bytesPorGolpe1000 < 200;
  const okCuadros = fugas.nodosPorCuadros === 0 || fugas.nodosPorCuadros <= 3;     // el ring crea 2
  const carga = fugas.tiempoRealTodoSonando?.renderCapacity;
  const okCarga = !(carga > 0.5);
  if (!(v200 && v1000)) fallas.push('4 quedaron voces vivas');
  if (!okNodos) fallas.push(`4 nodos no destruidos: ${pendientes}`);
  if (!okHeap) fallas.push(`4 el heap crece ${fugas.heap.bytesPorGolpe1000} B por golpe`);
  if (!okCuadros) fallas.push(`4 los cuadros crean nodos: ${fugas.nodosPorCuadros}`);
  if (!okCarga) fallas.push(`4 hilo de audio cargado con todo sonando: ${carga}`);
  console.log(`\n${v200 && v1000 ? 'OK ' : 'MAL'} 4 voces vuelven a 0 (200: max ${fugas.r200.maxVoces} → ${fugas.r200.vocesAlFinal}; 1000: max ${fugas.r1000.maxVoces} → ${fugas.r1000.vocesAlFinal})`);
  console.log(`${okNodos ? 'OK ' : 'MAL'} 4 AudioNodes: 200 golpes creó ${fugas.nodos.golpes200.creados}/destruyó ${fugas.nodos.golpes200.destruidos}; 1000 golpes creó ${fugas.nodos.golpes1000.creados}/destruyó ${fugas.nodos.golpes1000.destruidos}`);
  console.log(`${okHeap ? 'OK ' : 'MAL'} 4 heap JS: ${h0} → ${h1} → ${h2} B (${fugas.heap.bytesPorGolpe1000} B/golpe)`);
  console.log(`${okCuadros ? 'OK ' : 'MAL'} 4 600 cuadros de ambiente/interferencia/tono/sonajero crearon ${fugas.nodosPorCuadros} nodos (el ring, 2)`);
  console.log(`${okCarga ? 'OK ' : 'MAL'} 4 hilo de audio con todo sonando: renderCapacity ${carga?.toFixed?.(4)}, varianza del callback ${fugas.tiempoRealTodoSonando?.callbackIntervalVariance}`);

  // ── 3. Archivos de public/audio/ (con la carpeta de prueba) ──
  const pa = await chrome.pagina(`${BASE}/pruebas/audio-archivos.htm`);
  await pa.esperar('window.pruebaArchivos?.listo === true', 90000);
  const ra = await pa.ev('window.pruebaArchivos');
  res.archivos = ra;
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));
  const okOrigen = ra.muestras?.bombo === 'audio/bombo.wav' && ra.muestras?.grave === 'audio/grave.wav' && ra.muestras?.snare === 'sintetizado' && ra.muestras?.shaker === 'sintetizado';
  const okError = /snare\.wav no se pudo decodificar/.test(ra.error ?? '') && !/shaker|bombo|grave|agua|fuego|interferencia/.test(ra.error ?? '');
  const okBombo = ra.bomboArrancaMs >= 0 && ra.bomboArrancaMs - ra.bomboSintetizadoArrancaMs < 2.5;
  const okFiltro = ra.agudosAbierto > ra.agudosCerrado * 10;
  const okBucle = ra.saltoEnBucle <= ra.saltoGeneral * 1.05 && ra.nan === 0;
  const t = ra.tonoArchivo ?? {};
  const cerca = (a, b) => Math.abs(a / b - 1) < 0.03;
  const okTono = cerca(t[0], 41.2) && cerca(t[0.5], 82.4) && cerca(t[1], 164.8);
  const okV3 = ra.muestrasV3?.agua === 'audio/agua.wav' && ra.muestrasV3?.interferencia === 'audio/interferencia.wav' && ra.muestrasV3?.fuego === 'audio/fuego.wav' && ra.muestrasV3?.tierra === 'sintetizado';
  const fa = ra.fuegoArchivo ?? {};
  const okFuegoLR = Math.abs(fa.difCompletaDb) < 1.5 && Math.abs(fa.derechaVsCompletaDb) < 3 && fa.izquierdaAlEntrarDb < -60;
  const okFuegoTramo = Math.abs(fa.duracion - 6.5) < 0.15 && fa.pozoDb > -12;
  const okAgua = ra.aguaArchivo && ra.aguaArchivo.L > 1e-3 && 20 * Math.log10(ra.aguaArchivo.R / ra.aguaArchivo.L + 1e-12) < -30;
  const okInterf = ra.interfArchivo && ra.interfArchivo.L > 1e-3 && Math.abs(20 * Math.log10(ra.interfArchivo.L / ra.interfArchivo.R)) < 1;
  for (const [ok, txt] of [
    [okOrigen, `archivos: bombo/grave del archivo, snare roto y shaker ausente → sintetizados ${JSON.stringify(ra.muestras)}`],
    [okError, `archivos: error explicado sólo para el roto (un 404 no es error): ${ra.error}`],
    [okBombo, `archivos: el bombo arranca sin el silencio del archivo (${ra.bomboArrancaMs} ms vs sintetizado ${ra.bomboSintetizadoArrancaMs} ms; latencia de la cadena master ${ra.latenciaCadenaMs} ms)`],
    [okFiltro, `archivos: el grave del archivo pasa por el filtro (agudos cerrado ${ra.agudosCerrado} vs abierto ${ra.agudosAbierto})`],
    [okBucle, `archivos: el bucle del grave no tiene costura (salto en la vuelta ${ra.saltoEnBucle} vs general ${ra.saltoGeneral})`],
    [okTono, `archivos: el pad de archivo sigue el tono (altura 0 / 0.5 / 1 → ${t[0]} / ${t[0.5]} / ${t[1]} Hz; esperado 41.2 / 82.4 / 164.8 ±3 %)`],
    [okV3, `archivos: agua.wav e interferencia.wav reemplazan a los sintetizados, el resto queda ${JSON.stringify(ra.muestrasV3)}`],
    [okAgua, `archivos: agua.wav mono espacializada ([0,0.15] → izquierda ${ra.aguaArchivo?.L?.toFixed(4)}, derecha ${ra.aguaArchivo?.R?.toExponential(1)})`],
    [okInterf, `archivos: interferencia.wav suena con n = 1 (L ${ra.interfArchivo?.L?.toFixed(4)}, R ${ra.interfArchivo?.R?.toFixed(4)})`],
    [okFuegoLR, `archivos: fuego.wav estéreo desparejo (9.5 dB) suena parejo: pantalla completa L − R ${fa.difCompletaDb} dB (±1.5), entrando por la derecha a ${fa.derechaVsCompletaDb} dB de la completa (±3), izquierda ${fa.izquierdaAlEntrarDb} dB`],
    [okFuegoTramo, `archivos: fuego.wav con 5 s de silencio en el medio: usa el tramo que suena (bucle ${fa.duracion} s, esperado 6.5) y no tiene pozos (ventana de 250 ms más baja ${fa.pozoDb} dB de la mediana)`],
  ]) { console.log(`${ok ? 'OK ' : 'MAL'} ${txt}`); if (!ok) fallas.push(txt); }
  if (ra.excepcion) { console.log('excepción en audio-archivos:', ra.excepcion); fallas.push('excepción en audio-archivos'); }
  const erroresArchivos = pa.errores.filter(e => !/^\[audio\]/.test(e));
  if (erroresArchivos.length) { console.log('errores de consola (archivos):', erroresArchivos); fallas.push('errores de consola en audio-archivos'); }

  const logs = p.logs.filter(l => l.includes('[prueba]')).map(l => l.replace('[log] [prueba] ', ''));
  console.log('\n' + logs.join('\n'));
  const errores = p.errores.filter(e => !/^\[audio\]/.test(e));

  // ── 4. Suite v3 ──
  console.log('\n── audio v3 ──');
  const p3 = await chrome.pagina(`${BASE}/pruebas/audio-v3.html?auto`);
  await esperarListo(p3, 'pruebaV3');
  const res3 = await p3.ev('window.pruebaV3.resultados');
  const fallas3 = await p3.ev('window.pruebaV3.fallas');
  writeFileSync(join(SALIDA_V3, 'resultados.json'), JSON.stringify(res3, null, 2));
  await bajarWavs(p3, 'pruebaV3', SALIDA_V3, () => true);
  console.log(p3.logs.filter(l => l.includes('[prueba]')).map(l => l.replace('[log] [prueba] ', '')).join('\n'));
  const errores3 = p3.errores.filter(e => !/^\[audio\]/.test(e));

  console.log(`\nerrores de consola: ${[...errores, ...errores3].length ? [...errores, ...errores3].join('\n') : 'ninguno'}`);
  console.log(`avisos del motor: ${[...p.logs, ...p3.logs].filter(l => l.startsWith('[warning]')).join(' | ') || 'ninguno'}`);
  const todas = [...fallas, ...fallas3];
  console.log(`\nFALLAS: ${todas.length ? '\n  ' + todas.join('\n  ') : 'ninguna'}`);
  console.log(`WAV para escuchar: ${SALIDA_V3}`);
  if (todas.length || errores.length || errores3.length) salidaCodigo = 1;
} catch (e) {
  console.error(e);
  salidaCodigo = 2;
} finally {
  await chrome.cerrar();
  await srv.bajar();
}
process.exit(salidaCodigo);
