// LA CONFIGURACIÓN DEL SHOW: todo lo ajustable, con su valor por defecto.
//
// La guarda el servidor en `config.local.json` (al lado de package.json) y la reparte a la salida y a
// las botoneras: un ajuste hecho en la botonera sobrevive a recargar páginas, reiniciar el servidor o
// cambiar de navegador. Este archivo lo importan el servidor (Node) y las dos páginas: no puede usar
// nada del navegador.
//
// Convenciones de coordenadas (en TODO el proyecto, salvo donde se diga):
//   · imagen de cámara, video de la llamada y pantalla: x 0 = izquierda → 1 = derecha,
//     y 0 = arriba → 1 = abajo, normalizadas.
//   · horizontal.altura es la excepción: 0 = abajo, 1 = arriba (es una "altura").

export const ESCENAS = [
  { id: '0', nombre: 'Negro', tecla: '0', detalle: 'Todo a negro y silencio (previa / pánico)' },
  { id: '1', nombre: 'Horizontal', tecla: '1', detalle: 'Línea blanca y negra que filtra el grave. Sin personas.' },
  { id: '2', nombre: 'Persona 1', tecla: '2', detalle: 'La primera persona entra (por izquierda o derecha) y despliega un elemento' },
  { id: '3', nombre: 'Persona 2', tecla: '3', detalle: 'La segunda persona cambia el fondo a otro elemento' },
  { id: '4a', nombre: 'Saltos', tecla: '4', detalle: 'Al caer de un salto: izquierda = bombo · derecha = snare · flash invertido' },
  { id: '4b', nombre: 'Llamada', tecla: '5', detalle: 'Aparece la llamada; la mano de quien llama = shaker' },
];
export const IDS_ESCENA = ESCENAS.map(e => e.id);

// version: sube cuando cambian valores por defecto que una configuración guardada vieja tiene que
// soltar (ver migrar más abajo).
export const VERSION_CONFIG = 2;

export const CONFIG_DEFECTO = {
  version: VERSION_CONFIG,
  camara: {
    deviceId: '',            // '' = la cámara por defecto
    ancho: 1280, alto: 720, fps: 30,
    espejo: false,           // invierte izquierda/derecha de la imagen ANTES de todo lo demás
    modelo: 'yolo11n-pose',  // 'yolo11n-pose' (rápido) | 'yolo11s-pose' (más preciso, más lento)
    confianza: 0.35,         // confianza mínima de una persona (0..1)
    // Calibración: qué x de la imagen de la cámara (ya espejada) cae en el borde izquierdo y en el
    // derecho de la pantalla. Lo que queda fuera da xPantalla < 0 o > 1.
    xIzq: 0.0, xDer: 1.0,
    pisoMin: 0.0,            // sólo cuentan personas con los pies (y) por debajo de esta línea (0 = no filtra)
    alturaMin: 0.12,         // alto mínimo de la caja de una persona (fracción del alto de la imagen)
  },
  costura: {
    desfase: 0.0,            // dónde va la línea respecto de la persona (fracción de pantalla; negativo = atrás)
    soloAvanza: false,       // true = la línea nunca retrocede; false = va y viene con la persona
    velocidadMax: 4,         // anchos de pantalla por segundo (tope: casi sin límite)
    suavizado: 0.05,         // segundos (constante de tiempo con la que sigue a la persona: chico = pegada)
    completarDesde: 0.92,    // cuando la persona llega a este punto del otro lado, la línea termina sola
    barridoSeg: 5,           // duración del barrido automático (botón de respaldo)
    // Aspecto del borde (ver render): ondulación, ancho de la zona donde los dos contenidos se funden,
    // fuerza del desplazamiento, cuánto se mezclan (fusión), intensidad de la línea fina y su grosor.
    amplitud: 0.03, ancho: 0.14, desplazamiento: 0.09, fusion: 0.7, linea: 0.8, grosor: 0.8,
  },
  escenas: {
    e2: { elemento: 0 },     // qué elemento despliega la persona 1
    e3: { elemento: 1 },     // qué elemento despliega la persona 2
    e4a: { bombo: 2, snare: 3 }, // qué elemento asoma en cada golpe de salto
    // Nivel del grave al entrar a cada escena (0..1, multiplicado por audio.grave).
    grave: { '0': 0, '1': 1, '2': 1, '3': 1, '4a': 0, '4b': 0 },
  },
  // Los 4 elementos. archivo: '' = el visual generado (placeholder); si no, un archivo de
  // public/elementos/ (jpg, png, webp, mp4, webm, mov). Si el archivo falla se usa el generado.
  elementos: [
    { nombre: 'Fuego', archivo: '' },
    { nombre: 'Agua', archivo: '' },
    { nombre: 'Tierra', archivo: '' },
    { nombre: 'Aire', archivo: '' },
  ],
  horizontal: {
    modo: 'auto',            // 'auto' (deriva sola) | 'manual' (la mueve el fader de la botonera)
    altura: 0.5,             // 0 = abajo, 1 = arriba (manual)
    velocidad: 0.06,         // qué tan rápido deriva en auto
    grosor: 0.006,           // fracción del alto de la pantalla
    estilo: 'linea',         // 'linea' (línea blanca sobre negro) | 'horizonte' (blanco arriba, negro abajo)
    corteMin: 45,            // Hz del filtro con la línea abajo de todo
    corteMax: 2400,          // Hz del filtro con la línea arriba de todo
    resonancia: 7,           // Q del filtro
  },
  saltos: {
    activo: true,
    en4b: true,              // los saltos siguen sonando durante la llamada
    umbral: 0.07,            // cuánto se elevan los pies, en fracción del alto del cuerpo
    disparo: 'caida',        // 'caida' (suena al aterrizar) | 'despegue' (al subir)
    flashMs: 90,             // flash invertido de la pantalla con cada golpe (ms; 0 = sin flash)
    ranura: false,           // además, abrir una ranura con otro elemento (el efecto anterior)
    enfriamiento: 0.3,       // segundos mínimos entre dos golpes de la misma persona
    division: 0.5,           // x de pantalla que separa bombo (izquierda) de snare (derecha)
    invertir: false,         // true = bombo a la derecha, snare a la izquierda
  },
  shaker: {
    activo: true,
    modo: 'mano',            // 'mano' (MediaPipe Hands) | 'movimiento' (cualquier movimiento en el video)
    sensibilidad: 1.0,       // 0.3 (hay que sacudir fuerte) .. 3 (cualquier gesto suena)
  },
  llamada: {
    fuente: 'rtc',           // 'rtc' (ventana capturada desde la botonera) | 'dispositivo' (cámara/captura) | 'archivo'
    deviceId: '',            // para 'dispositivo'
    archivo: '',             // para 'archivo': nombre en public/elementos/ o URL
    recorte: { l: 0, r: 0, t: 0, b: 0 }, // fracción a recortar de cada borde del video
    espejo: false,
    alto: 0.78,              // alto de la ventana de la llamada (fracción de la pantalla)
    cy: 0.45,                // centro vertical (0 arriba, 1 abajo)
  },
  audio: {
    salidaId: '',            // dispositivo de salida de audio ('' = el del sistema)
    master: 0.9,
    grave: 0.8, bombo: 1.0, snare: 0.9, shaker: 0.8, ring: 0.5,
    midiSalida: '',          // '' = sin MIDI; si no, el nombre/id de la salida (p. ej. IAC)
    midiCanal: 10,
    notas: { bombo: 36, snare: 38, shaker: 82 },
  },
  render: {
    escala: 1.0,             // resolución interna respecto de la ventana (0.5..1)
    grano: 0.06,
  },
};

// ── Ayudas (puras, sin navegador) ──────────────────────────────────────────────────────────────

export const esObjeto = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const clonar = v => JSON.parse(JSON.stringify(v));

// Mezcla profunda: los objetos se mezclan, los arrays y los valores se reemplazan. No muta.
export function mezclar(base, cambios) {
  if (!esObjeto(cambios)) return clonar(base);
  const out = clonar(base);
  for (const [k, v] of Object.entries(cambios)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = esObjeto(v) && esObjeto(out[k]) ? mezclar(out[k], v) : clonar(v);
  }
  return out;
}

// La configuración completa a partir de lo guardado: lo guardado sobre los valores por defecto, y
// sólo las claves que existen en los valores por defecto (así un archivo viejo no mete basura). Los
// valores de tipo equivocado se descartan.
export function normalizar(guardado) {
  return podar(CONFIG_DEFECTO, mezclar(CONFIG_DEFECTO, migrar(guardado)));
}

// Una configuración guardada con una versión vieja suelta los valores cuyo comportamiento cambió (y
// toma los nuevos por defecto); el resto de los ajustes se conserva.
function migrar(guardado) {
  if (!esObjeto(guardado)) return guardado;
  const v = Number.isFinite(guardado.version) ? guardado.version : 1;
  if (v >= VERSION_CONFIG) return guardado;
  const g = clonar(guardado);
  if (v < 2) {
    // 2026-12-12: la línea va y viene con la persona (antes sólo avanzaba), más pegada; borde que funde
    // los contenidos; los saltos suenan al caer.
    if (esObjeto(g.costura)) for (const k of ['soloAvanza', 'velocidadMax', 'suavizado', 'completarDesde', 'ancho', 'desplazamiento', 'linea', 'grosor']) delete g.costura[k];
    if (esObjeto(g.saltos)) delete g.saltos.disparo;
  }
  g.version = VERSION_CONFIG;
  return g;
}

function podar(def, val) {
  if (esObjeto(def)) {
    const out = {};
    // Mapas de claves libres (escenas.grave) aceptan las claves de los valores por defecto.
    for (const k of Object.keys(def)) out[k] = podar(def[k], esObjeto(val) ? val[k] : undefined);
    return out;
  }
  if (Array.isArray(def)) {
    if (!Array.isArray(val)) return clonar(def);
    // elementos: siempre 4, cada uno con nombre y archivo.
    return def.map((d, i) => podar(d, val[i]));
  }
  if (typeof def === 'number') return Number.isFinite(val) ? val : def;
  if (typeof def === 'boolean') return typeof val === 'boolean' ? val : def;
  if (typeof def === 'string') return typeof val === 'string' ? val : def;
  return val === undefined ? def : val;
}

export function leerRuta(obj, ruta) {
  return ruta.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// Un cambio puntual expresado como ruta ('camara.espejo') → objeto parcial ({ camara: { espejo } }).
export function cambioDeRuta(ruta, valor) {
  const partes = ruta.split('.');
  const raiz = {};
  let o = raiz;
  partes.forEach((p, i) => { o[p] = i === partes.length - 1 ? valor : {}; o = o[p]; });
  return raiz;
}
