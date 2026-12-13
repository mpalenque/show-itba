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
  { id: '1', nombre: 'Línea', tecla: '1', detalle: 'Se despliega la línea blanca con el pad grave. El fader (MIDI o el de acá) la sube y la baja y cambia el tono' },
  { id: '2', nombre: 'Entrada', tecla: '2', detalle: 'Se prepara la entrada (la línea se va). Quien entra primero trae el agua desde su lado; el segundo, el fuego desde el suyo; al cruzarse se mezclan' },
  { id: '3', nombre: 'Saltos', tecla: '3', detalle: 'Al caer de un salto: izquierda = bombo + flash · derecha = snare + flash de otro color' },
  { id: '4', nombre: 'Llamada', tecla: '4', detalle: 'Suena el teléfono y aparece la llamada en el medio; la mano de quien llama = maracas. Los saltos siguen' },
  { id: '5', nombre: 'Final', tecla: '5', detalle: 'La imagen se quiebra y entra una interferencia que crece hasta el apagón total' },
  { id: '6', nombre: 'Dibujo', tecla: '6', detalle: 'Peces del mar: lo que dibujan en el iPad aparece en la pantalla y nada' },
];
export const IDS_ESCENA = ESCENAS.map(e => e.id);

// version: sube cuando cambian valores por defecto que una configuración guardada vieja tiene que
// soltar (ver migrar más abajo).
export const VERSION_CONFIG = 3;

// Asignaciones MIDI: '' (sin asignar) o 'cc:<canal 1-16>:<número 0-127>' / 'nota:<canal>:<número>'.
export const RE_MIDI = /^(cc|nota):([1-9]|1[0-6]):([0-9]|[1-9][0-9]|1[01][0-9]|12[0-7])$/;
// Colores: '#rrggbb'.
export const RE_COLOR = /^#[0-9a-fA-F]{6}$/;

export const CONFIG_DEFECTO = {
  version: VERSION_CONFIG,
  camara: {
    deviceId: '',            // '' = la cámara por defecto
    ancho: 1280, alto: 720, fps: 30,
    espejo: false,           // invierte izquierda/derecha de la imagen ANTES de todo lo demás (la cámara
                             // mira a la pantalla desde el público: sin espejo)
    modelo: 'yolo11n-pose',  // 'yolo11n-pose' (rápido) | 'yolo11s-pose' (más preciso, más lento)
    confianza: 0.35,         // confianza mínima de una persona (0..1)
    // Calibración: dónde cae la PANTALLA en la imagen de la cámara (ya espejada). x de sus bordes
    // izquierdo y derecho (lo que queda fuera da xPantalla < 0 o > 1) e y de sus bordes de arriba y de
    // abajo (sólo se usa para saber qué parte de la imagen es la ventana de la llamada).
    xIzq: 0.0, xDer: 1.0,
    yArriba: 0.0, yAbajo: 1.0,
    pisoMin: 0.0,            // sólo cuentan personas con los pies (y) por debajo de esta línea (0 = no filtra)
    alturaMin: 0.12,         // alto mínimo de la caja de una persona (fracción del alto de la imagen)
    // La cámara mira a la pantalla: con la llamada abierta, la persona que se ve ADENTRO de la ventana
    // de la llamada no cuenta (no camina, no salta).
    ignorarLlamada: true,
    exposicion: 'auto',      // 'auto' | 'fija' (traba la exposición: la pantalla LED cambia mucho de brillo)
  },
  // Escena 1: la línea horizontal y su pad grave.
  horizontal: {
    modo: 'manual',          // 'manual' (la mueve el fader: MIDI o botonera) | 'auto' (deriva sola)
    altura: 0.5,             // 0 = abajo, 1 = arriba (donde arranca)
    suavizado: 0.04,         // s: cuánto tarda la línea en alcanzar al fader (chico = pegada)
    velocidad: 0.06,         // qué tan rápido deriva en auto
    grosor: 0.006,           // fracción del alto de la pantalla
    estilo: 'linea',         // 'linea' (línea blanca sobre negro) | 'horizonte' (blanco arriba, negro abajo)
    despliegueSeg: 1.6,      // s que tarda la línea en desplegarse desde el centro (y en replegarse al irse)
    tonoMin: 41.2,           // Hz del pad con la línea abajo de todo (Mi 1: muy grave)
    tonoMax: 164.8,          // Hz con la línea arriba de todo (Mi 3: dos octavas más)
    corteMin: 90,            // Hz del filtro del pad con la línea abajo de todo
    corteMax: 2400,          // Hz con la línea arriba de todo
    resonancia: 4,           // dB que sobresale el filtro en el corte
  },
  // Escena 2: los dos territorios. Quien entra primero trae `primero` desde el lado por donde entra;
  // quien entra después, `segundo` desde el suyo. Donde se superponen se ven los dos mezclados.
  entrada: {
    primero: 1,              // elemento (0..3) de quien entra primero (1 = Agua)
    segundo: 0,              // elemento de quien entra segundo (0 = Fuego)
    lineaSeVa: 'apretar',    // 'apretar' (al apretar 2 la línea y el pad se van) | 'entrada' (quedan hasta que entra alguien)
    contacto: 0.1,           // dos bordes a menos de esto (fracción de pantalla) se juntan en una sola línea
    mezclaDesde: 0.25,       // cuando lo superpuesto supera este ancho, la mezcla termina sola a toda la pantalla
    mezclaSeg: 2.5,          // s que tarda la mezcla en llegar a toda la pantalla
    silencioSeg: 6,          // s desde que se mezclan hasta el silencio (el vapor sube y se apaga todo)
    bordeSnap: 0.06,         // a menos de esto del borde de enfrente, el territorio llega hasta el borde
    pasoSeg: 4,              // s de cada PASO AUTO (ESPACIO): el respaldo si la cámara falla
  },
  // Borde entre contenidos (todos los de la escena 2) y cómo sigue a la persona.
  costura: {
    desfase: 0.05,           // dónde va el borde respecto de la persona, hacia adelante (fracción de pantalla)
    velocidadMax: 4,         // anchos de pantalla por segundo (tope: casi sin límite)
    suavizado: 0.05,         // s (constante de tiempo con la que sigue a la persona: chico = pegada)
    // Aspecto: ondulación, ancho de la zona donde se funden, fuerza del desplazamiento, cuánto se
    // mezclan (fusión), intensidad de la línea fina y su grosor.
    amplitud: 0.03, ancho: 0.14, desplazamiento: 0.09, fusion: 0.7, linea: 0.8, grosor: 0.8,
  },
  escenas: {
    // Nivel del pad grave al entrar a cada escena (0..1, multiplicado por audio.grave).
    grave: { '0': 0, '1': 1, '2': 0, '3': 0, '4': 0, '5': 0, '6': 0 },
    ranura: { bombo: 2, snare: 3 },   // qué elemento asoma en la ranura de cada golpe (si saltos.ranura)
  },
  // Los 4 elementos. archivo: '' = el visual generado (placeholder); si no, un archivo de
  // public/elementos/ (jpg, png, webp, mp4, webm, mov). Si el archivo falla se usa el generado.
  elementos: [
    { nombre: 'Fuego', archivo: 'fuego.mp4' },   // los videos que hizo el equipo (public/elementos/)
    { nombre: 'Agua', archivo: 'agua.mp4' },
    { nombre: 'Tierra', archivo: '' },
    { nombre: 'Aire', archivo: '' },
  ],
  saltos: {
    activo: true,
    trasMezcla: true,        // en la escena 2, una vez mezclados, los saltos ya suenan (sin apretar 3)
    enLlamada: true,         // los saltos siguen sonando durante la llamada (y el final)
    umbral: 0.07,            // cuánto se elevan los pies, en fracción del alto del cuerpo
    disparo: 'caida',        // 'caida' (suena al aterrizar) | 'despegue' (al subir)
    flashMs: 90,             // flash de la pantalla con cada golpe (ms; 0 = sin flash)
    colorBombo: '#ffffff',   // color del flash del bombo (blanco = el negativo de la pantalla)
    colorSnare: '#ff2a2a',   // color del flash del snare (el negativo teñido de este color)
    ranura: false,           // además, abrir una ranura con otro elemento (escenas.ranura)
    enfriamiento: 0.3,       // segundos mínimos entre dos golpes de la misma persona
    division: 0.5,           // x de pantalla que separa bombo (izquierda) de snare (derecha)
    invertir: false,         // true = bombo a la derecha, snare a la izquierda
  },
  shaker: {                  // las maracas de quien llama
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
    ringSeg: 4,              // s que suena el teléfono al apretar 4 antes de que aparezca (0 = aparece ya)
  },
  final: {
    seg: 10,                 // s desde que se aprieta 5 hasta el apagón total
    intensidad: 1,           // cuánto se rompe la imagen (0.3 .. 1.5)
  },
  audio: {
    salidaId: '',            // dispositivo de salida de audio ('' = el del sistema)
    master: 0.9,
    grave: 0.8,              // el pad de la escena 1
    agua: 0.8, fuego: 0.8, tierra: 0.8, aire: 0.8,   // el sonido de cada elemento en la escena 2
    vapor: 0.8,              // donde se mezclan (el agua apagando el fuego)
    bombo: 1.0, snare: 0.9, shaker: 0.8, ring: 0.5,
    interferencia: 0.8,      // la del final
    peces: 0.8,              // la música de los peces (escena 6): cada bicho dibujado suena
    midiSalida: '',          // '' = sin MIDI; si no, el nombre/id de la salida (p. ej. IAC)
    midiCanal: 10,
    notas: { bombo: 36, snare: 38, shaker: 82 },
  },
  // El controlador MIDI (entrada). Asignaciones: ver RE_MIDI.
  midi: {
    entrada: '',             // '' = todas las entradas; si no, id o nombre de una
    fader: '',               // el fader de la línea ('' = cualquier fader/perilla, CC de cualquier canal)
    invertirFader: false,    // true = fader arriba → línea abajo
    escenas: { '0': '', '1': '', '2': '', '3': '', '4': '', '5': '', '6': '' },   // botón para cada escena
  },
  // Escena 6: los peces que se dibujan en el iPad (la herramienta de la muestra).
  peces: {
    brillo: 1,               // resplandor de los bichos de luz (0 = sin resplandor, sólo las líneas; 1 = como la muestra)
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
  return validar(podar(CONFIG_DEFECTO, mezclar(CONFIG_DEFECTO, migrar(guardado))));
}

// Los textos con formato (colores, asignaciones MIDI) que no lo cumplen vuelven al valor por defecto.
function validar(c) {
  for (const k of ['colorBombo', 'colorSnare']) if (!RE_COLOR.test(c.saltos[k])) c.saltos[k] = CONFIG_DEFECTO.saltos[k];
  if (c.midi.fader && !RE_MIDI.test(c.midi.fader)) c.midi.fader = '';
  for (const id of Object.keys(c.midi.escenas)) if (c.midi.escenas[id] && !RE_MIDI.test(c.midi.escenas[id])) c.midi.escenas[id] = '';
  return c;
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
  if (v < 3) {
    // 2026-12-13, la escaleta: escenas 0–5 (las ids 4a/4b ya no existen: los niveles por escena
    // vuelven a los de fábrica), agua y fuego como territorios en la escena 2, el pad de la línea
    // con tono, la línea arranca quieta (manual) y el borde va un poco adelante de la persona.
    delete g.escenas;
    if (esObjeto(g.saltos) && typeof g.saltos.en4b === 'boolean') g.saltos.enLlamada = g.saltos.en4b;
    if (esObjeto(g.saltos)) delete g.saltos.en4b;
    if (esObjeto(g.costura)) delete g.costura.desfase;
    if (esObjeto(g.horizontal)) for (const k of ['modo', 'corteMin', 'resonancia']) delete g.horizontal[k];
    // Fuego y Agua tienen ahora los videos del equipo: un elemento que seguía en el generado ('') los toma.
    if (Array.isArray(g.elementos)) {
      g.elementos.forEach((el, i) => {
        if (esObjeto(el) && el.archivo === '' && CONFIG_DEFECTO.elementos[i]?.archivo) el.archivo = CONFIG_DEFECTO.elementos[i].archivo;
      });
    }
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
