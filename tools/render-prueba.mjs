// Prueba completa del render (Chrome sin ventana, GPU real si la hay):
//   node tools/render-prueba.mjs
// Saca todas las capturas a capturas/render/, prueba imágenes/videos/archivo inexistente, estados con
// basura (NaN), pérdida y recuperación del contexto WebGL, y mide rendimiento a 1920×1080 y
// 2688×1008. Escribe capturas/render/informe.json.
import { abrirChrome, sleep } from './cdp.mjs';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const DIR = 'capturas/render';
const MEDIOS = 'pruebas/medios';
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
mkdirSync(DIR, { recursive: true });

// Medios de prueba (se generan si faltan).
function asegurarMedios() {
  mkdirSync(MEDIOS, { recursive: true });
  const gen = (archivo, args) => {
    if (existsSync(`${MEDIOS}/${archivo}`)) return;
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args, `${MEDIOS}/${archivo}`]);
  };
  gen('render-llamada.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
  gen('render-elemento.mp4', ['-f', 'lavfi', '-i', 'mandelbrot=s=1600x900:r=30:start_scale=3:end_scale=0.6', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
  gen('render-prueba.jpg', ['-f', 'lavfi', '-i', 'testsrc=s=2400x1350:r=1', '-frames:v', '1', '-q:v', '3']);
}
asegurarMedios();

// Servidor estático propio y efímero (por defecto): el render no tiene imports "pelados", así que
// anda sin Vite, y así la prueba no se corta cuando otro módulo edita archivos y Vite recarga todas
// las páginas. Además da 404 de verdad (Vite devuelve 200 con el index.html). VITE=1 → usa el 5190.
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' };
function servidorEstatico(raiz) {
  return new Promise(ok => {
    const srv = createServer((req, res) => {
      const camino = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const archivo = normalize(join(raiz, camino));
      if (!archivo.startsWith(raiz) || !existsSync(archivo) || statSync(archivo).isDirectory()) { res.writeHead(404); res.end(); return; }
      const tam = statSync(archivo).size;
      const tipo = TIPOS[extname(archivo).toLowerCase()] ?? 'application/octet-stream';
      const rango = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
      if (rango) {
        const a = rango[1] ? Number(rango[1]) : 0, b = rango[2] ? Math.min(Number(rango[2]), tam - 1) : tam - 1;
        res.writeHead(206, { 'Content-Type': tipo, 'Content-Range': `bytes ${a}-${b}/${tam}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
        if (req.method === 'HEAD') res.end(); else createReadStream(archivo, { start: a, end: b }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': tam, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') res.end(); else createReadStream(archivo).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => ok(srv));
  });
}
const srv = process.env.VITE ? null : await servidorEstatico(resolve('.'));
const BASE = srv ? `http://127.0.0.1:${srv.address().port}` : 'http://localhost:5190';

const informe = { servidor: srv ? 'estático propio (sin HMR)' : 'vite 5190', capturas: [], medios: {}, robustez: {}, rendimiento: {}, errores: [] };
const chrome = await abrirChrome({ ancho: 1920, alto: 1080 });
let p;
try {
  p = await chrome.pagina(`${BASE}/pruebas/render.html?p=negro`);
  await p.esperar('window.prueba?.listo === true || window.prueba?.error', 30000);
  const err = await p.ev('window.prueba.error');
  if (err) throw new Error(err);
  // Vite recarga la página si otro módulo edita archivos mientras corre la prueba: en ese caso se
  // espera a que vuelva, se repone el video y se reintenta (y queda contado en el informe).
  informe.recargas = 0;
  const evCrudo = p.ev;
  const listo = async () => {
    await p.esperar('window.prueba?.listo === true', 30000);
    if (!(await evCrudo('!!prueba.render.video'))) await evCrudo(`prueba.ponerVideo("${MEDIOS}/render-llamada.mp4")`);
  };
  p.ev = async (expr, op) => {
    for (let k = 0; ; k++) {
      try { return await evCrudo(expr, op); } catch (e) {
        if (k >= 3 || !/prueba is not defined|reading 'render'|reading 'gl'|of null/.test(e.message)) throw e;
        informe.recargas++;
        await sleep(800);
        await listo();
      }
    }
  };
  informe.info = await p.ev('prueba.render.info');
  console.log('GL:', JSON.stringify(informe.info));
  informe.videoLlamada = await p.ev(`prueba.ponerVideo("${MEDIOS}/render-llamada.mp4")`);

  const T = 12.3;
  const capturar = async (nombre, estado, { t = T, cuadros = 6 } = {}) => {
    await p.ev(`prueba.poner(${JSON.stringify(estado)}, { t: ${t} })`);
    await p.ev(`prueba.esperarCuadros(${cuadros})`);
    const ruta = await p.captura(`${DIR}/${nombre}.png`);
    informe.capturas.push(ruta);
    console.log('captura', ruta);
  };

  // ── Capturas obligatorias ──
  await capturar('01-fuego', 'fuego');
  await capturar('02-agua', 'agua');
  await capturar('03-tierra', 'tierra');
  await capturar('04-aire', 'aire');
  await capturar('05-horizontal-linea-03', 'linea03');
  await capturar('06-horizontal-linea-07', 'linea07');
  await capturar('07-horizontal-horizonte', 'horizonte');
  await capturar('08-costura-horizontal-fuego-x035', 'h_fuego');
  await capturar('09-costura-fuego-agua-x06', 'fuego_agua');
  await capturar('10-costura-tierra-aire-x05', 'tierra_aire');
  await capturar('11-golpe-bombo-agua-008', 'bombo');
  await capturar('12-golpe-snare-agua-008', 'snare');
  await capturar('13-llamada-abre-05', 'llamada05');
  informe.rectLlamada = await p.ev('prueba.render.rectLlamada');
  await capturar('14-llamada-abierta', 'llamada1');
  await capturar('15-ring-08', 'ring');
  await capturar('16-llamada-espejo-recorte', 'llamada_espejo');
  await capturar('17-fundido-05-destello-03', 'fundido');
  await capturar('17b-llamada-destello-con-costura-y-golpe', 'llamada_destello');
  // Chispas: en vivo (el tiempo tiene que correr para que vuelen).
  await p.ev(`prueba.poner('chispas')`);
  await p.ev(`(() => { const r = prueba.render;
    r.chispas(0.25, 0.55, { n: 60, fuerza: 1.0, color: [1, 0.65, 0.25] });
    r.chispas(0.5, 0.4, { n: 80, fuerza: 1.4 });
    r.chispas(0.75, 0.6, { n: 60, fuerza: 0.8, color: [0.5, 0.8, 1] }); })()`);
  await sleep(200);
  informe.capturas.push(await p.captura(`${DIR}/18-chispas.png`));

  // ── Elementos desde archivos ──
  const estadoElem = () => p.ev('prueba.render.estadoElementos');
  await p.ev(`prueba.render.cargarElemento(0, { nombre: 'Fuego', archivo: '${MEDIOS}/render-prueba.jpg' })`);
  await p.ev(`prueba.render.cargarElemento(1, { nombre: 'Agua', archivo: '${MEDIOS}/render-elemento.mp4' })`);
  // Pedir lo mismo de nuevo no recarga (Show lo llama con cada config).
  const t0 = Date.now();
  await p.ev(`prueba.render.cargarElemento(1, { nombre: 'Agua', archivo: '${MEDIOS}/render-elemento.mp4' })`);
  informe.medios.repetirMs = Date.now() - t0;
  await capturar('19-elemento-imagen', 'fuego');
  await capturar('20-elemento-video', 'agua', { t: null });
  await capturar('21-costura-imagen-video-x06', 'fuego_agua', { t: null });
  await capturar('22-golpe-bombo-sobre-video', 'bombo', { t: T });
  informe.medios.cargados = await estadoElem();
  // Inexistentes y formato raro: tiene que quedar el generado con el error explicado.
  await p.ev(`prueba.render.cargarElemento(2, { nombre: 'Tierra', archivo: 'no-existe.jpg' })`);
  await p.ev(`prueba.render.cargarElemento(3, { nombre: 'Aire', archivo: '${MEDIOS}/no-existe.mp4' })`);
  await capturar('23-tierra-archivo-inexistente', 'tierra');
  informe.medios.inexistentes = (await estadoElem()).slice(2);
  await p.ev(`prueba.render.cargarElemento(3, { nombre: 'Aire', archivo: 'planilla.txt' })`);
  informe.medios.formatoRaro = (await estadoElem())[3];
  // Video que no es video (un jpg renombrado no existe: probamos con una URL de otro tipo).
  await p.ev(`prueba.render.cargarElemento(3, { nombre: 'Aire', archivo: '${MEDIOS}/render-prueba.jpg' })`);
  // Ida y vuelta varias veces (pérdidas de texturas / videos).
  informe.medios.idaYVuelta = await p.ev(`(async () => {
    const r = prueba.render;
    for (let k = 0; k < 6; k++) {
      await r.cargarElemento(0, { archivo: k % 2 ? '' : '${MEDIOS}/render-prueba.jpg' });
      await r.cargarElemento(1, { archivo: k % 2 ? '${MEDIOS}/render-elemento.mp4' : '' });
      await new Promise(x => setTimeout(x, 50));
    }
    return r.estadoElementos.map(e => e.tipo);
  })()`);
  for (let i = 0; i < 4; i++) await p.ev(`prueba.render.cargarElemento(${i}, { archivo: '' })`);
  informe.medios.final = await estadoElem();

  // ── Robustez: basura en ev ──
  informe.robustez.basura = await p.ev(`(() => {
    const r = prueba.render;
    const antes = r.errores;
    const basura = [
      undefined, null, 42, 'hola', {},
      { t: NaN, base: 'xx', nuevo: 'e9', costura: { x: NaN, amplitud: Infinity }, golpes: 'no', llamada: 7, energia: 'x', fundido: NaN },
      { t: 1e9, base: 'e0', nuevo: 'e1', costura: null, horizontal: null, golpes: [null, { x: 'a', edad: -1 }, { x: 0.5, edad: 0.1, tipo: 'raro', capa: 'zz' }],
        llamada: { abre: NaN, ring: 'x', alto: -3, cy: NaN, recorte: { l: 5, r: -2, t: NaN, b: 1 }, espejo: 'si' }, destello: -5, grano: 99 },
      { t: -50, base: 'horizontal', horizontal: { altura: NaN, grosor: -1, estilo: 7, pulso: Infinity } },
    ];
    for (const ev of basura) r.dibujar(ev);
    r.chispas(NaN, 0.5); r.chispas(0.5, 0.5, { n: 1e9, fuerza: NaN, color: 'rojo' }); r.chispas(0.5, 0.5, null);
    r.setEscala(NaN); r.setEscala('x'); r.setVideoLlamada(42); r.setVideoLlamada(null);
    return { errores: r.errores - antes, error: r.error, chispasVivas: r._chispas.n };
  })()`);
  await p.ev(`prueba.ponerVideo("${MEDIOS}/render-llamada.mp4")`);
  // Pixel del centro sin NaN (un NaN en GL sale negro o basura): leemos un cuadro de fuego.
  informe.robustez.pixelCentro = await p.ev(`(() => {
    const r = prueba.render, gl = r.gl;
    r.dibujar(prueba.armar.call({ ...prueba, estado: 'fuego_agua' }, 20));
    const px = new Uint8Array(4); gl.readPixels(r.ancho >> 1, r.alto >> 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return Array.from(px);
  })()`);

  // ── Rendimiento ──
  const medirGpu = async (estado, seg = 1.5) => {
    await p.ev(`prueba.poner(${JSON.stringify(estado)})`);
    await p.ev(`prueba.render.msGpu = null`);
    await sleep(seg * 1000);
    return p.ev('({ gpu: prueba.render.msGpu, cpu: prueba.render.msCpu, ancho: prueba.render.ancho, alto: prueba.render.alto })');
  };
  const estadosPerf = ['negro', 'linea03', 'fuego', 'agua', 'tierra', 'aire', 'h_fuego', 'fuego_agua', 'tierra_aire', 'saltos', 'llamada1', 'pesado'];
  informe.rendimiento['1920x1080'] = {};
  for (const e of estadosPerf) {
    informe.rendimiento['1920x1080'][e] = await medirGpu(e);
    console.log('perf 1920x1080', e, JSON.stringify(informe.rendimiento['1920x1080'][e]));
  }
  await p.ev(`prueba.poner('pesado')`);
  informe.rendimiento.fpsPesado1080 = await p.ev('prueba.medir(4)');
  console.log('fps pesado 1080', JSON.stringify(informe.rendimiento.fpsPesado1080));
  // Costo bloqueante (dibujar + gl.finish vía readPixels) del peor caso.
  informe.rendimiento.bloqueantePesado1080ms = await p.ev(`prueba.costoGPU('pesado', 60)`);

  await p.send('Emulation.setDeviceMetricsOverride', { width: 2688, height: 1008, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  informe.rendimiento['2688x1008'] = {};
  for (const e of ['fuego', 'tierra', 'aire', 'fuego_agua', 'pesado']) {
    informe.rendimiento['2688x1008'][e] = await medirGpu(e);
    console.log('perf 2688x1008', e, JSON.stringify(informe.rendimiento['2688x1008'][e]));
  }
  await p.ev(`prueba.poner('pesado')`);
  informe.rendimiento.fpsPesado2688 = await p.ev('prueba.medir(4)');
  console.log('fps pesado 2688', JSON.stringify(informe.rendimiento.fpsPesado2688));
  await capturar('24-pesado-2688x1008', 'pesado', { t: 7.7 });
  // Escala 0.5 (respaldo si una máquina no da).
  await p.ev('prueba.render.setEscala(0.5)');
  await p.ev('prueba.esperarCuadros(3)');
  informe.rendimiento.escala05 = await p.ev('({ ancho: prueba.render.ancho, alto: prueba.render.alto })');
  await p.ev('prueba.render.setEscala(1)');
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(300);

  // ── Pérdida y recuperación del contexto ──
  informe.robustez.contexto = await p.ev(`(async () => {
    const r = prueba.render;
    await r.cargarElemento(0, { archivo: '${MEDIOS}/render-prueba.jpg' });
    const ext = r.gl.getExtension('WEBGL_lose_context');
    ext.loseContext();
    await new Promise(x => setTimeout(x, 300));
    const durante = { perdido: r.perdido, listo: r.listo };
    ext.restoreContext();
    const t0 = performance.now();
    while (!r.listo && performance.now() - t0 < 10000) await new Promise(x => setTimeout(x, 30));
    return { durante, listo: r.listo, msRecuperar: Math.round(performance.now() - t0), estado: r.estadoElementos[0] };
  })()`);
  await capturar('25-contexto-recuperado-imagen-y-llamada', 'llamada_espejo', { t: 9.1 });
  await capturar('26-contexto-recuperado-costura', 'fuego_agua', { t: 9.1 });

  informe.errores = p.errores.slice();
  informe.logs = p.logs.filter(l => !l.includes('[vite]') && !l.includes('favicon'));
} catch (e) {
  informe.fallo = String(e?.stack ?? e);
  console.error(e);
} finally {
  if (p) informe.errores = p.errores.slice();
  writeFileSync(`${DIR}/informe.json`, JSON.stringify(informe, null, 2));
  await chrome.cerrar();
  srv?.close();
}
console.log(JSON.stringify({ medios: informe.medios, robustez: informe.robustez, rendimiento: { fps1080: informe.rendimiento.fpsPesado1080, fps2688: informe.rendimiento.fpsPesado2688, bloq: informe.rendimiento.bloqueantePesado1080ms }, errores: informe.errores, logs: informe.logs, fallo: informe.fallo }, null, 2));
