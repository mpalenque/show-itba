// Chrome sin ventana manejado por el protocolo de DevTools, para las pruebas (sin Puppeteer).
//
//   import { abrirChrome } from './cdp.mjs';
//   const chrome = await abrirChrome({ camara: 'tools/medios/escenario.y4m', ancho: 1600, alto: 900 });
//   const p = await chrome.pagina('http://localhost:5190/');      // ventana nueva (no pestaña de fondo)
//   await p.esperar('window.itba?.listo === true', 20000);
//   const v = await p.ev('1 + 1');                                 // devuelve el valor
//   await p.captura('capturas/x.png');
//   p.errores  → excepciones y console.error de la página;  p.logs → todo el console
//   await chrome.cerrar();
//
// camara: un .y4m o .mjpeg que Chrome usa como cámara falsa ("fake_device_0"), en bucle.
// Con camara: null igual hay una cámara falsa (patrón de prueba de Chrome).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import WebSocket from 'ws';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

async function conectar(wsUrl) {
  const s = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
  await new Promise((r, x) => { s.once('open', r); s.once('error', x); });
  let n = 0;
  const pend = new Map();
  const errores = [], logs = [];
  s.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? { __error: m.error }); pend.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errores.push(d.exception?.description ?? d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const texto = m.params.args.map(a => a.value ?? a.description ?? '').join(' ');
      logs.push(`[${m.params.type}] ${texto}`);
      if (m.params.type === 'error') errores.push(texto);
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      logs.push(`[log-error] ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    }
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++n; pend.set(i, r); s.send(JSON.stringify({ id: i, method, params })); });
  return { s, send, errores, logs };
}

export async function abrirChrome({ camara = null, ancho = 1600, alto = 900, headless = true, extra = [] } = {}) {
  const perfil = mkdtempSync(join(tmpdir(), 'itba-prueba-'));
  const flags = [
    headless ? '--headless=new' : '', '--remote-debugging-port=0', `--user-data-dir=${perfil}`,
    '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    camara ? `--use-file-for-fake-video-capture=${resolve(camara)}` : '',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    `--window-size=${ancho},${alto}`, ...extra, 'about:blank',
  ].filter(Boolean);
  const proc = spawn(CHROME, flags, { stdio: 'ignore' });
  const archivo = join(perfil, 'DevToolsActivePort');
  let puerto = 0;
  for (let i = 0; i < 300 && !puerto; i++) {
    if (existsSync(archivo)) puerto = Number(readFileSync(archivo, 'utf8').split('\n')[0]) || 0;
    if (!puerto) await sleep(100);
  }
  if (!puerto) { proc.kill(); throw new Error('Chrome no arrancó'); }
  const version = await (await fetch(`http://127.0.0.1:${puerto}/json/version`)).json();
  const navegador = await conectar(version.webSocketDebuggerUrl);
  const paginas = [];

  // antes: código que corre en la página ANTES que el suyo en cada carga (Page.addScriptToEvaluateOnNewDocument),
  // p. ej. un navigator.requestMIDIAccess falso.
  async function pagina(url, { anchoP = ancho, altoP = alto, permisos = ['videoCapture', 'audioCapture', 'midi'], antes = null } = {}) {
    // Ventana nueva, no pestaña: una pestaña de fondo deja de dibujar.
    const { targetId } = await navegador.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const c = await conectar(`ws://127.0.0.1:${puerto}/devtools/page/${targetId}`);
    await c.send('Runtime.enable'); await c.send('Page.enable'); await c.send('Log.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: anchoP, height: altoP, deviceScaleFactor: 1, mobile: false });
    try { await navegador.send('Browser.grantPermissions', { origin: new URL(url).origin, permissions: permisos }); } catch { /* nada */ }
    if (antes) await c.send('Page.addScriptToEvaluateOnNewDocument', { source: antes });
    await c.send('Page.navigate', { url });
    const ev = async (expr, { esperarPromesa = true } = {}) => {
      const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: esperarPromesa });
      if (r?.exceptionDetails) throw new Error(`ev: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r?.result?.value;
    };
    const p = {
      targetId, errores: c.errores, logs: c.logs, send: c.send, ev,
      async esperar(expr, ms = 15000) {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          try { if (await ev(`!!(${expr})`)) return true; } catch { /* todavía no */ }
          await sleep(100);
        }
        throw new Error(`timeout esperando: ${expr}`);
      },
      async captura(ruta) {
        const r = await c.send('Page.captureScreenshot', { format: 'png' });
        if (!r?.data) throw new Error('captura falló');
        mkdirSync(dirname(ruta), { recursive: true });
        writeFileSync(ruta, Buffer.from(r.data, 'base64'));
        return ruta;
      },
      cerrar: () => { try { c.s.close(); } catch { /* nada */ } },
    };
    paginas.push(p);
    return p;
  }

  return {
    puerto, pagina,
    async cerrar() {
      for (const p of paginas) p.cerrar();
      try { navegador.s.close(); } catch { /* nada */ }
      proc.kill();
      await sleep(300);
      try { rmSync(perfil, { recursive: true, force: true }); } catch { /* Chrome todavía lo suelta */ }
    },
  };
}

// Un cliente de la sala por WebSocket (como una botonera o una salida falsa) para las pruebas.
export async function clienteSala(rol = 'control', base = 'http://localhost:5190') {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?rol=${rol}`);
  const recibidos = [];
  const oyentes = new Set();
  ws.on('message', raw => { const m = JSON.parse(raw); recibidos.push(m); for (const f of oyentes) f(m); });
  await new Promise((r, x) => { ws.once('open', r); ws.once('error', x); });
  return {
    recibidos,
    enviar: m => ws.send(JSON.stringify(m)),
    ultimo: t => [...recibidos].reverse().find(m => m.t === t),
    esperar: (pred, ms = 10000) => new Promise((r, x) => {
      const ya = recibidos.find(pred); if (ya) return r(ya);
      const f = m => { if (pred(m)) { oyentes.delete(f); clearTimeout(to); r(m); } };
      const to = setTimeout(() => { oyentes.delete(f); x(new Error('timeout esperando mensaje')); }, ms);
      oyentes.add(f);
    }),
    cerrar: () => ws.close(),
  };
}
