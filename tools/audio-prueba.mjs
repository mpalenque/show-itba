// Corre pruebas/audio.html?auto en Chrome sin ventana, escribe los WAV y los espectrogramas en
// capturas/audio/ y hace la prueba de fugas (200 y 1000 golpes con recolección de basura en el
// medio, contando AudioNodes creados/destruidos con el dominio WebAudio de DevTools).
//
//   node tools/audio-prueba.mjs            (con el servidor de Vite andando en el 5190)
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { abrirChrome, sleep } from './cdp.mjs';

const BASE = process.env.ITBA_URL ?? 'http://localhost:5190';
const SALIDA = join(process.cwd(), 'capturas', 'audio');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
mkdirSync(SALIDA, { recursive: true });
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
}

// La página se abre como .htm: Vite la sirve tal cual, SIN su cliente de HMR. Si no, cualquier archivo
// que otro módulo guarde durante la prueba manda un full-reload a todas las páginas y la corta.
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

const chrome = await abrirChrome({ camara: null });
let salidaCodigo = 0;
try {
  const p = await chrome.pagina(`${BASE}/pruebas/audio.htm?auto`);
  const espia = await espiaWebAudio(chrome.puerto, p.targetId);
  await espia.send('WebAudio.enable');
  const t0 = Date.now();
  let ultimoPaso = '';
  while (true) {
    const estado = await p.ev('({ listo: window.pruebaAudio?.listo, paso: window.pruebaAudio?.paso })').catch(() => ({}));
    if (estado?.paso && estado.paso !== ultimoPaso) { ultimoPaso = estado.paso; console.log(`  … ${ultimoPaso}`); }
    if (estado?.listo) break;
    if (Date.now() - t0 > 300000) throw new Error('timeout de las pruebas');
    await sleep(250);
  }
  const res = await p.ev('window.pruebaAudio.resultados');
  const fallas = await p.ev('window.pruebaAudio.fallas');
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));

  // WAVs + espectrogramas.
  const nombres = await p.ev('Object.keys(window.pruebaAudio.wavs)');
  for (const nombre of nombres) {
    const b64 = await p.ev(`window.pruebaAudio.wavs[${JSON.stringify(nombre)}]`);
    const wav = join(SALIDA, `${nombre}.wav`);
    writeFileSync(wav, Buffer.from(b64, 'base64'));
    try {
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-lavfi', 'showspectrumpic=s=800x300:legend=1', join(SALIDA, `${nombre}.png`)]);
      // El grave se ve en escala logarítmica (en la lineal todo queda aplastado contra el piso).
      if (nombre.startsWith('grave')) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-lavfi', 'showspectrumpic=s=800x300:legend=1:fscale=log:start=20:stop=6000', join(SALIDA, `${nombre}-log.png`)]);
    } catch (e) { console.log(`  ffmpeg falló con ${nombre}: ${e.message}`); }
  }

  // ── Prueba 4: fugas ──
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
  // Carga del hilo de audio (WebAudio.getRealtimeData del contexto en tiempo real).
  const reales = [...espia.cuenta.contextos].filter(c => c.endsWith(':realtime')).map(c => c.split(':')[0]);
  for (const id of reales) {
    const d = await espia.send('WebAudio.getRealtimeData', { contextId: id });
    if (d?.realtimeData) fugas.tiempoReal = { contextId: id, ...d.realtimeData };
  }
  res.fugas = fugas;
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));

  const v200 = fugas.r200.vocesAlFinal === 0, v1000 = fugas.r1000.vocesAlFinal === 0;
  const pendientes = (fugas.nodos.golpes1000.creados - fugas.nodos.golpes1000.destruidos);
  const okNodos = pendientes <= 40;
  const okHeap = fugas.heap.bytesPorGolpe1000 < 200;
  if (!(v200 && v1000)) fallas.push('4 quedaron voces vivas');
  if (!okNodos) fallas.push(`4 nodos no destruidos: ${pendientes}`);
  if (!okHeap) fallas.push(`4 el heap crece ${fugas.heap.bytesPorGolpe1000} B por golpe`);
  console.log(`\n${v200 && v1000 ? 'OK ' : 'MAL'} 4 voces vuelven a 0 (200: max ${fugas.r200.maxVoces} → ${fugas.r200.vocesAlFinal}; 1000: max ${fugas.r1000.maxVoces} → ${fugas.r1000.vocesAlFinal})`);
  console.log(`${okNodos ? 'OK ' : 'MAL'} 4 AudioNodes: 200 golpes creó ${fugas.nodos.golpes200.creados}/destruyó ${fugas.nodos.golpes200.destruidos}; 1000 golpes creó ${fugas.nodos.golpes1000.creados}/destruyó ${fugas.nodos.golpes1000.destruidos}`);
  console.log(`${okHeap ? 'OK ' : 'MAL'} 4 heap JS: ${h0} → ${h1} → ${h2} B (${fugas.heap.bytesPorGolpe1000} B/golpe)`);
  if (fugas.tiempoReal) console.log(`    hilo de audio: renderCapacity ${fugas.tiempoReal.renderCapacity?.toFixed?.(4)}, varianza callback ${fugas.tiempoReal.callbackIntervalVariance}`);

  // ── Archivos de public/audio/ (con la carpeta de prueba) ──
  const pa = await chrome.pagina(`${BASE}/pruebas/audio-archivos.htm`);
  await pa.esperar('window.pruebaArchivos?.listo === true', 60000);
  const ra = await pa.ev('window.pruebaArchivos');
  res.archivos = ra;
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(res, null, 2));
  const okOrigen = ra.muestras?.bombo === 'audio/bombo.wav' && ra.muestras?.grave === 'audio/grave.wav' && ra.muestras?.snare === 'sintetizado' && ra.muestras?.shaker === 'sintetizado';
  const okError = /snare\.wav no se pudo decodificar/.test(ra.error ?? '') && !/shaker|bombo|grave/.test(ra.error ?? '');
  const okBombo = ra.bomboArrancaMs >= 0 && ra.bomboArrancaMs - ra.bomboSintetizadoArrancaMs < 2.5;
  const okFiltro = ra.agudosAbierto > ra.agudosCerrado * 10;
  const okBucle = ra.saltoEnBucle <= ra.saltoGeneral * 1.05 && ra.nan === 0;
  for (const [ok, txt] of [
    [okOrigen, `archivos: bombo/grave del archivo, snare roto y shaker ausente → sintetizados ${JSON.stringify(ra.muestras)}`],
    [okError, `archivos: error explicado sólo para el roto (un 404 no es error): ${ra.error}`],
    [okBombo, `archivos: el bombo arranca sin el silencio del archivo (${ra.bomboArrancaMs} ms vs sintetizado ${ra.bomboSintetizadoArrancaMs} ms; latencia de la cadena master ${ra.latenciaCadenaMs} ms)`],
    [okFiltro, `archivos: el grave del archivo pasa por el filtro (agudos cerrado ${ra.agudosCerrado} vs abierto ${ra.agudosAbierto})`],
    [okBucle, `archivos: el bucle del grave no tiene costura (salto en la vuelta ${ra.saltoEnBucle} vs general ${ra.saltoGeneral})`],
  ]) { console.log(`${ok ? 'OK ' : 'MAL'} ${txt}`); if (!ok) fallas.push(txt); }
  if (ra.excepcion) { console.log('excepción en audio-archivos:', ra.excepcion); fallas.push('excepción en audio-archivos'); }
  const erroresArchivos = pa.errores.filter(e => !/^\[audio\]/.test(e));
  if (erroresArchivos.length) { console.log('errores de consola (archivos):', erroresArchivos); fallas.push('errores de consola en audio-archivos'); }

  const logs = p.logs.filter(l => l.includes('[prueba]')).map(l => l.replace('[log] [prueba] ', ''));
  console.log('\n' + logs.join('\n'));
  const errores = p.errores.filter(e => !/^\[audio\]/.test(e));
  console.log(`\nerrores de consola: ${errores.length ? errores.join('\n') : 'ninguno'}`);
  console.log(`avisos del motor: ${p.logs.filter(l => l.startsWith('[warning]')).join(' | ') || 'ninguno'}`);
  console.log(`\nFALLAS: ${fallas.length ? '\n  ' + fallas.join('\n  ') : 'ninguna'}`);
  if (fallas.length || errores.length) salidaCodigo = 1;
} catch (e) {
  console.error(e);
  salidaCodigo = 2;
} finally {
  await chrome.cerrar();
}
process.exit(salidaCodigo);
