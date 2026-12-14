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
//   sala → salida              : controles { n }, restaurar { estado } (al reconectar),
//                                rol { principal, midi, n } (con varias salidas, ver crearSala)
//   sala → botoneras           : salida { viva, n, monitores }, archivos { elementos, audio }, red { urls }
//   salida → sala              : capacidad { midi, midiEstado } (si puede leer el controlador MIDI),
//                                midi-comando { m } (lo que mandó el MIDI → a las otras salidas),
//                                espejo { m } (principal → monitores: saltos, golpes de mano; su
//                                'vision' también les llega como espejo)
// Con varias salidas abiertas, sólo la PRINCIPAL le habla a la botonera y a los iPads.
//
// La CONFIGURACIÓN la guarda la sala en config.local.json: la botonera manda { t:'config', cambios }
// (un objeto parcial), la sala lo mezcla, lo guarda y reparte la configuración completa a todos.
// El ESTADO EN VIVO lo tiene la salida; la sala guarda la última foto para mostrarla en una botonera
// que se conecta tarde y para devolvérsela a una salida que se recargó (`restaurar`).

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVO_CONFIG = join(RAIZ, 'config.local.json');
const DESDE_CONTROL = new Set(['escena', 'accion']);
// Lo que puede mandar el iPad que dibuja (escena 6, public/ipad.html); a la salida le llega envuelto
// en { t: 'ipad', m } (así sus 'hola' no se confunden con los de la sala) y con `de` = su sesión.
const TIPOS_IPAD = new Set(['trazo', 'deshacer', 'borrar', 'soltar', 'dibujo', 'demo']);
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

  // VARIAS SALIDAS (la del show y uno o más monitores, en Chrome o Safari). La PRINCIPAL es la primera
  // que se conectó sin ?monitor (si sólo hay monitores, el más viejo): es la que suena, ve la cámara y
  // le habla a la botonera y a los iPads; a los monitores se les reenvía lo que ve ('espejo'). El MIDI
  // lo lee UNA: la principal si tiene; si no (Safari no tiene MIDI), la primera que sí. Cada salida
  // se entera de su rol con { t:'rol', principal, midi, n } (y de nuevo cuando cambia: si la principal
  // se cierra, la siguiente toma su lugar).
  let ultimoPrincipal = null;
  const salidasEnOrden = () => clientes('salida').sort((x, y) => x.orden - y.orden);
  // Entre las que no son ?monitor, Chrome antes que Safari: Chrome tiene MIDI y WebGPU (YOLO rápido) y
  // la cámara no se le corta; una Safari abierta para el proyector queda de monitor (mudo, sin barra).
  const principal = () => {
    const s = salidasEnOrden();
    return s.find(c => !c.monitor && c.chrome) ?? s.find(c => !c.monitor) ?? s.find(c => c.chrome) ?? s[0] ?? null;
  };
  const duenoMidi = () => { const P = principal(); return P?.midi ? P : (salidasEnOrden().find(c => c.midi) ?? P); };
  const publicarRoles = () => {
    const s = salidasEnOrden(), P = principal(), M = duenoMidi();
    for (const c of s) {
      const rol = { t: 'rol', principal: c === P, midi: c === M, n: s.length };
      const firma = JSON.stringify(rol);
      if (c.rolFirma !== firma) { c.rolFirma = firma; enviar(c, rol); }
    }
    if (P !== ultimoPrincipal) {
      if (P && ultimoPrincipal) log(`[itba] la salida principal ahora es ${P.id}${P.monitor ? ' (era monitor)' : ''}`);
      ultimoPrincipal = P;
    }
  };
  const aOtrasSalidas = (c, mensaje) => {
    const texto = typeof mensaje === 'string' ? mensaje : JSON.stringify(mensaje);
    for (const k of clientes('salida')) if (k !== c) enviar(k, texto);
  };

  const publicarPresencia = () => {
    const n = clientes('salida').length;
    a('salida', { t: 'controles', n: clientes('control').length });
    a('control', { t: 'salida', viva: n > 0, n, monitores: Math.max(0, n - 1) });
    a('ipad', { t: 'salida', viva: n > 0 });
    publicarRoles();
  };
  // Escena 6 (dibujo): lo último que dijo la salida para los iPads (un iPad que entra lo recibe ya).
  let pantallaPeces = { t: 'pantalla', aspecto: 16 / 9 };
  let estadoPeces = { t: 'estado', organismos: 0 };
  const publicarIpads = () => a('salida', { t: 'ipads', n: clientes('ipad').length });

  // Un iPad que dibuja: sólo habla de su dibujo (no recibe la config, el estado del show ni nada de la
  // botonera). Mismo protocolo que la sala de la muestra: la sesión la pone el iPad y sobrevive a la
  // reconexión; hasta que llega su `hola` se usa una provisoria.
  const conectarIpad = c => {
    c.sesion = `tmp-${c.id}`;
    enviar(c, pantallaPeces);
    enviar(c, estadoPeces);
    enviar(c, { t: 'salida', viva: clientes('salida').length > 0 });
    publicarIpads();
    log(`[itba] iPad de dibujo conectado (${c.id})`);
    c.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!esObjeto(m) || typeof m.t !== 'string') return;
      if (m.t === 'ping') { enviar(c, { t: 'pong', id: m.id }); return; }
      if (m.t === 'hola') {
        if (typeof m.sesion === 'string' && m.sesion.length <= 40) c.sesion = m.sesion;
        a('salida', { t: 'ipad', m: { t: 'hola', de: c.sesion } });
        return;
      }
      if (!TIPOS_IPAD.has(m.t)) return;
      a('salida', { t: 'ipad', m: { ...m, de: c.sesion } });
    });
    c.on('close', () => {
      publicarIpads();
      // Safari reconecta antes de que muera el socket viejo: si ya hay otro con la misma sesión, el iPad no se fue.
      const otro = clientes('ipad').some(k => k !== c && k.sesion === c.sesion);
      if (!otro) a('salida', { t: 'ipad', m: { t: 'ipad-fuera', de: c.sesion } });
    });
  };

  // La salida le habla a los iPads (escena 6): el aspecto de la pantalla, cuántos bichos hay, y avisos
  // para el iPad que dibujó ("Nació: Pez").
  const dePeces = p => {
    if (!esObjeto(p)) return;
    if (p.t === 'pantalla' && Number.isFinite(p.aspecto) && p.aspecto > 0.2 && p.aspecto < 8) {
      pantallaPeces = { t: 'pantalla', aspecto: p.aspecto };
      a('ipad', pantallaPeces);
    } else if (p.t === 'estado') {
      estadoPeces = { t: 'estado', organismos: Number(p.organismos) || 0 };
      a('ipad', estadoPeces);
    } else if (p.t === 'aviso' && typeof p.de === 'string') {
      const borrar = Array.isArray(p.borrar) ? p.borrar.filter(x => typeof x === 'string').slice(0, 300) : undefined;
      const aviso = JSON.stringify({ t: 'aviso', texto: String(p.texto ?? '').slice(0, 80),
        color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#9be7ff', borrar });
      for (const k of clientes('ipad')) if (k.sesion === p.de) enviar(k, aviso);
    }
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
    const rol = url.searchParams.get('rol');
    c.rol = rol === 'salida' ? 'salida' : rol === 'ipad' ? 'ipad' : 'control';
    c.orden = siguienteId;
    c.id = `${c.rol === 'salida' ? 's' : c.rol === 'ipad' ? 'i' : 'c'}${siguienteId++}`;
    c.monitor = c.rol === 'salida' && url.searchParams.get('monitor') === '1';
    c.chrome = /Chrome\//.test(String(req.headers['user-agent'] ?? ''));
    c.midi = false;                // si esta salida puede leer el controlador MIDI (lo dice con 'capacidad')
    c.midiEstado = null;
    c.vivo = true;
    c.on('pong', () => { c.vivo = true; });
    c.on('error', () => c.terminate());
    if (c.rol === 'ipad') { conectarIpad(c); return; }

    enviar(c, { t: 'hola', id: c.id, rol: c.rol });
    enviar(c, { t: 'config', config });

    if (c.rol === 'salida') {
      // Una salida recargada retoma la escena en la que estaba, si la foto es de hace menos de 5 min
      // (una recarga de emergencia tarda segundos). Una salida abierta horas después (del ensayo a la
      // función, con el servidor andando) arranca en negro.
      if (persistente && persistente.escena !== '0' && Date.now() - persistenteHora < 5 * 60 * 1000) enviar(c, { t: 'restaurar', estado: persistente });
      enviar(c, { t: 'ipads', n: clientes('ipad').length });
      log(`[itba] salida conectada (${c.id}${c.monitor ? ', monitor' : ''})`);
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
      if (m.t === 'capacidad') {
        c.midi = m.midi === true;
        c.midiEstado = esObjeto(m.midiEstado) ? m.midiEstado : null;
        publicarRoles();
        return;
      }
      const P = principal();
      // Lo que mandó el controlador MIDI (lo aplicó la salida que lo lee): a las demás salidas.
      if (m.t === 'midi-comando') {
        const cmd = m.m;
        if (c !== duenoMidi() || !esObjeto(cmd)) return;
        const vale = (cmd.t === 'escena' && IDS_ESCENA.includes(cmd.id)) || (cmd.t === 'accion' && cmd.a === 'altura');
        if (!vale) return;
        if (cmd.t === 'escena') log(`[itba] escena ${cmd.id} (MIDI)`);
        aOtrasSalidas(c, { ...cmd, de: c.id });
        return;
      }
      // De la principal a los monitores: saltos y golpes de mano (lo que ve la cámara va abajo).
      if (m.t === 'espejo') {
        if (c === P && esObjeto(m.m)) aOtrasSalidas(c, { t: 'espejo', m: m.m });
        return;
      }
      if (c !== P) {
        // Un monitor no le habla a la botonera ni a los iPads; sólo si es el que lee el MIDI le pasa
        // sus mensajes (para el monitor MIDI y APRENDER).
        if (m.t === 'evento' && m.tipo === 'midi' && c === duenoMidi()) a('control', m);
        return;
      }
      if (m.t === 'peces') { dePeces(m.m); return; }
      if (!DESDE_SALIDA.has(m.t)) return;
      if (m.t === 'estado') {
        // Si el MIDI lo lee otra salida (la principal no tiene: Safari), la botonera ve el de ésa.
        const M = duenoMidi();
        if (M && M !== c && M.midiEstado) m = { ...m, midi: { ...(esObjeto(m.midi) ? m.midi : {}), ...M.midiEstado, otraSalida: M.id } };
        ultimoEstado = m;
        if (esObjeto(m.persistente)) { persistente = m.persistente; persistenteHora = Date.now(); }
      } else if (m.t === 'dispositivos') dispositivos = m;
      else if (m.t === 'vision' && clientes('salida').length > 1) aOtrasSalidas(c, { t: 'espejo', m });
      a('control', m);
    });

    c.on('close', () => {
      if (c.rol === 'salida') log(`[itba] salida desconectada (${c.id}${c.monitor ? ', monitor' : ''})`);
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
  const resumen = () => ({ salidas: clientes('salida').length, controles: clientes('control').length, ipads: clientes('ipad').length, principal: principal()?.id ?? null, midi: duenoMidi()?.id ?? null });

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
      for (const u of sala.urls()) console.log('  [itba] botonera SIMPLE para el iPad: ' + u.replace(/control\.html$/, 'simple.html'));
      for (const u of sala.urls()) console.log('  [itba] iPad para DIBUJAR (escena 6): ' + u.replace(/control\.html$/, 'ipad.html'));
      console.log('');
    });
    server.httpServer.once('close', () => sala?.cerrar());
  };
  return { name: 'itba-sala', configureServer: enganchar, configurePreviewServer: enganchar };
}
