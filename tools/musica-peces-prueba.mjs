// Prueba de la MÚSICA DE LOS PECES (escena 6) en Chrome sin ventana, con el servidor estático de las
// pruebas de audio (puerto 5214 por defecto, ITBA_AUDIO_PUERTO para otro; no usa el 5190 ni la sala).
// Corre pruebas/musica-peces.html?auto (el motor completo en OfflineAudioContext) y deja en
// capturas/musica-peces/ el WAV de la escena guionada (para escucharla), su espectrograma y
// resultados.json. Sale con código 1 si algo falla.
//
//   node tools/musica-peces-prueba.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { levantarServidorAudio } from './audio-servidor.mjs';
import { abrirChrome, sleep } from './cdp.mjs';

const PUERTO = Number(process.env.ITBA_AUDIO_PUERTO) || 5214;
const SALIDA = join(process.cwd(), 'capturas', 'musica-peces');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
mkdirSync(SALIDA, { recursive: true });

const srv = await levantarServidorAudio(PUERTO);
const chrome = await abrirChrome({ ancho: 900, alto: 700 });
let codigo = 0;
try {
  const p = await chrome.pagina(`${srv.base}/pruebas/musica-peces.html?auto`);
  const t0 = Date.now();
  let paso = '';
  while (true) {
    const e = await p.ev('({ listo: window.pruebaPeces?.listo, paso: window.pruebaPeces?.paso })').catch(() => ({}));
    if (e?.paso && e.paso !== paso) { paso = e.paso; console.log(`  … ${paso}`); }
    if (e?.listo) break;
    if (Date.now() - t0 > 600000) throw new Error('timeout');
    await sleep(300);
  }
  console.log(p.logs.filter(l => l.includes('[prueba]')).map(l => l.replace('[log] [prueba] ', '')).join('\n'));
  writeFileSync(join(SALIDA, 'resultados.json'), JSON.stringify(await p.ev('window.pruebaPeces.resultados'), null, 2));
  for (const nombre of await p.ev('Object.keys(window.pruebaPeces.wavs)')) {
    const wav = join(SALIDA, `${nombre}.wav`);
    writeFileSync(wav, Buffer.from(await p.ev(`window.pruebaPeces.wavs[${JSON.stringify(nombre)}]`), 'base64'));
    try { execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-lavfi', 'showspectrumpic=s=1200x360:legend=1:fscale=log:start=30:stop=16000', join(SALIDA, `${nombre}.png`)]); }
    catch (e) { console.log(`  ffmpeg: ${e.message}`); }
  }
  const fallas = await p.ev('window.pruebaPeces.fallas');
  const errores = p.errores;
  console.log(`\nerrores de consola: ${errores.length ? errores.join('\n') : 'ninguno'}`);
  console.log(`FALLAS: ${fallas.length ? '\n  ' + fallas.join('\n  ') : 'ninguna'}`);
  console.log(`WAV para escuchar: ${SALIDA}`);
  if (fallas.length || errores.length) codigo = 1;
} catch (e) {
  console.error(e);
  codigo = 2;
} finally {
  await chrome.cerrar();
  await srv.bajar();
}
process.exit(codigo);
