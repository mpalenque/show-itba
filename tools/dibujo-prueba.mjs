// PRUEBA DE LA ESCENA 6 (DIBUJO · PECES), sin iPad de verdad:
//   · servidor AISLADO (no toca config.local.json ni el show abierto en 5190),
//   · la SALIDA real (index.html) en Chrome sin ventana,
//   · la página real del iPad (ipad.html) en otra ventana: que conecte y reciba el aspecto,
//   · un iPad FALSO por la red que dibuja un pez trazo a trazo y lo suelta (como el iPad de verdad),
//   · una botonera simulada por la sala (escenas y bichos de prueba).
//
//   node tools/dibujo-prueba.mjs            (PUERTO=5250 por defecto; capturas en capturas/dibujo/)
import { mkdirSync } from 'node:fs';
import WebSocket from 'ws';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';

const PUERTO = Number(process.env.PUERTO) || 5250;
const OUT = 'capturas/dibujo';
mkdirSync(OUT, { recursive: true });
let bien = 0, mal = 0;
const ok = (cond, texto, dato) => {
  if (cond) bien++; else mal++;
  console.log(`  ${cond ? '✓' : '✗'} ${texto}${dato !== undefined ? ` — ${JSON.stringify(dato)}` : ''}`);
};

const srv = await levantarServidor(PUERTO);
const chrome = await abrirChrome({ camara: null, ancho: 1600, alto: 1000 });
let ipad = null;
try {
  const sal = await chrome.pagina(`${srv.base}/?limpio`);
  await sal.esperar('window.itba?.show && window.itba?.peces', 20000);
  const bot = await clienteSala('control', srv.base);
  await sleep(600);

  // ── El canvas de los peces se arma solo en segundo plano ──
  await sal.esperar("itba.peces.estado.lienzo === 'ok' || itba.peces.estado.lienzo === 'error'", 30000);
  const est0 = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(est0.lienzo === 'ok', 'el canvas de los peces arranca solo (three.js)', est0);

  // ── La página real del iPad ──
  const pagIpad = await chrome.pagina(`${srv.base}/ipad.html`, { anchoP: 1180, altoP: 820 });
  await sleep(1500);

  // ── iPad falso: se conecta como el de verdad ──
  ipad = new WebSocket(`${srv.base.replace('http', 'ws')}/ws?rol=ipad`);
  const delIpad = [];
  ipad.on('message', raw => { try { delIpad.push(JSON.parse(raw)); } catch { /* nada */ } });
  await new Promise((r, x) => { ipad.once('open', r); ipad.once('error', x); });
  ipad.send(JSON.stringify({ t: 'hola', sesion: 'prueba-1' }));
  await sleep(800);
  const pantalla = delIpad.find(m => m.t === 'pantalla');
  ok(pantalla && Math.abs(pantalla.aspecto - 1.6) < 0.05, 'el iPad recibe el aspecto de la pantalla (1600×1000 = 1.6)', pantalla);
  ok(delIpad.some(m => m.t === 'salida' && m.viva), 'el iPad sabe que la pantalla está conectada');
  ok(!delIpad.some(m => m.t === 'config' || m.t === 'estado' && 'escena' in m), 'al iPad no le llega nada del show (config, estado)');
  const ipads = Number(await sal.ev('itba.peces.ipads'));
  ok(ipads === 2, 'la salida cuenta 2 iPads (la página real y el falso)', ipads);

  // ── Escena 6 ──
  // Ritmo de cuadros de la salida: intervalos de requestAnimationFrame durante la entrada a la 6.
  await sal.ev(`(() => { window.__iv = []; let a = performance.now(); const f = () => { const b = performance.now(); window.__iv.push(b - a); a = b; if (window.__iv.length < 600) requestAnimationFrame(f); }; requestAnimationFrame(f); })()`);
  bot.enviar({ t: 'escena', id: '6' });
  await sleep(1300);
  const e6 = JSON.parse(await sal.ev("JSON.stringify({ escena: itba.show.escena, visible: itba.peces.visible, op: getComputedStyle(document.getElementById('peces')).opacity, fundido: itba.show.fundido.v })"));
  ok(e6.escena === '6' && e6.visible && Number(e6.op) > 0.99, 'escena 6: los peces se ven (fundido de entrada terminado)', e6);
  const iv = JSON.parse(await sal.ev('JSON.stringify(window.__iv)')).slice(1);
  const orden = [...iv].sort((a, b) => a - b);
  const ritmo = { fps: Math.round(1000 / (iv.reduce((a, b) => a + b, 0) / iv.length)), p95: Math.round(orden[Math.floor(orden.length * 0.95)]), max: Math.round(orden[orden.length - 1]), n: iv.length };
  ok(ritmo.fps >= 55 && ritmo.max < 100, 'entrar a la 6 no traba la salida (fps e intervalo máximo)', ritmo);

  // Un pez, trazo a trazo (u, v del cuadro del iPad, v hacia abajo; tercer número = presión).
  const pez = [];
  for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.1) pez.push([0.5 + Math.cos(a) * 0.16, 0.5 + Math.sin(a) * 0.08]);
  const cola = [[0.34, 0.5], [0.24, 0.42], [0.26, 0.5], [0.24, 0.58], [0.34, 0.5]];
  let n = 0;
  for (const [k, t] of [pez, cola].entries()) {
    for (let i = 0; i < t.length; i += 6) {
      const pts = [];
      for (const [u, v] of t.slice(i, i + 6)) pts.push(u, v, 0.6);
      ipad.send(JSON.stringify({ t: 'trazo', id: `p${k}`, pts, fin: i + 6 >= t.length }));
      n++;
      await sleep(30);
    }
  }
  await sleep(400);
  const vivo = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(vivo.dibujando === 1, 'mientras dibuja: la salida ve el dibujo en vivo', { trazos: n, ...vivo });
  await sal.captura(`${OUT}/1-dibujando.png`);
  ipad.send(JSON.stringify({ t: 'soltar' }));
  await sleep(2500);
  const nacio = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(nacio.organismos >= 1, 'al soltar: nace un bicho', nacio);
  const aviso = delIpad.find(m => m.t === 'aviso');
  ok(!!aviso, 'el iPad que dibujó recibe el aviso de qué nació', aviso);
  ok(delIpad.some(m => m.t === 'estado' && m.organismos >= 1), 'los iPads reciben cuántos bichos hay');
  await sal.captura(`${OUT}/2-nadando.png`);

  // ── Bichos de prueba desde la botonera ──
  bot.enviar({ t: 'accion', a: 'peces', op: 'demo', especie: 'cardumen' });
  bot.enviar({ t: 'accion', a: 'peces', op: 'demo', especie: 'medusa' });
  await sleep(6000);
  const demo = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(demo.organismos > nacio.organismos, 'los bichos de prueba de la botonera aparecen', demo);
  await sal.captura(`${OUT}/3-con-prueba.png`);

  // ── Brillo 0 (sin resplandor) ──
  bot.enviar({ t: 'config', cambios: { peces: { brillo: 0 } } });
  await sleep(800);
  const brillo = Number(await sal.ev('itba.peces.lienzo.bloom.strength.value'));
  ok(brillo === 0, 'Resplandor 0: el bloom se apaga', brillo);
  await sal.captura(`${OUT}/4-sin-resplandor.png`);
  bot.enviar({ t: 'config', cambios: { peces: { brillo: 1 } } });

  // ── El estado le llega a la botonera ──
  await sleep(300);
  const estBot = bot.ultimo('estado');
  ok(estBot?.peces && estBot.peces.ipads === 2 && estBot.peces.lienzo === 'ok' && estBot.peces.organismos > 0, 'la botonera recibe el estado del dibujo', estBot?.peces);

  // ── Salir de la 6: se apaga y deja de dibujar ──
  bot.enviar({ t: 'escena', id: '0' });
  await sleep(1300);
  const fuera = JSON.parse(await sal.ev("JSON.stringify({ visible: itba.peces.visible, op: itba.peces.opacidad, vis: document.getElementById('peces').style.visibility })"));
  ok(!fuera.visible && fuera.op === 0 && fuera.vis === 'hidden', 'fuera de la 6 los peces se apagan y no se dibujan', fuera);
  bot.enviar({ t: 'escena', id: '6' });
  await sleep(1300);
  const vuelve = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(vuelve.organismos >= demo.organismos - 1, 'al volver a la 6 los bichos siguen ahí', vuelve);

  // ── LIMPIAR ──
  bot.enviar({ t: 'accion', a: 'peces', op: 'limpiar' });
  await sleep(4000);
  const limpio = JSON.parse(await sal.ev('JSON.stringify(itba.peces.estado)'));
  ok(limpio.organismos === 0, 'LIMPIAR disuelve todos los bichos', limpio);

  // ── La página real del iPad conectó ──
  const textoIpad = await pagIpad.ev('document.body.innerText.slice(0, 400)');
  await pagIpad.captura(`${OUT}/5-ipad.png`);
  ok(!/sin conexi|desconect/i.test(textoIpad), 'la página del iPad está conectada', textoIpad.replace(/\s+/g, ' ').slice(0, 160));

  // ── Errores ──
  ok(sal.errores.length === 0, 'salida: cero errores de consola', sal.errores.slice(0, 5));
  ok(pagIpad.errores.length === 0, 'iPad: cero errores de consola', pagIpad.errores.slice(0, 5));
  bot.cerrar();
} catch (e) {
  mal++;
  console.log('  ✗ la prueba se cortó:', e?.message ?? e);
} finally {
  try { ipad?.close(); } catch { /* nada */ }
  await chrome.cerrar();
  await srv.bajar();
}
console.log(`\n${bien} bien, ${mal} mal · capturas en ${OUT}/`);
process.exit(mal ? 1 : 0);
