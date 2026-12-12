// Prueba rápida del render: abre la página de prueba y saca capturas de los estados pedidos.
//   node tools/render-rapido.mjs fuego agua ...      (capturas en capturas/render/rapido-<estado>.png)
//   VIDEO=1 → pone pruebas/medios/render-llamada.mp4 como video de la llamada.
//   CHISPAS=1 → tira chispas y captura en vivo (sin tiempo fijo).
import { abrirChrome, sleep } from './cdp.mjs';

const estados = process.argv.slice(2);
const ancho = Number(process.env.ANCHO || 1920), alto = Number(process.env.ALTO || 1080);
const tFijo = process.env.T ? Number(process.env.T) : 12.3;
const chrome = await abrirChrome({ ancho, alto });
try {
  const p = await chrome.pagina('http://localhost:5190/pruebas/render.html?p=negro');
  await p.esperar('window.prueba?.listo === true || window.prueba?.error', 30000);
  const err = await p.ev('window.prueba.error');
  if (err) throw new Error(err);
  console.log('renderer:', await p.ev('JSON.stringify(prueba.render.info)'));
  if (process.env.VIDEO) console.log('video:', JSON.stringify(await p.ev('prueba.ponerVideo("pruebas/medios/render-llamada.mp4")')));
  for (const e of estados) {
    if (process.env.CHISPAS) {
      await p.ev(`prueba.poner(${JSON.stringify(e)})`);
      await p.ev(`(() => { const r = prueba.render;
        r.chispas(0.25, 0.55, { n: 60, fuerza: 1.0, color: [1, 0.65, 0.25] });
        r.chispas(0.5, 0.4, { n: 80, fuerza: 1.4, color: [1, 1, 1] });
        r.chispas(0.75, 0.6, { n: 60, fuerza: 0.8, color: [0.5, 0.8, 1] }); })()`);
      await sleep(Number(process.env.ESPERA || 180));
    } else {
      await p.ev(`prueba.poner(${JSON.stringify(e)}, { t: ${tFijo} })`);
      await p.ev('prueba.esperarCuadros(6)');
    }
    await p.captura(`capturas/render/rapido-${e}.png`);
    console.log('captura', e, JSON.stringify(await p.ev('prueba.render.rectLlamada')));
  }
  await sleep(200);
  console.log('errores:', JSON.stringify(p.errores));
  console.log('logs:', p.logs.filter(l => !l.includes('[vite]') && !l.includes('favicon')).slice(-20).join('\n'));
} finally {
  await chrome.cerrar();
}
