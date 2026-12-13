// Prueba rápida del render: abre la página de prueba y saca capturas de los estados pedidos.
//   node tools/render-rapido.mjs mezcla contacto ...      (capturas en capturas/render-v3/rapido-<estado>.png)
//   VIDEO=1 → pone pruebas/medios/render-llamada.mp4 como video de la llamada.
//   T=12.3 → tiempo congelado (por defecto 12.3).  PUERTO=5212 (servidor estático propio).
//   ANCHO / ALTO → tamaño de la ventana (por defecto 1920×1080).
import { abrirChrome } from './cdp.mjs';
import { servidorRender } from './render-servidor.mjs';

const estados = process.argv.slice(2);
const ancho = Number(process.env.ANCHO || 1920), alto = Number(process.env.ALTO || 1080);
const tFijo = process.env.T ? Number(process.env.T) : 12.3;
const dir = process.env.DIR || 'capturas/render-v3';
const srv = await servidorRender(Number(process.env.PUERTO || 5212));
const chrome = await abrirChrome({ ancho, alto });
try {
  const p = await chrome.pagina(`${srv.base}/pruebas/render.html?p=negro`);
  await p.esperar('window.prueba?.listo === true || window.prueba?.error', 30000);
  const err = await p.ev('window.prueba.error');
  if (err) throw new Error(err);
  console.log('renderer:', await p.ev('JSON.stringify(prueba.render.info)'));
  if (process.env.VIDEO) console.log('video:', JSON.stringify(await p.ev('prueba.ponerVideo("pruebas/medios/render-llamada.mp4")')));
  for (const e of estados) {
    await p.ev(`prueba.poner(${JSON.stringify(e)}, { t: ${tFijo} })`);
    await p.ev('prueba.esperarCuadros(6)');
    await p.captura(`${dir}/rapido-${e}.png`);
    console.log('captura', e, 'errores render:', await p.ev('prueba.render.errores'), await p.ev('prueba.render.error'));
  }
  console.log('errores:', JSON.stringify(p.errores));
  console.log('logs:', p.logs.filter(l => !l.includes('favicon')).slice(-20).join('\n'));
} finally {
  await chrome.cerrar();
  await srv.cerrar();
}
