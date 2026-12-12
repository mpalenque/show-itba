// LA BOTONERA (control.html): lo que Manuel usa en vivo para disparar las escenas y ajustar el show.
//
// La verdad la tiene la SALIDA (la página de la pantalla): acá sólo se muestran sus mensajes
// ('estado' 10 veces por segundo, 'vision', miniaturas, eventos) y se le mandan órdenes ('escena',
// 'accion') y cambios de configuración ('config', que guarda la sala y reparte a todos). Lo que se
// resalta sale del estado; al tocar algo se marca enseguida (optimista) hasta que el estado confirma.
//
// Anda igual en la Mac (mouse y teclado) y en un iPad (táctil): los paneles se reparten en 3, 2 o 1
// columnas según el ancho.
import { ESCENAS, clonar, cambioDeRuta, leerRuta, mezclar, normalizar } from '../comun/config.js';
import { Enlace } from '../comun/Enlace.js';
import { h, ahora, apretar } from './ui.js';
import { CapturaLlamada } from './captura.js';
import {
  cabecera, panelHorizontal, panelCostura, panelSaltos, panelLlamada, panelCamara, panelElementos, panelAudio, panelSistema,
} from './paneles.js';

const INTERVALO_ENVIO = 100;       // ms: los deslizadores mandan ~10 veces por segundo mientras se arrastran
const VIDA_ESTADO = 2500;          // ms sin 'estado' → la salida se da por muda
const VIDA_VISION = 1500;          // ms sin 'vision' → no se dibujan personas viejas
const VIDA_MINIATURA = 2500;

// ── Estado de la botonera ────────────────────────────────────────────────────────────────────────
const S = {
  config: normalizar({}),          // hasta que llegue la de la sala, los valores por defecto
  configLlego: false,
  conectado: false,
  id: null,
  salida: { viva: false, n: 0 },
  estado: null, estadoT: -Infinity,
  vision: null, visionT: -Infinity,
  mini: { img: null, t: -Infinity, n: 0 },
  miniLl: { img: null, t: -Infinity, n: 0 },
  dispositivos: { camaras: [], audio: [], midi: [] },
  archivos: { elementos: [], audio: [] },
  red: [],
  pendienteLocal: null,            // { id, t }: escena tocada que la salida todavía no confirmó
  fijando: null,                   // 'xIzq' | 'xDer' | null: el próximo click en la cámara fija ese borde
  hoverX: null,
  registro: [],
  enviados: 0,
};

// ── Eventos internos ─────────────────────────────────────────────────────────────────────────────
const oyentes = new Map();
const on = (ev, fn) => { if (!oyentes.has(ev)) oyentes.set(ev, []); oyentes.get(ev).push(fn); };
function emitir(ev, dato) {
  for (const fn of oyentes.get(ev) ?? []) {
    try { fn(dato); } catch (e) { console.warn(`[botonera] ${ev}:`, e); }
  }
}

// ── Lienzos (se dibujan en el bucle, sólo si algo cambió) ────────────────────────────────────────
const lienzos = [];
const sucio = () => { for (const l of lienzos) l.sucio = true; };

// ── Enlace con la sala ───────────────────────────────────────────────────────────────────────────
const enlace = new Enlace({
  rol: 'control',
  alMensaje: m => { try { recibir(m); } catch (e) { console.warn('[botonera] mensaje', m?.t, e); } },
  alConectar: () => { S.conectado = true; log('info', 'Conectada al servidor'); emitir('conexion'); },
  alCaer: () => {
    S.conectado = false;
    S.salida = { viva: false, n: 0 };
    log('error', 'Se perdió la conexión con el servidor');
    emitir('conexion'); emitir('salida'); emitir('estado'); emitir('vision'); sucio();
  },
});

const captura = new CapturaLlamada({
  enviar: m => enlace.enviar(m),
  alCambiar: () => emitir('captura'),
});

function recibir(m) {
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'hola':
      S.id = m.id ?? null;
      captura.setId(S.id);
      break;
    case 'config':
      if (m.config && typeof m.config === 'object') {
        S.config = normalizar(m.config);
        S.configLlego = true;
        aplicarConfig();
      }
      break;
    case 'salida': {
      const antes = S.salida.viva;
      S.salida = { viva: !!m.viva, n: Number.isFinite(m.n) ? m.n : (m.viva ? 1 : 0) };
      if (antes !== S.salida.viva) log(S.salida.viva ? 'info' : 'error', S.salida.viva ? 'La salida se conectó' : 'La salida se desconectó');
      emitir('salida'); emitir('estado'); sucio();
      break;
    }
    case 'estado':
      S.estado = m;
      S.estadoT = ahora();
      confirmarEscena();
      emitir('estado');
      actualizarPaneles();
      sucio();
      break;
    case 'vision':
      S.vision = m;
      S.visionT = ahora();
      emitir('vision');
      sucio();
      break;
    case 'miniatura': cargarImagen('mini', m.img, 'miniatura'); break;
    case 'miniatura-llamada': cargarImagen('miniLl', m.img, 'miniLl'); break;
    case 'evento': alEvento(m); break;
    case 'dispositivos':
      S.dispositivos = {
        camaras: Array.isArray(m.camaras) ? m.camaras : [],
        audio: Array.isArray(m.audio) ? m.audio : [],
        midi: Array.isArray(m.midi) ? m.midi : [],
      };
      emitir('dispositivos');
      break;
    case 'archivos':
      S.archivos = { elementos: Array.isArray(m.elementos) ? m.elementos : [], audio: Array.isArray(m.audio) ? m.audio : [] };
      emitir('archivos');
      break;
    case 'red':
      S.red = Array.isArray(m.urls) ? m.urls : [];
      emitir('red');
      break;
    case 'rtc': captura.mensaje(m); break;
    default: break;
  }
}

// Las miniaturas llegan como dataURL JPEG: se decodifican aparte y se dibujan en el canvas junto con
// lo que ve la visión. Si llegan dos seguidas y la primera termina de decodificar después, se
// descarta (no se vuelve atrás en el tiempo).
const pedidas = { mini: 0, miniLl: 0 };
function cargarImagen(clave, data, evento) {
  if (typeof data !== 'string' || !data.startsWith('data:image/')) return;
  const n = ++pedidas[clave];
  const img = new Image();
  img.onload = () => {
    if (n < S[clave].n) return;
    S[clave] = { img, t: ahora(), n };
    emitir(evento, img);
    sucio();
  };
  img.onerror = () => { /* una miniatura rota se saltea: viene otra enseguida */ };
  img.src = data;
}

const TIPOS_GOLPE = new Set(['bombo', 'snare', 'shaker']);
function alEvento(m) {
  const tipo = typeof m.tipo === 'string' ? m.tipo : 'aviso';
  const texto = typeof m.texto === 'string' ? m.texto : tipo;
  log(tipo, texto);
  if (TIPOS_GOLPE.has(tipo)) for (const p of pads[tipo] ?? []) p.destellar(Number.isFinite(m.fuerza) ? m.fuerza : 1);
  if (tipo === 'error') avisar(texto, 'error');
  else if (tipo === 'aviso') avisar(texto, 'aviso');
}

// ── Mandar cosas ─────────────────────────────────────────────────────────────────────────────────
// Ritmo: mientras se arrastra, como mucho un envío cada INTERVALO_ENVIO por clave; el último valor
// siempre sale (al soltar, inmediato).
const ritmos = new Map();
function conRitmo(clave, final, fn) {
  let r = ritmos.get(clave);
  if (!r) { r = { t: -Infinity, timer: 0, fn: null }; ritmos.set(clave, r); }
  r.fn = fn;
  const t = ahora();
  if (final || t - r.t >= INTERVALO_ENVIO) {
    clearTimeout(r.timer); r.timer = 0; r.t = t;
    fn();
    return;
  }
  if (!r.timer) {
    r.timer = setTimeout(() => { r.timer = 0; r.t = ahora(); try { r.fn?.(); } catch (e) { console.warn('[botonera] envío', e); } }, INTERVALO_ENVIO - (t - r.t));
  }
}

function enviar(m) {
  const ok = enlace.enviar(m);
  if (ok) S.enviados++;
  else avisar('Sin conexión con el servidor: no se mandó.', 'error');
  return ok;
}

// Un cambio de configuración por ruta ('camara.espejo'). La sala REEMPLAZA los arrays (no los mezcla):
// si la ruta pasa por uno (elementos.2.nombre) se manda el array entero con ese cambio.
function cambiosPara(ruta, valor) {
  const partes = ruta.split('.');
  let o = S.config;
  for (let i = 0; i < partes.length - 1; i++) {
    o = o?.[partes[i]];
    if (Array.isArray(o)) {
      const arr = clonar(o);
      let d = arr;
      for (let j = i + 1; j < partes.length - 1; j++) d = d?.[partes[j]];
      if (d == null || typeof d !== 'object') return null;
      d[partes[partes.length - 1]] = valor;
      return cambioDeRuta(partes.slice(0, i + 1).join('.'), arr);
    }
  }
  return cambioDeRuta(ruta, valor);
}

function mandarCambios(cambios, origen = null) {
  if (!cambios) return false;
  if (!enviar({ t: 'config', cambios })) return false;
  // Optimista: los otros controles de la misma ruta (el grave está en dos paneles) se mueven ya; el
  // eco de la sala trae la configuración completa enseguida y la deja exacta.
  S.config = normalizar(mezclar(S.config, cambios));
  aplicarConfig(origen);
  return true;
}

function cambiar(ruta, valor, final = true, origen = null) {
  conRitmo(`config:${ruta}`, final, () => mandarCambios(cambiosPara(ruta, valor), origen));
}

function accion(a, extra = {}, { clave = null, final = true } = {}) {
  const mandar = () => {
    if (enviar({ t: 'accion', a, ...extra }) && !S.salida.viva) avisar('No hay salida conectada: nadie recibe la orden.', 'aviso');
  };
  if (clave) conRitmo(`accion:${clave}`, final, mandar);
  else mandar();
}

function escena(id) {
  S.pendienteLocal = { id, t: ahora() };
  if (enviar({ t: 'escena', id }) && !S.salida.viva) avisar('No hay salida conectada: la escena no cambia.', 'aviso');
  actualizarPaneles();
  cab.escenas.actualizar();
}

function confirmarEscena() {
  const p = S.pendienteLocal;
  if (!p) return;
  const e = S.estado;
  if (e?.escena === p.id || e?.pendiente === p.id) S.pendienteLocal = null;
}

function ring() {
  const on = !(ctx.ringActual?.() ?? false);
  ctx.ringLocal?.(on);
  accion('ring', { on });
}

// ── Configuración ↔ controles ────────────────────────────────────────────────────────────────────
const ligados = new Map();   // ruta → Set(control)
function ligar(ruta, control) {
  control.alCambiar = (v, final) => cambiar(ruta, v, final, control);
  control.alLiberar = () => control.setValor(leerRuta(S.config, ruta));
  if (!ligados.has(ruta)) ligados.set(ruta, new Set());
  ligados.get(ruta).add(control);
  control.setValor(leerRuta(S.config, ruta), true);
  return control;
}

// Pone la configuración en todos los controles, menos en el que se está tocando.
function aplicarConfig(excepto = null) {
  for (const [ruta, controles] of ligados) {
    const v = leerRuta(S.config, ruta);
    for (const c of controles) {
      if (c === excepto) continue;
      try { c.setValor(v); } catch (e) { console.warn('[botonera] setValor', ruta, e); }
    }
  }
  emitir('config', S.config);
  actualizarPaneles();
  sucio();
}

// ── Registro y avisos ────────────────────────────────────────────────────────────────────────────
function log(tipo, texto) {
  const item = { tipo, texto: String(texto ?? ''), hora: new Date().toLocaleTimeString('es-AR', { hour12: false }) };
  S.registro.unshift(item);
  if (S.registro.length > 40) S.registro.length = 40;
  emitir('registro', item);
}

const toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
let ultimoToast = { texto: '', t: -Infinity };
function avisar(texto, nivel = 'info') {
  if (texto === ultimoToast.texto && ahora() - ultimoToast.t < 3000) return;
  ultimoToast = { texto, t: ahora() };
  const t = h('div', { class: `toast ${nivel}` }, texto);
  toasts.append(t);
  while (toasts.childElementCount > 3) toasts.firstElementChild.remove();
  setTimeout(() => { t.classList.add('fuera'); setTimeout(() => t.remove(), 450); }, 4200);
}

// ── Contexto para los paneles ────────────────────────────────────────────────────────────────────
const pads = { bombo: [], snare: [], shaker: [] };
let timerFijar = 0;
const ctx = {
  S, captura, on,
  ligar, cambiar, accion, escena, ring, log, avisar,
  cambios: c => mandarCambios(c),
  reset: seccion => {
    if (enviar({ t: 'config-reset', ...(seccion ? { seccion } : {}) })) log('info', `Valores por defecto: ${seccion || 'TODO'}`);
  },
  pedirArchivos: () => { if (enviar({ t: 'archivos' })) avisar('Lista de archivos actualizada.', 'info'); },
  lienzo: l => { lienzos.push(l); return l; },
  pad: (tipo, p) => { (pads[tipo] ??= []).push(p); return p; },
  fijar: modo => {
    S.fijando = modo;
    S.hoverX = null;
    clearTimeout(timerFijar);
    if (modo) timerFijar = setTimeout(() => ctx.fijar(null), 20000);
    emitir('fijar');
  },
  estadoFresco: () => (S.estado && S.conectado && S.salida.viva && ahora() - S.estadoT < VIDA_ESTADO ? S.estado : null),
  personas: () => (S.conectado && ahora() - S.visionT < VIDA_VISION && Array.isArray(S.vision?.personas) ? S.vision.personas : []),
  manos: () => (S.conectado && ahora() - S.visionT < VIDA_VISION && Array.isArray(S.vision?.manos) ? S.vision.manos : []),
  fresco: clave => S.conectado && ahora() - (S[clave]?.t ?? -Infinity) < VIDA_MINIATURA,
  nombreCapa: capa => {
    const m = /^e([0-3])$/.exec(capa ?? '');
    if (m) return S.config.elementos?.[Number(m[1])]?.nombre || capa;
    return capa === 'horizontal' ? 'Horizontal' : 'Negro';
  },
};

// ── Armado de la página ──────────────────────────────────────────────────────────────────────────
const cab = cabecera(ctx);
const P = {
  horizontal: panelHorizontal(ctx),
  costura: panelCostura(ctx),
  saltos: panelSaltos(ctx),
  llamada: panelLlamada(ctx),
  camara: panelCamara(ctx),
  elementos: panelElementos(ctx),
  audio: panelAudio(ctx),
  sistema: panelSistema(ctx),
};

// Reparto en columnas según el ancho: en la Mac tres (lo de las escenas 1–3 | cámara y saltos |
// llamada y ajustes), en el iPad dos, en un teléfono una, en el orden del show.
const ORDEN = {
  3: [['horizontal', 'costura', 'elementos'], ['camara', 'saltos'], ['llamada', 'audio', 'sistema']],
  2: [['horizontal', 'costura', 'saltos', 'elementos'], ['camara', 'llamada', 'audio', 'sistema']],
  1: [['horizontal', 'costura', 'saltos', 'llamada', 'camara', 'elementos', 'audio', 'sistema']],
};
const columnas = h('main', { class: 'columnas' });
let nColumnas = 0;
function distribuir() {
  const ancho = document.documentElement.clientWidth || window.innerWidth;
  const n = ancho >= 1360 ? 3 : ancho >= 820 ? 2 : 1;
  if (n === nColumnas) return;
  nColumnas = n;
  columnas.dataset.columnas = String(n);
  columnas.replaceChildren(...ORDEN[n].map(lista => h('div', { class: 'columna' }, lista.map(k => P[k].el))));
  sucio();
}

function actualizarPaneles() {
  const e = ctx.estadoFresco();
  for (const p of Object.values(P)) {
    const si = !!p.activo?.(e, S.config);
    if (p.el.classList.contains('activo') !== si) p.el.classList.toggle('activo', si);
  }
}

const app = document.getElementById('app');
app.replaceChildren(cab.el, columnas, toasts);
distribuir();
addEventListener('resize', distribuir);
aplicarConfig();

// ── Teclado ──────────────────────────────────────────────────────────────────────────────────────
// Ignorado mientras se escribe en un campo y con modificadores (Cmd+R tiene que recargar, no sonar).
const ESCENA_TECLA = new Map(ESCENAS.map(e => [e.tecla, e.id]));
const TECLAS_ACCION = new Set(['b', 'n', 'm', 'r', 'a', 'c', ' ']);
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA'].includes(t.tagName))) return;
  if (e.key === 'Escape') { if (S.fijando) ctx.fijar(null); return; }
  const k = e.key.toLowerCase();
  const esAtajo = ESCENA_TECLA.has(e.key) || TECLAS_ACCION.has(k);
  // Un SELECT enfocado haría búsqueda por tipeo con la tecla (y cambiaría un ajuste sin querer):
  // los atajos ganan y el select suelta el foco.
  if (t instanceof HTMLSelectElement) {
    if (!esAtajo) return;
    e.preventDefault();
    t.blur();
  }
  // ESPACIO/Enter sobre un botón enfocado volverían a apretar el último botón tocado.
  if ((e.key === ' ' || e.key === 'Enter') && t instanceof HTMLButtonElement) e.preventDefault();
  if (e.repeat) return;
  const id = ESCENA_TECLA.get(e.key);
  if (id) { e.preventDefault(); apretar(cab.escenas.boton(id)); escena(id); return; }
  const golpe = { b: 'bombo', n: 'snare', m: 'shaker' }[k];
  if (golpe) { e.preventDefault(); pads[golpe][0]?.apretar(); accion('golpe', { s: golpe }); return; }
  switch (k) {
    case 'r': e.preventDefault(); apretar(document.querySelector('#panel-llamada .ring')); ring(); break;
    case 'a': e.preventDefault(); apretar(document.querySelector('#panel-llamada .atender')); accion('atender'); break;
    case 'c': e.preventDefault(); apretar(document.querySelector('#panel-llamada .colgar')); accion('colgar'); break;
    case ' ': e.preventDefault(); accion('barrido'); break;
    default: break;
  }
});

// ── Reloj de la botonera: frescura del estado, escena sin confirmar ─────────────────────────────
let frescoAntes = false, visionAntes = false;
setInterval(() => {
  try {
    const p = S.pendienteLocal;
    if (p && ahora() - p.t > 3000) {
      S.pendienteLocal = null;
      const msg = `La salida no confirmó la escena ${p.id.toUpperCase()}`;
      log('aviso', msg); avisar(msg, 'aviso');
    }
    const fresco = !!ctx.estadoFresco();
    if (fresco !== frescoAntes) { frescoAntes = fresco; emitir('estado'); actualizarPaneles(); sucio(); }
    const vision = ctx.personas().length > 0;
    if (vision !== visionAntes) { visionAntes = vision; emitir('vision'); sucio(); }
    // Las miniaturas que dejaron de llegar se atenúan.
    if (ahora() - S.mini.t > VIDA_MINIATURA && ahora() - S.mini.t < VIDA_MINIATURA + 600) sucio();
    if (ahora() - S.miniLl.t > VIDA_MINIATURA && ahora() - S.miniLl.t < VIDA_MINIATURA + 600) sucio();
    emitir('tic');
  } catch (e) { console.warn('[botonera] tic', e); }
}, 500);

// ── Bucle de dibujo ──────────────────────────────────────────────────────────────────────────────
let avisoDibujo = -Infinity;
function cuadro() {
  requestAnimationFrame(cuadro);
  for (const l of lienzos) {
    try { l.pintar(); } catch (e) {
      if (ahora() - avisoDibujo > 5000) { avisoDibujo = ahora(); console.warn('[botonera] dibujo', e); }
    }
  }
}
requestAnimationFrame(cuadro);

// ── Pantalla despierta (Mac / iPad con https), y no perder la llamada por un recargar sin querer ─
let candado = null;
async function pedirCandado() {
  try {
    if (candado || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
    candado = await navigator.wakeLock.request('screen');
    candado.addEventListener('release', () => { candado = null; });
  } catch { /* sin permiso o sin contexto seguro: no pasa nada */ }
}
document.addEventListener('visibilitychange', pedirCandado);
addEventListener('pointerdown', pedirCandado, { once: true });
pedirCandado();

addEventListener('beforeunload', e => {
  if (captura.capturando) { e.preventDefault(); e.returnValue = ''; }
});
addEventListener('pagehide', () => { if (captura.capturando) captura.detener(); });

// El módulo de la llamada se carga de entrada (si falta, el panel lo dice antes de que haga falta).
if (captura.disponible) captura.cargarModulo();

enlace.conectar();

// Para la consola y las pruebas.
window.botonera = { S, ctx, enlace, captura, paneles: P, get columnas() { return nColumnas; } };
