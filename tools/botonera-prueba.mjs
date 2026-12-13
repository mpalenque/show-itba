// PRUEBA DE LA BOTONERA v3 (control.html) con Chrome sin ventana y una SALIDA FALSA.
//
//   node tools/botonera-prueba.mjs            → levanta un servidor AISLADO (puerto 5196, su propia
//                                               config.local.json en una carpeta temporal) y prueba ahí
//   BASE=http://localhost:5196 node tools/…    → prueba contra un servidor que ya está corriendo
//                                               (OJO: la salida falsa le deja su último 'estado' y los
//                                               cambios de config quedan guardados en esa sala)
//
// La salida falsa (clienteSala('salida')) manda estado v3 (horizontal con tono y despliegue, entrada
// con los dos territorios, final, midi, sonido…), vision (2 personas con su territorio), miniaturas
// JPEG (hechas con ffmpeg, con rectángulos claros donde están las personas: el overlay tiene que caer
// justo encima), dispositivos y eventos (también 'midi', como los manda la salida con un controlador);
// y responde a las órdenes como la salida de verdad (escena, paso, mezclar, territorio, golpes, ring…).
// Se verifica que cada botón / tecla / deslizador mande el mensaje correcto y que la config cambie en
// la sala. En tres anchos: Mac 1600, iPad 1024 (táctil) y teléfono 400 (táctil). Capturas en
// capturas/botonera-v3/. Sale con código 1 si algo falla.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirChrome, clienteSala, sleep } from './cdp.mjs';
import { levantarServidor } from './botonera-servidor.mjs';
import { CONFIG_DEFECTO, leerRuta } from '../src/comun/config.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURAS = join(RAIZ, 'capturas', 'botonera-v3');
const PUERTO = Number(process.env.PUERTO ?? 5196);
mkdirSync(CAPTURAS, { recursive: true });

const resultados = [];
function ok(nombre, cond, detalle = '') {
  resultados.push({ nombre, ok: !!cond, detalle });
  console.log(`${cond ? '  ✓' : '  ✗'} ${nombre}${detalle && (!cond || process.env.DETALLE) ? ` — ${detalle}` : ''}`);
  return !!cond;
}

// ── Imágenes de prueba (ffmpeg) ──────────────────────────────────────────────────────────────────
const P3 = { id: 3, caja: { x0: 0.16, y0: 0.18, x1: 0.32, y1: 0.95 } };      // trae el agua (A), a la izquierda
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

// ── Territorios de prueba ────────────────────────────────────────────────────────────────────────
const T = (cual, capa, lado, x, modo, id = null, extra = {}) => ({ cual, capa, lado, x, xVis: x, modo, id, perdido: 0, ...extra });
const VACIOS = () => [T('A', 'e1', 0, -0.08, 'espera'), T('B', 'e0', 0, 1.08, 'espera')];
const ESTADOS_ENTRADA = {
  separados: { territorios: [T('A', 'e1', 1, 0.3, 'persona', 3), T('B', 'e0', -1, 0.7, 'persona', 5)], mezcla: 0, mezclado: false, silencio: 0 },
  contacto: { territorios: [T('A', 'e1', 1, 0.5, 'persona', 3), T('B', 'e0', -1, 0.5, 'manual')], mezcla: 0, mezclado: false, silencio: 0 },
  cruzando: { territorios: [T('A', 'e1', 1, 0.62, 'persona', 3), T('B', 'e0', -1, 0.38, 'persona', 5)], mezcla: 0.24, mezclado: false, silencio: 0 },
  mezclados: { territorios: [T('A', 'e1', 1, 1.08, 'mezcla'), T('B', 'e0', -1, -0.08, 'mezcla')], mezcla: 1, mezclado: true, silencio: 0.4 },
  silencio: { territorios: [T('A', 'e1', 1, 1.08, 'mezcla'), T('B', 'e0', -1, -0.08, 'mezcla')], mezcla: 1, mezclado: true, silencio: 1 },
};

// ── La salida falsa ──────────────────────────────────────────────────────────────────────────────
function salidaFalsa(sal) {
  const t0 = Date.now();
  let escenaT0 = Date.now();
  let config = null;
  let finalT0 = 0;
  const est = {
    t: 'estado', escena: '1', escenaSeg: 0, pendiente: null,
    base: 'horizontal',
    horizontal: { altura: 0.62, modo: 'manual', despliegue: 1, tonoHz: 82.4 },
    entrada: { territorios: VACIOS(), mezcla: 0, mezclado: false, silencio: 0 },
    saltosActivos: false,
    final: null,
    midi: { permiso: 'granted', entradas: [{ id: 'in-1', nombre: 'nanoKONTROL2' }], fader: 0.62 },
    sonido: { agua: [0.8, 0.12], fuego: [0, 0.6], vapor: [0, 0] },
    grave: { nivel: 0.55, corte: 0.62 },
    audio: { estado: 'running', salidaId: '', error: null },
    camara: { camara: 'ok', camaraError: null, modelo: 'ok', modeloError: null, backend: 'webgpu', ms: 11.8, fps: 29.6, ancho: 1280, alto: 720, exposicion: 'auto' },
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
  const midi = (tipo, canal, num, valor) => sal.enviar({ t: 'evento', tipo: 'midi', texto: '', midi: { tipo, canal, num, valor } });
  const terr = cual => est.entrada.territorios.find(t => t.cual === cual);

  function reaccionar(m) {
    if (m.t === 'config') config = m.config;
    if (m.t === 'escena') {
      // Como la de verdad: entra un instante después.
      setTimeout(() => {
        est.escena = m.id; escenaT0 = Date.now();
        est.final = null;
        if (m.id === '0') { est.base = 'negro'; est.llamada.abierta = false; est.llamada.ring = false; est.saltosActivos = false; }
        if (m.id === '1') { est.base = 'horizontal'; est.horizontal.despliegue = 1; est.saltosActivos = false; }
        if (m.id === '2') { est.base = 'negro'; est.entrada = { territorios: VACIOS(), mezcla: 0, mezclado: false, silencio: 0 }; est.saltosActivos = false; }
        if (m.id === '3') { est.entrada = structuredClone(ESTADOS_ENTRADA.mezclados); est.saltosActivos = true; }
        if (m.id === '4') { est.llamada.abierta = true; est.saltosActivos = true; }
        if (m.id === '5') { est.final = { progreso: 0, apagado: false }; finalT0 = Date.now(); }
        evento('escena', `Escena ${m.id}`);
      }, 120);
    }
    if (m.t === 'accion') {
      const A = terr('A'), B = terr('B');
      switch (m.a) {
        case 'golpe': evento(m.s, `Golpe manual: ${m.s}`, { fuerza: 0.9 }); break;
        case 'ring': est.llamada.ring = !!m.on; break;
        case 'atender': est.escena = '4'; est.llamada.abierta = true; break;
        case 'colgar': est.llamada.abierta = false; break;
        case 'altura': if (Number.isFinite(m.v)) { est.horizontal.altura = m.v; est.horizontal.modo = 'manual'; } break;
        case 'paso':
          if (A.lado === 0) Object.assign(A, { lado: 1, x: 0.5, xVis: 0.5, modo: 'auto' });
          else if (B.lado === 0) Object.assign(B, { lado: -1, x: 0.5, xVis: 0.5, modo: 'auto' });
          else if (!est.entrada.mezclado) { Object.assign(A, { x: 1.08, xVis: 1.08, modo: 'mezcla' }); Object.assign(B, { x: -0.08, xVis: -0.08, modo: 'mezcla' }); est.entrada.mezclado = true; }
          else evento('aviso', 'Ya están mezclados');
          break;
        case 'mezclar':
          Object.assign(A, { lado: 1, x: 1.08, xVis: 1.08, modo: 'mezcla' }); Object.assign(B, { lado: -1, x: -0.08, xVis: -0.08, modo: 'mezcla' });
          est.entrada.mezclado = true; est.entrada.mezcla = 1;
          break;
        case 'seguir':
          for (const t of [A, B]) if (t.lado !== 0 && t.modo !== 'mezcla') { t.modo = 'persona'; t.id = t.cual === 'A' ? 3 : 5; }
          break;
        case 'reiniciar': est.entrada = { territorios: VACIOS(), mezcla: 0, mezclado: false, silencio: 0 }; break;
        case 'territorio': {
          const t = terr(m.cual);
          if (t && Number.isFinite(m.x)) { if (t.lado === 0) t.lado = m.cual === 'A' ? 1 : -1; Object.assign(t, { x: m.x, xVis: m.x, modo: 'manual' }); }
          break;
        }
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
      if (est.final && !est.final.apagado) {
        est.final.progreso = Math.min(1, (Date.now() - finalT0) / 2500);
        if (est.final.progreso >= 1) est.final.apagado = true;
      }
      sal.enviar(est);
    }, 100),
    setInterval(() => {
      if (!quieto.activo) return;
      const cam = config?.camara ?? CONFIG_DEFECTO.camara;
      const xp = c => Math.round(((c.x0 + c.x1) / 2 - cam.xIzq) / Math.max(1e-6, cam.xDer - cam.xIzq) * 1000) / 1000;
      sal.enviar({
        t: 'vision', w: 1280, h: 720,
        personas: [
          { id: 3, caja: P3.caja, kp: null, xPantalla: xp(P3.caja), enAire: false, elevacion: 0.01, territorio: 'A' },
          { id: 5, caja: P5.caja, kp: null, xPantalla: xp(P5.caja), enAire: true, elevacion: 0.14, territorio: null },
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
  return { est, evento, midi, quieto, config: () => config, parar: () => relojes.forEach(clearInterval) };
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
    const code = key === 'Escape' ? 'Escape' : key === ' ' ? 'Space' : esDig ? `Digit${key}` : `Key${key.toUpperCase()}`;
    const vk = key === 'Escape' ? 27 : key === ' ' ? 32 : key.toUpperCase().charCodeAt(0);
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
    } else if (clip) {
      // El recorte de CDP va en coordenadas de la PÁGINA: se le suma lo scrolleado.
      const [sx, sy] = await p.ev('[scrollX, scrollY]');
      params = { format: 'png', captureBeyondViewport: true, clip: { ...clip, x: clip.x + sx, y: clip.y + sy, scale: escala } };
    }
    const r = await p.send('Page.captureScreenshot', params);
    if (!r?.data) throw new Error(`captura ${nombre} falló`);
    writeFileSync(ruta, Buffer.from(r.data, 'base64'));
    return ruta;
  };
  // Una captura de un panel entero (en coordenadas de la página, aunque no entre en la ventana).
  // La cabecera pegajosa y los avisos flotantes se sueltan mientras tanto (si no, quedan encima del panel).
  const capturaPanel = async (nombre, sel) => {
    const r = await p.ev(`(() => { const st = document.createElement('style'); st.id = 'captura-panel';
      st.textContent = '.cabecera{position:static!important}.toasts{display:none!important}'; document.head.append(st);
      const el = document.querySelector(${JSON.stringify(sel)}); const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
    const res = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...r, x: Math.max(0, r.x - 6), y: Math.max(0, r.y - 6), width: r.width + 12, height: r.height + 12, scale: 1 } });
    await p.ev(`document.getElementById('captura-panel')?.remove()`);
    writeFileSync(join(CAPTURAS, nombre), Buffer.from(res.data, 'base64'));
  };
  const desl = (panel, etq) => `document.querySelector('#panel-${panel} .desl[aria-label="${etq}"]')`;
  const int = (panel, etq) => `document.querySelector('#panel-${panel} button.interruptor[aria-label="${etq}"]')`;
  const porTexto = (sel, texto) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(texto)})`;
  const empieza = (sel, texto) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(texto)}))`;
  return { centro, click, arrastrar, tecla, captura, capturaPanel, desl, int, porTexto, empieza, raton };
}

// Clasifica una fila de píxeles del canvas de la pista de ENTRADA (y = fracción del alto).
async function filaPista(p, fy = 0.42) {
  return p.ev(`(() => {
    const c = document.querySelector('#panel-entrada canvas'); const g = c.getContext('2d');
    const W = c.width, H = c.height; const y = Math.round(H * ${fy});
    const d = g.getImageData(0, y, W, 1).data; const out = [];
    for (let x = 0; x < W; x++) {
      const r = d[x * 4], gg = d[x * 4 + 1], b = d[x * 4 + 2];
      out.push(b > r + 40 && b > 100 ? 'a' : r > b + 60 && r > 100 ? 'f' : Math.max(r, gg, b) < 40 ? 'n' : 'o');
    }
    return out.join('');
  })()`);
}
const fraccion = (fila, de, a, letra) => {
  const s = fila.slice(Math.round(fila.length * de), Math.round(fila.length * a));
  return s.length ? [...s].filter(c => c === letra).length / s.length : 0;
};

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
  const cfg = ruta => leerRuta(cfgSala(), ruta);
  const esperarCfg = async (ruta, pred, ms = 1500) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (pred(cfg(ruta))) return true; await sleep(30); }
    return false;
  };

  chrome = await abrirChrome({ ancho: 1600, alto: 1000 });
  // (Se abre la dirección de verdad para que el permiso de MIDI quede dado a ese origen, y se recarga.)
  const p = await chrome.pagina(`${base}/control.html`, { anchoP: 1600, altoP: 1000 });
  // La vista de la cámara usaría la cámara local (la botonera está en la misma compu): sin ella se ven
  // las miniaturas de la salida falsa, que es lo que se verifica.
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { MediaDevices.prototype.getUserMedia = () => Promise.reject(new Error("sin cámara en la prueba")); } catch {}' });
  await p.send('Page.reload', {});
  await sleep(300);
  const H = helpers(p);
  await p.esperar('window.botonera && botonera.S.conectado && botonera.S.salida.viva && botonera.ctx.estadoFresco()', 15000);
  await p.esperar('botonera.S.mini.img && botonera.ctx.personas().length === 2', 5000);
  await sleep(500);
  console.log('\n── Mac 1600×1000 ──');
  ok('3 columnas a 1600', (await p.ev('botonera.columnas')) === 3);
  ok('llegó la config de la sala (v3)', await p.ev('botonera.S.configLlego && botonera.S.config.version === 3'));
  ok('orden de los paneles: LÍNEA, SALTOS, ELEMENTOS | ENTRADA, CÁMARA | LLAMADA, FINAL, DIBUJO, AUDIO, SISTEMA',
    JSON.stringify(await p.ev(`[...document.querySelectorAll('.columna')].map(c => [...c.children].map(x => x.id.replace('panel-', '')))`)) ===
    JSON.stringify([['linea', 'saltos', 'elementos'], ['entrada', 'camara'], ['llamada', 'final', 'dibujo', 'audio', 'sistema']]));
  ok('los paneles de las escenas 1, 2 y 4 se ven sin scrollear (arriba de cada columna)', await p.ev(`['#panel-linea .fader-v', '#panel-entrada .acciones', '#panel-llamada .tres'].every(s => document.querySelector(s).getBoundingClientRect().bottom <= innerHeight)`));
  ok('panel SISTEMA: la dirección de la botonera simple para el iPad', await p.ev(`[...document.querySelectorAll('#panel-sistema .urls-simple a')].every(a => a.href.endsWith('/simple.html')) &&
    document.querySelectorAll('#panel-sistema .urls-simple a').length === botonera.S.red.length`));
  ok('dispositivos en los selects', await p.ev(`[...document.querySelectorAll('#panel-camara select option')].some(o => o.textContent.includes('Elgato'))`));
  ok('entradas MIDI de la salida en el select de entrada', await p.ev(`[...document.querySelectorAll('#panel-linea select option')].some(o => o.textContent === 'nanoKONTROL2')`));
  ok('7 escenas 0–6 con sus nombres', JSON.stringify(await p.ev(`[...document.querySelectorAll('.escena')].map(b => b.dataset.id + ':' + b.querySelector('.esc-nombre').textContent)`)) ===
    JSON.stringify(['0:NEGRO', '1:LÍNEA', '2:ENTRADA', '3:SALTOS', '4:LLAMADA', '5:FINAL', '6:DIBUJO']));
  ok('tono en Hz y nota (82.4 Hz · Mi 2)', (await p.ev(`document.querySelector('#panel-linea .tono-valor').textContent`)) === '82.4 Hz · Mi 2',
    await p.ev(`document.querySelector('#panel-linea .tono-valor').textContent`));
  ok('permiso MIDI: PERMISO OK · 1 ENTRADA', (await p.ev(`document.querySelector('#panel-linea .permiso-midi').textContent`)) === 'PERMISO OK · 1 ENTRADA');
  await H.captura('01-mac-escena1.png');

  // ── Escenas por botón ──
  for (const id of ['0', '1', '2', '3', '4', '5', '0', '2']) {
    marcar();
    await H.click(`document.querySelector('.escena[data-id="${id}"]')`);
    const m = await esperarMsj(x => x.t === 'escena');
    const pendiente = await p.ev(`document.querySelector('.escena[data-id="${id}"]').classList.contains('pendiente') || document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`);
    await p.esperar(`document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`, 2000).catch(() => {});
    const activa = await p.ev(`document.querySelector('.escena[data-id="${id}"]').classList.contains('activa')`);
    ok(`botón escena ${id} → {t:'escena', id:'${id}'} y queda resaltada`, m?.id === id && pendiente && activa, `recibido ${JSON.stringify(m?.id)}`);
  }
  await sleep(300);
  ok('el panel ENTRADA se resalta en la escena 2 (y LÍNEA no)', await p.ev(`document.querySelector('#panel-entrada').classList.contains('activo') && !document.querySelector('#panel-linea').classList.contains('activo')`));
  ok('cronómetro de la escena activa', /^\d\d:\d\d$/.test(await p.ev(`document.querySelector('.escena.activa .esc-tiempo').textContent`)));

  // ── Teclado ──
  for (const k of ['0', '1', '2', '3', '4', '5']) {
    marcar();
    await H.tecla(k);
    const m = await esperarMsj(x => x.t === 'escena');
    ok(`tecla ${k} → escena ${k}`, m?.id === k);
  }
  await p.esperar(`botonera.S.estado?.final?.apagado === true`, 5000).catch(() => {});
  await sleep(200);
  ok('FINAL: progreso hasta APAGADO (panel y botón de escena)', (await p.ev(`document.querySelector('#panel-final .estado-final').textContent`)) === 'APAGADO' &&
    (await p.ev(`document.querySelector('.escena[data-id="5"] .esc-estado').textContent`)) === 'APAGADO' && await p.ev(`document.querySelector('.escena[data-id="5"]').classList.contains('apagon')`));
  ok('el panel FINAL se resalta en la escena 5', await p.ev(`document.querySelector('#panel-final').classList.contains('activo')`));
  await H.capturaPanel('02-final-apagado.png', '#panel-final');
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
  marcar(); await H.tecla(' ');
  ok('ESPACIO → {a:"paso"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'paso')));

  // Escribir en un campo no dispara nada.
  await H.click(`document.querySelectorAll('#panel-elementos .txt')[0]`);
  marcar();
  await H.tecla('1'); await H.tecla('b'); await H.tecla(' ');
  await sleep(300);
  ok('teclas ignoradas con el foco en un input de texto', nuevos(x => x.t === 'escena' || x.t === 'accion').length === 0);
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
  ok('deslizador Umbral → config.saltos.umbral en la sala', Math.abs(cfg('saltos.umbral') - mostrado) < 1e-9 && mostrado > 0.2, `sala ${cfg('saltos.umbral')} · control ${mostrado}`);
  ok('ritmo de envío ≤ ~10/s mientras se arrastra', cambiosUmbral >= 5 && cambiosUmbral <= Math.ceil(dur * 10) + 3, `${cambiosUmbral} envíos en ${dur.toFixed(2)} s`);
  ok('valor numérico al lado del deslizador', (await p.ev(`${H.desl('saltos', 'Umbral')}.parentElement.querySelector('.desl-valor').textContent`)) === mostrado.toFixed(3));

  // El pad (audio.grave) está en dos paneles: mover uno mueve el otro.
  await H.arrastrar(H.desl('audio', 'Pad'), 0.5, 0.25, { pasos: 8 });
  await sleep(300);
  const pads = await p.ev(`[...document.querySelectorAll('.desl[aria-label="Pad"], .desl[aria-label="Nivel pad"]')].map(d => Number(d.getAttribute('aria-valuenow')))`);
  ok('audio.grave (pad) sincronizado en LÍNEA y AUDIO', pads.length === 2 && pads[0] === pads[1] && Math.abs(cfg('audio.grave') - pads[0]) < 1e-9, JSON.stringify(pads));

  // Cada deslizador nuevo (o que cambió de lugar) escribe su ruta.
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = true)`);
  await sleep(200);
  const DESLIZADORES = [
    ['linea', 'Tono abajo', 'horizontal.tonoMin'], ['linea', 'Tono arriba', 'horizontal.tonoMax'], ['linea', 'Despliegue', 'horizontal.despliegueSeg'],
    ['linea', 'Suavizado', 'horizontal.suavizado'], ['linea', 'Filtro abajo', 'horizontal.corteMin'], ['linea', 'Filtro arriba', 'horizontal.corteMax'],
    ['linea', 'Resonancia', 'horizontal.resonancia'], ['linea', 'Grosor', 'horizontal.grosor'], ['linea', 'Velocidad auto', 'horizontal.velocidad'],
    ['linea', '3 · Saltos', 'escenas.grave.3'], ['linea', '5 · Final', 'escenas.grave.5'],
    ['entrada', 'Desfase', 'costura.desfase'], ['entrada', 'Contacto', 'entrada.contacto'], ['entrada', 'Mezcla desde', 'entrada.mezclaDesde'],
    ['entrada', 'Duración mezcla', 'entrada.mezclaSeg'], ['entrada', 'Hasta el silencio', 'entrada.silencioSeg'], ['entrada', 'Llega al borde', 'entrada.bordeSnap'],
    ['entrada', 'Duración paso', 'entrada.pasoSeg'], ['entrada', 'Velocidad máx.', 'costura.velocidadMax'], ['entrada', 'Suavizado', 'costura.suavizado'],
    ['entrada', 'Ondulación', 'costura.amplitud'], ['entrada', 'Ancho fusión', 'costura.ancho'], ['entrada', 'Desplazamiento', 'costura.desplazamiento'],
    ['entrada', 'Fusión', 'costura.fusion'], ['entrada', 'Línea', 'costura.linea'], ['entrada', 'Grosor línea', 'costura.grosor'],
    ['saltos', 'Duración flash', 'saltos.flashMs'], ['saltos', 'Enfriamiento', 'saltos.enfriamiento'], ['saltos', 'División', 'saltos.division'],
    ['llamada', 'Ring antes', 'llamada.ringSeg'], ['llamada', 'Sensibilidad', 'shaker.sensibilidad'], ['llamada', 'Alto ventana', 'llamada.alto'],
    ['final', 'Duración', 'final.seg'], ['final', 'Intensidad', 'final.intensidad'], ['final', 'Interferencia', 'audio.interferencia'],
    ['camara', 'Borde arriba', 'camara.yArriba'], ['camara', 'Borde abajo', 'camara.yAbajo'], ['camara', 'Confianza mín.', 'camara.confianza'],
    ['audio', 'Agua', 'audio.agua'], ['audio', 'Fuego', 'audio.fuego'], ['audio', 'Tierra', 'audio.tierra'], ['audio', 'Aire', 'audio.aire'],
    ['audio', 'Vapor', 'audio.vapor'], ['audio', 'Maracas', 'audio.shaker'], ['audio', 'Ring', 'audio.ring'], ['audio', 'Bombo', 'audio.bombo'],
    ['audio', 'Snare', 'audio.snare'], ['audio', 'Master', 'audio.master'], ['sistema', 'Grano', 'render.grano'],
  ];
  const malos = [];
  for (const [panel, etq, ruta] of DESLIZADORES) {
    const antes = cfg(ruta);
    const existe = await p.ev(`!!${H.desl(panel, etq)}`);
    if (!existe) { malos.push(`${panel}/${etq}: no está`); continue; }
    // y = 0.5 → 0.85 del ancho y vuelta un poco: siempre termina en un valor distinto del de fábrica.
    await H.arrastrar(H.desl(panel, etq), 0.3, 0.83, { pasos: 5, ms: 25 });
    const vale = await esperarCfg(ruta, v => v !== antes);
    const mostradoR = await p.ev(`Number(${H.desl(panel, etq)}.getAttribute('aria-valuenow'))`);
    await sleep(120);
    if (!vale || Math.abs(cfg(ruta) - mostradoR) > 1e-9) malos.push(`${panel}/${etq} → ${ruta}: sala ${cfg(ruta)} control ${mostradoR} (antes ${antes})`);
  }
  // La división quedó corrida (el barrido la llevó a ~0.83): vuelve al medio para lo que sigue.
  await p.ev(`botonera.ctx.cambiar('saltos.division', 0.5)`);
  ok(`${DESLIZADORES.length} deslizadores escriben su ruta (LÍNEA, ENTRADA, SALTOS, LLAMADA, FINAL, CÁMARA, AUDIO)`, malos.length === 0, malos.join(' | '));
  ok('tono abajo se muestra en Hz y nota', /Hz · (Do|Re|Mi|Fa|Sol|La|Si)/.test(await p.ev(`${H.desl('linea', 'Tono abajo')}.parentElement.querySelector('.desl-valor').textContent`)));
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = false)`);

  // Interruptores nuevos.
  const INTERRUPTORES = [
    ['saltos', 'Tras la mezcla', 'saltos.trasMezcla'], ['saltos', 'En llamada y final', 'saltos.enLlamada'], ['saltos', 'Saltos activos', 'saltos.activo'],
    ['camara', 'Ignorar llamada', 'camara.ignorarLlamada'], ['camara', 'Espejo', 'camara.espejo'], ['linea', 'Invertir', 'midi.invertirFader'],
    ['llamada', 'Activas', 'shaker.activo'],
  ];
  for (const [panel, etq, ruta] of INTERRUPTORES) {
    const antes = cfg(ruta);
    await H.click(H.int(panel, etq));
    const cambio = await esperarCfg(ruta, v => v === !antes);
    await H.click(H.int(panel, etq));
    const vuelve = await esperarCfg(ruta, v => v === antes);
    ok(`interruptor ${etq} → ${ruta} (${!antes} y vuelve)`, cambio && vuelve, `${cfg(ruta)}`);
  }
  await p.ev(`document.querySelector('#panel-saltos details').open = true`);
  await H.click(H.int('saltos', 'Abrir ranura'));
  ok('interruptor Abrir ranura → saltos.ranura', await esperarCfg('saltos.ranura', v => v === true));
  await H.click(H.int('saltos', 'Abrir ranura'));

  // Segmentados.
  await H.click(H.porTexto('#panel-entrada .seg-op', 'CUANDO ENTRA ALGUIEN'));
  ok('segmentado La línea se va → entrada.lineaSeVa = entrada', await esperarCfg('entrada.lineaSeVa', v => v === 'entrada'));
  await H.click(H.porTexto('#panel-entrada .seg-op', 'AL APRETAR 2'));
  ok('… y vuelve a apretar', await esperarCfg('entrada.lineaSeVa', v => v === 'apretar'));
  await H.click(H.porTexto('#panel-camara .seg-op', 'FIJA'));
  ok('segmentado Exposición → camara.exposicion = fija', await esperarCfg('camara.exposicion', v => v === 'fija'));
  await sleep(300);
  ok('exposición pedida fija pero la cámara sigue en auto → TODAVÍA AUTO', (await p.ev(`document.querySelector('#panel-camara .expo').textContent`)) === 'TODAVÍA AUTO');
  falsa.est.camara.exposicion = 'no-soportada';
  await sleep(300);
  ok('cámara que no deja fijar → NO SOPORTADA', (await p.ev(`document.querySelector('#panel-camara .expo').textContent`)) === 'NO SOPORTADA');
  falsa.est.camara.exposicion = 'fija';
  await H.click(H.porTexto('#panel-linea .seg-op', 'AUTO'));
  ok('segmentado horizontal.modo → auto', await esperarCfg('horizontal.modo', v => v === 'auto'));
  await H.click(H.porTexto('#panel-linea .seg-op', 'MANUAL'));
  await H.click(H.porTexto('#panel-saltos .seg-op', 'DESPEGAR'));
  ok('segmentado saltos.disparo → despegue', await esperarCfg('saltos.disparo', v => v === 'despegue'));
  await H.click(H.porTexto('#panel-saltos .seg-op', 'CAER'));

  // Selects (se cambian como lo haría el usuario: valor + evento change).
  // Se enfoca antes (como al abrirlo con el dedo o el mouse) para probar que después suelta el foco.
  const elegir = (expr, valor) => p.ev(`(() => { const s = ${expr}; s.focus(); s.value = ${JSON.stringify(valor)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  await elegir(`document.querySelector('#panel-entrada select[aria-label="Entra primero"]')`, '2');
  await elegir(`document.querySelector('#panel-entrada select[aria-label="Entra segundo"]')`, '3');
  await elegir(`document.querySelector('#panel-saltos select[aria-label="Bombo muestra"]')`, '1');
  await elegir(`document.querySelector('#panel-saltos select[aria-label="Snare muestra"]')`, '0');
  await elegir(`document.querySelector('#panel-linea select[aria-label="Entrada"]')`, 'in-1');
  await sleep(400);
  ok('selects: entrada.primero=2, segundo=3, escenas.ranura bombo=1 snare=0, midi.entrada=in-1',
    cfg('entrada.primero') === 2 && cfg('entrada.segundo') === 3 && cfg('escenas.ranura.bombo') === 1 && cfg('escenas.ranura.snare') === 0 && cfg('midi.entrada') === 'in-1',
    JSON.stringify({ e: cfgSala().entrada, r: cfgSala().escenas.ranura, m: cfgSala().midi.entrada }));
  ok('el select quedó sin foco (las teclas siguen andando)', await p.ev(`!(document.activeElement instanceof HTMLSelectElement)`));
  await elegir(`document.querySelector('#panel-entrada select[aria-label="Entra primero"]')`, '1');
  await elegir(`document.querySelector('#panel-entrada select[aria-label="Entra segundo"]')`, '0');
  await elegir(`document.querySelector('#panel-camara select[aria-label="Cámara"]')`, 'cam-b');
  await sleep(300);
  ok('cámara del escenario → camara.deviceId', cfg('camara.deviceId') === 'cam-b');
  await elegir(`document.querySelector('#panel-camara select[aria-label="Resolución"]')`, '1920x1080@30');
  await sleep(300);
  ok('resolución → camara.ancho/alto/fps juntos', cfg('camara.ancho') === 1920 && cfg('camara.alto') === 1080 && cfg('camara.fps') === 30);
  await elegir(`document.querySelector('#panel-audio select[aria-label="Salida de audio"]')`, 'out-2');
  await elegir(`document.querySelector('#panel-audio select[aria-label="Salida MIDI"]')`, 'iac-1');
  await sleep(300);
  ok('salida de audio y MIDI de salida', cfg('audio.salidaId') === 'out-2' && cfg('audio.midiSalida') === 'iac-1');
  await p.ev(`(() => { const i = document.querySelector('#panel-audio .campo-num input'); i.value = '3'; i.dispatchEvent(new Event('change')); })()`);
  await sleep(300);
  ok('canal MIDI → audio.midiCanal', cfg('audio.midiCanal') === 3);

  // ── Colores del flash ──
  await H.click(`document.querySelector('#panel-saltos .muestra[aria-label="Color bombo: Ámbar"]')`);
  ok('muestra Ámbar → saltos.colorBombo = #ffb020', await esperarCfg('saltos.colorBombo', v => v === '#ffb020'));
  await sleep(200);
  ok('la franja del pad BOMBO toma el color', (await p.ev(`getComputedStyle(document.querySelector('#panel-saltos .pad-bombo .pad-color')).backgroundColor`)) === 'rgb(255, 176, 32)');
  marcar();
  await p.ev(`(() => { const i = document.querySelector('#panel-saltos input[type=color][aria-label="Color snare"]'); i.focus();
    for (const v of ['#00ff00', '#00ee11', '#00dd22']) { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }
    i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  ok('<input type=color> snare → saltos.colorSnare = #00dd22 (input con ritmo + change)', await esperarCfg('saltos.colorSnare', v => v === '#00dd22'), cfg('saltos.colorSnare'));
  ok('el color quedó sin foco', await p.ev(`document.activeElement?.type !== 'color'`));
  ok('el código del color se muestra', (await p.ev(`[...document.querySelectorAll('#panel-saltos .color-hex')].map(o => o.textContent).join(',')`)) === '#FFB020,#00DD22');
  await H.click(`document.querySelector('#panel-saltos .muestra[aria-label="Color bombo: Blanco (el negativo)"]')`);
  ok('muestra Blanco → colorBombo = #ffffff y queda marcada', await esperarCfg('saltos.colorBombo', v => v === '#ffffff') && await p.ev(`document.querySelector('#panel-saltos .muestra[aria-label="Color bombo: Blanco (el negativo)"]').classList.contains('activo')`));
  await H.capturaPanel('03-saltos-colores.png', '#panel-saltos');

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
  ok('el nuevo nombre aparece en los selects de la entrada', await p.ev(`[...document.querySelectorAll('#panel-entrada select option')].some(o => o.textContent === '2 · Océano')`));
  ok('estado de carga de los elementos (ok / error)', await p.ev(`document.querySelectorAll('#panel-elementos .chip.ok').length === 2 && document.querySelectorAll('#panel-elementos .chip.error').length === 1 && [...document.querySelectorAll('#panel-elementos .el-error')][2].textContent.includes('404')`));
  const archivosAntes = await p.ev('botonera.S.archivos');
  await H.click(H.porTexto('#panel-elementos button', '↻ ACTUALIZAR LISTA'));
  ok('ACTUALIZAR LISTA pide los archivos y llegan', !!archivosAntes && await p.esperar('document.querySelector(".toast")', 1500).then(() => true, () => false));

  // ── LÍNEA: fader de altura (acción, no config) ──
  await H.click(`document.querySelector('.escena[data-id="1"]')`);
  await sleep(300);
  marcar();
  const tA = Date.now();
  await H.arrastrar(`document.querySelector('#panel-linea .fader-v')`, 0.8, 0.2, { pasos: 20, ms: 30, vertical: true });
  const durA = (Date.now() - tA) / 1000;
  await sleep(300);
  const alturas = nuevos(x => x.t === 'accion' && x.a === 'altura');
  const ultAlt = alturas.at(-1)?.v;
  // A ritmo de cuadro (uno por movimiento: 20 movimientos cada 30 ms), no 10/s: la salida sigue al fader
  // con ~40 ms de suavizado y a 10/s la línea iría a saltos.
  ok('fader ALTURA → {a:"altura", v} a ritmo de cuadro (> 10/s, ≤ ~60/s), último ≈ 0.8', alturas.length >= 15 && alturas.length <= Math.ceil(durA * 62) + 3 && Math.abs(ultAlt - 0.8) < 0.02,
    `${alturas.length} envíos en ${durA.toFixed(2)} s, último ${ultAlt}`);
  await sleep(900);
  ok('el fader muestra la altura que devuelve la salida', Math.abs((await p.ev(`Number(document.querySelector('#panel-linea .fader-v').getAttribute('aria-valuenow'))`)) - falsa.est.horizontal.altura) < 0.005);
  ok('el panel LÍNEA se resalta en la escena 1', await p.ev(`document.querySelector('#panel-linea').classList.contains('activo')`));
  // El fader MIDI con la config en AUTO fuerza la línea a manual en la salida sin tocar la config: AUTO
  // tiene que soltarla aunque la config ya diga 'auto'.
  marcar();
  await H.click(H.porTexto('#panel-linea .seg-op', 'AUTO'));
  ok('modo AUTO → config horizontal.modo = auto y {a:"altura", auto:true} (suelta la línea forzada por el fader MIDI)',
    await esperarCfg('horizontal.modo', v => v === 'auto') && !!(await esperarMsj(x => x.t === 'accion' && x.a === 'altura' && x.auto === true)));
  marcar();
  await H.click(H.porTexto('#panel-linea .seg-op', 'AUTO'));
  ok('AUTO otra vez (la config ya dice auto) igual manda {a:"altura", auto:true}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'altura' && x.auto === true)));
  await H.click(H.porTexto('#panel-linea .seg-op', 'MANUAL'));
  ok('MANUAL → config horizontal.modo = manual', await esperarCfg('horizontal.modo', v => v === 'manual'));

  // ── MIDI: APRENDER con eventos 'midi' simulados ──
  const regAntes = await p.ev('botonera.S.registro.length');
  await H.click(`document.querySelector('#panel-linea .aprender[data-ruta="midi.fader"]')`);
  ok('APRENDER fader: queda armado', await p.ev(`botonera.S.aprendiendo?.ruta === 'midi.fader' && document.querySelector('#panel-linea .aprender').classList.contains('armado')`));
  falsa.midi('nota', 1, 60, 100);
  await sleep(250);
  ok('una NOTA no se asigna al fader (sigue armado)', await p.ev(`botonera.S.aprendiendo?.ruta === 'midi.fader'`) && cfg('midi.fader') === '');
  falsa.midi('cc', 2, 7, 64);
  ok("CC canal 2 n.º 7 → midi.fader = 'cc:2:7'", await esperarCfg('midi.fader', v => v === 'cc:2:7'), cfg('midi.fader'));
  await sleep(150);
  ok('APRENDER se desarma y el chip muestra CC 7 · CAN. 2', await p.ev(`!botonera.S.aprendiendo && !document.querySelector('#panel-linea .aprender').classList.contains('armado')`) &&
    (await p.ev(`document.querySelector('#panel-linea .asignado').textContent`)) === 'CC 7 · CAN. 2');
  // Un fader movido rápido: 30 mensajes a ~50/s. Ninguno al registro; el monitor muestra el último.
  for (let i = 0; i < 30; i++) { falsa.midi('cc', 2, 7, 40 + i * 2); await sleep(20); }
  await sleep(250);
  ok('monitor MIDI: el último mensaje (CC 7 · can. 2 = 98 → LÍNEA)', (await p.ev(`document.querySelector('#panel-linea .mon-txt').textContent`)) === 'CC 7 · can. 2 = 98 → LÍNEA',
    await p.ev(`document.querySelector('#panel-linea .mon-txt').textContent`));
  ok('la luz MIDI del fader se prende con el CC asignado', await p.ev(`document.querySelector('#panel-linea .fv-midi').classList.contains('vivo')`));
  falsa.midi('cc', 2, 8, 30);
  await sleep(500);
  ok('un CC que no es el fader no prende la luz', !(await p.ev(`document.querySelector('#panel-linea .fv-midi').classList.contains('vivo')`)));
  // Botones de escena (panel AUDIO).
  await H.click(`document.querySelector('#panel-audio .aprender[data-ruta="midi.escenas.3"]')`);
  falsa.midi('nota', 10, 38, 0);                // nota soltada: no sirve
  await sleep(250);
  ok('nota soltada (valor 0) no se asigna', await p.ev(`botonera.S.aprendiendo?.ruta === 'midi.escenas.3'`) && cfg('midi.escenas.3') === '');
  falsa.midi('nota', 10, 38, 100);
  ok("nota canal 10 n.º 38 → midi.escenas.3 = 'nota:10:38'", await esperarCfg('midi.escenas.3', v => v === 'nota:10:38'), cfg('midi.escenas.3'));
  await H.click(`document.querySelector('#panel-audio .aprender[data-ruta="midi.escenas.4"]')`);
  falsa.midi('nota', 10, 38, 90);
  ok('la misma nota para la escena 4 se suelta de la 3', await esperarCfg('midi.escenas.4', v => v === 'nota:10:38') && await esperarCfg('midi.escenas.3', v => v === ''),
    JSON.stringify(cfgSala().midi.escenas));
  await H.click(`document.querySelector('#panel-audio .aprender[data-ruta="midi.escenas.1"]')`);
  falsa.midi('cc', 2, 7, 127);                  // el CC del fader, apretado como botón
  ok('el CC del fader aprendido como botón de la escena 1: se suelta del fader', await esperarCfg('midi.escenas.1', v => v === 'cc:2:7') && await esperarCfg('midi.fader', v => v === ''));
  // Con el fader en «cualquiera» la salida deja afuera los CC que son botones de escena (MidiEntrada):
  // la botonera no puede decir que ese botón mueve la línea, ni prender la luz MIDI del fader.
  await sleep(500);
  falsa.midi('cc', 2, 7, 127);
  await sleep(150);
  ok('fader en «cualquiera»: un CC que es botón de escena NO figura como LÍNEA ni prende la luz',
    (await p.ev(`document.querySelector('#panel-linea .mon-txt').textContent`)) === 'CC 7 · can. 2 = 127 → ESC. 1' &&
    !(await p.ev(`document.querySelector('#panel-linea .fv-midi').classList.contains('vivo')`)) &&
    !(await p.ev(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('también mueve la línea'))`)),
    await p.ev(`document.querySelector('#panel-linea .mon-txt').textContent`));
  falsa.midi('cc', 3, 20, 50);
  await sleep(150);
  ok('fader en «cualquiera»: cualquier otro CC sí mueve la línea (monitor → LÍNEA, luz prendida)',
    (await p.ev(`document.querySelector('#panel-linea .mon-txt').textContent`)) === 'CC 20 · can. 3 = 50 → LÍNEA' &&
    await p.ev(`document.querySelector('#panel-linea .fv-midi').classList.contains('vivo')`));
  await H.click(`document.querySelector('#panel-audio .asignacion[data-id="1"] .olvidar')`);
  ok('OLVIDAR escena 1 → midi.escenas.1 = ""', await esperarCfg('midi.escenas.1', v => v === ''));
  ok('las asignaciones se muestran por escena (y entran en el chip)', (await p.ev(`document.querySelector('#panel-audio .asignacion[data-id="4"] .asignado').textContent`)) === 'NOTA 38 · CAN. 10' &&
    await p.ev(`(() => { const c = document.querySelector('#panel-audio .asignacion[data-id="4"] .asignado'); return c.scrollWidth <= c.clientWidth + 1 && c.title.includes('Re 2'); })()`));
  await H.click(`document.querySelector('#panel-audio .aprender[data-ruta="midi.escenas.2"]')`);
  await H.tecla('Escape');
  falsa.midi('nota', 1, 50, 100);
  await sleep(300);
  ok('Esc cancela APRENDER (la nota siguiente no se asigna)', !(await p.ev('botonera.S.aprendiendo')) && cfg('midi.escenas.2') === '');
  ok("los eventos 'midi' NO van al registro (y sí los cambios de asignación)",
    await p.ev(`botonera.S.registro.every(r => r.tipo !== 'midi') && botonera.S.registro.filter(r => r.texto.startsWith('MIDI:')).length >= 4`) && (await p.ev('botonera.S.registro.length')) - regAntes < 15);
  await H.capturaPanel('04-linea-midi.png', '#panel-linea');
  await H.capturaPanel('05-audio-midi.png', '#panel-audio');

  // Permiso de MIDI y BUSCAR MIDI.
  falsa.est.midi = { permiso: 'prompt', entradas: [], fader: null };
  await sleep(350);
  ok('permiso MIDI pendiente → chip FALTA EL PERMISO y pastilla SIN PERMISO', (await p.ev(`document.querySelector('#panel-linea .permiso-midi').textContent`)) === 'FALTA EL PERMISO' &&
    (await p.ev(`[...document.querySelectorAll('.pastilla')].find(x => x.querySelector('b').textContent === 'MIDI').textContent`)).includes('SIN PERMISO'));
  marcar();
  await H.click(`document.querySelector('#panel-linea .buscar-midi')`);
  // (En Chrome sin ventana requestMIDIAccess rechaza aunque el permiso figure dado: se ve el aviso de error,
  // y la salida igual recibe el pedido de volver a buscar.)
  ok('BUSCAR MIDI pide el permiso acá, avisa el resultado y manda {a:"dispositivos"} a la salida', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'dispositivos', 4000)) &&
    await p.esperar(`[...document.querySelectorAll('.toast')].some(t => t.textContent.startsWith('MIDI'))`, 1500).then(() => true, () => false));
  falsa.est.midi = { permiso: 'granted', entradas: [{ id: 'in-1', nombre: 'nanoKONTROL2' }], fader: 0.4 };

  // ── ENTRADA: acciones ──
  await H.click(`document.querySelector('.escena[data-id="2"]')`);
  await sleep(400);
  for (const [sel, a] of [['.paso', 'paso'], ['.mezclar', 'mezclar'], ['.seguir', 'seguir']]) {
    marcar();
    await H.click(`document.querySelector('#panel-entrada ${sel}')`);
    ok(`botón ${a.toUpperCase()} → {a:"${a}"}`, !!(await esperarMsj(x => x.t === 'accion' && x.a === a)));
  }
  marcar();
  await H.click(`document.querySelector('#panel-entrada .reiniciar')`);
  await sleep(300);
  ok('REINICIAR con un toque no manda nada (pide confirmación)', nuevos(x => x.t === 'accion' && x.a === 'reiniciar').length === 0 && await p.ev(`document.querySelector('#panel-entrada .reiniciar').classList.contains('armado')`));
  await H.click(`document.querySelector('#panel-entrada .reiniciar')`);
  ok('REINICIAR con el segundo toque → {a:"reiniciar"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'reiniciar')));
  await sleep(300);
  marcar(); await H.click(`document.querySelector('#panel-entrada .paso')`);
  await sleep(300);
  ok('PASO AUTO: A entra en auto, el botón se resalta y el chip dice ▶ AUTO', await p.ev(`document.querySelector('#panel-entrada .paso').classList.contains('activo')`) &&
    (await p.ev(`document.querySelector('#panel-entrada .terr[data-cual="A"] .terr-modo').textContent`)) === '▶ AUTO');
  marcar();
  const tT = Date.now();
  await H.arrastrar(H.desl('entrada', 'Territorio B'), 0.9, 0.55, { pasos: 12 });
  const durT = (Date.now() - tT) / 1000;
  await sleep(300);
  const xsB = nuevos(x => x.t === 'accion' && x.a === 'territorio');
  // (El deslizador va de −0.08 a 1.08, el «afuera» de los territorios: el 55 % del recorrido es x ≈ 0.558.)
  ok('deslizador B → {a:"territorio", cual:"B", x} a ritmo de cuadro, último ≈ 0.558', xsB.length >= 9 && xsB.length <= Math.ceil(durT * 62) + 3 && xsB.every(x => x.cual === 'B') && Math.abs(xsB.at(-1).x - (-0.08 + 0.55 * 1.16)) < 0.004,
    `${xsB.length} envíos en ${durT.toFixed(2)} s, último ${JSON.stringify(xsB.at(-1))}`);
  await sleep(300);
  ok('B en manual: chip ◀ MANUAL y el deslizador se resalta', (await p.ev(`document.querySelector('#panel-entrada .terr[data-cual="B"] .terr-modo').textContent`)) === '◀ MANUAL' &&
    await p.ev(`${H.desl('entrada', 'Territorio B')}.closest('.fila').classList.contains('activo')`));
  marcar();
  await H.arrastrar(H.desl('entrada', 'Territorio A'), 0.5, 0.3, { pasos: 6 });
  ok('los deslizadores A/B llegan al «afuera» (−0.08 … 1.08): un territorio se puede sacar del todo a mano',
    (await p.ev(`${H.desl('entrada', 'Territorio A')}.getAttribute('aria-valuemin')`)) === '-0.08' && (await p.ev(`${H.desl('entrada', 'Territorio A')}.getAttribute('aria-valuemax')`)) === '1.08');
  await sleep(200);
  ok('deslizador A → {a:"territorio", cual:"A"}', nuevos(x => x.t === 'accion' && x.a === 'territorio').every(x => x.cual === 'A') && nuevos(x => x.t === 'accion' && x.a === 'territorio').length >= 1);

  // ── ENTRADA: la pista dibuja los territorios (estados simulados) ──
  const verPista = async (nombre) => {
    falsa.est.entrada = structuredClone(ESTADOS_ENTRADA[nombre]);
    await sleep(450);
    return { fila: await filaPista(p), chip: await p.ev(`document.querySelector('#panel-entrada .estado-entrada').textContent`) };
  };
  let v = await verPista('separados');
  ok('pista SEPARADOS: agua a la izquierda, negro en el medio, fuego a la derecha',
    fraccion(v.fila, 0.03, 0.27, 'a') > 0.95 && fraccion(v.fila, 0.36, 0.64, 'n') > 0.9 && fraccion(v.fila, 0.73, 0.97, 'f') > 0.95 && v.chip === 'SEPARADOS',
    `${v.chip} a=${fraccion(v.fila, 0.03, 0.27, 'a').toFixed(2)} n=${fraccion(v.fila, 0.36, 0.64, 'n').toFixed(2)} f=${fraccion(v.fila, 0.73, 0.97, 'f').toFixed(2)}`);
  ok('chips: A SIGUE #3, B SIGUE #5', (await p.ev(`[...document.querySelectorAll('#panel-entrada .terr-modo')].map(x => x.textContent).join('|')`)) === '▶ SIGUE #3|◀ SIGUE #5');
  await H.capturaPanel('06-entrada-separados.png', '#panel-entrada');
  v = await verPista('contacto');
  ok('pista ENFRENTADOS: dividida a la mitad, sin franja negra',
    fraccion(v.fila, 0.03, 0.48, 'a') > 0.95 && fraccion(v.fila, 0.52, 0.97, 'f') > 0.95 && fraccion(v.fila, 0.03, 0.97, 'n') === 0 && v.chip === 'ENFRENTADOS',
    `${v.chip} a=${fraccion(v.fila, 0.03, 0.48, 'a').toFixed(2)} f=${fraccion(v.fila, 0.52, 0.97, 'f').toFixed(2)} n=${fraccion(v.fila, 0.03, 0.97, 'n').toFixed(2)}`);
  ok('chip de un territorio en manual: ◀ MANUAL', (await p.ev(`document.querySelector('#panel-entrada .terr[data-cual="B"] .terr-modo').textContent`)) === '◀ MANUAL');
  await H.capturaPanel('07-entrada-contacto.png', '#panel-entrada');
  v = await verPista('cruzando');
  ok('pista CRUZANDO: zona del medio rayada con los dos colores',
    fraccion(v.fila, 0.42, 0.58, 'a') > 0.2 && fraccion(v.fila, 0.42, 0.58, 'f') > 0.2 && fraccion(v.fila, 0.03, 0.35, 'a') > 0.95 && fraccion(v.fila, 0.65, 0.97, 'f') > 0.95 && v.chip === 'CRUZANDO',
    `${v.chip} medio a=${fraccion(v.fila, 0.42, 0.58, 'a').toFixed(2)} f=${fraccion(v.fila, 0.42, 0.58, 'f').toFixed(2)}`);
  await H.capturaPanel('08-entrada-cruzando.png', '#panel-entrada');
  v = await verPista('mezclados');
  ok('pista MEZCLADOS: toda rayada (agua y fuego en toda la pista, nada de negro)',
    fraccion(v.fila, 0.03, 0.97, 'a') > 0.25 && fraccion(v.fila, 0.03, 0.97, 'f') > 0.25 && fraccion(v.fila, 0.03, 0.97, 'n') === 0 && v.chip === 'MEZCLADOS',
    `${v.chip} a=${fraccion(v.fila, 0.03, 0.97, 'a').toFixed(2)} f=${fraccion(v.fila, 0.03, 0.97, 'f').toFixed(2)}`);
  ok('chips MEZCLA y botón MEZCLAR resaltado; medidor hacia el silencio 40 %',
    (await p.ev(`[...document.querySelectorAll('#panel-entrada .terr-modo')].map(x => x.textContent).join('|')`)) === '▶ MEZCLA|◀ MEZCLA' &&
    await p.ev(`document.querySelector('#panel-entrada .mezclar').classList.contains('activo')`) &&
    (await p.ev(`document.querySelector('#panel-entrada .med-silencio .med-valor').textContent`)) === '40 %');
  await H.capturaPanel('09-entrada-mezclados.png', '#panel-entrada');
  v = await verPista('silencio');
  ok('estado SILENCIO', v.chip === 'SILENCIO');
  ok('medidores de sonido (agua / fuego / vapor, izquierda y derecha)', await p.ev(`!document.querySelector('#panel-entrada .sonidos').hidden && document.querySelectorAll('#panel-entrada .sonido').length === 3`));
  // (La salida real manda perdido: true/false y perdidoSeg.)
  falsa.est.entrada = { territorios: [T('A', 'e1', 1, 0.3, 'persona', 3, { perdido: true, perdidoSeg: 0.6 }), T('B', 'e0', 0, 1.08, 'espera')], mezcla: 0, mezclado: false, silencio: 0 };
  await sleep(400);
  ok('uno solo y con la persona perdida: SÓLO A, ▶ SIGUE #3 · PERDIDA, B VACÍO',
    (await p.ev(`document.querySelector('#panel-entrada .estado-entrada').textContent`)) === 'SÓLO A' &&
    (await p.ev(`[...document.querySelectorAll('#panel-entrada .terr-modo')].map(x => x.textContent).join('|')`)) === '▶ SIGUE #3 · PERDIDA|VACÍO');

  // ── Nada se mueve bajo el dedo: con el estado cambiando, los botones de vivo quedan quietos ──
  const posiciones = () => p.ev(`(() => {
    const sel = ['.escenas', '#panel-entrada .acciones', '#panel-saltos .pads', '#panel-llamada .tres', '#panel-linea .fader-v', '#panel-linea .aprender', '#panel-final .fila-desl'];
    return sel.map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)].join(','); });
  })()`);
  const antesPos = await posiciones();
  for (const n of ['separados', 'cruzando', 'mezclados', 'silencio', 'contacto']) {
    falsa.est.entrada = structuredClone(ESTADOS_ENTRADA[n]);
    falsa.midi('cc', 2, 7, Math.round(Math.random() * 127));
    falsa.est.midi.permiso = n === 'cruzando' ? 'denied' : 'granted';
    falsa.est.final = n === 'silencio' ? { progreso: 0.5, apagado: false } : null;
    falsa.est.camara.exposicion = n === 'mezclados' ? 'no-soportada' : 'fija';
    await sleep(250);
  }
  const despuesPos = await posiciones();
  ok('nada se mueve bajo el dedo (escenas, acciones, pads, llamada, fader, APRENDER, final)', JSON.stringify(antesPos) === JSON.stringify(despuesPos),
    `${JSON.stringify(antesPos)} → ${JSON.stringify(despuesPos)}`);
  falsa.est.midi.permiso = 'granted'; falsa.est.final = null; falsa.est.camara.exposicion = 'fija';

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

  // ── Saltos: filas por persona, suenan / no suenan ──
  await H.click(`document.querySelector('.escena[data-id="3"]')`);
  await sleep(500);
  const filas = await p.ev(`[...document.querySelectorAll('#panel-saltos .persona')].map(f => ({ id: f.querySelector('b').textContent, lado: f.querySelectorAll('.chip')[0].textContent, aire: f.querySelector('.chip.aire').classList.contains('si') }))`);
  ok('medidores por persona: #3 bombo en el piso, #5 snare en el aire', JSON.stringify(filas) === JSON.stringify([{ id: '#3', lado: 'BOMBO', aire: false }, { id: '#5', lado: 'SNARE', aire: true }]), JSON.stringify(filas));
  ok('escena 3: SUENAN y el panel SALTOS resaltado', (await p.ev(`document.querySelector('#panel-saltos .suena').textContent`)) === 'SUENAN' && await p.ev(`document.querySelector('#panel-saltos').classList.contains('activo')`));
  await H.click(H.int('saltos', 'Invertir lados'));
  await sleep(400);
  ok('invertir lados cambia bombo↔snare', (await p.ev(`document.querySelector('#panel-saltos .persona .chip').textContent`)) === 'SNARE' && cfg('saltos.invertir') === true);
  await H.click(H.int('saltos', 'Invertir lados'));
  await sleep(300);
  await H.captura('10-mac-saltos.png');

  // ── Cámara: overlay sobre la miniatura, bordes, zona ignorada ──
  const px = await p.ev(`(() => {
    const c = document.querySelector('#panel-camara canvas'); const g = c.getContext('2d');
    const W = c.width, H = c.height;
    const pix = (x, y) => [...g.getImageData(Math.round(x * W), Math.round(y * H), 1, 1).data].slice(0, 3);
    const sat = p => Math.max(...p) - Math.min(...p);
    const out = {};
    for (const [n, b] of Object.entries(${JSON.stringify({ p3: P3.caja, p5: P5.caja })})) {
      const ym = b.y0 + (b.y1 - b.y0) * 0.62;
      out[n] = { borde: pix(b.x0, ym), adentro: pix(b.x0 + (b.x1 - b.x0) * 0.07, ym), afuera: pix(b.x0 - 6 / W, ym), sat: 0 };
      out[n].sat = sat(out[n].borde);
    }
    return out;
  })()`);
  const claro = q => q[0] > 150 && q[1] > 140;
  const oscuro = q => q[0] < 90 && q[1] < 90 && q[2] < 100;
  ok('overlay: el borde de cada caja cae sobre el borde del rectángulo de la miniatura',
    px.p3.sat > 60 && px.p5.sat > 60 && claro(px.p3.adentro) && claro(px.p5.adentro) && oscuro(px.p3.afuera) && oscuro(px.p5.afuera),
    JSON.stringify(px));

  // Fijar los bordes con un click (x e y).
  await H.click(`document.querySelector('#panel-camara .fijar-xIzq')`);
  ok('modo fijar: la vista se marca', await p.ev(`document.querySelector('#panel-camara .vista').classList.contains('fijando')`));
  const vc = await H.centro(`document.querySelector('#panel-camara .vista')`);
  await H.raton('mouseMoved', vc.l + vc.w * 0.12, vc.t + vc.h * 0.5, { button: 'none' });
  await sleep(150);
  await H.captura('11-fijar-borde-x.png', { clip: { x: vc.l - 4, y: vc.t - 4, width: vc.w + 8, height: vc.h + 8 } });
  await H.raton('mousePressed', vc.l + vc.w * 0.12, vc.t + vc.h * 0.5, { buttons: 1 });
  await H.raton('mouseReleased', vc.l + vc.w * 0.12, vc.t + vc.h * 0.5);
  await sleep(400);
  ok('click en la miniatura fija camara.xIzq ≈ 0.12', Math.abs(cfg('camara.xIzq') - 0.12) < 0.01 && !(await p.ev('botonera.S.fijando')), String(cfg('camara.xIzq')));
  await H.click(`document.querySelector('#panel-camara .fijar-xDer')`);
  await H.click(`document.querySelector('#panel-camara .vista')`, 0.9, 0.5);
  await sleep(400);
  ok('click fija camara.xDer ≈ 0.9', Math.abs(cfg('camara.xDer') - 0.9) < 0.01, String(cfg('camara.xDer')));
  await H.click(`document.querySelector('#panel-camara .fijar-yArriba')`);
  const vc2 = await H.centro(`document.querySelector('#panel-camara .vista')`);
  await H.raton('mouseMoved', vc2.l + vc2.w * 0.5, vc2.t + vc2.h * 0.2, { button: 'none' });
  await sleep(150);
  await H.captura('12-fijar-borde-y.png', { clip: { x: vc2.l - 4, y: vc2.t - 4, width: vc2.w + 8, height: vc2.h + 8 } });
  await H.raton('mousePressed', vc2.l + vc2.w * 0.5, vc2.t + vc2.h * 0.2, { buttons: 1 });
  await H.raton('mouseReleased', vc2.l + vc2.w * 0.5, vc2.t + vc2.h * 0.2);
  await sleep(400);
  ok('click fija camara.yArriba ≈ 0.2', Math.abs(cfg('camara.yArriba') - 0.2) < 0.01 && !(await p.ev('botonera.S.fijando')), String(cfg('camara.yArriba')));
  await H.click(`document.querySelector('#panel-camara .fijar-yAbajo')`);
  await H.click(`document.querySelector('#panel-camara .vista')`, 0.4, 0.85);
  await sleep(400);
  ok('click fija camara.yAbajo ≈ 0.85', Math.abs(cfg('camara.yAbajo') - 0.85) < 0.01, String(cfg('camara.yAbajo')));
  await H.click(`document.querySelector('#panel-camara .fijar-yArriba')`);
  await H.tecla('Escape');
  ok('Esc cancela el modo fijar', !(await p.ev('botonera.S.fijando')));
  // La zona ignorada de la llamada, sobre la imagen (llamada abierta + ignorar).
  await H.click(`document.querySelector('.escena[data-id="4"]')`);
  await sleep(600);
  const violeta = await p.ev(`(() => {
    const c = document.querySelector('#panel-camara canvas'); const g = c.getContext('2d'); const W = c.width, H = c.height;
    const k = botonera.S.config.camara;
    // La ventana de la llamada en la pantalla (16:9 en 16:9, alto 0.78, cy 0.45) → en la cámara.
    const y0 = k.yArriba + 0.06 * (k.yAbajo - k.yArriba), x = k.xIzq + 0.35 * (k.xDer - k.xIzq);
    for (let dy = -4; dy <= 4; dy++) {
      const d = g.getImageData(Math.round(x * W), Math.round(y0 * H) + dy, 1, 1).data;
      if (d[2] > 180 && d[0] > 150 && d[1] < 170) return true;
    }
    return false;
  })()`);
  ok('la zona ignorada (ventana de la llamada) se dibuja sobre la imagen, con la calibración', violeta);
  // Si la salida informa las zonas que filtra (en el espacio de la miniatura), se dibujan ésas.
  falsa.est.camara.zonasIgnoradas = [{ x0: 0.40, y0: 0.30, x1: 0.55, y1: 0.60 }];
  await sleep(350);
  const zonaSalida = await p.ev(`(() => {
    const c = document.querySelector('#panel-camara canvas'); const g = c.getContext('2d'); const W = c.width, H = c.height;
    for (let dy = -3; dy <= 3; dy++) { const d = g.getImageData(Math.round(0.47 * W), Math.round(0.30 * H) + dy, 1, 1).data; if (d[2] > 180 && d[0] > 150 && d[1] < 170) return true; }
    return false;
  })()`);
  ok('la zona que informa la salida (estado.camara.zonasIgnoradas) es la que se dibuja', zonaSalida);
  delete falsa.est.camara.zonasIgnoradas;
  const rc = await H.centro(`document.querySelector('#panel-camara .vista')`);
  await H.captura('13-camara-calibrada-llamada.png', { clip: { x: rc.l, y: rc.t, width: rc.w, height: rc.h }, escala: 2 });

  // ── Llamada ──
  for (const [cls, a] of [['ring', 'ring'], ['atender', 'atender'], ['colgar', 'colgar']]) {
    marcar();
    await H.click(`document.querySelector('#panel-llamada .${cls}')`);
    const r = await esperarMsj(x => x.t === 'accion' && x.a === a);
    ok(`botón ${cls.toUpperCase()} → {a:"${a}"}${a === 'ring' ? ' on:true' : ''}`, !!r && (a !== 'ring' || r.on === true));
  }
  await sleep(300);
  ok('RING queda encendido según el estado; la escena 4 dice SONANDO', await p.ev(`document.querySelector('#panel-llamada .ring').classList.contains('activo')`) &&
    (await p.ev(`document.querySelector('.escena[data-id="4"] .esc-estado').textContent`)) === 'SONANDO');
  ok('captura de ventana disponible en Chrome de escritorio (botón visible)', await p.ev(`!document.querySelector('#panel-llamada .capturar').hidden`));
  ok('rtc.js cargado y emisor creado', await p.ev(`botonera.captura.modulo === 'ok' && !!botonera.captura.emisor && botonera.captura.emisor.id === botonera.S.id`));
  await H.click(H.porTexto('#panel-llamada .seg-op', 'DISPOSITIVO'));
  await sleep(300);
  ok('fuente → dispositivo (y se ve el select de cámaras)', cfg('llamada.fuente') === 'dispositivo' && await p.ev(`document.querySelector('#panel-llamada .capturar').closest('.bloque').hidden`));
  await elegir(`document.querySelector('#panel-llamada select[aria-label="Dispositivo"]')`, 'cam-b');
  await sleep(300);
  ok('dispositivo de la llamada → llamada.deviceId', cfg('llamada.deviceId') === 'cam-b');
  await H.click(H.porTexto('#panel-llamada .seg-op', 'VENTANA CAPTURADA'));
  await H.click(H.porTexto('#panel-llamada .seg-op', 'MOVIMIENTO'));
  ok('maracas con movimiento → shaker.modo', await esperarCfg('shaker.modo', v => v === 'movimiento'));
  await H.click(H.porTexto('#panel-llamada .seg-op', 'LA MANO'));
  await p.ev(`document.querySelector('#panel-llamada details').open = true`);
  await H.arrastrar(H.desl('llamada', 'Recorte izq.'), 0, 0.2, { pasos: 6 });
  await sleep(300);
  ok('recorte izq. → llamada.recorte.l (sin pisar r/t/b)', cfg('llamada.recorte.l') > 0.05 && cfg('llamada.recorte.r') === 0 && cfg('llamada.recorte.t') === 0, JSON.stringify(cfgSala().llamada.recorte));
  await H.captura('14-mac-llamada.png');

  // ── Sistema: recargar con confirmación, restablecer sección ──
  marcar();
  await H.click(H.porTexto('#panel-sistema button', 'RECARGAR SALIDA'));
  await sleep(300);
  ok('RECARGAR con un toque no manda nada (pide confirmación)', nuevos(x => x.t === 'accion' && x.a === 'recargar').length === 0 && await p.ev(`!!document.querySelector('#panel-sistema .armado')`));
  await H.click(`document.querySelector('#panel-sistema .armado')`);
  ok('RECARGAR con el segundo toque → {a:"recargar"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'recargar')));
  ok('restablecer: secciones v3 (entrada, final, midi) y sin «version»', await p.ev(`(() => { const v = [...document.querySelectorAll('#panel-sistema .reset option')].map(o => o.value); return ['entrada', 'final', 'midi'].every(k => v.includes(k)) && !v.includes('version'); })()`));
  await elegir(`document.querySelector('#panel-sistema .reset select')`, 'saltos');
  await sleep(100);
  await H.click(`document.querySelector('#panel-sistema .reset button')`);
  await H.click(`document.querySelector('#panel-sistema .reset button')`);
  await sleep(400);
  ok('RESTABLECER Saltos → config-reset y saltos vuelve a los valores por defecto',
    JSON.stringify(cfgSala().saltos) === JSON.stringify(CONFIG_DEFECTO.saltos) && cfg('camara.deviceId') === 'cam-b');
  ok('las direcciones de red están listadas', await p.ev(`document.querySelectorAll('#panel-sistema .urls a, #panel-sistema .urls .nota').length > 0`));

  // ── Audio bloqueado ──
  falsa.est.audio.estado = 'suspended';
  await p.esperar(`document.querySelector('.aviso.error')?.textContent.includes('AUDIO BLOQUEADO')`, 2000);
  ok('audio suspendido → aviso grande + pastilla roja', await p.ev(`document.querySelector('.pastilla.error')?.textContent.includes('BLOQUEADO')`));
  await p.ev('scrollTo(0, 0)');
  await H.captura('15-mac-audio-bloqueado.png');
  marcar();
  await H.click(`[...document.querySelectorAll('.aviso button')].find(b => b.textContent.includes('ACTIVAR'))`);
  ok('ACTIVAR AUDIO → {a:"audio"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'audio')));
  await sleep(400);

  // ── Escena en espera (estado.pendiente) ──
  falsa.est.pendiente = '1';
  await sleep(300);
  ok('escena que la salida tiene en espera se marca', (await p.ev(`document.querySelector('.escena[data-id="1"] .esc-estado').textContent`)) === 'EN ESPERA');
  falsa.est.pendiente = null;

  // ── Página completa en la escena 2 con territorios + plegables abiertos ──
  await H.click(`document.querySelector('.escena[data-id="2"]')`);
  await sleep(300);
  falsa.est.entrada = structuredClone(ESTADOS_ENTRADA.separados);
  await sleep(400);
  await p.ev('scrollTo(0, 0)');
  await H.captura('16-mac-escena2.png');
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = true)`);
  await sleep(300);
  await H.captura('17-mac-completa.png', { completa: true });
  await p.ev(`document.querySelectorAll('details').forEach(d => d.open = false)`);
  ok('Mac: sin desborde horizontal', await p.ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));

  // ── Vista SIMPLE: escenas (número y nombre), la cámara en chico y la llamada ──
  console.log('\n── Vista simple (Mac) ──');
  // Fracción de píxeles claros de un canvas (¿se dibujó la imagen?).
  const claros = sel => p.ev(`(() => { const c = document.querySelector(${JSON.stringify(sel)}); if (!c || !c.width || !c.height) return -1;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0, t = 0;
    for (let i = 0; i < d.length; i += 32) { t++; if (d[i] + d[i + 1] + d[i + 2] > 150) n++; } return n / t; })()`);
  const visible = sel => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`;
  await p.ev('scrollTo(0, 0)');
  ok('arranca en la vista COMPLETA (con COMPLETA marcado)', await p.ev(`document.body.dataset.vista === 'completa' && document.querySelector('.vista-sel [data-vista="completa"]').classList.contains('activo')`));
  await H.click(`document.querySelector('.vista-sel [data-vista="simple"]')`);
  await sleep(500);
  ok('botón SIMPLE → vista simple: se esconden los paneles y las pastillas', await p.ev(`document.body.dataset.vista === 'simple' && botonera.vista === 'simple' &&
    document.querySelector('.vista-sel [data-vista="simple"]').classList.contains('activo') &&
    !${visible('.columnas')} && !${visible('.pastillas')} && ${visible('.simple')}`));
  ok('vista simple: 7 escenas grandes con número y nombre, sin la explicación ni la tecla', await p.ev(`(() => { const b = [...document.querySelectorAll('.escena')];
    return b.length === 7 && b.every(x => { const r = x.getBoundingClientRect(); return r.height >= 110 && r.width > 150 && r.bottom < innerHeight &&
      x.querySelector('.esc-nombre').getBoundingClientRect().height > 0 && x.querySelector('.esc-detalle').getBoundingClientRect().height === 0 &&
      x.querySelector('.esc-tecla').getBoundingClientRect().height === 0; }); })()`));
  ok('vista simple: entra entera en la pantalla (sin scroll)', await p.ev(`document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
    String(await p.ev('document.documentElement.scrollHeight')));
  ok('vista simple: el fader de la línea (intro) con su tono', await p.ev(visible('.simple-linea .fader-v')) &&
    /Hz · /.test(await p.ev(`document.querySelector('.simple-linea .tono-simple').textContent`)));
  marcar();
  await H.arrastrar(`document.querySelector('.simple-linea .fader-v')`, 0.8, 0.2, { vertical: true });
  const alturasS = nuevos(x => x.t === 'accion' && x.a === 'altura' && Number.isFinite(x.v));
  ok('vista simple: arrastrar el fader mueve la línea (a ritmo de cuadro, termina arriba)', alturasS.length >= 8 && alturasS.at(-1).v > 0.7, `${alturasS.length} envíos, último ${alturasS.at(-1)?.v}`);
  await sleep(400);
  ok('vista simple: la salida pasa a manual y el fader de la vista completa la sigue', falsa.est.horizontal.modo === 'manual' &&
    await p.ev(`Math.abs(Number(document.querySelector('#panel-linea .fader-v').getAttribute('aria-valuenow')) - ${alturasS.at(-1)?.v ?? -1}) < 0.02`));
  const rCam = await p.ev(`(() => { const r = document.querySelector('.simple-camara .vista').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  ok('vista simple: la cámara en chico (16:9, como mucho 250 px de alto)', rCam.h >= 120 && rCam.h <= 250 && Math.abs(rCam.w / rCam.h - 16 / 9) < 0.05, JSON.stringify(rCam));
  ok('vista simple: la cámara muestra la imagen (las miniaturas de la salida)', (await claros('.simple-camara canvas')) > 0.01, String(await claros('.simple-camara canvas')));
  ok('vista simple: la cámara cuenta las personas', (await p.ev(`document.querySelector('.simple-camara .chip').textContent`)) === '2 PERSONAS');
  ok('vista simple: la llamada muestra lo que recibe la salida', (await claros('.simple-llamada canvas')) > 0.01, String(await claros('.simple-llamada canvas')));
  falsa.est.llamada.abierta = false; falsa.est.llamada.ring = false;
  await sleep(300);
  ok('vista simple: llamada con video y cerrada → LISTA', (await p.ev(`document.querySelector('.simple-llamada .chip').textContent`)) === 'LISTA');
  falsa.est.llamada.conectada = false;
  await sleep(300);
  ok('vista simple: sin video → SIN VIDEO, y nada para preparar la captura (eso va en la completa)', (await p.ev(`document.querySelector('.simple-llamada .chip').textContent`)) === 'SIN VIDEO' &&
    await p.ev(`document.querySelectorAll('.simple-llamada button').length === 0 && !document.querySelector('.simple').textContent.includes('CAPTURAR')`));
  falsa.est.llamada.conectada = true;
  marcar();
  await H.click(`document.querySelector('.escena[data-id="4"]')`);
  ok('vista simple: tocar la escena 4 la dispara', (await esperarMsj(x => x.t === 'escena'))?.id === '4');
  await sleep(400);
  ok('vista simple: con la llamada abierta → EN PANTALLA', (await p.ev(`document.querySelector('.simple-llamada .chip').textContent`)) === 'EN PANTALLA');
  await H.captura('19-mac-simple.png');
  // El dibujo abajo: la página del iPad embebida, conectada a la sala como un iPad más.
  await p.esperar(`(() => { const d = document.querySelector('.simple-dibujo iframe')?.contentDocument; return d && d.getElementById('punto')?.className; })()`, 8000).catch(() => {});
  ok('vista simple: abajo está la herramienta de dibujar (ipad.html embebida, conectada)', await p.ev(`(() => { const f = document.querySelector('.simple-dibujo iframe');
    return !!f && f.getAttribute('src') === 'ipad.html?embebido' && ['ok', 'medio'].includes(f.contentDocument?.getElementById('punto')?.className) &&
      f.contentDocument.documentElement.classList.contains('embebido'); })()`));
  ok('vista simple: la salida cuenta el dibujo embebido como un iPad', !!(await esperarMsj(x => x.t === 'ipads' && x.n >= 1, 3000)) || msjs().some(x => x.t === 'ipads' && x.n >= 1));
  marcar();
  {
    const r = await p.ev(`(() => { const f = document.querySelector('.simple-dibujo iframe'); f.scrollIntoView({ block: 'center' }); const a = f.getBoundingClientRect();
      const c = f.contentDocument.getElementById('cuadro').getBoundingClientRect(); return { x: a.left + c.left, y: a.top + c.top, w: c.width, h: c.height }; })()`);
    await sleep(150);
    const r2 = await p.ev(`(() => { const f = document.querySelector('.simple-dibujo iframe'); const a = f.getBoundingClientRect();
      const c = f.contentDocument.getElementById('cuadro').getBoundingClientRect(); return { x: a.left + c.left, y: a.top + c.top, w: c.width, h: c.height }; })()`);
    const pt = (u, v) => ({ x: r2.x + r2.w * u, y: r2.y + r2.h * v });
    let q = pt(0.3, 0.5);
    await H.raton('mouseMoved', q.x, q.y, { button: 'none' });
    await H.raton('mousePressed', q.x, q.y, { buttons: 1 });
    for (let i = 1; i <= 16; i++) { q = pt(0.3 + i * 0.025, 0.5 + 0.15 * Math.sin(i / 3)); await H.raton('mouseMoved', q.x, q.y, { buttons: 1 }); await sleep(25); }
    await H.raton('mouseReleased', q.x, q.y);
    void r;
  }
  ok('vista simple: dibujar abajo le manda el trazo a la salida', !!(await esperarMsj(x => x.t === 'ipad' && x.m?.t === 'trazo' && x.m.pts?.length > 0, 3000)));
  // LIMPIAR EL MAR, abajo del dibujo: dos toques.
  marcar();
  await H.click(`document.querySelector('.simple-dibujo-pie .limpiar-mar')`);
  ok('vista simple: LIMPIAR EL MAR abajo del dibujo pide confirmación (un toque no borra)', nuevos(x => x.t === 'accion' && x.a === 'peces').length === 0 &&
    /SEGURO/.test(await p.ev(`document.querySelector('.simple-dibujo-pie .limpiar-mar').textContent`)));
  await H.click(`document.querySelector('.simple-dibujo-pie .limpiar-mar')`);
  ok('vista simple: … y con el segundo toque limpia el mar', (await esperarMsj(x => x.t === 'accion' && x.a === 'peces'))?.op === 'limpiar');
  await p.ev('scrollTo(0, 0)');
  falsa.est.escena = '6';
  await sleep(700);
  ok('vista simple: en la escena 6 se esconden fader, cámara y llamada y el dibujo toma la pantalla, con LIMPIAR EL MAR a la vista (sin scroll)', await p.ev(`!${visible('.simple-vistas')} &&
    document.querySelector('.marco-dibujo').getBoundingClientRect().height > 600 && document.documentElement.scrollHeight <= innerHeight + 1 &&
    document.querySelector('.simple-dibujo-pie .limpiar-mar').getBoundingClientRect().bottom <= innerHeight`),
    `${await p.ev(`Math.round(document.querySelector('.marco-dibujo').getBoundingClientRect().height)`)} px`);
  await H.captura('19b-mac-simple-escena6.png');
  falsa.est.escena = '4';
  await sleep(500);
  marcar(); await H.tecla('1');
  ok('vista simple: las teclas siguen andando (1 → escena 1)', (await esperarMsj(x => x.t === 'escena'))?.id === '1');
  marcar(); await H.tecla('b');
  ok('vista simple: B → golpe bombo', (await esperarMsj(x => x.t === 'accion' && x.a === 'golpe'))?.s === 'bombo');
  await p.send('Page.reload', {});
  await p.esperar('window.botonera && botonera.S.salida.viva && botonera.ctx.estadoFresco() && botonera.S.mini.img', 15000);
  await sleep(500);
  ok('vista simple: queda recordada al recargar', await p.ev(`document.body.dataset.vista === 'simple' && ${visible('.simple-camara canvas')} && !${visible('.columnas')}`));
  const pr = await chrome.pagina(`${base}/simple.html`, { anchoP: 1024, altoP: 768 });
  await pr.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { MediaDevices.prototype.getUserMedia = () => Promise.reject(new Error("no")); } catch {}' });
  await pr.esperar('window.botonera && botonera.S.conectado', 15000);
  ok('simple.html (la dirección del iPad) abre la botonera en la vista simple', await pr.ev(`location.pathname.endsWith('/control.html') && location.search === '?vista=simple' && document.body.dataset.vista === 'simple'`),
    await pr.ev('location.href'));
  pr.cerrar();
  await sleep(300);
  await H.tecla('v');
  await sleep(500);
  ok('en la vista completa no queda el dibujo embebido (no suma un iPad)', await p.ev(`!document.querySelector('.simple-dibujo iframe')`));
  ok('tecla V → vuelve a la vista COMPLETA (3 columnas, cámara dibujada)', await p.ev(`document.body.dataset.vista === 'completa' && ${visible('.columnas')} && !${visible('.simple')} && botonera.columnas === 3`) &&
    (await claros('#panel-camara canvas')) > 0.01);

  // ── La salida se cae ──
  const deslA = `document.querySelector('#panel-entrada .fila-desl.apilado')`;
  // (Relativo al panel: el aviso grande de arriba corre toda la página, a propósito.)
  const yDeslEnPanel = () => p.ev(`Math.round(${deslA}.getBoundingClientRect().top - document.querySelector('#panel-entrada').getBoundingClientRect().top)`);
  const yDeslA = await yDeslEnPanel();
  falsa.quieto.activo = false;
  sal.cerrar();
  await p.esperar(`document.querySelector('.aviso.error')?.textContent.includes('LA SALIDA NO ESTÁ CONECTADA')`, 4000);
  ok('sin salida → aviso grande', true);
  await sleep(2700);
  ok('sin salida: la escena queda "sin confirmar" y la cámara sin imagen', await p.ev(`document.querySelector('.escena.activa')?.classList.contains('dudosa') && botonera.ctx.personas().length === 0`));
  ok('sin salida: los medidores de sonido quedan (en 0) y los deslizadores A/B no saltan de lugar',
    await p.ev(`!document.querySelector('#panel-entrada .sonidos').hidden && [...document.querySelectorAll('#panel-entrada .sonido .med-relleno')].every(r => r.style.width === '0%')`) &&
    (await yDeslEnPanel()) === yDeslA,
    `${await p.ev(`[...document.querySelectorAll('#panel-entrada .sonido .med-relleno')].map(r => r.style.width).join(',')`)} · y ${yDeslA} → ${await yDeslEnPanel()}`);
  await p.ev('scrollTo(0, 0)');
  await H.captura('18-mac-sin-salida.png');

  const erroresMac = [...p.errores];
  const avisosMac = p.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]'));
  ok('Mac: cero errores de consola', erroresMac.length === 0, erroresMac.join(' | '));
  ok('Mac: cero avisos internos de la botonera', avisosMac.length === 0, avisosMac.join(' | '));

  // ═══ iPad 1024×768, táctil ═══
  const tactil = async (ancho, alto, ua) => {
    const pg = await chrome.pagina(`${base}/control.html`, { anchoP: ancho, altoP: alto });
    await pg.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await pg.send('Emulation.setDeviceMetricsOverride', { width: ancho, height: alto, deviceScaleFactor: 1, mobile: true });
    await pg.send('Emulation.setUserAgentOverride', { userAgent: ua });
    // En el iPad no existe getDisplayMedia (ni cámara local): se simula sacándolos antes de que cargue.
    await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { delete MediaDevices.prototype.getDisplayMedia; MediaDevices.prototype.getUserMedia = () => Promise.reject(new Error("no")); } catch {}' });
    await pg.send('Page.reload', {});
    await sleep(300);
    return pg;
  };
  const UA_IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const UA_TEL = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  console.log('\n── iPad 1024×768 (táctil) ──');
  sal = await clienteSala('salida', base);
  falsa.parar();
  falsa = salidaFalsa(sal);
  falsa.est.escena = '2';
  falsa.est.base = 'negro';
  falsa.est.entrada = structuredClone(ESTADOS_ENTRADA.cruzando);
  const pi = await tactil(1024, 768, UA_IPAD);
  const HI = helpers(pi);
  await pi.esperar('window.botonera && botonera.S.salida.viva && botonera.ctx.estadoFresco() && botonera.S.mini.img', 15000);
  await sleep(700);
  ok('2 columnas a 1024', (await pi.ev('botonera.columnas')) === 2);
  ok('iPad: orden LÍNEA, SALTOS, FINAL, DIBUJO, ELEMENTOS | ENTRADA, CÁMARA, LLAMADA, AUDIO, SISTEMA',
    JSON.stringify(await pi.ev(`[...document.querySelectorAll('.columna')].map(c => [...c.children].map(x => x.id.replace('panel-', '')))`)) ===
    JSON.stringify([['linea', 'saltos', 'final', 'dibujo', 'elementos'], ['entrada', 'camara', 'llamada', 'audio', 'sistema']]));
  ok('iPad: las pastillas no se pisan (cada una entra entera)', await pi.ev(`[...document.querySelectorAll('.pastilla')].every(x => x.scrollWidth <= x.clientWidth + 1)`));
  ok('puntero grueso (media pointer: coarse)', await pi.ev(`matchMedia('(pointer: coarse)').matches`));
  ok('sin getDisplayMedia: botón de captura oculto y explicación visible',
    await pi.ev(`document.querySelector('#panel-llamada .capturar').hidden && !document.querySelector('#panel-llamada .aviso-suave').hidden`));
  ok('iPad: sin desborde horizontal', await pi.ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await HI.captura('20-ipad.png');

  const toque = async (pg, tipo, x, y) => pg.send('Input.dispatchTouchEvent', { type: tipo, touchPoints: tipo === 'touchEnd' ? [] : [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  // Scroll vertical que empieza sobre un deslizador: NO tiene que mover el valor.
  const d = await HI.centro(HI.desl('saltos', 'Enfriamiento'));
  await sleep(200);
  const antesEnf = falsa.config()?.saltos?.enfriamiento;
  const scrollAntes = await pi.ev('scrollY');
  await toque(pi, 'touchStart', d.l + d.w * 0.2, d.y);
  for (let i = 1; i <= 10; i++) { await toque(pi, 'touchMove', d.l + d.w * 0.2 + i * 0.5, d.y - i * 18); await sleep(16); }
  await toque(pi, 'touchEnd');
  await sleep(500);
  const scrollDespues = await pi.ev('scrollY');
  ok('iPad: deslizar en vertical sobre un deslizador scrollea y no lo mueve',
    falsa.config()?.saltos?.enfriamiento === antesEnf && scrollDespues !== scrollAntes, `scroll ${scrollAntes}→${scrollDespues}, enfriamiento ${antesEnf}→${falsa.config()?.saltos?.enfriamiento}`);
  // Arrastre horizontal: sí lo mueve.
  const d2 = await HI.centro(HI.desl('saltos', 'Enfriamiento'));
  await toque(pi, 'touchStart', d2.l + d2.w * 0.2, d2.y);
  for (let i = 1; i <= 12; i++) { await toque(pi, 'touchMove', d2.l + d2.w * (0.2 + i * 0.05), d2.y + 1); await sleep(20); }
  await toque(pi, 'touchEnd');
  await sleep(500);
  ok('iPad: arrastre horizontal mueve el deslizador', falsa.config()?.saltos?.enfriamiento > 1.0, String(falsa.config()?.saltos?.enfriamiento));
  // Tap en un pad: dispara.
  marca = sal.recibidos.length;
  const pb = await HI.centro(`document.querySelector('#panel-saltos .pad-bombo')`);
  await toque(pi, 'touchStart', pb.x, pb.y); await toque(pi, 'touchEnd');
  ok('iPad: tocar el pad BOMBO dispara el golpe', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'golpe' && x.s === 'bombo')));
  // Tap en MEZCLAR.
  marca = sal.recibidos.length;
  const pm = await HI.centro(`document.querySelector('#panel-entrada .mezclar')`);
  await toque(pi, 'touchStart', pm.x, pm.y); await toque(pi, 'touchEnd');
  ok('iPad: tocar MEZCLAR manda {a:"mezclar"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'mezclar')));
  // Tap en una escena.
  marca = sal.recibidos.length;
  const pe = await HI.centro(`document.querySelector('.escena[data-id="3"]')`);
  await toque(pi, 'touchStart', pe.x, pe.y); await toque(pi, 'touchEnd');
  ok('iPad: tocar la escena 3 la dispara', (await esperarMsj(x => x.t === 'escena'))?.id === '3');
  await sleep(500);
  await pi.ev('scrollTo(0, 0)');
  await HI.captura('21-ipad-escena3.png');
  await HI.capturaPanel('22-ipad-entrada.png', '#panel-entrada');
  await HI.capturaPanel('23-ipad-camara.png', '#panel-camara');
  await HI.captura('24-ipad-completa.png', { completa: true });
  await pi.ev(`document.querySelector('.vista-sel [data-vista="simple"]').click()`);
  await sleep(600);
  ok('iPad: vista simple — escenas, fader, cámara y llamada entran en la pantalla; el dibujo abajo (≥ 340 px)', await pi.ev(`document.body.dataset.vista === 'simple' &&
    document.querySelector('.simple-vistas').getBoundingClientRect().bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
    document.querySelector('.simple-camara canvas').getBoundingClientRect().height > 100 && document.querySelector('.simple-llamada canvas').getBoundingClientRect().height > 100 &&
    document.querySelector('.marco-dibujo').getBoundingClientRect().height >= 339`),
    String(await pi.ev('document.documentElement.scrollHeight')));
  await HI.captura('25-ipad-simple.png');
  await HI.captura('26-ipad-simple-completa.png', { completa: true });
  falsa.est.escena = '6';
  await sleep(700);
  ok('iPad: en la escena 6 el dibujo ocupa la pantalla (sin fader, cámara ni llamada; LIMPIAR EL MAR a la vista; sin scroll)', await pi.ev(`!document.querySelector('.simple-vistas').getBoundingClientRect().height &&
    document.querySelector('.marco-dibujo').getBoundingClientRect().height > 420 && document.documentElement.scrollHeight <= innerHeight + 1 &&
    document.querySelector('.simple-dibujo-pie .limpiar-mar').getBoundingClientRect().bottom <= innerHeight`),
    `${await pi.ev(`Math.round(document.querySelector('.marco-dibujo').getBoundingClientRect().height)`)} px · página ${await pi.ev('document.documentElement.scrollHeight')}`);
  await HI.captura('27-ipad-simple-escena6.png');
  falsa.est.escena = '3';
  await sleep(300);
  await pi.ev(`document.querySelector('.vista-sel [data-vista="completa"]').click()`);
  await sleep(300);
  ok('iPad: cero errores de consola', pi.errores.length === 0, pi.errores.join(' | '));
  ok('iPad: cero avisos internos de la botonera', pi.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]')).length === 0);
  pi.cerrar();

  // ═══ Teléfono 400×860, táctil ═══
  console.log('\n── Teléfono 400×860 (táctil) ──');
  falsa.est.escena = '2';
  falsa.est.entrada = structuredClone(ESTADOS_ENTRADA.separados);
  const pt = await tactil(400, 860, UA_TEL);
  const HT = helpers(pt);
  await pt.esperar('window.botonera && botonera.S.salida.viva && botonera.ctx.estadoFresco()', 15000);
  await sleep(700);
  ok('1 columna a 400', (await pt.ev('botonera.columnas')) === 1);
  ok('teléfono: orden del show (LÍNEA, ENTRADA, SALTOS, LLAMADA, FINAL, CÁMARA, …)',
    JSON.stringify(await pt.ev(`[...document.querySelectorAll('.columna')].map(c => [...c.children].map(x => x.id.replace('panel-', '')))`)) ===
    JSON.stringify([['linea', 'entrada', 'saltos', 'llamada', 'final', 'dibujo', 'camara', 'elementos', 'audio', 'sistema']]));
  ok('teléfono: sin desborde horizontal', await pt.ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
    String(await pt.ev('document.documentElement.scrollWidth')));
  const cabAlto = await pt.ev(`document.querySelector('.cabecera').getBoundingClientRect().height`);
  ok('teléfono: la cabecera fija ocupa menos del 40 % del alto y las 7 escenas se ven', cabAlto < 860 * 0.4 &&
    await pt.ev(`[...document.querySelectorAll('.escena')].every(b => { const r = b.getBoundingClientRect(); return r.width > 90 && r.height >= 60 && r.bottom < innerHeight; })`), `${Math.round(cabAlto)} px`);
  ok('teléfono: botones de vivo grandes (escenas, PASO AUTO, pads ≥ 44 px)', await pt.ev(`['.escena', '#panel-entrada .paso', '#panel-saltos .pad-bombo', '#panel-llamada .ring'].every(s => document.querySelector(s).getBoundingClientRect().height >= 44)`));
  marca = sal.recibidos.length;
  const pp = await HT.centro(`document.querySelector('#panel-entrada .paso')`);
  await toque(pt, 'touchStart', pp.x, pp.y); await toque(pt, 'touchEnd');
  ok('teléfono: tocar PASO AUTO manda {a:"paso"}', !!(await esperarMsj(x => x.t === 'accion' && x.a === 'paso')));
  marca = sal.recibidos.length;
  const pe1 = await HT.centro(`document.querySelector('.escena[data-id="1"]')`);
  await toque(pt, 'touchStart', pe1.x, pe1.y); await toque(pt, 'touchEnd');
  ok('teléfono: tocar la escena 1 la dispara', (await esperarMsj(x => x.t === 'escena'))?.id === '1');
  await sleep(500);
  await pt.ev('scrollTo(0, 0)');
  await HT.captura('30-telefono.png');
  await HT.capturaPanel('31-telefono-entrada.png', '#panel-entrada');
  await HT.capturaPanel('32-telefono-linea.png', '#panel-linea');
  await HT.capturaPanel('33-telefono-audio.png', '#panel-audio');
  await HT.capturaPanel('34-telefono-camara.png', '#panel-camara');
  const pv = await HT.centro(`document.querySelector('.vista-sel [data-vista="simple"]')`);
  await toque(pt, 'touchStart', pv.x, pv.y); await toque(pt, 'touchEnd');
  await sleep(600);
  ok('teléfono: vista simple — 7 escenas, cámara y llamada sin desborde', await pt.ev(`document.body.dataset.vista === 'simple' &&
    [...document.querySelectorAll('.escena')].every(b => { const r = b.getBoundingClientRect(); return r.width > 80 && r.height >= 80; }) &&
    document.querySelector('.simple-camara canvas').getBoundingClientRect().width > 150 && document.querySelector('.simple-llamada canvas').getBoundingClientRect().width > 150 &&
    document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  ok('teléfono: vista simple — los nombres de las escenas entran enteros', await pt.ev(`[...document.querySelectorAll('.esc-nombre')].every(n => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= n.closest('.escena').getBoundingClientRect().right)`));
  await HT.captura('35-telefono-simple.png');
  const pv2 = await HT.centro(`document.querySelector('.vista-sel [data-vista="completa"]')`);
  await toque(pt, 'touchStart', pv2.x, pv2.y); await toque(pt, 'touchEnd');
  await sleep(300);
  ok('teléfono: COMPLETA vuelve a los paneles', await pt.ev(`document.body.dataset.vista === 'completa'`));
  ok('teléfono: cero errores de consola', pt.errores.length === 0, pt.errores.join(' | '));
  ok('teléfono: cero avisos internos de la botonera', pt.logs.filter(l => l.startsWith('[warning]') && l.includes('[botonera]')).length === 0);
  pt.cerrar();

  // ═══ Modo sin servidor (GitHub Pages): la botonera arma su sala en el navegador ═══
  console.log('\n── Sin servidor (?sinservidor) ──');
  const ps = await chrome.pagina(`${base}/control.html?sinservidor`, { anchoP: 1600, altoP: 1000 });
  await ps.esperar('window.botonera && botonera.S.conectado && botonera.S.configLlego', 15000);
  await sleep(800);
  ok('sin servidor: conecta con la sala local, sin salida avisa «Modo sin servidor»',
    await ps.ev(`document.querySelector('.aviso.error')?.textContent.includes('Modo sin servidor')`));
  await ps.ev(`botonera.ctx.cambiar('saltos.colorSnare', '#123456')`);
  await sleep(300);
  // (El optimismo ya lo pone en S.config: se mira lo que guardó la sala local en el navegador.)
  ok('sin servidor: un cambio de config (color del snare) queda guardado por la sala local', await ps.ev(`(() => {
    const k = Object.keys(localStorage).find(x => x.startsWith('itba.config:')); return !!k && JSON.parse(localStorage.getItem(k)).saltos.colorSnare === '#123456'; })()`));
  ok('sin servidor: cero errores de consola', ps.errores.length === 0, ps.errores.join(' | '));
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
