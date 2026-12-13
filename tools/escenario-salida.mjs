// Prueba de INTEGRACIÓN de la visión del escenario con la salida real (index.html → main.js → Show):
// un servidor aislado (Vite + sala en otro puerto, con su propio config.local.json: ver
// tools/botonera-servidor.mjs), Chrome sin ventana con tools/medios/saltos.y4m como cámara y una
// botonera simulada por WebSocket.
//
//   node tools/escenario-salida.mjs
//
// Verifica: que la salida abre la cámara y carga el modelo UNA vez (Show.setConfig llama a
// esc.setConfig antes de esc.iniciar, y la sala vuelve a mandar la config con cada cambio), que los
// cambios de config que no son de cámara/modelo no reabren nada, que en la escena 3 (Saltos) los saltos
// llegan como golpes con el lado correcto (A a la izquierda = bombo, B a la derecha = snare) y que la
// consola queda limpia. Informe en capturas/escenario/informe-salida.json.
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAPT = join(RAIZ, 'capturas', 'escenario');
mkdirSync(CAPT, { recursive: true });
const log = (...a) => console.log('[salida]', ...a);

// Cuenta pedidos de cámara y descargas de modelos de la página.
const CONTADORES = `(() => {
  window.__cuentas = { gum: 0, onnx: 0 };
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) { const o = md.getUserMedia.bind(md); md.getUserMedia = c => { if (c?.video) __cuentas.gum++; return o(c); }; }
  const f = window.fetch.bind(window);
  window.fetch = (u, ...r) => { if (String(u?.url ?? u).includes('.onnx')) __cuentas.onnx++; return f(u, ...r); };
})();`;

const srv = await levantarServidor(Number(process.env.PUERTO) || 5214);
const chrome = await abrirChrome({ camara: join(RAIZ, 'tools', 'medios', 'saltos.y4m'), ancho: 1280, alto: 720 });
const res = {};
let p = null, ctl = null;
try {
  ctl = await clienteSala('control', srv.base);
  // Primero un archivo cualquiera del mismo origen (permisos), después la salida con los contadores.
  p = await chrome.pagina(`${srv.base}/src/comun/config.js`, { anchoP: 1280, altoP: 720 });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: CONTADORES });
  await p.send('Page.navigate', { url: `${srv.base}/` });
  await p.esperar('window.itba?.esc?.estado?.camara === "ok" && window.itba.esc.estado.modelo === "ok" && window.itba.esc.personas.length === 2', 90000);
  const foto = () => p.ev('({ ...__cuentas, genCamara: itba.esc._genCamara, genModelo: itba.esc._genModelo, estado: { ...itba.esc.estado }, personas: itba.esc.personas.map(x => ({ id: x.id, xP: x.xPantalla })) })');
  res.arranque = await foto();
  res.arranque.ok = res.arranque.gum === 1 && res.arranque.onnx === 1;
  log('arranque', JSON.stringify(res.arranque));

  // La botonera cambia cosas que no son de cámara ni de modelo: la sala reparte la config completa
  // cada vez, Show.setConfig → esc.setConfig. Nada se reabre.
  for (const u of [0.08, 0.075, 0.07]) { ctl.enviar({ t: 'config', cambios: { saltos: { umbral: u } } }); await sleep(300); }
  ctl.enviar({ t: 'config', cambios: { costura: { suavizado: 0.2 } } });
  await sleep(300);
  ctl.enviar({ t: 'config', cambios: { costura: { suavizado: 0.15 } } });
  await sleep(1500);
  res.configs = await foto();
  res.configs.ok = res.configs.gum === 1 && res.configs.onnx === 1 && res.configs.genCamara === res.arranque.genCamara && res.configs.personas.length === 2;
  log('configs', JSON.stringify(res.configs));

  // Escena 3 (Saltos, v3): golpes por los saltos.
  ctl.recibidos.length = 0;
  ctl.enviar({ t: 'escena', id: '3' });
  await sleep(14000);
  await p.captura(join(CAPT, 'salida-3.png'));
  const golpes = ctl.recibidos.filter(m => m.t === 'evento' && (m.tipo === 'bombo' || m.tipo === 'snare'));
  const est = ctl.ultimo('estado');
  res.escena3 = {
    golpes: golpes.length,
    bombo: golpes.filter(g => g.tipo === 'bombo').length, snare: golpes.filter(g => g.tipo === 'snare').length,
    ladoMal: golpes.filter(g => (g.tipo === 'bombo') !== (g.x < 0.5)).length,
    textos: [...new Set(golpes.map(g => g.texto))],
    estadoCamara: est?.camara, personas: est?.personas,
  };
  // saltos.y4m: 12 saltos en 13.5 s (6 de cada uno), en bucle.
  res.escena3.ok = res.escena3.golpes >= 9 && res.escena3.bombo >= 4 && res.escena3.snare >= 4 && res.escena3.ladoMal === 0;
  log('3', JSON.stringify(res.escena3));
  ctl.enviar({ t: 'escena', id: '0' });
  await sleep(500);
  res.final = await foto();
  res.final.ok = res.final.gum === 1 && res.final.onnx === 1;
  // Errores de la página (excepciones y console.error) y avisos de la visión.
  res.errores = p.errores.length ? p.errores : 0;
  res.avisosEscenario = [...new Set(p.logs.filter(l => l.includes('[escenario]')).map(l => l.slice(0, 200)))];
  res.ok = res.arranque.ok && res.configs.ok && res.escena3.ok && res.final.ok && !res.errores;
} catch (e) {
  res.falla = e.message;
  if (p) res.errores = p.errores;
}
writeFileSync(join(CAPT, 'informe-salida.json'), JSON.stringify(res, null, 2));
log(res.ok ? 'OK' : 'FALLÓ', JSON.stringify({ errores: res.errores, falla: res.falla }));
ctl?.cerrar();
await chrome.cerrar();
await srv.bajar();
