// Resistencia del render: N segundos del peor caso alternando elementos imagen/video/generado,
// chispas y cambios de escala; cuenta texturas/FBO creados y borrados (fugas) y mira el heap de JS.
//   node tools/render-soak.mjs [segundos=40]      (servidor estático propio en el 5212; PUERTO=… para otro)
import { abrirChrome, sleep } from './cdp.mjs';
import { servidorRender } from './render-servidor.mjs';

const seg = Number(process.argv[2] || 40);
const srv = await servidorRender(Number(process.env.PUERTO || 5212));
const chrome = await abrirChrome({ ancho: 1920, alto: 1080 });
try {
  const p = await chrome.pagina(`${srv.base}/pruebas/render.html?p=pesado`);
  await p.esperar('window.prueba?.listo === true', 30000);
  await p.ev('prueba.ponerVideo("pruebas/medios/render-llamada.mp4")');
  // Contadores de objetos de GL.
  await p.ev(`(() => {
    const gl = prueba.render.gl;
    window.cuenta = { tex: 0, fb: 0 };
    for (const [crear, borrar, k] of [['createTexture', 'deleteTexture', 'tex'], ['createFramebuffer', 'deleteFramebuffer', 'fb']]) {
      const c = gl[crear].bind(gl), b = gl[borrar].bind(gl);
      gl[crear] = () => { cuenta[k]++; return c(); };
      gl[borrar] = o => { if (o) cuenta[k]--; return b(o); };
    }
  })()`);
  await sleep(1000);
  const heap0 = await p.ev('performance.memory?.usedJSHeapSize ?? 0');
  const cuenta0 = await p.ev('({ ...cuenta })');
  const t0 = Date.now();
  let k = 0;
  const estados = ['pesado', 'escena2', 'saltos', 'apertura', 'quiebreVivo', 'superpuestos', 'despliegueVivo', 'tierra_aire', 'mismoLado', 'v2'];
  while (Date.now() - t0 < seg * 1000) {
    const est = estados[k % estados.length];
    await p.ev(`(async () => {
      prueba.poner('${est}');
      const r = prueba.render;
      const archivos = ['', 'pruebas/medios/render-prueba.jpg', 'pruebas/medios/render-elemento.mp4', 'no-existe.png'];
      await r.cargarElemento(${k % 4}, { archivo: archivos[${k} % 4] });
      r.chispas(Math.random(), Math.random(), { n: 120, fuerza: 1.5, color: [1, 0.6, 0.2] });
      if (${k} % 7 === 3) r.setEscala(0.6); else if (${k} % 7 === 5) r.setEscala(1);
    })()`);
    k++;
    await sleep(400);
  }
  for (let i = 0; i < 4; i++) await p.ev(`prueba.render.cargarElemento(${i}, { archivo: '' })`);
  await p.ev('prueba.render.setEscala(1)');
  await sleep(1500);
  await p.ev('window.gc?.()');
  const heap1 = await p.ev('performance.memory?.usedJSHeapSize ?? 0');
  const cuenta1 = await p.ev('({ ...cuenta })');
  const r = await p.ev('({ errores: prueba.render.errores, error: prueba.render.error, chispas: prueba.render._chispas.n, fps: prueba.render.fps })');
  console.log(JSON.stringify({ segundos: seg, ciclos: k, heapMB: [heap0 / 1e6, heap1 / 1e6].map(x => x.toFixed(1)), texturasVivasNetas: cuenta1.tex - cuenta0.tex, fbNetos: cuenta1.fb - cuenta0.fb, ...r, erroresConsola: p.errores }, null, 1));
} finally {
  await chrome.cerrar();
  await srv.cerrar();
}
