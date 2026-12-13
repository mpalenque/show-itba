// Humo del banco manual (pruebas/audio.html sin ?auto): que cargue sin errores y que los botones
// arranquen el motor y suenen (voces > 0). La prueba completa es tools/audio-prueba.mjs.
// Servidor estático propio en 5213 (ITBA_AUDIO_PUERTO para otro): no usa el 5190.
import { levantarServidorAudio } from './audio-servidor.mjs';
import { abrirChrome, sleep } from './cdp.mjs';
const srv = await levantarServidorAudio(Number(process.env.ITBA_AUDIO_PUERTO) || 5213);
const chrome = await abrirChrome({});
try {
  const p = await chrome.pagina(`${srv.base}/pruebas/audio.html`);
  await p.esperar('document.readyState === "complete"', 15000);
  await p.ev(`document.querySelector('[data-a=grave]').click()`);
  await sleep(1500);
  await p.ev(`(() => { const r = document.getElementById('corte'); r.value = 0.8; r.dispatchEvent(new Event('input')); })()`);
  const pulso = await p.ev('window.pruebaAudio.manual.grave.nivelActual');
  await p.ev(`document.querySelector('[data-a=bombo]').click()`);
  await sleep(100);
  const m = await p.ev(`(() => { const m = window.pruebaAudio.manual; return { estado: m.estado, voces: m.voces, muestras: m.muestras, error: m.error }; })()`);
  await p.ev(`document.querySelector('[data-a=ring]').click()`);
  await sleep(800);
  const ring = await p.ev('!!window.pruebaAudio.manual._ring');
  await p.ev(`document.querySelector('[data-a=ring]').click()`);
  await sleep(300);
  const ok = m.estado === 'running' && m.voces >= 1 && pulso > 0.1 && ring && !p.errores.length;
  console.log(`${ok ? 'OK ' : 'MAL'} banco manual: ${JSON.stringify({ ...m, pulso, ring, errores: p.errores })}`);
  process.exitCode = ok ? 0 : 1;
} finally { await chrome.cerrar(); await srv.bajar(); }
