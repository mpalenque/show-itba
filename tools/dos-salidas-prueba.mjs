// PRUEBA DE VARIAS SALIDAS: la del show y un MONITOR abiertas a la vez (p. ej. la del proyector en
// Safari sin la barra de "Compartiendo", y otra para mirar la llamada). Servidor AISLADO (puerto 5253),
// cámara falsa con dos personas que se cruzan, una botonera simulada, un iPad simulado y la página de
// prueba que comparte un video como si fuera la ventana de la llamada.
//
//   node tools/dos-salidas-prueba.mjs        → capturas en capturas/dos-salidas/; sale con 1 si algo falla
//
// Se verifica: cada una sabe su rol; sólo la principal suena, abre la cámara y le habla a la botonera
// y a los iPads; el monitor muestra lo mismo con lo que ve la principal (personas, territorios, saltos);
// la llamada capturada llega a las dos; el MIDI lo lee una sola salida y lo que manda llega a las dos
// (también si la principal no tiene MIDI, como Safari); si la principal se cierra, el monitor toma su
// lugar (suena y abre la cámara) y si vuelve una salida normal, vuelve a ser monitor.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';

const PUERTO = Number(process.env.PUERTO ?? 5253);
const CAPTURAS = join(process.cwd(), 'capturas', 'dos-salidas');
mkdirSync(CAPTURAS, { recursive: true });
const resultados = [];
function ok(nombre, cond, detalle = '') {
  resultados.push({ nombre, ok: !!cond });
  const d = typeof detalle === 'string' ? detalle : JSON.stringify(detalle);
  console.log(`  ${cond ? '✓' : '✗'} ${nombre}${d ? ` — ${d.slice(0, 300)}` : ''}`);
}
const ev = (p, expr) => p.ev(expr);
const esperarQue = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn().catch(() => false)) return true; await sleep(100); } return false; };

let srv = null, chrome = null, bot = null, ipad = null;
try {
  srv = await levantarServidor(PUERTO, { enlaces: ['pruebas'] });
  const base = srv.base;
  console.log(`Servidor: ${base} (aislado)`);
  chrome = await abrirChrome({ camara: 'tools/medios/cruce.y4m', ancho: 1280, alto: 720 });
  bot = await clienteSala('control', base);

  // ── Dos salidas: la normal primero, después el monitor ──
  const pri = await chrome.pagina(`${base}/?limpio`, { anchoP: 1280, altoP: 720 });
  await pri.esperar('window.itba?.enlace?.conectado === true', 30000);
  await sleep(1500);
  const mon = await chrome.pagina(`${base}/?limpio&monitor`, { anchoP: 960, altoP: 540 });
  await mon.esperar('window.itba?.enlace?.conectado === true', 30000);
  await sleep(2500);

  console.log('\n── Roles ──');
  const rp = JSON.parse(await ev(pri, 'JSON.stringify(itba.rol)')), rm = JSON.parse(await ev(mon, 'JSON.stringify(itba.rol)'));
  ok('la primera es la PRINCIPAL y lee el MIDI', rp.principal && rp.duenoMidi && rp.otras === 1, rp);
  ok('la de ?monitor es MONITOR (no lee el MIDI)', !rm.principal && !rm.duenoMidi && rm.otras === 1, rm);
  ok('el monitor se titula «ITBA · Monitor»', (await ev(mon, 'document.title')) === 'ITBA · Monitor');
  ok('sonido: la principal suena, el monitor está mudo (master en 0)',
    (await ev(pri, '!itba.audio.silenciado')) && (await ev(mon, 'itba.audio.silenciado && (itba.audio._master ? itba.audio._master.gain.value < 0.001 : true)')));
  await esperarQue(() => ev(pri, "itba.esc.estado.camara === 'ok'"), 20000);
  ok('cámara: la principal la abre, el monitor no (usa lo que ve la principal)',
    (await ev(pri, "itba.esc.estado.camara === 'ok' && itba.show.esc === itba.esc")) && (await ev(mon, "itba.show.esc === itba.escRemoto && itba.esc.estado.camara !== 'ok'")));
  const sal = bot.ultimo('salida');
  ok('la botonera sabe que hay 2 salidas (1 monitor)', sal?.n === 2 && sal?.monitores === 1, sal);

  // A la botonera le habla sólo la principal (~10 estados por segundo, no ~20).
  const n0 = bot.recibidos.filter(m => m.t === 'estado').length;
  await sleep(2000);
  const porSeg = (bot.recibidos.filter(m => m.t === 'estado').length - n0) / 2;
  ok('a la botonera le habla sólo la principal (~10 estados/s)', porSeg >= 7 && porSeg <= 13, `${porSeg}/s`);

  console.log('\n── El monitor muestra lo mismo ──');
  bot.enviar({ t: 'escena', id: '2' });
  await sleep(1500);
  ok('una escena de la botonera la toman las dos', (await ev(pri, 'itba.show.escena')) === '2' && (await ev(mon, 'itba.show.escena')) === '2');
  await esperarQue(() => ev(pri, 'itba.esc.personas.length >= 1'), 15000);
  await sleep(1000);
  const pp = await ev(pri, 'itba.esc.personas.filter(p => p && p.id != null).length');
  const pm = await ev(mon, 'itba.escRemoto.personas.length');
  ok('el monitor recibe las personas que ve la cámara de la principal', pp >= 1 && pm === pp, `principal ${pp} · monitor ${pm}`);
  const xs = JSON.parse(await ev(pri, 'JSON.stringify(itba.esc.personas.filter(p => p && p.id != null).map(p => [p.id, +p.xPantalla.toFixed(2)]))'));
  const xm = JSON.parse(await ev(mon, 'JSON.stringify(itba.escRemoto.personas.map(p => [p.id, +p.xPantalla.toFixed(2)]))'));
  const dif = Math.max(...xs.map(([id, x]) => { const o = xm.find(q => q[0] === id); return o ? Math.abs(o[1] - x) : 1; }));
  ok('… en el mismo lugar (mismos ids, x a menos de 0.1)', dif < 0.1, { principal: xs, monitor: xm });
  // Que los territorios entren y se parezcan (PASO = entrar ya).
  bot.enviar({ t: 'accion', a: 'paso' });
  await sleep(2500);
  const lados = p => ev(p, 'JSON.stringify(itba.show.estado().entrada.territorios.map(t => t.lado))');
  const lp = await lados(pri), lm = await lados(mon);
  ok('los territorios del monitor siguen a los de la principal', lp === lm && lp !== '[0,0]', `principal ${lp} · monitor ${lm}`);
  await pri.captura(join(CAPTURAS, '1-principal.png'));
  await mon.captura(join(CAPTURAS, '1-monitor.png'));

  // Saltos (escena 3): la principal le pasa los saltos al monitor (destello y golpe mudo).
  bot.enviar({ t: 'escena', id: '3' });
  await sleep(800);
  await ev(mon, '(() => { window.__saltos = 0; const o = itba.show.salto.bind(itba.show); itba.show.salto = e => { __saltos++; return o(e); }; return true; })()');
  await ev(pri, "itba.esc.alSalto({ lado: 'bombo', xPantalla: 0.2, fuerza: 1, id: 1 })");
  await sleep(400);
  ok('un salto en la principal llega al monitor', (await ev(mon, '__saltos')) === 1);

  console.log('\n── La llamada capturada llega a las dos ──');
  const emisor = await chrome.pagina(`${base}/pruebas/llamada-emisor.html?auto=1`, { anchoP: 800, altoP: 500 });
  const llegan = await esperarQue(async () => (await ev(pri, '!!itba.llamada.video')) && (await ev(mon, '!!itba.llamada.video')), 15000);
  ok('las dos salidas reciben el video de la llamada', llegan,
    { principal: await ev(pri, 'itba.llamada.estado?.detalle ?? null'), monitor: await ev(mon, 'itba.llamada.estado?.detalle ?? null') });
  bot.enviar({ t: 'escena', id: '4' });
  await esperarQue(async () => (await ev(pri, 'itba.show.abre.v > 0.97')) && (await ev(mon, 'itba.show.abre.v > 0.97')), 20000);
  ok('en la escena 4 la llamada se abre en las dos', (await ev(pri, 'itba.show.abre.v > 0.97')) && (await ev(mon, 'itba.show.abre.v > 0.97')));
  await pri.captura(join(CAPTURAS, '2-principal-llamada.png'));
  await mon.captura(join(CAPTURAS, '2-monitor-llamada.png'));

  console.log('\n── MIDI ──');
  await ev(pri, "itba.midi.alEscena('1')");
  await sleep(600);
  ok('un botón de escena del MIDI (lo lee la principal) cambia las dos', (await ev(pri, 'itba.show.escena')) === '1' && (await ev(mon, 'itba.show.escena')) === '1');
  await ev(pri, 'itba.midi.alAltura(0.83)');
  await sleep(500);
  ok('el fader del MIDI mueve la línea en las dos', Math.abs((await ev(pri, 'itba.show.altura')) - 0.83) < 0.05 && Math.abs((await ev(mon, 'itba.show.altura')) - 0.83) < 0.05,
    `${await ev(pri, 'itba.show.altura')} · ${await ev(mon, 'itba.show.altura')}`);
  await ev(mon, "itba.midi.alEscena('5')");
  await sleep(500);
  ok('el monitor no aplica el MIDI (lo lee una sola salida: nada se duplica)', (await ev(pri, 'itba.show.escena')) === '1' && (await ev(mon, 'itba.show.escena')) === '1');
  // Como Safari: la principal sin MIDI y el monitor con el controlador → lo lee el monitor.
  await ev(mon, "itba.enlace.enviar({ t: 'capacidad', midi: true, midiEstado: { permiso: 'granted', entradas: [{ id: 'k2', nombre: 'nanoKONTROL2' }], error: null } })");
  await sleep(600);
  ok('si la principal no tiene MIDI (Safari), lo lee el monitor', (await ev(mon, 'itba.rol.duenoMidi')) && !(await ev(pri, 'itba.rol.duenoMidi')));
  await ev(mon, "itba.midi.alEscena('2')");
  await sleep(700);
  ok('… y lo que manda llega a la principal (y al monitor)', (await ev(pri, 'itba.show.escena')) === '2' && (await ev(mon, 'itba.show.escena')) === '2');
  await sleep(400);
  const midiBot = bot.ultimo('estado')?.midi;
  ok('la botonera ve el MIDI de la salida que lo lee', midiBot?.permiso === 'granted' && midiBot?.entradas?.[0]?.nombre === 'nanoKONTROL2', midiBot);
  await ev(mon, "itba.enlace.enviar({ t: 'capacidad', midi: false, midiEstado: { permiso: 'prompt', entradas: [], error: null } })");
  await sleep(400);

  console.log('\n── iPad (escena 6) ──');
  bot.enviar({ t: 'escena', id: '6' });
  await sleep(1500);
  ipad = new WebSocket(`${base.replace('http', 'ws')}/ws?rol=ipad`);
  const delIpad = [];
  ipad.on('message', raw => { try { delIpad.push(JSON.parse(raw)); } catch { /* nada */ } });
  await new Promise(r => ipad.once('open', r));
  ipad.send(JSON.stringify({ t: 'hola', sesion: 'ipad-prueba' }));
  await sleep(500);
  const pez = [];
  for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.15) pez.push(0.5 + Math.cos(a) * 0.16, 0.5 + Math.sin(a) * 0.08, 0.6);
  ipad.send(JSON.stringify({ t: 'trazo', id: 'p0', pts: pez, fin: true }));
  await sleep(300);
  ipad.send(JSON.stringify({ t: 'soltar' }));
  await sleep(3000);
  const avisos = delIpad.filter(m => m.t === 'aviso');
  const textos = avisos.map(a => a.texto);
  ok('el iPad no recibe avisos repetidos (sólo le habla la principal)', textos.length >= 1 && new Set(textos).size === textos.length, textos);
  ok('el bicho nace en las dos', (await ev(pri, 'itba.peces.mundo.cantidad')) >= 1 && (await ev(mon, 'itba.peces.mundo.cantidad')) >= 1);
  await pri.captura(join(CAPTURAS, '3-principal-peces.png'));
  await mon.captura(join(CAPTURAS, '3-monitor-peces.png'));

  console.log('\n── Si la principal se cierra ──');
  bot.enviar({ t: 'escena', id: '2' });
  await sleep(800);
  await pri.send('Page.close', {}).catch(() => {});
  pri.cerrar();
  const tomo = await esperarQue(() => ev(mon, 'itba.rol.principal === true'), 5000);
  ok('el monitor pasa a ser la principal', tomo);
  ok('… vuelve a sonar', await ev(mon, '!itba.audio.silenciado'));
  const abre = await esperarQue(() => ev(mon, "itba.esc.estado.camara === 'ok' && itba.show.esc === itba.esc"), 20000);
  ok('… y abre su cámara', abre);
  const n1 = bot.recibidos.filter(m => m.t === 'estado').length;
  await sleep(1500);
  ok('… y le habla a la botonera', bot.recibidos.filter(m => m.t === 'estado').length - n1 >= 8);
  ok('… en la misma escena', (await ev(mon, 'itba.show.escena')) === '2');
  const nueva = await chrome.pagina(`${base}/?limpio`, { anchoP: 1280, altoP: 720 });
  await nueva.esperar('window.itba?.enlace?.conectado === true', 30000);
  const volvio = await esperarQue(async () => (await ev(nueva, 'itba.rol.principal === true')) && (await ev(mon, 'itba.rol.principal === false')), 6000);
  ok('si vuelve una salida normal, ella es la principal y la de ?monitor vuelve a monitor', volvio);
  await sleep(1500);
  ok('… el monitor se calla y suelta la cámara', (await ev(mon, 'itba.audio.silenciado')) && (await ev(mon, 'itba.show.esc === itba.escRemoto')));
  ok('… y la nueva retoma la escena', (await ev(nueva, 'itba.show.escena')) === '2', await ev(nueva, 'itba.show.escena'));

  const errores = [...mon.errores, ...nueva.errores, ...emisor.errores].filter(e => !/favicon|ERR_|\[vite\]/.test(e));
  ok('cero errores de consola', errores.length === 0, errores.slice(0, 5));
} catch (e) {
  ok('la prueba corrió entera', false, e.stack ?? String(e));
} finally {
  try { ipad?.close(); } catch { /* nada */ }
  try { bot?.cerrar(); } catch { /* nada */ }
  await chrome?.cerrar();
  await srv?.bajar();
}
const fallas = resultados.filter(r => !r.ok);
console.log(`\n${resultados.length - fallas.length}/${resultados.length} bien${fallas.length ? ` · FALLAN: ${fallas.map(f => f.nombre).join(' · ')}` : ''}`);
process.exit(fallas.length ? 1 : 0);
