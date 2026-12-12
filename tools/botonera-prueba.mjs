// PRUEBA DE LA BOTONERA (control.html) con Chrome sin ventana y una SALIDA FALSA.
//
//   node tools/botonera-prueba.mjs            → levanta un servidor AISLADO (puerto 5196, su propia
//                                               config.local.json en una carpeta temporal) y prueba ahí
//   BASE=http://localhost:5190 node tools/…    → prueba contra un servidor que ya está corriendo
//                                               (OJO: la salida falsa le deja su último 'estado' y los
//                                               cambios de config quedan guardados en esa sala)
//
// La salida falsa (clienteSala('salida')) manda estado (todas las formas del SPEC), vision (2 personas
// con cajas y esqueletos), miniaturas JPEG (hechas con ffmpeg, con rectángulos claros donde están
// las personas: el overlay tiene que caer justo encima), dispositivos y eventos; y responde a las
// órdenes como la salida de verdad (escena, golpes, ring…). Se verifica que cada botón / tecla /
// deslizador mande el mensaje correcto y que la config cambie en la sala. Capturas en
// capturas/botonera/. Sale con código 1 si algo falla.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';
import { CONFIG_DEFECTO } from '../src/comun/config.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURAS = join(RAIZ, 'capturas', 'botonera');
const PUERTO = Number(process.env.PUERTO ?? 5196);
mkdirSync(CAPTURAS, { recursive: true });

const resultados = [];
function ok(nombre, cond, detalle = '') {
  resultados.push({ nombre, ok: !!cond, detalle });
  console.log(`${cond ? '  ✓' : '  ✗'} ${nombre}${detalle ? ` — ${detalle}` : ''}`);
  return !!cond;
}

// ── Imágenes de prueba (ffmpeg) ──────────────────────────────────────────────────────────────────
const P3 = { id: 3, caja: { x0: 0.16, y0: 0.18, x1: 0.32, y1: 0.95 } };      // camina, a la izquierda
const P5 = { id: 5, caja: { x0: 0.60, y0: 0.10, x1: 0.75, y1: 0.86 } };      // salta, a la derecha
const MANOS = [{ x: 0.32, y: 0.42 }, { x: 0.68, y: 0.55 }];

function jpeg(ancho, alto, filtros) {
  const out = join(tmpdir(), `itba-bot-${ancho}x${alto}-${process.pid}.jpg`);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x262c34:s=${ancho}x${alto}`, '-frames:v', '1', '-vf', filtros, '-q:v', '4', out]);
  const b = readFileSync(out);
  rmSync(out, { force: true });
  return `data:image/jpeg;base64,${b.toString('base64')}`;
}
function cajaFfmpeg(c, W, H, color) {
  const x = Math.round(c.x0 * W), y = Math.round(c.y0 * H);
  return `drawbox=x=${x}:y=${y}:w=${Math.round(c.x1 * W) - x}:h=${Math.round(c.y1 * H) - y}:color=${color}:t=fill`;
}
const MINI = jpeg(320, 180, [
  'drawbox=x=0:y=150:w=320:h=30:color=0x1a1e24:t=fill',                   // piso
  cajaFfmpeg(P3.caja, 320, 180, '0xd8cfb4'), cajaFfmpeg(P5.caja, 320, 180, '0xd8cfb4'),
].join(','));
const MINI_LL = jpeg(240, 135, [
  'drawbox=x=70:y=20:w=100:h=115:color=0x6a5a50:t=fill',                  // "persona" de la llamada
  ...MANOS.map(m => `drawbox=x=${Math.round(m.x * 240) - 8}:y=${Math.round(m.y * 135) - 8}:w=16:h=16:color=0xe0c0a0:t=fill`),
].join(','));

// Esqueleto COCO plausible dentro de una caja.
function esqueleto(c, salto = 0) {
  const cx = (c.x0 + c.x1) / 2, w = c.x1 - c.x0, h = c.y1 - c.y0;
  const X = f => cx + f * w, Y = f => c.y0 + f * h;
  const brazos = salto ? -0.1 : 0;
  return [
    [X(0), Y(0.07)], [X(-0.06), Y(0.05)], [X(0.06), Y(0.05)], [X(-0.13), Y(0.07)], [X(0.13), Y(0.07)],
    [X(-0.24), Y(0.2)], [X(0.24), Y(0.2)], [X(-0.32), Y(0.35 + brazos)], [X(0.32), Y(0.35 + brazos)], [X(-0.34), Y(0.5 + brazos * 2)], [X(0.34), Y(0.5 + brazos * 2)],
    [X(-0.14), Y(0.52)], [X(0.14), Y(0.52)], [X(-0.17), Y(0.74)], [X(0.17), Y(0.74)], [X(-0.19), Y(0.97)], [X(0.19), Y(0.97)],
  ].map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, 0.92]);
}

// ── La salida falsa ──────────────────────────────────────────────────────────────────────────────
function salidaFalsa(sal) {
  const t0 = Date.now();
  let escenaT0 = Date.now();
  let config = null;
  const est = {
    t: 'estado', escena: '1', escenaSeg: 0, pendiente: null,
    costura: { x: 0.42, modo: 'persona', caminante: 3, completa: false },
    base: 'horizontal', nuevo: null,
    horizontal: { altura: 0.62, modo: 'auto' },
    grave: { nivel: 0.55, corte: 0.62 },
    audio: { estado: 'running', salidaId: '', error: null },
    camara: { camara: 'ok', camaraError: null, modelo: 'ok', modeloError: null, backend: 'webgpu', ms: 11.8, fps: 29.6, ancho: 1280, alto: 720 },
    personas: 2,
    llamada: { fuente: 'rtc', conectada: true, ancho: 1280, alto: 720, detalle: 'rtc: conectada', abierta: false, ring: false },
    manos: { modelo: 'ok', error: null, n: 2, sonajero: 0.35, ms: 6.4, modo: 'mano' },
    render: {
      fps: 60, ms: 4.2, ancho: 1920, alto: 1080, elementos: [
        { nombre: 'Fuego', tipo: 'generado', ok: true, error: null },
        { nombre: 'Agua', tipo: 'video', ok: true, error: null },
        { nombre: 'Tierra', tipo: 'generado', ok: true, error: 'no pude cargar elementos/tierra.mp4 (404): quedó el generado' },
        { nombre: 'Aire', tipo: 'imagen', ok: false, error: null },
      ],
    },
    persistente: null,
  };
  const quieto = { activo: true };
  let procesados = 0;
  const evento = (tipo, texto, extra = {}) => sal.enviar({ t: 'evento', tipo, texto, ...extra });

  function reaccionar(m) {
    if (m.t === 'config') config = m.config;
    if (m.t === 'escena') {
      // Como la de verdad: entra un instante después.
      setTimeout(() => {
        est.escena = m.id; escenaT0 = Date.now();
        if (m.id === '2' || m.id === '3') { est.base = m.id === '2' ? 'horizontal' : 'e0'; est.nuevo = m.id === '2' ? 'e0' : 'e1'; est.costura = { x: 0.42, modo: 'persona', caminante: 3, completa: false }; }
        if (m.id === '4b') est.llamada.abierta = true;
        if (m.id === '0' || m.id === '1') { est.nuevo = null; est.base = m.id === '0' ? 'negro' : 'horizontal'; est.llamada.abierta = false; }
        evento('escena', `Escena ${m.id}`);
      }, 120);
    }
    if (m.t === 'accion') {
      switch (m.a) {
        case 'golpe': evento(m.s, `Golpe manual: ${m.s}`, { fuerza: 0.9 }); break;
        case 'ring': est.llamada.ring = !!m.on; break;
        case 'atender': est.escena = '4b'; est.llamada.abierta = true; break;
        case 'colgar': est.llamada.abierta = false; break;
        case 'altura': if (Number.isFinite(m.v)) { est.horizontal.altura = m.v; est.horizontal.modo = 'manual'; } break;
        case 'costura': if (Number.isFinite(m.x)) { est.costura.x = m.x; est.costura.modo = 'manual'; } break;
        case 'seguir': est.costura.modo = 'persona'; break;
        case 'barrido': est.costura.modo = 'barrido'; break;
        case 'completar': est.costura.modo = 'completando'; break;
        case 'audio': est.audio.estado = 'running'; break;
        default: break;
      }
    }
  }

  const relojes = [
    setInterval(() => {
      for (; procesados < sal.recibidos.length; procesados++) reaccionar(sal.recibidos[procesados]);
    }, 15),
    setInterval(() => {
      if (!quieto.activo) return;
      est.escenaSeg = (Date.now() - escenaT0) / 1000;
      const t = (Date.now() - t0) / 1000;
      est.grave.nivel = 0.5 + 0.1 * Math.sin(t * 2);
      sal.enviar(est);
    }, 100),
    setInterval(() => {
      if (!quieto.activo) return;
      const cam = config?.camara ?? CONFIG_DEFECTO.camara;
      const xp = c => Math.round(((c.x0 + c.x1) / 2 - cam.xIzq) / Math.max(1e-6, cam.xDer - cam.xIzq) * 1000) / 1000;
      sal.enviar({
        t: 'vision', w: 1280, h: 720,
        personas: [
          { id: 3, caja: P3.caja, kp: esqueleto(P3.caja), xPantalla: xp(P3.caja), enAire: false, elevacion: 0.01, caminante: true },
          { id: 5, caja: P5.caja, kp: esqueleto(P5.caja, 1), xPantalla: xp(P5.caja), enAire: true, elevacion: 0.14, caminante: false },
        ],
        manos: MANOS,
      });
    }, 66),
    setInterval(() => { if (quieto.activo) sal.enviar({ t: 'miniatura', img: MINI }); }, 200),
    setInterval(() => { if (quieto.activo) sal.enviar({ t: 'miniatura-llamada', img: MINI_LL }); }, 500),
  ];
  sal.enviar({
    t: 'dispositivos',
    camaras: [{ id: 'cam-a', nombre: 'FaceTime HD Camera' }, { id: 'cam-b', nombre: 'Elgato Cam Link 4K' }],
    audio: [{ id: 'default', nombre: 'Predeterminado' }, { id: 'out-2', nombre: 'MOTU M4' }],
    midi: [{ id: 'iac-1', nombre: 'IAC Driver Bus 1' }],
  });
  return { est, evento, quieto, config: () => config, parar: () => relojes.forEach(clearInterval) };
}

// ── Helpers de la página ─────────────────────────────────────────────────────────────────────────
function helpers(p) {
  const centro = async (expr, fx = 0.5, fy = 0.5) => {
    const r = await p.ev(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect(); return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy}, w: r.width, h: r.height, l: r.left, t: r.top }; })()`);
    if (!r) throw new Error(`no encontré: ${expr}`);
    await sleep(60);
    return r;
  };
  const raton = (type, x, y, extra = {}) => p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const click = async (expr, fx = 0.5, fy = 0.5) => {
    const c = await centro(expr, fx, fy);
    await raton('mouseMoved', c.x, c.y, { button: 'none' });
    await raton('mousePressed', c.x, c.y, { buttons: 1 });
    await raton('mouseReleased', c.x, c.y);
    await sleep(80);
    return c;
  };
  const arrastrar = async (expr, fx0, fx1, { pasos = 16, ms = 40, vertical = false } = {}) => {
    const c = await centro(expr);
    const pos = f => (vertical ? { x: c.l + c.w / 2, y: c.t + c.h * f } : { x: c.l + c.w * f, y: c.t + c.h / 2 });
    let a = pos(fx0);
    await raton('mouseMoved', a.x, a.y, { button: 'none' });
    await raton('mousePressed', a.x, a.y, { buttons: 1 });
    for (let i = 1; i <= pasos; i++) {
      a = pos(fx0 + (fx1 - fx0) * (i / pasos));
      await raton('mouseMoved', a.x, a.y, { buttons: 1 });
      await sleep(ms);
    }
    await raton('mouseReleased', a.x, a.y);
    await sleep(100);
  };
  const tecla = async key => {
    const esDig = /^[0-9]$/.test(key);
    const code = key === 'Escape' ? 'Escape' : esDig ? `Digit${key}` : `Key${key.toUpperCase()}`;
    const vk = key === 'Escape' ? 27 : key.toUpperCase().charCodeAt(0);
    const text = key.length === 1 ? key : undefined;
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    await sleep(60);
  };
  const captura = async (nombre, { completa = false, clip = null, escala = 1 } = {}) => {
    const ruta = join(CAPTURAS, nombre);
    let params = { format: 'png' };
    if (completa) {
      const m = await p.send('Page.getLayoutMetrics');
      const s = m.cssContentSize ?? m.contentSize;
      params = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: s.width, height: s.height, scale: 1 } };
    } else if (clip) params = { format: 'png', clip: { ...clip, scale: escala } };
    const r = await p.send('Page.captureScreenshot', params);
    if (!r?.data) throw new Error(`captura ${nombre} falló`);
    writeFileSync(ruta, Buffer.from(r.data, 'base64'));
    return ruta;
  };
  const desl = (panel, etq) => `document.querySelector('#panel-${panel} .desl[aria-label="${etq}"]')`;
  const porTexto = (sel, texto) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(texto)})`;
  return { centro, click, arrastrar, tecla, captura, desl, porTexto, raton };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
const BASE = process.env.BASE ?? null;
let chrome = null, sal = null, falsa = null, srv = null;
try {
  if (!BASE) srv = await levantarServidor(PUERTO);
  const base = BASE ?? srv.base;
  console.log(`Servidor: ${base}${BASE ? '' : ' (aislado)'}`);
  sal = await clienteSala('salida', base);
  falsa = salidaFalsa(sal);
  const msjs = () => sal.recibidos;
  let marca = 0;
  const marcar = () => { marca = msjs().length; };
  const esperarMsj = async (pred, ms = 2500) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = msjs().slice(marca).find(pred);
      if (m) return m;
      await sleep(25);
    }
    return null;
  };
  const nuevos = pred => msjs().slice(marca).filter(pred);
  const cfgSala = () => falsa.config();

  chrome = await abrirChrome({ ancho: 1440, alto: 900 });
  const p = await chrome.pagina(`${base}/control.html`, { anchoP: 1440, altoP: 900 });
  const H = helpers(p);
  await p.esperar('window.botonera && botonera.S.conectado && botonera.S.salida.viva && botonera.ctx.estadoFresco()', 15000);
  await p.esperar('botonera.S.mini.img && botonera.ctx.personas().length === 2', 5000);
  await sleep(400);
  console.log('\n── Mac 1440×900 ──');
  ok('3 columnas a 1440', (await p.ev('botonera.columnas')) === 3);
  ok('llegó la config de la sala', await p.ev('botonera.S.configLlego'));
  ok('dispositivos en los selects', await p.ev(`[...document.querySelectorAll('#panel-camara select option')].some(o => o.textContent.includes('Elgato'))`));
  await H.captura('01-mac-escena1.png');

  // ── Escenas por botón ──
  for (const id of ['0', '1', '2', '3', '4a', '4b', '2']) {
    marcar();
    await H.click(`document.querySelector('.escena[data-id="${id}"]')`);
    const m = await esperarMsj(x => x.t === 'escena');
    const pendiente = await p.ev(`document.querySelector('.escena[data-id="${id}"]').classList.contains('pendiente') || document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`);
    await p.esperar(`document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`, 2000).catch(() => {});
    const activa = await p.ev(`document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`);
    ok(`botón escena ${id} → {t:'escena', id:'${id}'} y queda resaltada`, m?.id === id && pendiente && activa, `recibido ${JSON.stringify(m?.id)}`);
  }
  await sleep(300);
  ok('el panel de la escena 2 (costura) se resalta', await p.ev(`document.querySelector('#panel-costura').classList.contains('activo') && !document.querySelector('#panel-horizontal').classList.contains('activo')`));
  ok('cronómetro de la escena activa', /^\d\d:\d\d$/.test(await p.ev(`document.querySelector('.escena.activa .esc-tiempo').textContent`)));
  await H.captura('02-mac-escena2.png');

  // ── Teclado ──
  for (const [k, id] of [['0', '0'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4a'], ['5', '4b']]) {
    marcar();
    await H.tecla(k);
    const m = await esperarMsj(x => x.t === 'escena');
    ok(`tecla ${k} → escena ${id}`, m?.id === id);
  }
  for (const [k, s] of [['b', 'bombo'], ['n', 'snare'], ['m', 'shaker']]) {
    marcar();
    await H.tecla(k);
    const m = await esperarMsj(x => x.t === 'accion' && x.a === 'golpe');
    ok(`tecla ${k.toUpperCase()} → golpe ${s}`, m?.s === s);
  }
  marcar(); await H.tecla('r');
  let m = await esperarMsj(x => x.t === 'accion' && x.a === 'ring');
  ok('tecla R → ring on', m?.on === true);
  await sleep(1700);
  marcar(); await H.tecla('r');
  m = await esperarMsj(x => x.t === 'accion' && x.a === 'ring');
  ok('tecla R otra vez → ring off', m?.on === false);
  marcar(); await H.tecla('a');
  ok('tecla A → atender', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'atender')));
  marcar(); await H.tecla('c');
  ok('tecla C → colgar', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'colgar')));

  // Escribir en un campo no dispara nada.
  await H.click(`document.querySelectorAll('#panel-elementos .txt')[0]`);
  marcar();
  await H.tecla('1'); await H.tecla('b');
  await sleep(300);
  ok('teclas ignoradas con el foco en un input', nuevos(x => x.t === 'escena' || x.t === 'accion').length === 0);
  await H.tecla('Escape');
  await p.ev('document.activeElement.blur()');

  // ── Deslizadores de config: ritmo ~10/s, valor final al soltar, la sala guarda ──
  marcar();
  const t0 = Date.now();
  await H.arrastrar(H.desl('saltos', 'Umbral'), 0.1, 0.8, { pasos: 30, ms: 33 });
  const dur = (Date.now() - t0) / 1000;
  await sleep(400);
  const cambiosUmbral = nuevos(x => x.t === 'config').length;
  const mostrado = await p.ev(`Number(${H.desl('saltos', 'Umbral')}.getAttribute('aria-valuenow'))`);
  ok('deslizador Umbral → config.saltos.umbral en la sala', Math.abs(cfgSala().saltos.umbral - mostrado) < 1e-9 && mostrado > 0.2, `sala ${cfgSala().saltos.umbral} · control ${mostrado}`);
  ok('ritmo de envío ≤ ~10/s mientras se arrastra', cambiosUmbral >= 5 && cambiosUmbral <= Math.ceil(dur * 10) + 3, `${cambiosUmbral} envíos en ${dur.toFixed(2)} s`);
  ok('valor numérico al lado del deslizador', (await p.ev(`${H.desl('saltos', 'Umbral')}.parentElement.querySelector('.desl-valor').textContent`)) === mostrado.toFixed(3));

  // Grave (está en dos paneles): mover uno mueve el otro.
  await H.arrastrar(H.desl('audio', 'Grave'), 0.5, 0.25, { pasos: 8 });
  await sleep(300);
  const graves = await p.ev(`[...document.querySelectorAll('.desl[aria-label="Grave"], .desl[aria-label="Nivel grave"]')].map(d => Number(d.getAttribute('aria-valuenow')))`);
  ok('audio.grave sincronizado en los dos paneles', graves.length === 2 && graves[0] === graves[1] && Math.abs(cfgSala().audio.grave - graves[0]) < 1e-9, JSON.stringify(graves));

  // Un deslizador logarítmico (Hz) dentro de un plegable.
  await p.ev(`document.querySelector('#panel-horizontal details').open = true`);
  await H.arrastrar(H.desl('horizontal', 'Filtro arriba'), 0.5, 0.9, { pasos: 6 });
  await sleep(300);
  ok('corteMax (log) → config', cfgSala().horizontal.corteMax > 4000, `${cfgSala().horizontal.corteMax} Hz`);
  // Grave por escena (clave '4a').
  await H.arrastrar(H.desl('horizontal', '4A · Saltos'), 0.0, 0.5, { pasos: 6 });
  await sleep(300);
  ok("escenas.grave['4a'] → config", Math.abs(cfgSala().escenas.grave['4a'] - 0.5) < 0.03, String(cfgSala().escenas.grave['4a']));

  // Interruptores y segmentados.
  marcar();
  await H.click(`document.querySelector('#panel-saltos button.interruptor[aria-label="Saltos activos"]')`);
  await sleep(300);
  ok('interruptor Saltos activos → false', cfgSala().saltos.activo === false);
  await H.click(`document.querySelector('#panel-saltos button.interruptor[aria-label="Saltos activos"]')`);
  await sleep(300);
  ok('interruptor Saltos activos → true', cfgSala().saltos.activo === true);
  await H.click(H.porTexto('#panel-horizontal .seg-op', 'MANUAL'));
  await sleep(300);
  ok('segmentado horizontal.modo → manual', cfgSala().horizontal.modo === 'manual');
  await H.click(H.porTexto('#panel-horizontal .seg-op', 'AUTO'));
  await H.click(H.porTexto('#panel-saltos .seg-op', 'CAER'));
  await sleep(300);
  ok('segmentado saltos.disparo → caida', cfgSala().saltos.disparo === 'caida');
  await H.click(H.porTexto('#panel-saltos .seg-op', 'DESPEGAR'));

  // Selects (se cambian como lo haría el usuario: valor + evento change).
  // Se enfoca antes (como al abrirlo con el dedo o el mouse) para probar que después suelta el foco.
  const elegir = (expr, valor) => p.ev(`(() => { const s = ${expr}; s.focus(); s.value = ${JSON.stringify(valor)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  await elegir(`[...document.querySelectorAll('#panel-costura select')][0]`, '2');
  await elegir(`[...document.querySelectorAll('#panel-costura select')][1]`, '3');
  await elegir(`[...document.querySelectorAll('#panel-saltos select')][0]`, '1');
  await sleep(300);
  ok('selects de elemento: e2=2, e3=3, e4a.bombo=1', cfgSala().escenas.e2.elemento === 2 && cfgSala().escenas.e3.elemento === 3 && cfgSala().escenas.e4a.bombo === 1,
    JSON.stringify(cfgSala().escenas));
  ok('el select quedó sin foco (las teclas siguen andando)', await p.ev(`!(document.activeElement instanceof HTMLSelectElement)`));
  await elegir(`document.querySelector('#panel-camara select')`, 'cam-b');
  await sleep(300);
  ok('cámara del escenario → camara.deviceId', cfgSala().camara.deviceId === 'cam-b');
  await elegir(`[...document.querySelectorAll('#panel-camara select')][1]`, '1920x1080@30');
  await sleep(300);
  ok('resolución → camara.ancho/alto/fps juntos', cfgSala().camara.ancho === 1920 && cfgSala().camara.alto === 1080 && cfgSala().camara.fps === 30);
  await elegir(`[...document.querySelectorAll('#panel-audio select')][0]`, 'out-2');
  await elegir(`[...document.querySelectorAll('#panel-audio select')][1]`, 'iac-1');
  await sleep(300);
  ok('salida de audio y MIDI', cfgSala().audio.salidaId === 'out-2' && cfgSala().audio.midiSalida === 'iac-1');
  await p.ev(`(() => { const i = document.querySelector('#panel-audio .campo-num input'); i.value = '3'; i.dispatchEvent(new Event('change')); })()`);
  await sleep(300);
  ok('canal MIDI → audio.midiCanal', cfgSala().audio.midiCanal === 3);

  // Elementos: el array se manda entero (la sala reemplaza arrays).
  await H.click(`document.querySelectorAll('#panel-elementos .txt')[1]`);
  await p.ev(`document.activeElement.select()`);
  await p.send('Input.insertText', { text: 'Océano' });
  await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(300);
  const els = cfgSala().elementos;
  ok('nombre del elemento 2 → config.elementos[1].nombre, los otros intactos',
    els[1].nombre === 'Océano' && els[0].nombre === 'Fuego' && els[2].nombre === 'Tierra' && els[3].nombre === 'Aire', JSON.stringify(els.map(e => e.nombre)));
  ok('el nuevo nombre aparece en los selects de escena', await p.ev(`[...document.querySelectorAll('#panel-costura select option')].some(o => o.textContent === '2 · Océano')`));
  ok('estado de carga de los elementos (ok / error)', await p.ev(`document.querySelectorAll('#panel-elementos .chip.ok').length === 2 && document.querySelectorAll('#panel-elementos .chip.error').length === 1 && [...document.querySelectorAll('#panel-elementos .el-error')][2].textContent.includes('404')`));
  marcar();
  const archivosAntes = await p.ev('botonera.S.archivos');
  await H.click(H.porTexto('#panel-elementos button', '↻ ACTUALIZAR LISTA'));
  ok('ACTUALIZAR LISTA pide los archivos y llegan', !!archivosAntes && await p.esperar('document.querySelector(".toast")', 1500).then(() => true, () => false));

  // ── Horizontal: fader de altura (acción, no config) ──
  await H.click(`document.querySelector('.escena[data-id="1"]')`);
  await sleep(300);
  marcar();
  const tA = Date.now();
  await H.arrastrar(`document.querySelector('.fader-v')`, 0.8, 0.2, { pasos: 20, ms: 30, vertical: true });
  const durA = (Date.now() - tA) / 1000;
  await sleep(300);
  const alturas = nuevos(x => x.t === 'accion' && x.a === 'altura');
  const ultAlt = alturas.at(-1)?.v;
  ok('fader ALTURA → {a:"altura", v} con ritmo ≤ ~10/s, último ≈ 0.8', alturas.length >= 3 && alturas.length <= Math.ceil(durA * 10) + 3 && Math.abs(ultAlt - 0.8) < 0.02,
    `${alturas.length} envíos en ${durA.toFixed(2)} s, último ${ultAlt}`);
  await sleep(900);
  ok('el fader muestra la altura que devuelve la salida', Math.abs((await p.ev(`Number(document.querySelector('.fader-v').getAttribute('aria-valuenow'))`)) - falsa.est.horizontal.altura) < 0.005);
  await H.captura('03-mac-horizontal.png');

  // ── Costura ──
  await H.click(`document.querySelector('.escena[data-id="2"]')`);
  await sleep(400);
  marcar();
  const tC = Date.now();
  await H.arrastrar(H.desl('costura', 'MANUAL'), 0.3, 0.7, { pasos: 12 });
  const durC = (Date.now() - tC) / 1000;
  await sleep(300);
  const xs = nuevos(x => x.t === 'accion' && x.a === 'costura');
  ok('fader MANUAL → {a:"costura", x} con ritmo', xs.length >= 2 && xs.length <= Math.ceil(durC * 10) + 3 && Math.abs(xs.at(-1).x - 0.7) < 0.01,
    `${xs.length} envíos en ${durC.toFixed(2)} s, último ${xs.at(-1)?.x}`);
  for (const [txt, a] of [['SEGUIR PERSONA', 'seguir'], ['BARRIDO AUTO', 'barrido'], ['COMPLETAR', 'completar']]) {
    marcar();
    await H.click(H.porTexto('#panel-costura button', txt));
    ok(`botón ${txt} → {a:"${a}"}`, !!(await esperarMsj(x => x.t === 'accion' && x.a === a)));
  }
  await sleep(300);
  ok('el botón del modo actual queda resaltado', await p.ev(`${H.porTexto('#panel-costura button', 'COMPLETAR')}.classList.contains('activo')`));
  await H.click(H.porTexto('#panel-costura button', 'SEGUIR PERSONA'));

  // ── Pads y destellos ──
  for (const [sel, s] of [['#panel-saltos .pad-bombo', 'bombo'], ['#panel-saltos .pad-snare', 'snare'], ['#panel-llamada .pad-shaker', 'shaker']]) {
    marcar();
    await H.click(`document.querySelector('${sel}')`);
    const g = await esperarMsj(x => x.t === 'accion' && x.a === 'golpe');
    await sleep(60);
    const destello = await p.ev(`document.querySelector('${sel} .pad-flash').getAnimations().length > 0`);
    ok(`pad ${s.toUpperCase()} → golpe ${s} (uno solo) y destella con el evento`, g?.s === s && nuevos(x => x.t === 'accion' && x.a === 'golpe').length === 1 && destello);
  }
  falsa.evento('snare', 'Salto #5 → snare', { fuerza: 0.7 });
  await sleep(80);
  ok('un evento snare de la salida (salto) destella el pad', await p.ev(`document.querySelector('#panel-saltos .pad-snare .pad-flash').getAnimations().length > 0`));
  ok('registro de eventos con hora', await p.ev(`document.querySelectorAll('.registro li').length > 5 && /\\d\\d:\\d\\d:\\d\\d/.test(document.querySelector('.registro time').textContent)`));

  // ── Saltos: filas por persona ──
  await H.click(`document.querySelector('.escena[data-id="4a"]')`);
  await sleep(500);
  const filas = await p.ev(`[...document.querySelectorAll('#panel-saltos .persona')].map(f => ({ id: f.querySelector('b').textContent, lado: f.querySelectorAll('.chip')[0].textContent, aire: f.querySelector('.chip.aire').classList.contains('si') }))`);
  ok('medidores por persona: #3 bombo en el piso, #5 snare en el aire', JSON.stringify(filas) === JSON.stringify([{ id: '#3', lado: 'BOMBO', aire: false }, { id: '#5', lado: 'SNARE', aire: true }]), JSON.stringify(filas));
  await H.click(`document.querySelector('#panel-saltos button.interruptor[aria-label="Invertir lados"]')`);
  await sleep(400);
  ok('invertir lados cambia bombo↔snare', (await p.ev(`document.querySelector('#panel-saltos .persona .chip').textContent`)) === 'SNARE' && cfgSala().saltos.invertir === true);
  await H.click(`document.querySelector('#panel-saltos button.interruptor[aria-label="Invertir lados"]')`);
  await sleep(300);
  await H.captura('04-mac-saltos.png');

  // ── Overlay de la cámara sobre la miniatura ──
  const px = await p.ev(`(() => {
    const c = document.querySelector('#panel-camara canvas'); const g = c.getContext('2d');
    const W = c.width, H = c.height;
    const pix = (x, y) => [...g.getImageData(Math.round(x * W), Math.round(y * H), 1, 1).data].slice(0, 3);
    const sat = p => Math.max(...p) - Math.min(...p);
    const out = {};
    for (const [n, b] of Object.entries(${JSON.stringify({ p3: P3.caja, p5: P5.caja })})) {
      const ym = b.y0 + (b.y1 - b.y0) * 0.62;
      out[n] = { borde: pix(b.x0, ym), adentro: pix(b.x0 + (b.x1 - b.x0) * 0.07, ym), afuera: pix(b.x0 - 6 / W, ym), bordeDer: pix(b.x1, ym), sat: 0 };
      out[n].sat = sat(out[n].borde);
    }
    out.W = W; out.H = H;
    return out;
  })()`);
  const claro = p => p[0] > 150 && p[1] > 140;
  const oscuro = p => p[0] < 90 && p[1] < 90 && p[2] < 100;
  ok('overlay: el borde de cada caja cae sobre el borde del rectángulo de la miniatura',
    px.p3.sat > 60 && px.p5.sat > 60 && claro(px.p3.adentro) && claro(px.p5.adentro) && oscuro(px.p3.afuera) && oscuro(px.p5.afuera),
    JSON.stringify({ p3: px.p3, p5: px.p5 }));
  const rc = await H.centro(`document.querySelector('#panel-camara .vista')`);
  await H.captura('05-camara-zoom.png', { clip: { x: rc.l, y: rc.t, width: rc.w, height: rc.h }, escala: 2 });

  // ── Fijar borde con un click ──
  await H.click(`document.querySelector('#panel-camara .fijar-izq')`);
  ok('modo fijar: la vista se marca', await p.ev(`document.querySelector('#panel-camara .vista').classList.contains('fijando')`));
  const v = await H.centro(`document.querySelector('#panel-camara .vista')`);
  await H.raton('mouseMoved', v.l + v.w * 0.12, v.t + v.h * 0.5, { button: 'none' });
  await sleep(150);
  await H.captura('06-fijar-borde.png', { clip: { x: v.l - 4, y: v.t - 4, width: v.w + 8, height: v.h + 8 } });
  await H.raton('mousePressed', v.l + v.w * 0.12, v.t + v.h * 0.5, { buttons: 1 });
  await H.raton('mouseReleased', v.l + v.w * 0.12, v.t + v.h * 0.5);
  await sleep(400);
  ok('click en la miniatura fija camara.xIzq ≈ 0.12', Math.abs(cfgSala().camara.xIzq - 0.12) < 0.01 && !(await p.ev('botonera.S.fijando')), String(cfgSala().camara.xIzq));
  await H.click(`document.querySelector('#panel-camara .fijar-der')`);
  await H.click(`document.querySelector('#panel-camara .vista')`, 0.9, 0.5);
  await sleep(400);
  ok('click fija camara.xDer ≈ 0.9', Math.abs(cfgSala().camara.xDer - 0.9) < 0.01, String(cfgSala().camara.xDer));
  await H.click(`document.querySelector('#panel-camara .fijar-izq')`);
  await H.tecla('Escape');
  ok('Esc cancela el modo fijar', !(await p.ev('botonera.S.fijando')));

  // ── Llamada ──
  await H.click(`document.querySelector('.escena[data-id="4b"]')`);
  for (const [cls, a] of [['ring', 'ring'], ['atender', 'atender'], ['colgar', 'colgar']]) {
    marcar();
    await H.click(`document.querySelector('#panel-llamada .${cls}')`);
    const r = await esperarMsj(x => x.t === 'accion' && x.a === a);
    ok(`botón ${cls.toUpperCase()} → {a:"${a}"}${a === 'ring' ? ' on:true' : ''}`, !!r && (a !== 'ring' || r.on === true));
  }
  await sleep(300);
  ok('RING queda encendido según el estado', await p.ev(`document.querySelector('#panel-llamada .ring').classList.contains('activo')`));
  ok('captura de ventana disponible en Chrome de escritorio (botón visible)', await p.ev(`!document.querySelector('#panel-llamada .capturar').hidden`));
  ok('rtc.js cargado y emisor creado', await p.ev(`botonera.captura.modulo === 'ok' && !!botonera.captura.emisor && botonera.captura.emisor.id === botonera.S.id`));
  await H.click(H.porTexto('#panel-llamada .seg-op', 'DISPOSITIVO'));
  await sleep(300);
  ok('fuente → dispositivo (y se ve el select de cámaras)', cfgSala().llamada.fuente === 'dispositivo' && await p.ev(`document.querySelector('#panel-llamada .capturar').closest('.bloque').hidden`));
  await elegir(`[...document.querySelectorAll('#panel-llamada select')][0]`, 'cam-b');
  await sleep(300);
  ok('dispositivo de la llamada → llamada.deviceId', cfgSala().llamada.deviceId === 'cam-b');
  await H.click(H.porTexto('#panel-llamada .seg-op', 'VENTANA CAPTURADA'));
  await H.click(H.porTexto('#panel-llamada .seg-op', 'MOVIMIENTO'));
  await sleep(300);
  ok('shaker.modo → movimiento', cfgSala().shaker.modo === 'movimiento');
  await H.click(H.porTexto('#panel-llamada .seg-op', 'MANO'));
  await p.ev(`document.querySelector('#panel-llamada details').open = true`);
  await H.arrastrar(H.desl('llamada', 'Recorte izq.'), 0, 0.2, { pasos: 6 });
  await sleep(300);
  ok('recorte izq. → llamada.recorte.l (sin pisar r/t/b)', cfgSala().llamada.recorte.l > 0.05 && cfgSala().llamada.recorte.r === 0 && cfgSala().llamada.recorte.t === 0, JSON.stringify(cfgSala().llamada.recorte));
  await H.captura('07-mac-llamada.png');

  // ── Sistema: recargar con confirmación, restablecer sección ──
  marcar();
  await H.click(H.porTexto('#panel-sistema button', 'RECARGAR SALIDA'));
  await sleep(300);
  ok('RECARGAR con un toque no manda nada (pide confirmación)', nuevos(x => x.t === 'accion' && x.a === 'recargar').length === 0 && await p.ev(`!!document.querySelector('#panel-sistema .armado')`));
  await H.click(`document.querySelector('#panel-sistema .armado')`);
  ok('RECARGAR con el segundo toque → {a:"recargar"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'recargar')));
  await elegir(`document.querySelector('#panel-sistema .reset select')`, 'saltos');
  await sleep(100);
  await H.click(`document.querySelector('#panel-sistema .reset button')`);
  await H.click(`document.querySelector('#panel-sistema .reset button')`);
  await sleep(400);
  ok('RESTABLECER Saltos → config-reset y saltos vuelve a los valores por defecto',
    JSON.stringify(cfgSala().saltos) === JSON.stringify(CONFIG_DEFECTO.saltos) && cfgSala().camara.deviceId === 'cam-b');
  ok('las direcciones de red están listadas', await p.ev(`document.querySelectorAll('#panel-sistema .urls a, #panel-sistema .urls .nota').length > 0`));

  // ── Audio bloqueado ──
  falsa.est.audio.estado = 'suspended';
  await p.esperar(`document.querySelector('.aviso.error')?.textContent.includes('AUDIO BLOQUEADO')`, 2000);
  ok('audio suspendido → aviso grande + pastilla roja', await p.ev(`document.querySelector('.pastilla.error')?.textContent.includes('BLOQUEADO')`));
  await p.ev('scrollTo(0, 0)');
  await H.captura('08-mac-audio-bloqueado.png');
  marcar();
  await H.click(`[...document.querySelectorAll('.aviso button')].find(b => b.textContent.includes('ACTIVAR'))`);
  ok('ACTIVAR AUDIO → {a:"audio"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'audio')));
  await sleep(400);

  // ── Escena esperando a la línea (estado.pendiente) ──
  falsa.est.pendiente = '3';
  await sleep(300);
  ok('escena que espera a la línea se marca', (await p.ev(`document.querySelector('.escena[data-id="3"] .esc-estado').textContent`)) === 'ESPERA A LA LÍNEA');
  falsa.est.pendiente = null;

  // ── Plegables abiertos + página completa ──
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = true)`);
  await sleep(300);
  await H.captura('09-mac-completa.png', { completa: true });
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = false)`);

  // ── La salida se cae ──
  falsa.quieto.activo = false;
  sal.cerrar();
  await p.esperar(`document.querySelector('.aviso.error')?.textContent.includes('LA SALIDA NO ESTÁ CONECTADA')`, 4000);
  ok('sin salida → aviso grande', true);
  await sleep(2700);
  ok('sin salida: la escena queda "sin confirmar" y la cámara sin imagen', await p.ev(`document.querySelector('.escena.activa')?.classList.contains('dudosa') && botonera.ctx.personas().length === 0`));
  await p.ev('scrollTo(0, 0)');
  await H.captura('10-mac-sin-salida.png');
  marcar();

  const erroresMac = [...p.errores];
  const avisosMac = p.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]'));
  ok('Mac: cero errores de consola', erroresMac.length === 0, erroresMac.join(' | '));
  ok('Mac: cero avisos internos de la botonera', avisosMac.length === 0, avisosMac.join(' | '));

  // ═══ iPad 1180×820, táctil ═══
  console.log('\n── iPad 1180×820 (táctil) ──');
  sal = await clienteSala('salida', base);
  falsa.parar();
  falsa = salidaFalsa(sal);
  const pi = await chrome.pagina(`${base}/control.html`, { anchoP: 1180, altoP: 820 });
  await pi.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await pi.send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 820, deviceScaleFactor: 1, mobile: true });
  await pi.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await pi.send('Page.reload', {});
  // En el iPad no existe getDisplayMedia: se simula sacándolo antes de que cargue la página.
  await pi.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { delete MediaDevices.prototype.getDisplayMedia; } catch {}' });
  await pi.send('Page.reload', {});
  const HI = helpers(pi);
  await pi.esperar('window.botonera && botonera.S.salida.viva && botonera.ctx.estadoFresco() && botonera.S.mini.img', 15000);
  await sleep(600);
  ok('2 columnas a 1180', (await pi.ev('botonera.columnas')) === 2);
  ok('puntero grueso (media pointer: coarse)', await pi.ev(`matchMedia('(pointer: coarse)').matches`));
  ok('sin getDisplayMedia: botón de captura oculto y explicación visible',
    await pi.ev(`document.querySelector('#panel-llamada .capturar').hidden && !document.querySelector('#panel-llamada .aviso-suave').hidden`));
  await HI.captura('11-ipad.png');

  const toque = async (tipo, x, y) => pi.send('Input.dispatchTouchEvent', { type: tipo, touchPoints: tipo === 'touchEnd' ? [] : [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  // Scroll vertical que empieza sobre un deslizador: NO tiene que mover el valor.
  const d = await HI.centro(HI.desl('saltos', 'Enfriamiento'));
  const antesEnf = (await (async () => { await sleep(200); return null; })(), falsa.config()?.saltos?.enfriamiento);
  const scrollAntes = await pi.ev('scrollY');
  await toque('touchStart', d.l + d.w * 0.2, d.y);
  for (let i = 1; i <= 10; i++) { await toque('touchMove', d.l + d.w * 0.2 + i * 0.5, d.y - i * 18); await sleep(16); }
  await toque('touchEnd');
  await sleep(500);
  const scrollDespues = await pi.ev('scrollY');
  ok('iPad: deslizar en vertical sobre un deslizador scrollea y no lo mueve',
    falsa.config()?.saltos?.enfriamiento === antesEnf && scrollDespues !== scrollAntes, `scroll ${scrollAntes}→${scrollDespues}, enfriamiento ${antesEnf}→${falsa.config()?.saltos?.enfriamiento}`);
  // Arrastre horizontal: sí lo mueve.
  const d2 = await HI.centro(HI.desl('saltos', 'Enfriamiento'));
  await toque('touchStart', d2.l + d2.w * 0.2, d2.y);
  for (let i = 1; i <= 12; i++) { await toque('touchMove', d2.l + d2.w * (0.2 + i * 0.05), d2.y + 1); await sleep(20); }
  await toque('touchEnd');
  await sleep(500);
  ok('iPad: arrastre horizontal mueve el deslizador', falsa.config()?.saltos?.enfriamiento > 1.0, String(falsa.config()?.saltos?.enfriamiento));
  // Tap en un pad: dispara.
  marca = sal.recibidos.length;
  const pb = await HI.centro(`document.querySelector('#panel-saltos .pad-bombo')`);
  await toque('touchStart', pb.x, pb.y); await toque('touchEnd');
  ok('iPad: tocar el pad BOMBO dispara el golpe', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'golpe' && x.s === 'bombo')));
  // Tap en una escena.
  marca = sal.recibidos.length;
  const pe = await HI.centro(`document.querySelector('.escena[data-id="3"]')`);
  await toque('touchStart', pe.x, pe.y); await toque('touchEnd');
  ok('iPad: tocar la escena 3 la dispara', (await esperarMsj(x => x.t === 'escena'))?.id === '3');
  await sleep(500);
  await pi.ev('scrollTo(0, 0)');
  await HI.captura('12-ipad-escena3.png');
  await HI.captura('13-ipad-completa.png', { completa: true });

  const erroresIpad = [...pi.errores];
  ok('iPad: cero errores de consola', erroresIpad.length === 0, erroresIpad.join(' | '));
  ok('iPad: cero avisos internos de la botonera', pi.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]')).length === 0);
} catch (e) {
  ok('la prueba corrió entera', false, e.stack ?? String(e));
} finally {
  falsa?.parar();
  try { sal?.cerrar(); } catch { /* nada */ }
  await chrome?.cerrar();
  await srv?.bajar();
}

const fallas = resultados.filter(r => !r.ok);
console.log(`\n${resultados.length - fallas.length}/${resultados.length} bien${fallas.length ? ` · FALLAN: ${fallas.map(f => f.nombre).join(' · ')}` : ''}`);
console.log(`Capturas en ${CAPTURAS}`);
process.exit(fallas.length ? 1 : 0);
