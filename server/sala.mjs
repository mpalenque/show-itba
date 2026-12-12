import { WebSocketServer } from 'ws';
import { networkInterfaces } from 'node:os';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DEFECTO, IDS_ESCENA, esObjeto, mezclar, normalizar } from '../src/comun/config.js';

// LA SALA: el relé entre la SALIDA (la página que va a la pantalla: visuales, sonido, cámara) y las
// BOTONERAS (control.html, en la Mac o en otro dispositivo de la misma red).
//
// Vive dentro del servidor de Vite (plugin), en `/ws`: el show es UN proceso y UN puerto (5190).
//
//   botonera → sala → salida   : escena, accion, rtc (señalización de la llamada capturada)
//   salida → sala → botoneras  : estado (10 Hz), vision, miniatura, miniatura-llamada, evento,
//                                dispositivos, rtc
//   sala → todos               : hola { id }, config { config } (la configuración completa)
//   sala → salida              : controles { n }, restaurar { estado } (al reconectar)
//   sala → botoneras           : salida { viva }, archivos { elementos, audio }, red { urls }
//
// La CONFIGURACIÓN la guarda la sala en config.local.json: la botonera manda { t:'config', cambios }
// (un objeto parcial), la sala lo mezcla, lo guarda y reparte la configuración completa a todos.
// El ESTADO EN VIVO lo tiene la salida; la sala guarda la última foto para mostrarla en una botonera
// que se conecta tarde y para devolvérsela a una salida que se recargó (`restaurar`).

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVO_CONFIG = join(RAIZ, 'config.local.json');
const DESDE_CONTROL = new Set(['escena', 'accion']);
const DESDE_SALIDA = new Set(['estado', 'vision', 'miniatura', 'miniatura-llamada', 'evento', 'dispositivos']);
const EXT_ELEMENTO = /\.(jpe?g|png|webp|gif|avif|mp4|webm|mov|m4v)$/i;
const EXT_AUDIO = /\.(wav|mp3|ogg|m4a|aac|flac)$/i;

export function crearSala({ puerto = 5190, log = console.log, cerrarOtros = false } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });
  let config = cargarConfig(log);
  let ultimoEstado = null;       // la última foto de estado de la salida
  let persistente = null;        // lo que una salida recargada necesita para retomar la escena
  let persistenteHora = 0;
  let dispositivos = null;
  let siguienteId = 1;
  let guardarTimer = 0;

  const enviar = (c, mensaje) => {
    if (c.readyState !== 1) return;
    // Un cliente que no lee (pestaña dormida, iPad bloqueado) no puede trabar a los demás.
    if (c.bufferedAmount > 2 * 1024 * 1024) { c.terminate(); return; }
    c.send(typeof mensaje === 'string' ? mensaje : JSON.stringify(mensaje));
  };
  const clientes = rol => [...wss.clients].filter(c => c.rol === rol && c.readyState === 1);
  const a = (rol, mensaje) => {
    const texto = typeof mensaje === 'string' ? mensaje : JSON.stringify(mensaje);
    for (const c of clientes(rol)) {
      // Las miniaturas se saltean si ese cliente está atrasado: llegan otras enseguida.
      if ((mensaje?.t === 'miniatura' || texto.startsWith('{"t":"miniatura')) && c.bufferedAmount > 256 * 1024) continue;
      enviar(c, texto);
    }
  };
  const aTodos = m => { a('salida', m); a('control', m); };
  const publicarPresencia = () => {
    a('salida', { t: 'controles', n: clientes('control').length });
    a('control', { t: 'salida', viva: clientes('salida').length > 0, n: clientes('salida').length });
  };

  const guardar = () => {
    clearTimeout(guardarTimer);
    guardarTimer = setTimeout(() => {
      try {
        const tmp = ARCHIVO_CONFIG + '.tmp';
        writeFileSync(tmp, JSON.stringify(config, null, 2));
        renameSync(tmp, ARCHIVO_CONFIG);
      } catch (e) { log('[itba] no pude guardar config.local.json:', e.message); }
    }, 300);
  };

  const archivos = () => ({ t: 'archivos', elementos: listar('elementos', EXT_ELEMENTO), audio: listar('audio', EXT_AUDIO) });

  wss.on('connection', (c, req) => {
    const url = new URL(req.url, 'http://sala');
    c.rol = url.searchParams.get('rol') === 'salida' ? 'salida' : 'control';
    c.id = `${c.rol === 'salida' ? 's' : 'c'}${siguienteId++}`;
    c.vivo = true;
    c.on('pong', () => { c.vivo = true; });
    c.on('error', () => c.terminate());

    enviar(c, { t: 'hola', id: c.id, rol: c.rol });
    enviar(c, { t: 'config', config });

    if (c.rol === 'salida') {
      // Una salida recargada retoma la escena en la que estaba, si la foto es de hace menos de 5 min
      // (una recarga de emergencia tarda segundos). Una salida abierta horas después (del ensayo a la
      // función, con el servidor andando) arranca en negro.
      if (persistente && persistente.escena !== '0' && Date.now() - persistenteHora < 5 * 60 * 1000) enviar(c, { t: 'restaurar', estado: persistente });
      log(`[itba] salida conectada (${c.id})`);
    } else {
      enviar(c, { t: 'red', urls: direcciones(puerto) });
      enviar(c, archivos());
      if (ultimoEstado) enviar(c, ultimoEstado);
      if (dispositivos) enviar(c, dispositivos);
    }
    publicarPresencia();

    c.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!esObjeto(m) || typeof m.t !== 'string') return;
      if (m.t === 'ping') { enviar(c, { t: 'pong' }); return; }

      // ── Señalización de la llamada (WebRTC) ──
      if (m.t === 'rtc') {
        const salida = { ...m, de: c.id };
        if (c.rol === 'control') { a('salida', salida); return; }
        for (const k of clientes('control')) if (!m.para || m.para === k.id) enviar(k, salida);
        return;
      }

      if (c.rol === 'control') {
        if (m.t === 'config' && esObjeto(m.cambios)) {
          config = normalizar(mezclar(config, m.cambios));
          guardar();
          aTodos({ t: 'config', config });
          return;
        }
        if (m.t === 'config-reset') {
          // Vuelve a los valores por defecto una sección (o todo, sin sección).
          const seccion = typeof m.seccion === 'string' ? m.seccion : '';
          if (seccion && seccion in CONFIG_DEFECTO) config = normalizar({ ...config, [seccion]: CONFIG_DEFECTO[seccion] });
          else if (!seccion) config = normalizar({});
          guardar();
          aTodos({ t: 'config', config });
          return;
        }
        if (m.t === 'archivos') { enviar(c, archivos()); return; }
        if (!DESDE_CONTROL.has(m.t)) return;
        if (m.t === 'escena' && !IDS_ESCENA.includes(m.id)) return;
        if (m.t === 'escena') log(`[itba] escena ${m.id}`);
        a('salida', { ...m, de: c.id });
        return;
      }

      // Desde la salida.
      if (!DESDE_SALIDA.has(m.t)) return;
      if (m.t === 'estado') {
        ultimoEstado = m;
        if (esObjeto(m.persistente)) { persistente = m.persistente; persistenteHora = Date.now(); }
      } else if (m.t === 'dispositivos') dispositivos = m;
      a('control', m);
    });

    c.on('close', () => {
      if (c.rol === 'salida') log(`[itba] salida desconectada (${c.id})`);
      publicarPresencia();
    });
  });

  // Safari / Chrome pueden dejar un socket "abierto" sin red; el ping lo detecta y lo cierra.
  const latido = setInterval(() => {
    for (const c of wss.clients) {
      if (!c.vivo) { c.terminate(); continue; }
      c.vivo = false;
      try { c.ping(); } catch { c.terminate(); }
    }
  }, 5000);

  const upgrade = (req, socket, head) => {
    if (new URL(req.url, 'http://sala').pathname !== '/ws') {
      // Modo show (WebSocket de Vite apagado): el cliente de Vite que igual viene en las páginas
      // intenta conectarse y nadie le contesta. Ese intento colgado ocupa el único handshake que
      // Chrome permite a la vez por servidor, y el /ws de la sala queda esperando ~4 min. Se cierra
      // al instante: el cliente de Vite se rinde (sin recargar nada) y la sala conecta enseguida.
      if (cerrarOtros) socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  };

  const cerrar = () => {
    clearInterval(latido);
    clearTimeout(guardarTimer);
    for (const c of wss.clients) c.terminate();
    wss.close();
  };
  const usarPuerto = p => { if (Number.isInteger(p)) puerto = p; };

  // Para el lanzador: ¿hay una salida conectada? (si la hay, abre sólo la botonera).
  const resumen = () => ({ salidas: clientes('salida').length, controles: clientes('control').length });

  return { wss, upgrade, cerrar, usarPuerto, resumen, urls: () => direcciones(puerto), config: () => config };
}

function cargarConfig(log) {
  try {
    if (existsSync(ARCHIVO_CONFIG)) return normalizar(JSON.parse(readFileSync(ARCHIVO_CONFIG, 'utf8')));
  } catch (e) {
    log(`[itba] config.local.json ilegible (${e.message}): uso los valores por defecto y lo guardo aparte`);
    try { renameSync(ARCHIVO_CONFIG, ARCHIVO_CONFIG + '.roto-' + Date.now()); } catch { /* nada */ }
  }
  return normalizar({});
}

function listar(carpeta, ext) {
  const dir = join(RAIZ, 'public', carpeta);
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    return readdirSync(dir).filter(f => ext.test(f) && !f.startsWith('.')).sort();
  } catch { return []; }
}

// Las direcciones por las que otra máquina de la red llega a esta Mac (para abrir la botonera desde
// un iPad o un teléfono). Primero Wi-Fi/cable (en0, en1…).
export function direcciones(puerto) {
  const lista = [];
  for (const [nombre, dirs] of Object.entries(networkInterfaces())) {
    for (const d of dirs ?? []) {
      if (d.family === 'IPv4' && !d.internal) lista.push({ nombre, url: `http://${d.address}:${puerto}/control.html` });
    }
  }
  const orden = n => (n === 'en0' ? 0 : n.startsWith('en') ? 1 : n.startsWith('bridge') ? 3 : 2);
  return lista.sort((x, y) => orden(x.nombre) - orden(y.nombre) || x.nombre.localeCompare(y.nombre)).map(d => d.url);
}

// Plugin de Vite: engancha la sala al servidor de desarrollo y al de preview.
export function salaPlugin({ puerto = 5190 } = {}) {
  let sala = null;
  const enganchar = server => {
    if (!server.httpServer) return;
    // GET /sala/estado → { salidas, controles, show } (show = servidor en modo show, sin recarga automática).
    const modoShow = server.config?.server?.ws === false;
    sala = crearSala({ puerto, cerrarOtros: modoShow });
    server.httpServer.on('upgrade', sala.upgrade);
    server.middlewares.use('/sala/estado', (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ ...sala.resumen(), show: modoShow }));
    });
    server.httpServer.once('listening', () => {
      puerto = server.httpServer.address()?.port ?? puerto;
      sala.usarPuerto(puerto);
      console.log('\n  [itba] SALIDA (pantalla):  http://localhost:' + puerto + '/');
      console.log('  [itba] BOTONERA:          http://localhost:' + puerto + '/control.html');
      for (const u of sala.urls()) console.log('  [itba] botonera en la red: ' + u);
      console.log('');
    });
    server.httpServer.once('close', () => sala?.cerrar());
  };
  return { name: 'itba-sala', configureServer: enganchar, configurePreviewServer: enganchar };
}
