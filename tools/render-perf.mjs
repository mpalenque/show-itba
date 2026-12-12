// Costo de GPU por estado, medido de forma bloqueante (n cuadros de dibujar + readPixels, que obliga
// a la GPU a terminar). Más confiable que el timer de GPU en Metal/ANGLE.
//   node tools/render-perf.mjs [ancho alto]
import { abrirChrome, sleep } from './cdp.mjs';

const ancho = Number(process.argv[2] || 1920), alto = Number(process.argv[3] || 1080);
const estados = (process.env.ESTADOS || 'negro,linea03,fuego,agua,tierra,aire,h_fuego,fuego_agua,tierra_aire,bombo,snare,llamada1,pesado').split(',');
const chrome = await abrirChrome({ ancho, alto });
try {
  const p = await chrome.pagina('http://localhost:5190/pruebas/render.html?p=negro');
  await p.esperar('window.prueba?.listo === true', 30000);
  await p.ev('prueba.ponerVideo("pruebas/medios/render-llamada.mp4")');
  await sleep(300);
  // Calentar (compilación perezosa del driver, asignación de destinos).
  for (const e of estados) await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 5)`);
  // 3 rondas intercaladas; el mínimo de cada estado (el ruido de reloj de la GPU sólo suma).
  const res = {};
  for (let ronda = 0; ronda < 3; ronda++) {
    for (const e of estados) {
      const ms = await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 60)`);
      res[e] = Math.min(res[e] ?? Infinity, Number(ms.toFixed(2)));
    }
  }
  console.log(`${ancho}x${alto} ms por cuadro (bloqueante, incluye ~0.3–1 ms de sincronización):`);
  for (const [e, ms] of Object.entries(res)) console.log('  ', e.padEnd(12), ms);
  console.log('errores:', JSON.stringify(p.errores));
} finally {
  await chrome.cerrar();
}
