// PRUEBA DE PUNTA A PUNTA del show ITBA, sin cámara ni personas reales:
//   · Chrome sin ventana con una CÁMARA FALSA hecha de un video (tools/medios/*.y4m),
//   · la SALIDA real (index.html), y una BOTONERA simulada por WebSocket que dispara las escenas,
//   · mide lo que pasa (estado de la salida, eventos) y saca capturas en capturas/e2e/<fecha>/.
//
// Uso (con `npm run dev` corriendo):   node tools/probar.mjs [--solo caminata|saltos]
//
// Pasada "caminata" (tools/medios/caminata.y4m): 0 → 1 → 2 (la persona 1 cruza y despliega) → 3.
// Pasada "saltos"   (tools/medios/saltos.y4m):   4A (bombo/snare) → 4B (llamada desde un video de
//                   una mano que se sacude, como fuente 'archivo') → colgar → 0.
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';

const BASE = process.env.ITBA_URL ?? 'http://localhost:5190';
const args = process.argv.slice(2);
const solo = args.includes('--solo') ? args[args.indexOf('--solo') + 1] : null;
const OUT = join('capturas', 'e2e', new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
mkdirSync(OUT, { recursive: true });

const medio = n => join('tools', 'medios', n);
const manoVideo = (() => {
  const dir = join('pruebas', 'medios');
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).filter(x => /mano|hand/i.test(x) && /\.(mp4|webm)$/i.test(x)).sort()[0];
  return f ? `pruebas/medios/${f}` : null;
})();

const informe = { pasadas: {}, errores: [] };
// La configuración de antes de probar: las pruebas la cambian y al final se devuelve tal cual.
const guardada = await (async () => {
  const c = await clienteSala('control', BASE);
  const m = await c.esperar(x => x.t === 'config', 5000);
  c.cerrar();
  return m.config;
})();
const log = (...a) => console.log(...a);

async function pasada(nombre, camara, fn) {
  if (solo && solo !== nombre) return;
  if (!existsSync(camara)) { log(`[${nombre}] falta ${camara}: salteo`); informe.pasadas[nombre] = { salteada: `falta ${camara}` }; return; }
  log(`\n══ pasada ${nombre} · cámara falsa ${camara}`);
  const chrome = await abrirChrome({ camara, ancho: 1600, alto: 900 });
  const ctl = await clienteSala('control', BASE);
  const eventos = [];
  ctl.recibidos.length = 0;
  const oyente = setInterval(() => {
    while (ctl.recibidos.length) {
      const m = ctl.recibidos.shift();
      if (m.t === 'evento') eventos.push({ ...m, ts: Date.now() });
      if (m.t === 'estado') ctl.estado = m;
    }
  }, 20);
  ctl.enviar({ t: 'config-reset' });
  await sleep(300);
  if (manoVideo) ctl.enviar({ t: 'config', cambios: { llamada: { fuente: 'archivo', archivo: manoVideo } } });
  const p = await chrome.pagina(`${BASE}/?limpio`);
  const r = { eventos };
  try {
    await p.esperar("window.itba?.esc?.estado?.camara === 'ok' && window.itba?.esc?.estado?.modelo === 'ok'", 90000);
    r.camara = await p.ev('JSON.stringify(itba.esc.estado)');
    log(`  cámara/modelo: ${r.camara}`);
    await fn({ p, ctl, r, eventos });
  } catch (e) {
    r.fallo = String(e?.stack ?? e);
    log(`  FALLÓ: ${e?.message ?? e}`);
    try { await p.captura(join(OUT, `${nombre}-fallo.png`)); } catch { /* nada */ }
  }
  r.erroresPagina = [...p.errores];
  if (p.errores.length) log(`  errores de la página:\n   ${p.errores.slice(0, 10).join('\n   ')}`);
  clearInterval(oyente);
  informe.pasadas[nombre] = r;
  ctl.cerrar();
  await chrome.cerrar();
}

const estado = p => p.ev('itba.show.estado()');
const escena = async (ctl, id) => { ctl.enviar({ t: 'escena', id }); await sleep(120); };

await pasada('caminata', medio('caminata.y4m'), async ({ p, ctl, r }) => {
  await escena(ctl, '1');
  await sleep(3000);
  await p.captura(join(OUT, 'a1-horizontal.png'));
  r.horizontal = await estado(p).then(s => ({ altura: s.horizontal.altura, corte: s.grave.corte, audio: s.audio.estado }));
  log(`  escena 1: ${JSON.stringify(r.horizontal)}`);

  // Escena 2: esperar a que la persona entre y la línea la siga hasta completarse (el video es un bucle).
  await escena(ctl, '2');
  const traza = [];
  const fotos = { 0.3: false, 0.6: false };
  const t0 = Date.now();
  let completa = false;
  while (Date.now() - t0 < 40000) {
    const s = await estado(p);
    traza.push({ ms: Date.now() - t0, x: +s.costura.x.toFixed(3), modo: s.costura.modo, cam: s.costura.caminante, personas: s.personas, escena: s.escena });
    for (const k of Object.keys(fotos)) {
      if (!fotos[k] && s.costura.x >= +k && s.nuevo) { fotos[k] = true; await p.captura(join(OUT, `a2-linea-${k}.png`)); }
    }
    if (s.escena === '2' && !s.nuevo && s.base !== 'horizontal') { completa = true; break; }
    await sleep(100);
  }
  r.escena2 = { completa, ms: Date.now() - t0, retrocesos: traza.filter((v, i) => i && v.x < traza[i - 1].x - 0.002).length, traza: traza.filter((_, i) => i % 5 === 0) };
  log(`  escena 2: completa=${completa} en ${r.escena2.ms} ms · retrocesos=${r.escena2.retrocesos}`);
  await p.captura(join(OUT, 'a2-completa.png'));

  await escena(ctl, '3');
  const t1 = Date.now();
  let completa3 = false, seguia = new Set();
  while (Date.now() - t1 < 40000) {
    const s = await estado(p);
    if (s.costura.caminante != null) seguia.add(s.costura.caminante);
    if (s.nuevo && s.costura.x >= 0.45 && !r.foto3) { r.foto3 = true; await p.captura(join(OUT, 'a3-linea-mitad.png')); }
    if (s.escena === '3' && !s.nuevo) { completa3 = true; break; }
    await sleep(100);
  }
  r.escena3 = { completa: completa3, ms: Date.now() - t1, siguio: [...seguia] };
  log(`  escena 3: completa=${completa3} en ${r.escena3.ms} ms · siguió a ${[...seguia].join(',')}`);
  await p.captura(join(OUT, 'a3-completa.png'));

  // Respaldo: barrido automático en una escena nueva (volver a 2 desde 1).
  await escena(ctl, '1'); await sleep(1500);
  await escena(ctl, '2');
  ctl.enviar({ t: 'accion', a: 'barrido' });
  await sleep(2500);
  await p.captura(join(OUT, 'a4-barrido.png'));
  await sleep(4500);
  const s = await estado(p);
  r.barrido = { completa: !s.nuevo, base: s.base };
  log(`  barrido: ${JSON.stringify(r.barrido)}`);
});

await pasada('saltos', medio('saltos.y4m'), async ({ p, ctl, r, eventos }) => {
  await escena(ctl, '1'); await sleep(500);
  ctl.enviar({ t: 'accion', a: 'barrido' });
  await escena(ctl, '4a');
  await sleep(1500);
  const desde = eventos.length;
  const t0 = Date.now();
  let foto = false;
  while (Date.now() - t0 < 25000) {
    const n = eventos.slice(desde).filter(e => e.tipo === 'bombo' || e.tipo === 'snare').length;
    if (n >= 1 && !foto) { foto = true; await sleep(60); await p.captura(join(OUT, 'b1-golpe.png')); }
    await sleep(100);
  }
  const golpes = eventos.slice(desde).filter(e => e.tipo === 'bombo' || e.tipo === 'snare');
  r.saltos = { bombo: golpes.filter(e => e.tipo === 'bombo').length, snare: golpes.filter(e => e.tipo === 'snare').length,
    lados: golpes.map(e => `${e.tipo}@${(e.x ?? 0).toFixed(2)}`) };
  log(`  4A en 25 s: bombo=${r.saltos.bombo} snare=${r.saltos.snare} · ${r.saltos.lados.join(' ')}`);

  // Golpes manuales.
  ctl.enviar({ t: 'accion', a: 'golpe', s: 'bombo' });
  await sleep(70); await p.captura(join(OUT, 'b2-bombo-manual.png'));
  ctl.enviar({ t: 'accion', a: 'golpe', s: 'snare' });
  await sleep(70); await p.captura(join(OUT, 'b3-snare-manual.png'));

  // 4B con la mano que se sacude.
  ctl.enviar({ t: 'accion', a: 'ring', on: true });
  await sleep(1200); await p.captura(join(OUT, 'b4-ring.png'));
  await escena(ctl, '4b');
  await p.esperar('itba.show.abre.v > 0.99', 15000).catch(() => {});
  await sleep(300);
  await p.captura(join(OUT, 'b5-llamada.png'));
  const d2 = eventos.length;
  await sleep(12000);
  const sh = eventos.slice(d2).filter(e => e.tipo === 'shaker').length;
  const s = await estado(p);
  r.llamada = { abre: await p.ev('itba.show.abre.v'), shakerEventos: sh, manos: s.manos, llamada: s.llamada };
  log(`  4B: ${JSON.stringify({ abre: r.llamada.abre, shaker: sh, manos: s.manos.modelo, n: s.manos.n, fuente: s.llamada.fuente, conectada: s.llamada.conectada })}`);
  await p.captura(join(OUT, 'b6-llamada-shaker.png'));
  ctl.enviar({ t: 'accion', a: 'colgar' });
  await sleep(1200); await p.captura(join(OUT, 'b7-colgada.png'));
  await escena(ctl, '0');
  await sleep(2000); await p.captura(join(OUT, 'b8-negro.png'));
});

// La botonera de verdad, contra la salida de verdad (sin cámara falsa especial).
if (!solo || solo === 'botonera') {
  const chrome = await abrirChrome({ camara: existsSync(medio('caminata.y4m')) ? medio('caminata.y4m') : null, ancho: 1440, alto: 900 });
  const sal = await chrome.pagina(`${BASE}/?limpio`, { anchoP: 1280, altoP: 720 });
  const bot = await chrome.pagina(`${BASE}/control.html`, { anchoP: 1440, altoP: 900 });
  try {
    await sal.esperar("window.itba?.esc?.estado?.modelo === 'ok'", 90000);
    await sleep(4000);
    await bot.captura(join(OUT, 'c1-botonera.png'));
    informe.pasadas.botonera = { erroresBotonera: [...bot.errores], erroresSalida: [...sal.errores] };
    log(`\n══ botonera: errores botonera=${bot.errores.length} salida=${sal.errores.length}`);
  } catch (e) { informe.pasadas.botonera = { fallo: String(e) }; }
  await chrome.cerrar();
}

// Devolver la configuración que había antes de probar.
const ctl = await clienteSala('control', BASE);
ctl.enviar({ t: 'config', cambios: guardada });
await sleep(400);
ctl.cerrar();

writeFileSync(join(OUT, 'informe.json'), JSON.stringify(informe, null, 2));
log(`\ninforme y capturas en ${OUT}`);
process.exit(0);
