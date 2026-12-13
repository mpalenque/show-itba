// PRUEBA DE INTEGRACIÓN: la botonera contra la SALIDA DE VERDAD (index.html), en el servidor aislado
// (tools/botonera-servidor.mjs), con una cámara falsa que es un video de gente caminando / saltando.
//
//   node tools/botonera-con-salida.mjs [saltos|caminata]      (saltos por defecto)
//   PUERTO=5216 node tools/botonera-con-salida.mjs             (otro puerto para el servidor aislado; 5197 por defecto)
//
// Verifica que lo que manda la salida real (estado, vision de YOLO, miniaturas, eventos) se muestre
// en la botonera sin errores, que las órdenes de la botonera la muevan (escenas 0–5 de la v3), y que
// la llamada capturada llegue a la salida por WebRTC (con el stream de un canvas en lugar de
// getDisplayMedia). Capturas en capturas/botonera-v3/integracion-*.png. Sale con 1 si algo falla.
// Lo que depende de la cámara falsa (personas, territorios, saltos) es informativo.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirChrome, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURAS = join(RAIZ, 'capturas', 'botonera-v3');
const MEDIO = process.argv[2] === 'caminata' ? 'caminata' : 'saltos';
const PUERTO = Number(process.env.PUERTO ?? 5197);
mkdirSync(CAPTURAS, { recursive: true });

const resultados = [];
const ok = (nombre, cond, detalle = '') => {
  resultados.push({ nombre, ok: !!cond });
  console.log(`${cond ? '  ✓' : '  ✗'} ${nombre}${detalle ? ` — ${detalle}` : ''}`);
};
const captura = async (p, nombre) => {
  const r = await p.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(CAPTURAS, nombre), Buffer.from(r.data, 'base64'));
};
const tecla = async (p, key) => {
  const code = /^[0-9]$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`;
  await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
};

let srv = null, chrome = null;
try {
  srv = await levantarServidor(PUERTO);
  console.log(`Servidor aislado: ${srv.base} · cámara falsa: tools/medios/${MEDIO}.y4m`);
  chrome = await abrirChrome({ camara: join(RAIZ, 'tools', 'medios', `${MEDIO}.y4m`), ancho: 1440, alto: 900 });
  // La salida se abre última: queda como la ventana de adelante y no se le frena el dibujo.
  const bot = await chrome.pagina(`${srv.base}/control.html`, { anchoP: 1440, altoP: 900 });
  const salida = await chrome.pagina(`${srv.base}/`, { anchoP: 1280, altoP: 720 });
  await bot.esperar('window.botonera && botonera.S.salida.viva && botonera.ctx.estadoFresco()', 90000);
  ok('la botonera recibe el estado de la salida real', true, `escena ${await bot.ev('botonera.S.estado.escena')}`);

  // El fader MIDI con la config en AUTO: la salida recibe {a:'altura', v} sin cambio de config y fuerza la
  // línea a manual. Tocar AUTO en la botonera (la config ya dice 'auto') la tiene que soltar.
  await bot.ev(`botonera.ctx.cambios({ horizontal: { modo: 'auto' } })`);
  await sleep(400);
  await bot.ev(`botonera.enlace.enviar({ t: 'accion', a: 'altura', v: 0.2 })`);
  const forzada = await bot.esperar(`botonera.S.estado?.horizontal?.modo === 'manual' && botonera.S.config.horizontal.modo === 'auto'`, 4000).then(() => true, () => false);
  // (Informativo: lo que hacía la botonera antes, sólo la config 'auto' otra vez, no la suelta.)
  await bot.ev(`botonera.ctx.cambios({ horizontal: { modo: 'auto' } })`);
  await sleep(700);
  console.log(`    (informativo) sólo con la config 'auto' otra vez, la línea queda en: ${await bot.ev('botonera.S.estado?.horizontal?.modo')}`);
  await bot.ev(`[...document.querySelectorAll('#panel-linea .seg-op')].find(b => b.textContent.trim() === 'AUTO').click()`);
  const suelta = await bot.esperar(`botonera.S.estado?.horizontal?.modo === 'auto'`, 4000).then(() => true, () => false);
  ok('línea forzada a manual por el fader MIDI con la config en AUTO: tocar AUTO la suelta', forzada && suelta, `forzada ${forzada} · suelta ${suelta}`);
  await bot.ev(`botonera.ctx.cambios({ horizontal: { modo: 'manual' } })`);

  await tecla(bot, '2');
  await bot.esperar(`botonera.S.estado?.escena === '2'`, 8000).then(() => ok('tecla 2 → la salida real entra en la escena 2', true), () => ok('tecla 2 → la salida real entra en la escena 2', false));
  // La salida abre la cámara (un .y4m enorme) y carga YOLO: puede tardar bastante la primera vez.
  const conPersonas = await bot.esperar('botonera.ctx.personas().length > 0 && botonera.S.mini.img', 120000).then(() => true, () => false);
  const cam = await bot.ev('JSON.stringify(botonera.S.estado.camara)');
  ok('la botonera dibuja personas detectadas por YOLO sobre la miniatura', conPersonas, cam);
  await sleep(conPersonas ? 2500 : 0);
  await captura(bot, `integracion-${MEDIO}-escena2.png`);
  const vis = await bot.ev('JSON.stringify((botonera.S.vision?.personas ?? []).map(p => ({ id: p.id, x: p.xPantalla, aire: p.enAire, t: p.territorio })))');
  console.log(`    vision: ${vis}`);
  ok('la salida manda estado.entrada (v3) y la botonera lo muestra', await bot.ev(`!!botonera.S.estado?.entrada && document.querySelector('#panel-entrada .estado-entrada').textContent !== '—'`),
    `entrada ${await bot.ev('JSON.stringify(botonera.S.estado?.entrada ?? null)')}`);

  await tecla(bot, '3');
  await bot.esperar(`botonera.S.estado?.escena === '3'`, 8000).then(() => ok('tecla 3 → la salida real entra en la escena 3 (saltos)', true), () => ok('tecla 3 → la salida real entra en la escena 3 (saltos)', false));
  if (MEDIO === 'saltos') {
    // Informativo (no falla): que la salida detecte saltos depende de cuántas inferencias por segundo
    // logra (en Chrome sin ventana con dos páginas puede bajar a ~4/s y los saltos se le escapan).
    // Cómo la botonera muestra los eventos bombo/snare lo cubre tools/botonera-prueba.mjs.
    const hubo = await bot.esperar(`botonera.S.registro.some(r => r.tipo === 'bombo' || r.tipo === 'snare')`, 30000).then(() => true, () => false);
    const fps = await bot.ev('botonera.S.estado?.camara?.fps');
    console.log(`    (informativo) eventos de salto: ${hubo ? 'sí' : 'no'} · inferencias/s de la salida: ${fps} · ${
      await bot.ev(`botonera.S.registro.filter(r => r.tipo === 'bombo' || r.tipo === 'snare').map(r => r.texto).slice(0, 4).join(' · ')`)}`);
    await bot.esperar(`botonera.ctx.personas().some(p => p.enAire)`, 15000).catch(() => {});
  } else await sleep(4000);
  await captura(bot, `integracion-${MEDIO}-escena3.png`);

  // Llamada por WebRTC: un canvas animado en lugar de la ventana capturada.
  await bot.ev(`(() => {
    // En el DOM: Chrome sin ventana no saca cuadros de un canvas suelto.
    const c = document.createElement('canvas'); c.width = 640; c.height = 360;
    c.style.cssText = 'position:fixed;left:0;bottom:0;width:48px;height:27px;z-index:99;pointer-events:none';
    document.body.append(c);
    const g = c.getContext('2d'); let t = 0;
    (function dib() { t++; g.fillStyle = '#123'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fc6';
      g.beginPath(); g.arc(320 + 200 * Math.sin(t / 15), 180, 50, 0, 7); g.fill(); requestAnimationFrame(dib); })();
    botonera.captura.usarStream(c.captureStream(30), 'canvas de prueba');
  })()`);
  await tecla(bot, '4');
  const conectada = await bot.esperar('botonera.S.estado?.llamada?.conectada === true', 20000).then(() => true, () => false);
  ok('la llamada capturada llega a la salida por WebRTC', conectada, await bot.ev('JSON.stringify(botonera.S.estado?.llamada)'));
  const miniLl = await bot.esperar('botonera.S.miniLl.img', 8000).then(() => true, () => false);
  ok('vuelve la miniatura de la llamada a la botonera', miniLl);
  ok('la botonera muestra que la salida recibe', (await bot.ev(`document.querySelector('#panel-llamada .info-captura').textContent`)).includes('recibiendo'));
  // La llamada se abre después del ring (llamada.ringSeg).
  const abierta = await bot.esperar('botonera.S.estado?.llamada?.abierta === true', 15000).then(() => true, () => false);
  ok('escena 4: suena el ring y después se abre la llamada', abierta, await bot.ev('JSON.stringify(botonera.S.estado?.llamada)'));
  await captura(bot, `integracion-${MEDIO}-escena4.png`);
  await bot.ev('botonera.captura.detener()');
  const corto = await bot.esperar('botonera.S.estado?.llamada?.conectada === false', 12000).then(() => true, () => false);
  ok('DEJAR DE CAPTURAR corta el video en la salida', corto);

  await tecla(bot, '5');
  const apagado = await bot.esperar('botonera.S.estado?.final?.apagado === true', (Number(await bot.ev('botonera.S.config.final.seg')) + 5) * 1000).then(() => true, () => false);
  ok('escena 5: el quiebre llega al apagón y la botonera lo muestra', apagado && (await bot.ev(`document.querySelector('#panel-final .estado-final').textContent`)) === 'APAGADO',
    await bot.ev('JSON.stringify(botonera.S.estado?.final ?? null)'));
  await captura(bot, `integracion-${MEDIO}-escena5.png`);
  await tecla(bot, '0');
  await sleep(500);
  ok('botonera: cero errores de consola', bot.errores.length === 0, bot.errores.join(' | '));
  ok('botonera: cero avisos internos', bot.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]')).length === 0,
    bot.logs.filter(l => l.startsWith('[warning]')).join(' | '));
  if (salida.errores.length) console.log(`    (errores de la SALIDA, no de la botonera: ${salida.errores.slice(0, 5).join(' | ')})`);
} catch (e) {
  ok('la prueba corrió entera', false, e.stack ?? String(e));
} finally {
  await chrome?.cerrar();
  await srv?.bajar();
}
const fallas = resultados.filter(r => !r.ok);
console.log(`\n${resultados.length - fallas.length}/${resultados.length} bien`);
process.exit(fallas.length ? 1 : 0);
