// Los paneles de la botonera. Cada uno arma su DOM con las piezas de ui.js, liga sus controles a
// rutas de la configuración (ctx.ligar) y se actualiza con lo que manda la salida (ctx.on('estado'),
// 'vision', 'midi', etc.). Ninguno habla directo con el WebSocket: todo pasa por ctx (ver main.js).
//
// Cada panel devuelve { el, activo(estado, config) → bool }: el panel de la escena en pantalla se
// resalta, para que en vivo el ojo vaya directo a lo que importa.
//
// En vivo nada se tiene que mover bajo el dedo: lo que cambia 10 veces por segundo (estados, chips,
// el monitor MIDI) va en filas de alto fijo, y los botones que cambian de texto tienen ancho fijo.
import { CONFIG_DEFECTO, ESCENAS, RE_MIDI } from '../comun/config.js';
import { SIN_SERVIDOR } from '../comun/modo.js';
import { PREFIJO, guardarArchivo } from '../comun/archivosLocales.js';
import {
  h, poner, clase, ahora, num, limitar, f2, f3, hz, seg, seg1, pct, veces, mmss, db, hzNota, nombreNota,
  Deslizador, FaderAltura, Interruptor, Segmentado, Selector, Numero, Texto, Medidor, Pad, Pastilla, Lienzo, ColorEntrada,
  boton, botonConfirmar, plegable, apretar,
} from './ui.js';
import {
  COLOR_ELEMENTO, COLOR_GOLPE, colorId, colorCapa, territoriosActivos,
  dibujarCamara, dibujarLlamada, dibujarPistaEntrada, dibujarPistaSaltos,
} from './dibujos.js';

// ── Rangos de los deslizadores (por ruta: el mismo valor puede aparecer en dos paneles) ──────────
const pantallasPorSeg = v => (Number.isFinite(v) ? `${v.toFixed(2)} p/s` : '—');
export const DESL = {
  'camara.confianza': { etiqueta: 'Confianza mín.', min: 0.1, max: 0.9, paso: 0.01, formato: f2, ayuda: 'Confianza mínima de YOLO para aceptar a una persona' },
  'camara.alturaMin': { etiqueta: 'Alto mínimo', min: 0, max: 0.6, paso: 0.01, formato: pct, ayuda: 'Descarta personas cuya caja mide menos que esto (fracción del alto de la imagen): gente lejos, público' },
  'camara.pisoMin': { etiqueta: 'Piso mínimo', min: 0, max: 1, paso: 0.005, formato: f3, ayuda: 'Sólo cuentan las personas con los pies por debajo de esta línea (0 = no filtra)' },
  'camara.xIzq': { etiqueta: 'Borde izq.', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'x de la imagen de la cámara que cae en el borde IZQUIERDO de la pantalla' },
  'camara.xDer': { etiqueta: 'Borde der.', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'x de la imagen de la cámara que cae en el borde DERECHO de la pantalla' },
  'camara.yArriba': { etiqueta: 'Borde arriba', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'y de la imagen de la cámara donde está el borde de ARRIBA de la pantalla (para ubicar la ventana de la llamada)' },
  'camara.yAbajo': { etiqueta: 'Borde abajo', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'y de la imagen de la cámara donde está el borde de ABAJO de la pantalla' },
  'horizontal.velocidad': { etiqueta: 'Velocidad auto', min: 0, max: 0.3, paso: 0.005, formato: f3, ayuda: 'Qué tan rápido deriva la línea en modo AUTO' },
  'horizontal.grosor': { etiqueta: 'Grosor', min: 0.001, max: 0.05, paso: 0.001, formato: f3, ayuda: 'Grosor de la línea (fracción del alto de la pantalla)' },
  'horizontal.suavizado': { etiqueta: 'Suavizado', min: 0, max: 0.5, paso: 0.005, formato: seg, ayuda: 'Cuánto tarda la línea (y el tono) en alcanzar al fader: chico = pegada' },
  'horizontal.despliegueSeg': { etiqueta: 'Despliegue', min: 0, max: 8, paso: 0.1, formato: seg1, ayuda: 'Cuánto tarda la línea en desplegarse desde el centro al apretar 1 (y en replegarse al apretar 2)' },
  'horizontal.tonoMin': { etiqueta: 'Tono abajo', min: 20, max: 220, paso: 0.1, log: true, formato: hzNota, valorAncho: true, ayuda: 'Nota del pad con la línea abajo de todo' },
  'horizontal.tonoMax': { etiqueta: 'Tono arriba', min: 40, max: 880, paso: 0.1, log: true, formato: hzNota, valorAncho: true, ayuda: 'Nota del pad con la línea arriba de todo' },
  'horizontal.corteMin': { etiqueta: 'Filtro abajo', min: 20, max: 1000, paso: 1, log: true, formato: hz, ayuda: 'Frecuencia del filtro del pad con la línea abajo de todo' },
  'horizontal.corteMax': { etiqueta: 'Filtro arriba', min: 200, max: 12000, paso: 10, log: true, formato: hz, ayuda: 'Frecuencia del filtro del pad con la línea arriba de todo' },
  'horizontal.resonancia': { etiqueta: 'Resonancia', min: 0, max: 18, paso: 0.5, formato: db, ayuda: 'Cuánto sobresale el filtro en el corte' },
  'entrada.contacto': { etiqueta: 'Contacto', min: 0, max: 0.3, paso: 0.005, formato: f3, ayuda: 'Dos bordes a menos de esto (fracción de pantalla) se juntan en una sola línea: la pantalla dividida' },
  'entrada.mezclaDesde': { etiqueta: 'Mezcla desde', min: 0.02, max: 0.8, paso: 0.01, formato: f2, ayuda: 'Cuando lo superpuesto supera este ancho, la mezcla termina sola a toda la pantalla' },
  'entrada.mezclaSeg': { etiqueta: 'Duración mezcla', min: 0.2, max: 10, paso: 0.1, formato: seg1, ayuda: 'Cuánto tarda la mezcla en llegar a toda la pantalla' },
  'entrada.silencioSeg': { etiqueta: 'Hasta el silencio', min: 1, max: 30, paso: 0.5, formato: seg1, ayuda: 'Segundos desde que se mezclan hasta el silencio (el vapor sube y se apaga todo)' },
  'entrada.bordeSnap': { etiqueta: 'Llega al borde', min: 0, max: 0.25, paso: 0.005, formato: f3, ayuda: 'A menos de esto del borde de enfrente, el territorio se completa hasta el borde' },
  'entrada.pasoSeg': { etiqueta: 'Duración paso', min: 0.5, max: 15, paso: 0.5, formato: seg1, ayuda: 'Cuánto tarda cada PASO AUTO (el respaldo si la cámara falla)' },
  'costura.desfase': { etiqueta: 'Desfase', min: -0.3, max: 0.3, paso: 0.005, formato: f3, centro: 0, ayuda: 'Dónde va el borde respecto de la persona, hacia adelante (negativo = atrás de ella)' },
  'costura.velocidadMax': { etiqueta: 'Velocidad máx.', min: 0.1, max: 6, paso: 0.05, formato: pantallasPorSeg, ayuda: 'Tope de velocidad de los bordes, en anchos de pantalla por segundo' },
  'costura.suavizado': { etiqueta: 'Suavizado', min: 0, max: 0.5, paso: 0.005, formato: seg, ayuda: 'Cuánto tarda el borde en alcanzar a la persona (chico = pegado a ella)' },
  'costura.amplitud': { etiqueta: 'Ondulación', min: 0, max: 0.15, paso: 0.001, formato: f3, ayuda: 'Cuánto ondulan los bordes a lo largo de su alto' },
  'costura.ancho': { etiqueta: 'Ancho fusión', min: 0.01, max: 0.4, paso: 0.005, formato: f3, ayuda: 'Ancho de la zona donde los dos contenidos se funden, a cada lado del borde' },
  'costura.desplazamiento': { etiqueta: 'Desplazamiento', min: 0, max: 0.3, paso: 0.002, formato: f3, ayuda: 'Fuerza del desplazamiento líquido cerca del borde' },
  'costura.fusion': { etiqueta: 'Fusión', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: 'Cuánto se meten los contenidos uno en el otro (0 = corte nítido)' },
  'costura.linea': { etiqueta: 'Línea', min: 0, max: 1, paso: 0.05, formato: f2, ayuda: 'Intensidad de la línea fina del borde (0 = sin línea)' },
  'costura.grosor': { etiqueta: 'Grosor línea', min: 0.2, max: 4, paso: 0.05, formato: veces },
  'saltos.umbral': { etiqueta: 'Umbral', min: 0.02, max: 0.3, paso: 0.005, formato: f3, ayuda: 'Cuánto se tienen que elevar los pies (fracción del alto del cuerpo) para contar como salto' },
  'saltos.enfriamiento': { etiqueta: 'Enfriamiento', min: 0.05, max: 1.5, paso: 0.01, formato: seg, ayuda: 'Tiempo mínimo entre dos golpes de la misma persona' },
  'saltos.flashMs': { etiqueta: 'Duración flash', min: 0, max: 400, paso: 10, formato: v => `${Math.round(v)} ms`, ayuda: 'Cuánto dura el flash de la pantalla con cada golpe (0 = sin flash)' },
  'saltos.division': { etiqueta: 'División', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: 'x de pantalla que separa el bombo (izquierda) del snare (derecha)' },
  'shaker.sensibilidad': { etiqueta: 'Sensibilidad', min: 0.3, max: 3, paso: 0.05, formato: f2, ayuda: '0.3 = hay que sacudir fuerte · 3 = cualquier gesto suena' },
  'llamada.recorte.l': { etiqueta: 'Recorte izq.', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.r': { etiqueta: 'Recorte der.', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.t': { etiqueta: 'Recorte arriba', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.b': { etiqueta: 'Recorte abajo', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.alto': { etiqueta: 'Alto ventana', min: 0.2, max: 1, paso: 0.01, formato: pct, ayuda: 'Alto de la ventana de la llamada en la pantalla' },
  'llamada.cy': { etiqueta: 'Centro vertical', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: '0 = arriba · 1 = abajo' },
  'llamada.ringSeg': { etiqueta: 'Ring antes', min: 0, max: 15, paso: 0.5, formato: seg1, ayuda: 'Cuánto suena el teléfono al apretar 4 antes de que aparezca la llamada (0 = aparece ya)' },
  'final.seg': { etiqueta: 'Duración', min: 2, max: 60, paso: 0.5, formato: seg1, ayuda: 'Desde que se aprieta 5 hasta el apagón total' },
  'final.intensidad': { etiqueta: 'Intensidad', min: 0.3, max: 1.5, paso: 0.05, formato: veces, ayuda: 'Cuánto se rompe la imagen' },
  'audio.master': { etiqueta: 'Master', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.grave': { etiqueta: 'Pad', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'Volumen del pad grave de la línea (escena 1)' },
  'audio.agua': { etiqueta: 'Agua', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'El agua corriendo (escena 2)' },
  'audio.fuego': { etiqueta: 'Fuego', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'La fogata (escena 2)' },
  'audio.tierra': { etiqueta: 'Tierra', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.aire': { etiqueta: 'Aire', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.vapor': { etiqueta: 'Vapor', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'El agua apagando el fuego, donde se mezclan' },
  'audio.bombo': { etiqueta: 'Bombo', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.snare': { etiqueta: 'Snare', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.shaker': { etiqueta: 'Maracas', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'Las maracas de quien llama' },
  'audio.ring': { etiqueta: 'Ring', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'Volumen del teléfono' },
  'audio.interferencia': { etiqueta: 'Interferencia', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'La interferencia del final (escena 5)' },
  'audio.peces': { etiqueta: 'Música', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'La música de los peces (escena 6): cada bicho dibujado suena' },
  'peces.brillo': { etiqueta: 'Resplandor', min: 0, max: 1.5, paso: 0.05, formato: pct, ayuda: 'El brillo difuso alrededor de los bichos de luz (como en la muestra). 0 = sin resplandor: sólo las líneas' },
  'render.escala': { etiqueta: 'Resolución', min: 0.5, max: 1, paso: 0.05, formato: pct, ayuda: 'Resolución interna del render respecto de la ventana (bajala si no llega a 60 fps)' },
  'render.grano': { etiqueta: 'Grano', min: 0, max: 0.3, paso: 0.005, formato: f3 },
};

const NOMBRE_SECCION = {
  camara: 'Cámara', horizontal: 'Línea (esc. 1)', entrada: 'Entrada (esc. 2)', costura: 'Bordes', escenas: 'Escenas',
  elementos: 'Elementos', saltos: 'Saltos', shaker: 'Maracas', llamada: 'Llamada', final: 'Final', audio: 'Audio',
  midi: 'MIDI (controlador)', peces: 'Dibujo (esc. 6)', render: 'Render',
};

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;
// Los sonidos de cada elemento (estado.sonido) por índice de elemento.
const SONIDO_ELEMENTO = ['fuego', 'agua', 'tierra', 'aire'];

// ── Ayudas comunes ────────────────────────────────────────────────────────────────────────────────

function panel({ id, titulo, chip = '', cuerpo, extra = null }) {
  return h('section', { class: 'panel', id: `panel-${id}` },
    h('header', { class: 'panel-cab' },
      h('h2', { class: 'panel-titulo' }, titulo),
      chip ? h('span', { class: 'chip-escena' }, chip) : null,
      h('span', { class: 'espacio' }),
      extra),
    cuerpo);
}
const sub = (texto, extra = null) => h('div', { class: 'sub' }, h('span', {}, texto), extra);
const nota = (texto, c = '') => h('p', { class: `nota ${c}` }, texto);

// Un chip que se rehace sólo si cambió (el estado llega 10 veces por segundo).
function ponerChip(el, nivel, texto, titulo = '') {
  const firma = `${nivel}|${texto}|${titulo}`;
  if (el.dataset.firma === firma) return;
  el.dataset.firma = firma;
  el.className = `chip ${nivel}${el.dataset.extra ? ` ${el.dataset.extra}` : ''}`;
  el.textContent = texto;
  el.title = titulo;
}
const chip = (extra = '') => { const c = h('span', { class: `chip ${extra}` }); c.dataset.extra = extra; return c; };

// Fábricas de controles ligados a una ruta de la configuración.
function fabricas(ctx) {
  return {
    desl: (ruta, extra = {}) => ctx.ligar(ruta, new Deslizador({ ...DESL[ruta], ...extra })),
    int: (ruta, etiqueta, extra = {}) => ctx.ligar(ruta, new Interruptor({ etiqueta, ...extra })),
    seg: (ruta, etiqueta, opciones, extra = {}) => ctx.ligar(ruta, new Segmentado({ etiqueta, opciones, ...extra })),
    // opciones: función que arma la lista (se reevalúa con cada config / archivos / dispositivos).
    sel: (ruta, etiqueta, opciones, extra = {}) => {
      const s = new Selector({ etiqueta, opciones: opciones(), ...extra });
      const refrescar = () => s.setOpciones(opciones());
      for (const ev of ['config', 'archivos', 'dispositivos', 'midi-entradas']) ctx.on(ev, refrescar);
      return ctx.ligar(ruta, s);
    },
  };
}

export function opcionesElementos(ctx) {
  return (ctx.S.config.elementos ?? []).map((e, i) => ({ valor: i, texto: `${i + 1} · ${e?.nombre || `Elemento ${i + 1}`}` }));
}

// 'cc:1:7' → 'CC 7 · CAN. 1'; 'nota:10:36' → 'NOTA 36 · CAN. 10' (cortito: va en un chip angosto; el
// nombre de la nota, en ayudaAsignacion, va en el tooltip).
export function textoAsignacion(a, vacio = 'SIN ASIGNAR') {
  const m = RE_MIDI.exec(a ?? '');
  if (!m) return vacio;
  const [, tipo, canal, n] = m;
  return `${tipo === 'cc' ? 'CC' : 'NOTA'} ${n} · CAN. ${canal}`;
}
// Si un mensaje MIDI mueve la línea, con la MISMA regla que la salida (MidiEntrada._interpretar): sólo
// un CC; el asignado al fader o, con el fader sin asignar, cualquier CC que no sea el botón de una
// escena (un botón CC asignado a una escena no mueve la línea).
export function ccMueveLinea(m, midi) {
  if (m?.tipo !== 'cc') return false;
  const a = `cc:${m.canal}:${m.num}`;
  if (midi?.fader) return midi.fader === a;
  return !Object.values(midi?.escenas ?? {}).includes(a);
}
const ayudaAsignacion = a => {
  const m = RE_MIDI.exec(a ?? '');
  if (!m) return '';
  return m[1] === 'cc' ? `Control (CC) ${m[3]}, canal ${m[2]}` : `Nota ${m[3]} (${nombreNota(Number(m[3]))}), canal ${m[2]}`;
};

// Si los saltos suenan ahora (la salida lo manda en estado.saltosActivos; si no, la misma regla acá).
function saltosSuenan(e, cfg) {
  if (typeof e?.saltosActivos === 'boolean') return e.saltosActivos;
  const s = cfg?.saltos ?? {};
  if (!e || !s.activo) return false;
  switch (e.escena) {
    case '2': return !!(e.entrada?.mezclado && s.trasMezcla);
    case '3': return true;
    case '4': return !!s.enLlamada;
    case '5': return !e.final?.apagado && !!s.enLlamada;
    default: return false;
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// CABECERA: marca, pastillas de estado, avisos grandes y la barra de escenas
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function cabecera(ctx) {
  const { S } = ctx;
  const P = {
    servidor: new Pastilla('SERVIDOR'), salida: new Pastilla('SALIDA'), audio: new Pastilla('AUDIO'), midi: new Pastilla('MIDI'),
    camara: new Pastilla('CÁMARA'), llamada: new Pastilla('LLAMADA'), manos: new Pastilla('MANOS'), render: new Pastilla('RENDER'),
  };
  const activar = h('button', { type: 'button', class: 'pas-boton', hidden: true }, 'ACTIVAR');
  activar.addEventListener('click', () => ctx.accion('audio'));
  P.audio.el.append(activar);
  const reloj = h('div', { class: 'reloj' });
  const avisos = h('div', { class: 'avisos' });
  let firmaAvisos = '';

  // SIMPLE / COMPLETA: la vista simple deja sólo las escenas, la cámara y la llamada (ver simple.js).
  const botonesVista = [['simple', 'SIMPLE', 'Sólo las escenas, la cámara en chico y la llamada'], ['completa', 'COMPLETA', 'Todos los paneles y ajustes']]
    .map(([v, texto, titulo]) => {
      const b = h('button', { type: 'button', 'data-vista': v, title: `${titulo} · tecla V` }, texto);
      b.addEventListener('click', () => ctx.ponerVista(v));
      return b;
    });
  const selVista = h('div', { class: 'vista-sel', role: 'group', 'aria-label': 'Vista de la botonera' }, botonesVista);
  ctx.on('vista', v => { for (const b of botonesVista) clase(b, 'activo', b.dataset.vista === v); });

  const escenas = barraEscenas(ctx);
  const el = h('header', { class: 'cabecera' },
    h('div', { class: 'barra' },
      h('div', { class: 'marca' }, 'ITBA', h('span', {}, '·'), 'BOTONERA'),
      h('div', { class: 'pastillas' }, Object.values(P).map(p => p.el)),
      selVista,
      reloj),
    // Las escenas van arriba de los avisos: cuando aparece un aviso los botones de escena NO se mueven.
    escenas.el,
    avisos);

  function actualizar() {
    const e = ctx.estadoFresco();
    poner(reloj, new Date().toLocaleTimeString('es-AR', { hour12: false }));

    P.servidor.set(S.conectado ? 'ok' : 'error', S.conectado ? '' : 'SIN CONEXIÓN', S.conectado ? `conectada como ${S.id ?? '?'}` : 'reintentando…');
    if (!S.conectado) P.salida.set('apagado', '?', 'sin servidor no se sabe');
    else if (!S.salida.viva) P.salida.set('error', 'NO ESTÁ', 'no hay ninguna salida conectada');
    // Varias salidas (la del show y monitores): una principal suena y ve la cámara; los monitores
    // muestran lo mismo, mudos (ver server/sala.mjs).
    else if (S.salida.n > 1) P.salida.set(e ? 'ok' : 'alerta', e ? `+${S.salida.n - 1} MONITOR` : 'MUDA',
      `${S.salida.n} salidas: una principal (suena, ve la cámara, lee el MIDI) y ${S.salida.n - 1} monitor${S.salida.n > 2 ? 'es' : ''} (muestran lo mismo, mudos)`);
    else P.salida.set(e ? 'ok' : 'alerta', e ? '' : 'MUDA', e ? 'conectada' : 'conectada pero no manda estado');

    // Audio
    const au = e?.audio;
    const est = au?.estado;
    if (!e) P.audio.set('apagado', '—');
    else if (est === 'running') P.audio.set(au.error ? 'alerta' : 'ok', au.error ? '!' : '', au.error ?? 'sonando');
    else if (est === 'suspended') P.audio.set('error', 'BLOQUEADO', 'hacé click en la ventana de la salida o tocá ACTIVAR');
    else if (est === 'closed') P.audio.set('error', 'CERRADO', au.error ?? '');
    else P.audio.set('alerta', 'SIN INICIAR', au?.error ?? '');
    // Sin servidor, ACTIVAR no puede destrabar el audio (Chrome exige el click en la ventana de la salida).
    activar.hidden = SIN_SERVIDOR || !(e && (est === 'suspended' || est === 'sin-iniciar'));

    // MIDI (el controlador del fader, conectado a la Mac de la salida)
    const [nm, tm, ttm] = textoPastillaMidi(e);
    P.midi.set(nm, tm, ttm);

    // Cámara
    const c = e?.camara;
    const [nc, tc, ttc] = textoCamara(c);
    P.camara.set(e ? nc : 'apagado', e ? tc : '—', ttc);

    // Llamada
    const ll = e?.llamada;
    if (!e || !ll) P.llamada.set('apagado', '—');
    else if (ll.conectada) P.llamada.set('ok', ll.ancho && ll.alto ? `${ll.ancho}×${ll.alto}` : 'OK', ll.detalle ?? '');
    else P.llamada.set(e.escena === '4' ? 'error' : 'apagado', 'SIN VIDEO', ll.detalle ?? '');

    // Manos
    const m = e?.manos;
    if (!e || !m) P.manos.set('apagado', '—');
    else if (m.modelo === 'error' || m.error) P.manos.set('error', 'ERROR', m.error ?? '');
    else if (m.modelo === 'ok' && m.aviso) P.manos.set('alerta', `${num(m.n)}`, `${m.aviso} · ${num(m.n)} mano(s) · modo ${m.modo ?? '?'}`);
    else if (m.modelo === 'ok') P.manos.set('ok', `${num(m.n)}`, `${num(m.n)} mano(s) · ${f1ms(m.ms)} · modo ${m.modo ?? '?'}`);
    else P.manos.set('alerta', m.modelo === 'cargando' ? 'CARGANDO' : (m.modelo ?? '…'), '');

    // Render
    const r = e?.render;
    if (!e || !r) P.render.set('apagado', '—');
    else {
      const fps = num(r.fps);
      P.render.set(fps >= 50 ? 'ok' : fps >= 28 ? 'alerta' : 'error', `${Math.round(fps)} fps`,
        `${f1ms(r.ms)} por cuadro · ${r.ancho ?? '?'}×${r.alto ?? '?'} px`);
    }

    // Avisos grandes (se rehacen sólo si cambian, así el botón ACTIVAR no se recrea bajo el dedo).
    const lista = [];
    const urlSalida = new URL('./', document.baseURI).href;
    if (!S.conectado) lista.push(['error', 'SIN CONEXIÓN CON EL SERVIDOR', 'Reintentando… ¿está abierto ABRIR ITBA.command (o npm run show) en la Mac?']);
    else if (!S.salida.viva) {
      lista.push(['error', 'LA SALIDA NO ESTÁ CONECTADA', SIN_SERVIDOR
        ? `Modo sin servidor: abrí ${urlSalida} en ESTE MISMO Chrome (otra ventana de este perfil). Desde otro equipo, otro perfil, incógnito u otro navegador no se conecta.`
        : `Abrí ${urlSalida} en el Chrome de la pantalla.`]);
    }
    else {
      if (!e) lista.push(['alerta', 'LA SALIDA NO MANDA ESTADO', `Hace ${Math.round((ahora() - S.estadoT) / 1000) || '?'} s. ¿Quedó en segundo plano o se colgó? Probá RECARGAR SALIDA (panel Sistema).`]);
      else if (est === 'suspended') {
        lista.push(['error', 'AUDIO BLOQUEADO: hacé click en la ventana de la salida', SIN_SERVIDOR
          ? 'Chrome sólo deja arrancar el sonido con un click en esa misma ventana.'
          : 'Si ACTIVAR no alcanza, hacé click en la ventana de la salida (el lanzador evita esto).', SIN_SERVIDOR ? null : 'audio']);
      }
      if (e?.render?.perdido) lista.push(['error', 'LA SALIDA PERDIÓ EL DIBUJO (GPU)', 'Se recupera sola en un momento; si no vuelve, RECARGAR SALIDA (panel Sistema).']);
      else if (est === 'closed') lista.push(['error', 'EL AUDIO SE CERRÓ', 'Recargá la salida.']);
    }
    const firma = JSON.stringify(lista);
    if (firma !== firmaAvisos) {
      firmaAvisos = firma;
      avisos.replaceChildren(...lista.map(([nivel, titulo, detalle, extra]) => h('div', { class: `aviso ${nivel}` },
        h('strong', {}, titulo), detalle ? h('span', {}, detalle) : null,
        extra === 'audio' ? boton('ACTIVAR AUDIO', () => ctx.accion('audio'), { clase: 'blanco' }) : null)));
    }
    escenas.actualizar();
  }
  ctx.on('estado', actualizar);
  ctx.on('salida', actualizar);
  ctx.on('conexion', actualizar);
  ctx.on('tic', actualizar);
  actualizar();
  return { el, escenas };
}

const f1ms = v => (Number.isFinite(v) ? `${v.toFixed(1)} ms` : '— ms');

function textoCamara(c) {
  if (!c) return ['apagado', '—', ''];
  if (c.camara === 'error') return ['error', 'ERROR', c.camaraError ?? 'no abre la cámara'];
  if (c.modelo === 'error') return ['error', 'MODELO', c.modeloError ?? 'no cargó el modelo'];
  if (c.camara !== 'ok') return ['alerta', 'INICIANDO', 'abriendo la cámara…'];
  if (c.modelo !== 'ok') return ['alerta', 'CARGANDO', 'cargando el modelo…'];
  const fps = num(c.fps);
  return [fps >= 12 ? 'ok' : 'alerta', `${Math.round(fps)} fps · ${Math.round(num(c.ms))} ms`, `${f1ms(c.ms)} por inferencia · ${c.backend ?? '?'} · ${c.ancho ?? '?'}×${c.alto ?? '?'}`];
}

// El permiso y las entradas MIDI tal como las ve la SALIDA (que es la que escucha al controlador).
function estadoPermisoMidi(e) {
  const m = e?.midi;
  if (!e || !m) return { nivel: 'apagado', corto: '—', largo: 'SIN DATOS', ayuda: 'La salida todavía no manda el estado del MIDI' };
  const n = Array.isArray(m.entradas) ? m.entradas.length : 0;
  switch (m.permiso) {
    case 'granted': return n
      ? { nivel: 'ok', corto: `${n}`, largo: `PERMISO OK · ${n} ENTRADA${n === 1 ? '' : 'S'}`, ayuda: m.entradas.map(x => x?.nombre || x?.id).join(' · ') }
      : { nivel: 'alerta', corto: 'SIN ENTRADAS', largo: 'PERMISO OK · SIN CONTROLADOR', ayuda: 'No hay ningún controlador MIDI conectado a la Mac de la salida' };
    case 'prompt': return { nivel: 'alerta', corto: 'SIN PERMISO', largo: 'FALTA EL PERMISO', ayuda: 'Tocá BUSCAR MIDI en la botonera de la Mac de la salida y aceptá el cartel de Chrome' };
    case 'denied': return { nivel: 'error', corto: 'BLOQUEADO', largo: 'MIDI BLOQUEADO', ayuda: 'Chrome bloqueó el MIDI: candado de la barra de direcciones › MIDI › Permitir, y BUSCAR MIDI' };
    case 'sin-midi': return { nivel: 'apagado', corto: 'NO HAY', largo: 'LA SALIDA NO TIENE MIDI', ayuda: 'El navegador de la salida no tiene Web MIDI (usá Chrome)' };
    default: return { nivel: 'apagado', corto: '?', largo: 'PERMISO ?', ayuda: '' };
  }
}
function textoPastillaMidi(e) {
  const p = estadoPermisoMidi(e);
  return [p.nivel, p.corto, p.ayuda];
}

// ── Barra de escenas ──────────────────────────────────────────────────────────────────────────────
function barraEscenas(ctx) {
  const { S } = ctx;
  const items = ESCENAS.map(e => {
    const estado = h('span', { class: 'esc-estado' });
    const tiempo = h('span', { class: 'esc-tiempo' });
    const b = h('button', { type: 'button', class: `escena esc-${e.id}`, 'data-id': e.id, title: `${e.detalle} · tecla ${e.tecla}` },
      h('div', { class: 'esc-arriba' }, h('span', { class: 'esc-num' }, e.id.toUpperCase()), h('kbd', { class: 'esc-tecla' }, e.tecla)),
      h('div', { class: 'esc-nombre' }, e.nombre.toUpperCase()),
      h('div', { class: 'esc-detalle' }, e.detalle),
      h('div', { class: 'esc-pie' }, estado, tiempo));
    b.addEventListener('click', () => ctx.escena(e.id));
    return { e, b, estado, tiempo };
  });
  const el = h('nav', { class: 'escenas', 'aria-label': 'Escenas' }, items.map(x => x.b));

  function actualizar() {
    const e = ctx.estadoFresco();
    const activa = S.estado?.escena ?? null;
    const espera = e?.pendiente ?? null;           // la salida espera algo antes de entrar (p. ej. el negro corto)
    const loc = S.pendienteLocal;
    for (const x of items) {
      const id = x.e.id;
      const esActiva = id === activa;
      const esperando = espera === id;
      const enviando = loc?.id === id && !esActiva && !esperando;
      clase(x.b, 'activa', esActiva);
      clase(x.b, 'dudosa', esActiva && !e);
      clase(x.b, 'pendiente', enviando || esperando);
      clase(x.b, 'apagon', esActiva && !!e?.final?.apagado);
      let txt = '';
      if (esActiva) {
        if (!e) txt = 'SIN CONFIRMAR';
        else if (id === '5' && e.final) txt = e.final.apagado ? 'APAGADO' : `QUIEBRE ${pct(limitar(num(e.final.progreso)))}`;
        else if (id === '4' && e.llamada?.ring && !e.llamada?.abierta) txt = 'SONANDO';
        else txt = 'EN PANTALLA';
      }
      else if (esperando) txt = 'EN ESPERA';
      else if (enviando) txt = 'ENVIANDO…';
      poner(x.estado, txt);
      // En la vista simple «EN PANTALLA» queda en el punto rojo (lo demás —SONANDO, QUIEBRE…— se lee).
      const normal = txt === 'EN PANTALLA' ? '1' : '';
      if (x.estado.dataset.normal !== normal) x.estado.dataset.normal = normal;
      poner(x.tiempo, esActiva && e ? mmss(num(e.escenaSeg, NaN)) : '');
    }
  }
  return { el, actualizar, boton: id => items.find(x => x.e.id === id)?.b };
}

// ── MIDI: aprender, monitor ───────────────────────────────────────────────────────────────────────
// APRENDER arma la ruta: el próximo mensaje MIDI que sirva (un CC para el fader; una nota o un CC
// apretado para una escena) queda asignado. Tocar otra vez o Esc cancela.
function botonAprender(ctx, ruta, armado = 'ESPERANDO…') {
  const b = boton('APRENDER', () => ctx.aprender(ctx.S.aprendiendo?.ruta === ruta ? null : ruta),
    { clase: 'chico aprender', titulo: 'El próximo mensaje MIDI que llegue queda asignado (Esc cancela)' });
  b.dataset.ruta = ruta;
  const txt = b.querySelector('.boton-txt');
  ctx.on('aprender', () => {
    const si = ctx.S.aprendiendo?.ruta === ruta;
    clase(b, 'armado', si);
    poner(txt, si ? armado : 'APRENDER');
  });
  return b;
}

function monitorMidi(ctx) {
  const txt = h('span', { class: 'mon-txt' });
  const rel = h('div', { class: 'mon-relleno' });
  const edad = h('span', { class: 'mon-edad' });
  const el = h('div', { class: 'fila monitor-midi' }, h('span', { class: 'etq' }, 'Último MIDI'),
    h('div', { class: 'mon-cuerpo' }, txt, h('div', { class: 'mon-barra' }, rel), edad));
  let ultimoF = -1;
  const pintar = () => {
    const m = ctx.S.midi.ultimo;
    clase(el, 'vacio', !m);
    if (!m) { poner(txt, 'todavía no llegó nada'); poner(edad, ''); return; }
    const a = `${m.tipo}:${m.canal}:${m.num}`;
    const cfg = ctx.S.config.midi ?? {};
    const usos = [];
    if (ccMueveLinea(m, cfg)) usos.push('LÍNEA');
    for (const [id, v] of Object.entries(cfg.escenas ?? {})) if (v === a) usos.push(`ESC. ${id}`);
    poner(txt, `${m.tipo === 'cc' ? `CC ${m.num}` : `NOTA ${m.num}`} · can. ${m.canal} = ${m.valor}${usos.length ? ` → ${usos.join(', ')}` : ''}`);
    const f = limitar(m.valor / 127);
    if (Math.abs(f - ultimoF) > 0.002) { ultimoF = f; rel.style.width = `${f * 100}%`; }
    const s = (ahora() - m.t) / 1000;
    poner(edad, s < 1 ? 'ahora' : s < 60 ? `hace ${Math.floor(s)} s` : `hace ${Math.floor(s / 60)} min`);
    clase(el, 'reciente', s < 0.6);
  };
  ctx.on('midi', pintar); ctx.on('tic', pintar); ctx.on('config', pintar);
  pintar();
  return { el };
}

// Pide el permiso de MIDI desde la botonera (el cartel sale acá y no en la pantalla del show; mismo
// origen y perfil que la salida, así que el permiso le sirve a ella) y le pide a la salida que vuelva a
// buscar el controlador y a publicar los dispositivos. Eso último va siempre, aunque acá no haya MIDI
// (un iPad): la salida puede tener el permiso de antes y el controlador recién enchufado.
async function buscarMidi(ctx) {
  try {
    if (!navigator.requestMIDIAccess) {
      ctx.avisar('Este navegador no tiene MIDI: el permiso se da con BUSCAR MIDI en la botonera de la Mac de la salida (Chrome). Igual le pedí a la salida que vuelva a buscar.', 'aviso');
      return;
    }
    const acceso = await navigator.requestMIDIAccess({ sysex: false });
    const ent = acceso.inputs.size, sal = acceso.outputs.size;
    ctx.avisar(`MIDI: ${ent} entrada${ent === 1 ? '' : 's'} y ${sal} salida${sal === 1 ? '' : 's'} en esta compu.`, ent || sal ? 'info' : 'aviso');
  } catch (e) {
    ctx.avisar(`MIDI sin permiso en esta botonera: ${e?.message ?? e}`, 'error');
  } finally {
    ctx.accion('dispositivos');
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 1) LÍNEA (escena 1): la línea, su pad y el fader MIDI
// ═════════════════════════════════════════════════════════════════════════════════════════════════
// El tono de la línea en Hz y nota: el que manda la salida; si no lo manda, el mismo cálculo
// (exponencial entre tonoMin y tonoMax). También lo usa la vista simple.
export function textoTono(e, cfg) {
  const hz_ = e?.horizontal;
  const H = cfg.horizontal;
  let f = num(hz_?.tonoHz, NaN);
  if (!Number.isFinite(f) && hz_ && Number.isFinite(hz_.altura)) f = H.tonoMin * Math.pow(Math.max(1e-6, H.tonoMax / Math.max(1e-6, H.tonoMin)), limitar(hz_.altura));
  return Number.isFinite(f) && hz_ ? hzNota(f) : '—';
}

export function panelLinea(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  // Mover un fader de la línea (este o el de la vista simple) la pasa a MANUAL de verdad (en la
  // config): el botón lo muestra y AUTO vuelve a la deriva. La sala reenvía en orden: llega la config
  // y después la acción.
  ctx.moverLinea = (v, final) => {
    if (S.config.horizontal.modo !== 'manual') ctx.cambiar('horizontal.modo', 'manual');
    ctx.accion('altura', { v }, { clave: 'altura', final, vivo: true });
  };
  const fader = new FaderAltura({ etiqueta: 'ALTURA', alCambiar: (v, final) => ctx.moverLinea(v, final) });
  // Se prende un instante cada vez que el controlador MIDI mueve la línea.
  const luzMidi = h('span', { class: 'fv-midi' }, 'MIDI');
  fader.zona.append(luzMidi);
  let timerLuz = 0;

  const modo = F.seg('horizontal.modo', 'Modo', [
    { valor: 'manual', texto: 'MANUAL', ayuda: 'La mueve el fader (MIDI o el de acá)' },
    { valor: 'auto', texto: 'AUTO', ayuda: 'La línea deriva sola' },
  ]);
  // El fader MIDI movido con la config en AUTO fuerza la línea a manual en la salida SIN tocar la
  // config (alturaForzada): tocar AUTO no cambia la config (ya dice 'auto') y la salida no la soltaría
  // nunca. Por eso AUTO además manda { a:'altura', auto:true }, que la suelta (después de la config:
  // la sala reenvía en orden).
  const cambiarModo = modo.alCambiar;
  modo.alCambiar = (v, final) => {
    cambiarModo(v, final);
    if (v === 'auto') ctx.accion('altura', { auto: true });
  };
  const estilo = F.seg('horizontal.estilo', 'Estilo', [
    { valor: 'linea', texto: 'LÍNEA' }, { valor: 'horizonte', texto: 'HORIZONTE' },
  ]);
  const pad = F.desl('audio.grave', { etiqueta: 'Nivel pad' });
  const medNivel = new Medidor({ etiqueta: 'Suena', clase: 'med-grave' });
  const medDesp = new Medidor({ etiqueta: 'Despliegue', clase: 'med-corte' });
  const tono = h('output', { class: 'tono-valor' });
  const modoReal = h('div', { class: 'nota fina modo-real' });

  const porEscena = ESCENAS.map(e => F.desl(`escenas.grave.${e.id}`, {
    etiqueta: `${e.id} · ${e.nombre}`, min: 0, max: 1, paso: 0.01, formato: pct,
    ayuda: `Nivel del pad al entrar a la escena ${e.id} (× el nivel del pad)`,
  }));

  // MIDI: el controlador que mueve la línea.
  const permiso = chip('permiso-midi');
  const bBuscar = boton('BUSCAR MIDI', () => buscarMidi(ctx), {
    clase: 'chico buscar-midi',
    titulo: 'Pide el permiso de MIDI (en la botonera de la Mac de la salida) y le avisa a la salida que vuelva a buscar el controlador',
  });
  const entrada = F.sel('midi.entrada', 'Entrada', () => {
    const lista = (S.midiEntradas ?? []).map(d => ({ valor: d.id, texto: d.nombre || String(d.id) }));
    return [{ valor: '', texto: lista.length ? '(todas las entradas)' : '(todas · no hay ninguna conectada)' }, ...lista];
  }, { ayuda: 'De qué controlador escucha la salida (todas = cualquiera)' });
  const asignado = chip('asignado');
  const bAprender = botonAprender(ctx, 'midi.fader', 'ESPERANDO…');
  const bOlvidar = boton('OLVIDAR', () => {
    ctx.cambiar('midi.fader', '');
    ctx.log('info', 'MIDI: la línea vuelve a moverse con cualquier fader');
  }, { clase: 'chico olvidar', titulo: 'Sin asignar: cualquier fader o perilla mueve la línea' });
  const invertir = F.int('midi.invertirFader', 'Invertir', { si: 'ARRIBA = ABAJO', no: 'NORMAL', ayuda: 'Fader arriba → línea abajo' });
  const medFader = new Medidor({ etiqueta: 'Fader MIDI', clase: 'med-fader' });
  const monitor = monitorMidi(ctx);

  const el = panel({
    id: 'linea', titulo: 'LÍNEA', chip: 'ESC. 1',
    cuerpo: [
      h('div', { class: 'horiz' },
        fader.el,
        h('div', { class: 'horiz-der' }, modo.el, estilo.el, pad.el, medNivel.el, medDesp.el,
          h('div', { class: 'fila fila-tono' }, h('span', { class: 'etq' }, 'Tono'), tono), modoReal)),
      F.desl('horizontal.tonoMin').el, F.desl('horizontal.tonoMax').el,
      F.desl('horizontal.despliegueSeg').el, F.desl('horizontal.suavizado').el,
      sub('MIDI · el fader del controlador'),
      h('div', { class: 'fila fila-permiso' }, h('span', { class: 'etq' }, 'Permiso'), h('div', { class: 'permiso-grupo' }, permiso, bBuscar)),
      entrada.el,
      h('div', { class: 'fila fila-asig' }, h('span', { class: 'etq' }, 'Fader'), h('div', { class: 'asig-grupo' }, asignado, bAprender, bOlvidar)),
      invertir.el,
      medFader.el,
      monitor.el,
      plegable('Avanzado: filtro, grosor y pad por escena', [
        F.desl('horizontal.corteMin').el, F.desl('horizontal.corteMax').el, F.desl('horizontal.resonancia').el,
        F.desl('horizontal.grosor').el, F.desl('horizontal.velocidad').el,
        sub('Nivel del pad al entrar a cada escena'),
        porEscena.map(d => d.el),
      ], { clave: 'linea-avanzado' }),
    ],
  });

  const pintarAsignado = () => {
    if (S.aprendiendo?.ruta === 'midi.fader') ponerChip(asignado, 'alerta', 'MOVÉ EL FADER', 'Mové el fader del controlador que va a manejar la línea');
    else ponerChip(asignado, S.config.midi?.fader ? 'vivo' : 'apagado', textoAsignacion(S.config.midi?.fader, 'CUALQUIERA'), S.config.midi?.fader ? ayudaAsignacion(S.config.midi.fader) : 'Sin asignar: cualquier fader o perilla del controlador mueve la línea (menos los botones asignados a escenas)');
  };
  ctx.on('config', pintarAsignado);
  ctx.on('aprender', pintarAsignado);
  pintarAsignado();

  ctx.on('midi', m => {
    if (!ccMueveLinea(m, S.config.midi)) return;
    clase(luzMidi, 'vivo', true);
    clearTimeout(timerLuz);
    timerLuz = setTimeout(() => clase(luzMidi, 'vivo', false), 350);
  });

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const hz_ = e?.horizontal;
    if (hz_ && Number.isFinite(hz_.altura)) fader.setValor(hz_.altura);
    fader.setManual(hz_?.modo === 'manual');
    poner(modoReal, hz_ ? (hz_.modo === 'manual' ? 'MANUAL: la mueve el fader (el del controlador MIDI o este).' : 'AUTO: la línea deriva sola. Mover un fader la pasa a manual.') : '');
    const nivel = num(e?.grave?.nivel);
    medNivel.set(nivel, pct(nivel));
    const des = num(hz_?.despliegue, NaN);
    medDesp.set(Number.isFinite(des) ? des : 0, Number.isFinite(des) ? pct(des) : '—');
    poner(tono, textoTono(e, S.config));

    const p = estadoPermisoMidi(e);
    ponerChip(permiso, p.nivel, p.largo, p.ayuda);
    const fm = e?.midi?.fader;
    medFader.set(Number.isFinite(fm) ? fm : 0, Number.isFinite(fm) ? pct(fm) : '—');
  });
  ctx.on('config', c => fader.setEstilo(c.horizontal?.estilo));
  return { el, activo: e => e?.escena === '1' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 2) ENTRADA (escena 2): los dos territorios
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const MODO_TERRITORIO = { espera: 'VACÍO', persona: 'SIGUE', manual: 'MANUAL', auto: 'AUTO', mezcla: 'MEZCLA' };
// Dónde queda un territorio «afuera» (Territorios.js: FUERA_IZQ / FUERA_DER).
const X_FUERA_IZQ = -0.08, X_FUERA_DER = 1.08;

// SEPARADOS / ENFRENTADOS / CRUZANDO / MEZCLADOS / SILENCIO (y los casos de antes: nadie, uno solo).
export function estadoEntrada(e, cfg) {
  const en = e?.entrada;
  if (!en) return ['apagado', '—'];
  if (num(en.silencio) >= 0.999) return ['apagado', 'SILENCIO'];
  if (en.mezclado) return ['vivo', 'MEZCLADOS'];
  const ts = territoriosActivos(en);
  if (!ts.length) return ['apagado', 'ESPERANDO'];
  if (ts.length === 1) return ['ok', `SÓLO ${ts[0].cual ?? '?'}`];
  const [a, b] = ts;
  if (a.lado === b.lado) return ['alerta', 'MISMO LADO'];
  const izq = a.lado > 0 ? a : b, der = a.lado > 0 ? b : a;
  const d = num(der.x) - num(izq.x);
  const c = num(cfg?.entrada?.contacto, 0.1);
  if (Number.isFinite(en.mezcla) ? en.mezcla > 0.002 : d < -c / 2) return ['vivo', 'CRUZANDO'];
  if (d <= c) return ['vivo', 'ENFRENTADOS'];
  return ['ok', 'SEPARADOS'];
}

export function panelEntrada(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const pista = ctx.lienzo(new Lienzo('pista pista-entrada', (g, W, H) => dibujarPistaEntrada(g, W, H, {
    estado: ctx.estadoFresco(), personas: ctx.personas(), cfg: S.config, nombre: ctx.nombreCapa,
  })));
  const estadoChip = chip('estado-entrada');

  const terr = ['A', 'B'].map(cual => {
    const muestra = h('span', { class: 'terr-muestra' });
    const nombre = h('b', { class: 'terr-nombre' });
    const modo = h('span', { class: 'terr-modo' });
    const el = h('div', { class: 'terr', 'data-cual': cual }, muestra, h('div', { class: 'terr-txt' }, nombre, modo));
    // De −0.08 a 1.08 (el «afuera» de los territorios), no de 0 a 1: con el borde en 0 justo, la
    // ondulación y la fusión del borde dejan una franja del elemento asomando en el costado; para
    // sacarlo del todo hay que poder llevarlo afuera.
    const desl = new Deslizador({
      etiqueta: `Territorio ${cual}`, min: X_FUERA_IZQ, max: X_FUERA_DER, paso: 0.001, formato: f3, apilado: true,
      ayuda: `Lleva a mano el borde del territorio ${cual} (deja de seguir a la persona hasta SEGUIR PERSONAS)`,
      alCambiar: (v, final) => ctx.accion('territorio', { cual, x: v }, { clave: `territorio-${cual}`, final, vivo: true }),
    });
    return { cual, el, muestra, nombre, modo, desl };
  });

  const bPaso = boton('PASO AUTO', () => ctx.accion('paso'), {
    clase: 'paso', tecla: 'ESPACIO',
    titulo: 'Respaldo sin cámara: entra A, después B hasta encontrarse, después se mezclan (un paso por toque)',
  });
  const bMezclar = boton('MEZCLAR', () => ctx.accion('mezclar'), { clase: 'mezclar', titulo: 'Los dos se mezclan ya en toda la pantalla (el que falta entra barriendo)' });
  const bSeguir = boton('SEGUIR PERSONAS', () => ctx.accion('seguir'), { clase: 'seguir', titulo: 'Los territorios vuelven a seguir a las personas' });
  const bReiniciar = botonConfirmar('REINICIAR', () => ctx.accion('reiniciar'), { clase: 'peligro reiniciar', armado: '¿SEGURO? OTRA VEZ' });

  const medMezcla = new Medidor({ etiqueta: 'Mezcla', clase: 'med-mezcla' });
  const medSilencio = new Medidor({ etiqueta: 'Al silencio', clase: 'med-silencio' });
  // Lo que suena de cada territorio (izquierda / derecha), si la salida lo manda.
  const sonidos = h('div', { class: 'sonidos', hidden: true });
  const filasSonido = new Map();

  const primero = F.sel('entrada.primero', 'Entra primero', () => opcionesElementos(ctx), { numero: true, ayuda: 'El elemento que trae quien entra primero (desde su lado)' });
  const segundo = F.sel('entrada.segundo', 'Entra segundo', () => opcionesElementos(ctx), { numero: true, ayuda: 'El elemento que trae quien entra segundo' });
  const lineaSeVa = F.seg('entrada.lineaSeVa', 'La línea se va', [
    { valor: 'apretar', texto: 'AL APRETAR 2', ayuda: 'Al apretar 2 la línea se repliega y el pad se va' },
    { valor: 'entrada', texto: 'CUANDO ENTRA ALGUIEN', ayuda: 'La línea y el pad quedan hasta que entra el primero' },
  ]);
  lineaSeVa.el.classList.add('apilado');

  const el = panel({
    id: 'entrada', titulo: 'ENTRADA', chip: 'ESC. 2', extra: estadoChip,
    cuerpo: [
      h('div', { class: 'pista-marco entrada' }, pista.canvas),
      h('div', { class: 'terrs' }, terr.map(t => t.el)),
      h('div', { class: 'acciones' }, bPaso, bMezclar, bSeguir, bReiniciar),
      medMezcla.el, medSilencio.el, sonidos,
      terr.map(t => t.desl.el),
      h('div', { class: 'dos' }, primero.el, segundo.el),
      lineaSeVa.el,
      plegable('Avanzado: seguimiento, contacto y mezcla', [
        F.desl('costura.desfase').el, F.desl('entrada.contacto').el, F.desl('entrada.mezclaDesde').el,
        F.desl('entrada.mezclaSeg').el, F.desl('entrada.silencioSeg').el, F.desl('entrada.bordeSnap').el,
        F.desl('entrada.pasoSeg').el, F.desl('costura.velocidadMax').el, F.desl('costura.suavizado').el,
      ], { clave: 'entrada-avanzado' }),
      plegable('Aspecto de los bordes', [
        F.desl('costura.amplitud').el, F.desl('costura.ancho').el, F.desl('costura.desplazamiento').el,
        F.desl('costura.fusion').el, F.desl('costura.linea').el, F.desl('costura.grosor').el,
      ], { clave: 'entrada-aspecto' }),
    ],
  });

  function filaSonido(clave) {
    const l = h('div', { class: 'med-relleno' }), r = h('div', { class: 'med-relleno' });
    const f = { el: h('div', { class: 'sonido' }, h('span', { class: 'etq' }, clave.toUpperCase()),
      h('span', { class: 'lr' }, 'I'), h('div', { class: 'med' }, l), h('span', { class: 'lr' }, 'D'), h('div', { class: 'med' }, r)), l, r };
    filasSonido.set(clave, f);
    return f;
  }

  const nombreDe = (t, i) => {
    const capa = t?.capa ?? `e${i === 0 ? S.config.entrada.primero : S.config.entrada.segundo}`;
    return { capa, nombre: ctx.nombreCapa(capa).toUpperCase() };
  };

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const en = e?.entrada;
    const [nivel, texto] = estadoEntrada(e, S.config);
    ponerChip(estadoChip, nivel, texto);
    const lista = Array.isArray(en?.territorios) ? en.territorios : [];
    terr.forEach((t, i) => {
      const x = lista.find(y => y?.cual === t.cual) ?? lista[i] ?? null;
      const { capa, nombre } = nombreDe(x, i);
      t.muestra.style.background = colorCapa(capa);
      poner(t.nombre, `${t.cual} · ${nombre}`);
      const activo = x && (x.lado === 1 || x.lado === -1);
      // perdido puede venir como booleano o como segundos (perdidoSeg): cualquiera de los dos.
      const perdido = !!activo && (x.perdido === true || num(x.perdido) > 0 || num(x.perdidoSeg) > 0);
      let m = !x ? '—' : !activo ? 'VACÍO' : MODO_TERRITORIO[x.modo] ?? String(x.modo ?? '?').toUpperCase();
      if (activo && x.modo === 'persona') m = x.id != null ? `SIGUE #${x.id}` : 'SIGUE';
      if (activo && x.modo === 'persona' && perdido) m += ' · PERDIDA';
      if (activo) m = `${x.lado > 0 ? '▶ ' : '◀ '}${m}`;
      poner(t.modo, m);
      clase(t.el, 'activo', !!activo);
      clase(t.el, 'perdido', perdido && x.modo === 'persona');
      t.desl.setEtiqueta(`${t.cual} · ${nombre} · A MANO`);
      const xv = num(x?.x, NaN);
      if (Number.isFinite(xv)) t.desl.setValor(Math.round(limitar(xv, X_FUERA_IZQ, X_FUERA_DER) * 1000) / 1000);
      clase(t.desl.el, 'activo', !!activo && x.modo === 'manual');
    });
    const ts = territoriosActivos(en);
    clase(bPaso, 'activo', ts.some(t => t.modo === 'auto'));
    clase(bSeguir, 'activo', ts.length > 0 && ts.every(t => t.modo === 'persona'));
    clase(bMezclar, 'activo', !!en?.mezclado);
    const mz = num(en?.mezcla, NaN);
    medMezcla.set(Number.isFinite(mz) ? mz : 0, Number.isFinite(mz) ? pct(mz) : '—');
    const si = num(en?.silencio, NaN);
    medSilencio.set(Number.isFinite(si) ? si : 0, Number.isFinite(si) ? (si >= 0.999 ? 'SILENCIO' : pct(si)) : '—');

    // Medidores de sonido: los de los dos elementos de la entrada y el vapor (filas fijas: no saltan).
    // Una vez que aparecieron no se esconden (con la salida muda o recargándose quedan en 0): si no,
    // los deslizadores A/B de abajo saltarían de lugar justo cuando la operadora va a tocarlos.
    const son = e?.sonido && typeof e.sonido === 'object' ? e.sonido : (sonidos.dataset.claves ? {} : null);
    if (son) sonidos.hidden = false;
    if (son) {
      const claves = [SONIDO_ELEMENTO[S.config.entrada.primero], SONIDO_ELEMENTO[S.config.entrada.segundo], 'vapor'].filter((k, i, a) => k && a.indexOf(k) === i);
      if (sonidos.dataset.claves !== claves.join()) {
        sonidos.dataset.claves = claves.join();
        sonidos.replaceChildren(...claves.map(k => (filasSonido.get(k) ?? filaSonido(k)).el));
      }
      for (const k of claves) {
        const f = filasSonido.get(k);
        const v = Array.isArray(son[k]) ? son[k] : [num(son[k]), num(son[k])];
        f.l.style.width = `${limitar(num(v[0])) * 100}%`;
        f.r.style.width = `${limitar(num(v[1])) * 100}%`;
      }
    }
  });
  return { el, activo: e => e?.escena === '2' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 3) SALTOS (escena 3)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const MUESTRAS_FLASH = [
  { nombre: 'Blanco (el negativo)', color: '#ffffff' },
  { nombre: 'Rojo', color: '#ff2a2a' },
  { nombre: 'Ámbar', color: '#ffb020' },
  { nombre: 'Verde', color: '#2aff6a' },
  { nombre: 'Cian', color: '#2ad4ff' },
  { nombre: 'Violeta', color: '#a04bff' },
];

export function panelSaltos(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const padBombo = ctx.pad('bombo', new Pad({ texto: 'BOMBO', tecla: 'B', clase: 'pad-bombo', alTocar: () => ctx.accion('golpe', { s: 'bombo' }) }));
  const padSnare = ctx.pad('snare', new Pad({ texto: 'SNARE', tecla: 'N', clase: 'pad-snare', alTocar: () => ctx.accion('golpe', { s: 'snare' }) }));
  // El color del flash de cada golpe, en el pad (una franja: se ve qué color va a salir).
  const franjaB = h('span', { class: 'pad-color' }), franjaS = h('span', { class: 'pad-color' });
  padBombo.el.append(franjaB); padSnare.el.append(franjaS);
  const pista = ctx.lienzo(new Lienzo('pista pista-saltos', (g, W, H) => dibujarPistaSaltos(g, W, H, { personas: ctx.personas(), cfg: S.config })));
  const filas = h('div', { class: 'personas' });
  const vacio = nota('Nadie a la vista de la cámara.', 'vacio');
  const porId = new Map();
  const suena = chip('suena');

  const ayudaColor = 'Blanco = el negativo de la pantalla · con color = el negativo teñido de ese color';
  const colorBombo = ctx.ligar('saltos.colorBombo', new ColorEntrada({ etiqueta: 'Color bombo', muestras: MUESTRAS_FLASH, ayuda: ayudaColor }));
  const colorSnare = ctx.ligar('saltos.colorSnare', new ColorEntrada({ etiqueta: 'Color snare', muestras: MUESTRAS_FLASH, ayuda: ayudaColor }));
  const bombo = F.sel('escenas.ranura.bombo', 'Bombo muestra', () => opcionesElementos(ctx), { numero: true, ayuda: 'Qué elemento asoma en la ranura de cada golpe de bombo' });
  const snare = F.sel('escenas.ranura.snare', 'Snare muestra', () => opcionesElementos(ctx), { numero: true, ayuda: 'Qué elemento asoma en la ranura de cada golpe de snare' });

  const el = panel({
    id: 'saltos', titulo: 'SALTOS', chip: 'ESC. 3', extra: suena,
    cuerpo: [
      h('div', { class: 'pads dos' }, padBombo.el, padSnare.el),
      h('div', { class: 'pista-marco alto' }, pista.canvas),
      h('div', { class: 'personas-marco' }, filas, vacio),
      h('div', { class: 'dos' },
        F.int('saltos.activo', 'Saltos activos').el,
        F.int('saltos.trasMezcla', 'Tras la mezcla', { ayuda: 'En la escena 2, una vez mezclados los territorios, los saltos ya suenan (sin apretar 3)' }).el,
        F.int('saltos.enLlamada', 'En llamada y final', { ayuda: 'Los saltos siguen sonando durante la llamada (4) y el final (5)' }).el),
      sub('Flash con cada golpe'),
      F.desl('saltos.flashMs').el,
      colorBombo.el, colorSnare.el,
      sub('Detección'),
      F.desl('saltos.umbral').el,
      F.seg('saltos.disparo', 'Suena al', [{ valor: 'caida', texto: 'CAER' }, { valor: 'despegue', texto: 'DESPEGAR' }]).el,
      F.desl('saltos.enfriamiento').el,
      F.desl('saltos.division').el,
      F.int('saltos.invertir', 'Invertir lados', { si: 'SNARE | BOMBO', no: 'BOMBO | SNARE', ayuda: 'Bombo a la derecha y snare a la izquierda' }).el,
      plegable('Ranura con otro elemento (opcional)', [
        F.int('saltos.ranura', 'Abrir ranura', { ayuda: 'Además del flash, abrir una ranura donde asoma otro elemento' }).el,
        h('div', { class: 'dos' }, bombo.el, snare.el),
      ], { clave: 'saltos-ranura' }),
    ],
  });

  ctx.on('config', c => {
    franjaB.style.background = c.saltos?.colorBombo ?? '#fff';
    franjaS.style.background = c.saltos?.colorSnare ?? '#fff';
  });

  function filaPersona(id) {
    const punto = h('span', { class: 'punto' });
    const nombre = h('b', {}, `#${id}`);
    const med = h('div', { class: 'med' }, h('div', { class: 'med-relleno' }), h('div', { class: 'med-marca' }));
    const valor = h('span', { class: 'med-valor' });
    const lado = h('span', { class: 'chip' });
    const aire = h('span', { class: 'chip aire' }, 'AIRE');
    const f = { el: h('div', { class: 'persona' }, punto, nombre, med, valor, lado, aire), punto, med, valor, lado, aire };
    punto.style.background = colorId(id);
    return f;
  }

  ctx.on('vision', () => {
    const personas = [...ctx.personas()].sort((a, b) => num(a.xPantalla) - num(b.xPantalla)).slice(0, 6);
    const sal = S.config.saltos;
    const umbral = Math.max(0.005, num(sal.umbral, 0.07));
    const escala = Math.max(0.3, umbral * 3);
    const vistos = new Set();
    for (const p of personas) {
      vistos.add(p.id);
      let f = porId.get(p.id);
      if (!f) { f = filaPersona(p.id); porId.set(p.id, f); }
      filas.append(f.el);                               // en orden de izquierda a derecha
      const ev = num(p.elevacion);
      f.med.firstChild.style.width = `${limitar(ev / escala) * 100}%`;
      f.med.lastChild.style.left = `${limitar(umbral / escala) * 100}%`;
      poner(f.valor, f3(ev));
      const izq = num(p.xPantalla) < num(sal.division, 0.5);
      const ladoTxt = (izq !== !!sal.invertir) ? 'bombo' : 'snare';
      poner(f.lado, ladoTxt.toUpperCase());
      f.lado.style.color = COLOR_GOLPE[ladoTxt];
      clase(f.aire, 'si', !!p.enAire);
      clase(f.el, 'en-aire', !!p.enAire);
    }
    for (const [id, f] of porId) if (!vistos.has(id)) { f.el.remove(); porId.delete(id); }
    vacio.hidden = personas.length > 0;
  });

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const cfg = S.config.saltos;
    const vale = saltosSuenan(e, S.config);
    const txt = !cfg.activo ? 'APAGADOS' : vale ? 'SUENAN' : 'NO SUENAN AHORA';
    ponerChip(suena, vale ? 'vivo' : 'apagado', txt);
  });
  return { el, activo: (e, c) => e?.escena === '3' || saltosSuenan(e, c) };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 4) LLAMADA (escena 4)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelLlamada(ctx) {
  const { S, captura: cap } = ctx;
  const F = fabricas(ctx);

  // Ring / atender / colgar.
  let ringLocal = null;                           // { on, t }: lo que se tocó, hasta que la salida confirme
  const ringActual = () => (ringLocal && ahora() - ringLocal.t < 1500 ? ringLocal.on : !!ctx.estadoFresco()?.llamada?.ring);
  const bRing = boton('RING', () => ctx.ring(), { clase: 'grande ring', tecla: 'R', titulo: 'El teléfono suena (tocá de nuevo para cortarlo). La escena 4 ya lo hace sola antes de abrir la llamada' });
  const bAtender = boton('ATENDER', () => ctx.accion('atender'), { clase: 'grande atender', tecla: 'A', titulo: 'Abre la llamada ya (sin esperar al ring)' });
  const bColgar = boton('COLGAR', () => ctx.accion('colgar'), { clase: 'grande colgar', tecla: 'C', titulo: 'Cierra la ventana de la llamada (4 la vuelve a abrir)' });
  ctx.ringLocal = on => { ringLocal = { on, t: ahora() }; clase(bRing, 'activo', on); };
  ctx.ringActual = ringActual;
  const estadoLl = h('div', { class: 'chips' });
  const detalleLl = h('div', { class: 'nota fina detalle-llamada' });

  // Fuente.
  const fuente = F.seg('llamada.fuente', 'Fuente', [
    { valor: 'rtc', texto: 'VENTANA CAPTURADA', ayuda: 'Capturás desde esta botonera (en la Mac) la ventana de la llamada' },
    { valor: 'dispositivo', texto: 'DISPOSITIVO', ayuda: 'Una cámara o placa de captura conectada a la Mac de la salida' },
    { valor: 'archivo', texto: 'ARCHIVO', ayuda: 'Un video de public/elementos/ en bucle (para ensayar)' },
  ]);
  fuente.el.classList.add('apilado');

  // rtc: captura de ventana.
  const bCapturar = h('button', { type: 'button', class: 'boton grande primario capturar' }, 'CAPTURAR VENTANA DE LA LLAMADA');
  bCapturar.addEventListener('click', () => { cap.capturar(); });
  const bDejar = boton('DEJAR DE CAPTURAR', () => cap.detener(), { clase: 'peligro' });
  const previa = h('video', { class: 'previa', muted: true, playsinline: true, autoplay: true });
  previa.muted = true;
  const capInfo = h('div', { class: 'nota info-captura' });
  const noDisp = nota('Desde este dispositivo no se puede capturar una ventana: la captura se hace desde la botonera de la Mac (Chrome).', 'aviso-suave');
  const marcoPrevia = h('figure', { class: 'mini' }, h('div', { class: 'vista vista-previa' }, previa), h('figcaption', {}, 'Lo que capturás'));
  const bloqueRtc = h('div', { class: 'bloque' }, bCapturar, noDisp, h('div', { class: 'botonera-fila' }, bDejar), capInfo);

  // dispositivo / archivo.
  const selDisp = F.sel('llamada.deviceId', 'Dispositivo', () => [
    { valor: '', texto: '(la cámara por defecto)' },
    ...(S.dispositivos.camaras ?? []).map(c => ({ valor: c.id, texto: c.nombre || `cámara ${String(c.id).slice(0, 6)}` })),
  ]);
  const bloqueDisp = h('div', { class: 'bloque' }, selDisp.el, nota('Cámaras y placas de captura de la Mac de la SALIDA.'));
  const selArch = F.sel('llamada.archivo', 'Video', () => {
    const videos = (S.archivos.elementos ?? []).filter(f => VIDEO.test(f) && !f.startsWith(PREFIJO));
    return [{ valor: '', texto: videos.length ? '(ninguno)' : '(no hay videos en public/elementos/)' }, ...videos.map(f => ({ valor: f, texto: f }))];
  });
  const bloqueArch = h('div', { class: 'bloque' }, selArch.el);

  // Miniatura de lo que recibe la salida (con las manos detectadas y el recorte).
  const vistaLl = ctx.lienzo(new Lienzo('lienzo', (g, W, H) => dibujarLlamada(g, W, H, {
    img: S.miniLl.img, fresca: ctx.fresco('miniLl'), manos: ctx.manos(), cfg: S.config,
  })));
  const marcoLl = h('div', { class: 'vista vista-llamada' }, vistaLl.canvas);
  const miniaturas = h('div', { class: 'miniaturas' }, marcoPrevia, h('figure', { class: 'mini' }, marcoLl, h('figcaption', {}, 'Lo que recibe la salida')));

  // Maracas (el shaker de quien llama).
  const padShaker = ctx.pad('shaker', new Pad({ texto: 'MARACAS', tecla: 'M', clase: 'pad-shaker', alTocar: () => ctx.accion('golpe', { s: 'shaker' }) }));
  const medSon = new Medidor({ etiqueta: 'Sonajero', clase: 'med-shaker' });
  const manosTxt = h('div', { class: 'chips una-linea' });

  const el = panel({
    id: 'llamada', titulo: 'LLAMADA', chip: 'ESC. 4', extra: estadoLl,
    cuerpo: [
      // Lo que se toca en vivo arriba (no se mueve); la preparación de la fuente, abajo.
      h('div', { class: 'tres' }, bRing, bAtender, bColgar),
      F.desl('llamada.ringSeg').el,
      h('div', { class: 'shaker' }, padShaker.el, h('div', { class: 'shaker-der' }, manosTxt, medSon.el,
        F.int('shaker.activo', 'Activas', { ayuda: 'Las maracas suenan con la mano de quien llama' }).el)),
      F.seg('shaker.modo', 'Maracas con', [
        { valor: 'mano', texto: 'LA MANO', ayuda: 'MediaPipe Hands: suena cuando la mano de quien llama cambia de sentido' },
        { valor: 'movimiento', texto: 'MOVIMIENTO', ayuda: 'Respaldo sin modelo: cualquier movimiento en el video' },
      ]).el,
      F.desl('shaker.sensibilidad').el,
      sub('Video de la llamada'),
      fuente.el,
      detalleLl,
      bloqueRtc, bloqueDisp, bloqueArch,
      miniaturas,
      plegable('Encuadre de la llamada en la pantalla', [
        F.desl('llamada.recorte.l').el, F.desl('llamada.recorte.r').el, F.desl('llamada.recorte.t').el, F.desl('llamada.recorte.b').el,
        F.int('llamada.espejo', 'Espejo').el, F.desl('llamada.alto').el, F.desl('llamada.cy').el,
      ], { clave: 'llamada-encuadre' }),
      h('div', { class: 'ayuda' },
        h('b', {}, 'Recomendado: VDO.Ninja. '),
        'Elegí un nombre de sala difícil (p. ej. itba-7k2q). Quien llama abre ', h('code', {}, 'vdo.ninja/?push=itba-7k2q'),
        ' en el teléfono; en la Mac, en ESTE Chrome (⌘N), abrí ', h('code', {}, 'vdo.ninja/?view=itba-7k2q&cleanoutput'),
        ', capturá esa PESTAÑA y no minimices la ventana. No cierres la botonera con la llamada al aire. ',
        'También sirve una pestaña de Meet/Zoom/FaceTime (sacá la interfaz con el Recorte).'),
    ],
  });

  function actualizarCaptura() {
    const disponible = cap.disponible;
    bCapturar.hidden = !disponible || cap.capturando;
    bCapturar.disabled = cap.ocupada;
    poner(bCapturar, cap.ocupada ? 'ELEGÍ LA VENTANA EN EL DIÁLOGO DE CHROME…' : 'CAPTURAR VENTANA DE LA LLAMADA');
    noDisp.hidden = disponible;
    bDejar.parentElement.hidden = !cap.capturando;
    marcoPrevia.hidden = !cap.capturando;
    if (previa.srcObject !== cap.stream) {
      previa.srcObject = cap.stream;
      if (cap.stream) previa.play().catch(() => { /* se reintenta solo con autoplay */ });
    }
    let txt = '', c = '';
    if (cap.capturando) {
      const env = cap.envio();
      txt = `● Capturando: ${cap.descripcion()}${env.texto ? ` — ${env.texto}` : ''}`;
      c = env.nivel === 'ok' ? 'ok' : 'alerta';
    }
    else if (cap.error) { txt = cap.error; c = 'error'; }
    else if (cap.modulo === 'error' && disponible) { txt = `⚠ ${cap.moduloError}`; c = 'error'; }
    poner(capInfo, txt);
    capInfo.className = `nota info-captura ${c}`;
    clase(miniaturas, 'una', !cap.capturando);
  }
  ctx.on('captura', actualizarCaptura);

  ctx.on('config', c => {
    const f = c.llamada?.fuente;
    bloqueRtc.hidden = f !== 'rtc';
    bloqueDisp.hidden = f !== 'dispositivo';
    bloqueArch.hidden = f !== 'archivo';
  });
  // Mismo aspecto que el video crudo; si es vertical (un teléfono), angosta para no ocupar medio panel.
  ctx.on('miniLl', img => {
    const w = img?.naturalWidth, hh = img?.naturalHeight;
    if (!w || !hh) return;
    marcoLl.style.aspectRatio = `${w} / ${hh}`;
    marcoLl.style.maxWidth = w / hh < 1.2 ? `${Math.round(230 * w / hh)}px` : '';
  });

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const ll = e?.llamada;
    const m = e?.manos;
    clase(bRing, 'activo', ringActual());
    clase(bAtender, 'activo', !!ll?.abierta);
    const chips = [
      [ll?.conectada ? 'ok' : 'apagado', ll?.conectada ? `VIDEO ${ll.ancho ?? '?'}×${ll.alto ?? '?'}` : 'SIN VIDEO'],
      [ll?.abierta ? 'vivo' : 'apagado', ll?.abierta ? 'EN PANTALLA' : 'CERRADA'],
    ];
    if (ll?.ring) chips.push(['alerta', 'SONANDO']);
    const firma = JSON.stringify(chips) + (ll?.detalle ?? '');
    if (estadoLl.dataset.firma !== firma) {
      estadoLl.dataset.firma = firma;
      estadoLl.replaceChildren(...chips.map(([c, t]) => h('span', { class: `chip ${c}`, title: ll?.detalle ?? '' }, t)));
    }
    poner(detalleLl, ll?.detalle ? `Salida: ${ll.detalle}` : '');
    const son = num(m?.sonajero);
    medSon.set(son, pct(son));
    const mt = !m ? '—' : m.modelo === 'error' || m.error ? `MANOS: ERROR ${m.error ?? ''}` : m.modelo === 'ok' ? `${num(m.n)} MANO${num(m.n) === 1 ? '' : 'S'} · ${f1ms(m.ms)}` : `MANOS: ${String(m.modelo ?? '…').toUpperCase()}`;
    const cm = !m ? 'apagado' : m.modelo === 'error' || m.error ? 'error' : num(m.n) > 0 ? 'vivo' : 'apagado';
    const fm = mt + cm;
    if (manosTxt.dataset.firma !== fm) { manosTxt.dataset.firma = fm; manosTxt.replaceChildren(h('span', { class: `chip ${cm}` }, mt)); }
  });

  actualizarCaptura();
  return { el, activo: e => e?.escena === '4' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 5) FINAL (escena 5): la imagen se quiebra hasta el apagón
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelFinal(ctx) {
  const F = fabricas(ctx);
  const progreso = new Medidor({ etiqueta: 'Quiebre', clase: 'med-final grande' });
  const estado = chip('estado-final');
  const el = panel({
    id: 'final', titulo: 'FINAL', chip: 'ESC. 5', extra: estado,
    cuerpo: [
      progreso.el,
      F.desl('final.seg').el,
      F.desl('final.intensidad').el,
      F.desl('audio.interferencia').el,
      nota('Al llegar al 100 % la pantalla se apaga y el sonido se corta. Queda así hasta que aprietes otra escena (0 = negro: todo vuelve a la normalidad, en negro).', 'fina'),
    ],
  });
  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const f = e?.final;
    const p = limitar(num(f?.progreso));
    if (!e) { ponerChip(estado, 'apagado', '—'); progreso.set(0, '—'); return; }
    if (f?.apagado) { ponerChip(estado, 'error', 'APAGADO'); progreso.set(1, 'APAGADO'); return; }
    if (f) { ponerChip(estado, 'alerta', 'QUEBRANDO'); progreso.set(p, pct(p)); return; }
    ponerChip(estado, 'apagado', e.escena === '5' ? '…' : 'LISTO');
    progreso.set(0, '0 %');
  });
  return { el, activo: e => e?.escena === '5' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// DIBUJO · PECES (escena 6): la herramienta de dibujo de la muestra. Una chica dibuja en el iPad y lo
// dibujado aparece en la pantalla y nada (pez, cardumen, medusa, depredador…).
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const ESPECIES_PRUEBA = [['pez', 'PEZ'], ['cardumen', 'CARDUMEN'], ['medusa', 'MEDUSA'], ['depredador', 'DEPREDADOR']];

export function panelDibujo(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const estado = chip('estado-dibujo');
  const urls = h('div', { class: 'urls urls-ipad' });
  const info = h('div', { class: 'chips' });
  const ipads = chip(), bichos = chip(), dibujando = chip(), musica = chip('musica');
  info.append(ipads, bichos, dibujando, musica);
  const pruebas = ESPECIES_PRUEBA.map(([especie, texto]) =>
    boton(texto, () => ctx.accion('peces', { op: 'demo', especie }), { titulo: `Un ${texto.toLowerCase()} dibujado solo (sin iPad), como los botones de arriba del iPad` }));
  const bAzar = boton('AL AZAR', () => ctx.accion('peces', { op: 'demo' }), { titulo: 'Un bicho de prueba cualquiera' });
  const bSoltar = boton('SOLTAR', () => ctx.accion('peces', { op: 'soltar' }), { titulo: 'Suelta ya lo que se esté dibujando en el iPad (como su botón Soltar)' });
  const bLimpiar = botonConfirmar('LIMPIAR', () => ctx.accion('peces', { op: 'limpiar' }), { clase: 'peligro', armado: '¿SEGURO? OTRA VEZ' });

  const el = panel({
    id: 'dibujo', titulo: 'DIBUJO · PECES', chip: 'ESC. 6', extra: estado,
    cuerpo: [
      sub('El iPad entra a'),
      SIN_SERVIDOR
        ? nota('Sin servidor (GitHub Pages) se dibuja desde la botonera SIMPLE de este mismo Chrome (abajo de todo). Un iPad aparte necesita el servidor en la Mac (ABRIR ITBA.command).', 'alerta')
        : urls,
      info,
      sub('Bichos de prueba (sin iPad)'),
      h('div', { class: 'botonera-fila' }, pruebas),
      h('div', { class: 'botonera-fila' }, bAzar, bSoltar, bLimpiar),
      F.desl('peces.brillo').el,
      F.desl('audio.peces').el,
      nota('Cada bicho suena a su manera (el pez, una kalimba; la medusa respira; el depredador zumba…) y el lápiz deja destellos: la armonía cambia sola.', 'fina'),
      nota('En el iPad: Safari → esa dirección → Compartir › Agregar a pantalla de inicio (abre sin barras) y Bloqueo automático en Nunca. Se dibuja con el dedo o el Pencil; al soltar (botón o solo a los 2,5 s) el dibujo se vuelve un bicho que nada. Fuera de la escena 6 lo que se dibuja queda guardado y aparece al entrar.', 'fina'),
    ],
  });

  ctx.on('red', () => {
    const lista = (S.red ?? []).map(u => String(u).replace(/control\.html$/, 'ipad.html'));
    urls.replaceChildren(...(lista.length ? lista.map(u => h('a', { href: u, target: '_blank', rel: 'noopener' }, u)) : [h('span', { class: 'nota' }, 'Sin red: el iPad no puede entrar (conectá la Mac y el iPad al mismo WiFi).')]));
  });
  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const p = e?.peces;
    if (!e || !p) { ponerChip(estado, 'apagado', '—'); for (const c of [ipads, bichos, dibujando, musica]) ponerChip(c, 'apagado', ''); return; }
    if (p.lienzo === 'error') ponerChip(estado, 'error', 'NO ARRANCÓ', p.error ?? '');
    else if (p.lienzo !== 'ok') ponerChip(estado, 'alerta', 'CARGANDO…');
    else ponerChip(estado, e.escena === '6' ? 'ok' : 'apagado', e.escena === '6' ? `EN PANTALLA · ${p.backend ?? ''}` : 'LISTO');
    ponerChip(ipads, num(p.ipads) > 0 ? 'ok' : 'alerta', `${num(p.ipads)} IPAD${num(p.ipads) === 1 ? '' : 'S'}`);
    ponerChip(bichos, 'apagado', `${num(p.organismos)} BICHO${num(p.organismos) === 1 ? '' : 'S'}`);
    ponerChip(dibujando, num(p.dibujando) > 0 ? 'vivo' : 'apagado', num(p.dibujando) > 0 ? 'DIBUJANDO' : '');
    const mu = p.musica;
    if (!mu || !mu.despierto) ponerChip(musica, 'apagado', mu?.error ? 'MÚSICA: ERROR' : '', mu?.error ?? '');
    else ponerChip(musica, mu.error ? 'error' : 'ok', `♪ ${mu.acorde}`, mu.error ?? `${num(mu.voces)} notas sonando · ${num(mu.continuas)} voces largas`);
  });
  return { el, activo: e => e?.escena === '6' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// CÁMARA DEL ESCENARIO
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const RESOLUCIONES = [
  [1280, 720, 30], [1920, 1080, 30], [1280, 720, 60], [960, 540, 30], [640, 480, 30], [1920, 1080, 60],
];
const BORDES = {
  xIzq: { nombre: 'Borde izquierdo', boton: 'IZQ' },
  xDer: { nombre: 'Borde derecho', boton: 'DER' },
  yArriba: { nombre: 'Borde de arriba', boton: 'ARRIBA' },
  yAbajo: { nombre: 'Borde de abajo', boton: 'ABAJO' },
};

export function panelCamara(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  // Vista fluida: si la botonera está en la misma compu que la salida (localhost, o sin servidor en el
  // mismo Chrome), abre la MISMA cámara directo (30 cuadros por segundo) en vez de las miniaturas que
  // manda la salida. Encima van las personas que detecta la salida. Desde un iPad: miniaturas.
  const local = SIN_SERVIDOR || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  let video = null, idAbierto = null;
  const enVivo = () => video && video.readyState >= 2;
  // La imagen que se dibuja (la cámara local o la miniatura de la salida): la usa también la vista simple.
  const fuente = () => ({ img: enVivo() ? video : S.mini.img, fresca: enVivo() || ctx.fresco('mini'), espejar: enVivo() && !!S.config.camara.espejo });
  const alCuadro = new Set();     // otras vistas que se redibujan con cada cuadro de la cámara local
  const marcarVistas = () => { lienzo.sucio = true; for (const f of alCuadro) f(); };
  const lienzo = ctx.lienzo(new Lienzo('lienzo', (g, W, H) => dibujarCamara(g, W, H, {
    ...fuente(), personas: ctx.personas(), cfg: S.config, estado: ctx.estadoFresco(), fijando: S.fijando, hover: S.hover,
  })));
  async function abrirLocal() {
    if (!local || !navigator.mediaDevices?.getUserMedia) return;
    const id = S.config.camara.deviceId || '';
    if (idAbierto === id) return;
    cerrarLocal();
    idAbierto = id;
    try {
      const st = await navigator.mediaDevices.getUserMedia({
        video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 640 }, height: { ideal: 360 } }, audio: false,
      });
      if (idAbierto !== id) { st.getTracks().forEach(t => t.stop()); return; }
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.srcObject = st;
      await v.play();
      video = v;
      // Si la cámara se desenchufa (o la toma otro programa), el video queda congelado en el último
      // cuadro y parecería en vivo: se suelta y vuelven las miniaturas de la salida (que avisan si no
      // llegan). No se reabre sola con la misma cámara (con '' podría abrir OTRA, la de la Mac, y
      // dibujar encima las personas de la cámara de la salida); sí si se elige otra.
      for (const tr of st.getVideoTracks()) {
        tr.addEventListener('ended', () => {
          if (video !== v) return;
          st.getTracks().forEach(x => x.stop());
          video = null;
          marcarVistas();
        });
      }
      const marcar = () => { if (video !== v) return; marcarVistas(); v.requestVideoFrameCallback(marcar); };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(marcar);
      else { const bucle = () => { if (video !== v) return; marcarVistas(); requestAnimationFrame(bucle); }; bucle(); }
    } catch { video = null; /* sin permiso o en uso: quedan las miniaturas */ }
  }
  function cerrarLocal() {
    if (video) { video.srcObject?.getTracks?.().forEach(t => t.stop()); video = null; }
    idAbierto = null;
  }
  ctx.on('config', () => { abrirLocal(); });
  addEventListener('pagehide', cerrarLocal);
  abrirLocal();
  const vista = h('div', { class: 'vista vista-camara' }, lienzo.canvas);
  const fraccion = e => {
    const r = vista.getBoundingClientRect();
    return { x: limitar((e.clientX - r.left) / Math.max(1, r.width)), y: limitar((e.clientY - r.top) / Math.max(1, r.height)) };
  };
  vista.addEventListener('pointermove', e => { if (S.fijando) { S.hover = fraccion(e); lienzo.sucio = true; } });
  vista.addEventListener('pointerleave', () => { if (S.hover != null) { S.hover = null; lienzo.sucio = true; } });
  vista.addEventListener('click', e => {
    const modo = S.fijando;
    if (!modo || !BORDES[modo]) return;
    const fr = fraccion(e);
    const v = Math.round((modo[0] === 'x' ? fr.x : fr.y) * 1000) / 1000;
    ctx.cambiar(`camara.${modo}`, v, true);
    ctx.log('info', `${BORDES[modo].nombre} fijado en ${f3(v)}`);
    // Los bordes cruzados dan vuelta la pantalla: se avisa (puede ser a propósito, pero casi nunca).
    const c = { ...S.config.camara, [modo]: v };
    if (c.xIzq >= c.xDer) ctx.avisar('Ojo: el borde izquierdo quedó a la derecha del derecho.', 'aviso');
    else if (c.yArriba >= c.yAbajo) ctx.avisar('Ojo: el borde de arriba quedó debajo del de abajo.', 'aviso');
    ctx.fijar(null);
  });

  const botonesFijar = Object.entries(BORDES).map(([modo, b]) => {
    const el = boton([`FIJAR ${b.boton}`, h('small', {}, 'click en la imagen')], () => ctx.fijar(S.fijando === modo ? null : modo),
      { clase: `fijar fijar-${modo}`, titulo: `El próximo click en la imagen fija el ${b.nombre.toLowerCase()} de la pantalla` });
    return { modo, el };
  });
  ctx.on('fijar', () => {
    for (const b of botonesFijar) clase(b.el, 'activo', S.fijando === b.modo);
    clase(vista, 'fijando', !!S.fijando);
    lienzo.sucio = true;
  });

  const estadoCam = h('div', { class: 'chips' });
  const errores = h('div', { class: 'errores' });
  // Sin los bordes de arriba y abajo, la salida no sabe dónde cae la ventana de la llamada en la
  // imagen: sólo ignora a una persona de medio cuerpo (nunca a alguien con las piernas a la vista).
  const avisoY = nota('Marcá ARRIBA y ABAJO de la pantalla (FIJAR + click en la imagen): sin eso, la persona de la llamada sólo se ignora si se ve de medio cuerpo.', 'alerta');
  avisoY.hidden = true;
  const resumen = h('span', { class: 'resumen' });

  const expo = F.seg('camara.exposicion', '', [
    { valor: 'auto', texto: 'AUTO', ayuda: 'La cámara ajusta la exposición sola' },
    { valor: 'fija', texto: 'FIJA', ayuda: 'Traba la exposición: la pantalla LED cambia mucho de brillo y la cámara no tiene que corregir' },
  ]);
  const expoEstado = chip('expo');
  const filaExpo = h('div', { class: 'fila fila-seg', title: 'Exposición de la cámara del escenario' },
    h('span', { class: 'etq' }, 'Exposición'), h('div', { class: 'seg-con-chip' }, expo.el, expoEstado));

  const resol = new Selector({
    etiqueta: 'Resolución',
    opciones: RESOLUCIONES.map(([w, hh, f]) => ({ valor: `${w}x${hh}@${f}`, texto: `${w}×${hh} · ${f} fps` })),
    alCambiar: v => {
      const m = /^(\d+)x(\d+)@(\d+)$/.exec(v);
      if (m) ctx.cambios({ camara: { ancho: Number(m[1]), alto: Number(m[2]), fps: Number(m[3]) } });
    },
  });
  ctx.on('config', c => resol.setValor(`${c.camara.ancho}x${c.camara.alto}@${c.camara.fps}`));

  const el = panel({
    id: 'camara', titulo: 'CÁMARA DEL ESCENARIO', chip: 'ESC. 2 · 3', extra: estadoCam,
    cuerpo: [
      vista,
      h('div', { class: 'fijar-grupo' }, botonesFijar.map(b => b.el)),
      errores,
      h('div', { class: 'dos' },
        F.int('camara.ignorarLlamada', 'Ignorar llamada', { ayuda: 'Con la llamada abierta, la persona que se ve adentro de la ventana no cuenta (no camina ni salta)' }).el,
        F.int('camara.espejo', 'Espejo', { ayuda: 'Invierte izquierda/derecha de la imagen antes de todo lo demás' }).el),
      avisoY,
      filaExpo,
      plegable(h('span', {}, 'Calibración y detección ', resumen), [
        F.desl('camara.xIzq').el, F.desl('camara.xDer').el, F.desl('camara.yArriba').el, F.desl('camara.yAbajo').el,
        F.desl('camara.pisoMin').el, F.desl('camara.alturaMin').el, F.desl('camara.confianza').el,
        F.seg('camara.modelo', 'Modelo', [
          { valor: 'yolo11n-pose', texto: 'RÁPIDO (n)', ayuda: 'yolo11n-pose: más rápido' },
          { valor: 'yolo11s-pose', texto: 'PRECISO (s)', ayuda: 'yolo11s-pose: más preciso, más lento' },
        ]).el,
        F.sel('camara.deviceId', 'Cámara', () => [
          { valor: '', texto: '(la cámara por defecto)' },
          ...(S.dispositivos.camaras ?? []).map(c => ({ valor: c.id, texto: c.nombre || `cámara ${String(c.id).slice(0, 6)}` })),
        ]).el,
        resol.el,
      ], { clave: 'camara-calibracion' }),
    ],
  });

  ctx.on('miniatura', img => {
    if (img?.naturalWidth && img?.naturalHeight) vista.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
  });
  ctx.on('config', c => {
    const k = c.camara;
    avisoY.hidden = !(k.ignorarLlamada && k.yArriba <= 0 && k.yAbajo >= 1);
    poner(resumen, `· x ${f2(k.xIzq)}–${f2(k.xDer)} · y ${f2(k.yArriba)}–${f2(k.yAbajo)} · ${k.modelo === 'yolo11s-pose' ? 'preciso' : 'rápido'}${k.espejo ? ' · espejo' : ''}`);
  });
  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const c = e?.camara;
    const chips = [];
    if (!c) chips.push(['apagado', 'SIN DATOS']);
    else {
      chips.push([c.camara === 'ok' ? 'ok' : c.camara === 'error' ? 'error' : 'alerta', `CÁMARA ${c.camara === 'ok' ? 'OK' : String(c.camara ?? '?').toUpperCase()}`]);
      chips.push([c.modelo === 'ok' ? 'ok' : c.modelo === 'error' ? 'error' : 'alerta', c.modelo === 'ok' ? `${String(c.backend ?? '?').toUpperCase()}` : `MODELO ${String(c.modelo ?? '?').toUpperCase()}`]);
      if (c.modelo === 'ok') chips.push([num(c.fps) >= 12 ? 'ok' : 'alerta', `${Math.round(num(c.fps))} fps · ${f1ms(c.ms)}`]);
      chips.push(['apagado', `${num(e.personas)} PERSONA${num(e.personas) === 1 ? '' : 'S'}`]);
    }
    const firma = JSON.stringify(chips);
    if (estadoCam.dataset.firma !== firma) {
      estadoCam.dataset.firma = firma;
      estadoCam.replaceChildren(...chips.map(([k, t]) => h('span', { class: `chip ${k}` }, t)));
    }
    // Con el modelo andando, modeloError es sólo un aviso («sigo con …», «sin WebGPU: uso yolo11n…»).
    const errs = [c?.camaraError && `Cámara: ${c.camaraError}`, c?.modeloError && `${c.modelo === 'ok' ? 'Aviso' : 'Modelo'}: ${c.modeloError}`].filter(Boolean);
    const fe = errs.join('\n');
    if (errores.dataset.firma !== fe) { errores.dataset.firma = fe; errores.replaceChildren(...errs.map(t => h('div', {}, t))); }

    // Exposición: lo que pidió la config y lo que la cámara pudo hacer.
    const pedida = S.config.camara.exposicion;
    const real = c?.exposicion;
    if (!c || !real) ponerChip(expoEstado, 'apagado', '—', 'La salida todavía no informa la exposición');
    else if (real === 'no-soportada') ponerChip(expoEstado, 'alerta', 'NO SOPORTADA', 'Esta cámara no deja trabar la exposición: queda en automático');
    else if (real === 'fija') ponerChip(expoEstado, 'ok', 'FIJA ✓', 'La exposición está trabada');
    else ponerChip(expoEstado, pedida === 'fija' ? 'alerta' : 'apagado', pedida === 'fija' ? 'TODAVÍA AUTO' : 'AUTO', '');
    lienzo.sucio = true;
  });
  return { el, activo: e => ['2', '3'].includes(e?.escena), fuente, alCuadro: fn => alCuadro.add(fn) };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// ELEMENTOS
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelElementos(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const filas = [0, 1, 2, 3].map(i => {
    const nombre = ctx.ligar(`elementos.${i}.nombre`, new Texto({ etiqueta: `Nombre del elemento ${i + 1}` }));
    const archivo = F.sel(`elementos.${i}.archivo`, '', () => [
      { valor: '', texto: '(generado)' },
      ...(S.archivos.elementos ?? []).map(f => ({ valor: f, texto: f.startsWith(PREFIJO) ? `${f.slice(PREFIJO.length)} · en este navegador` : f })),
    ]);
    archivo.sel.setAttribute('aria-label', `Archivo del elemento ${i + 1}`);
    const estado = h('span', { class: 'chip' });
    const error = h('div', { class: 'el-error' });
    const el = h('div', { class: 'elemento' },
      h('span', { class: 'el-num', style: { background: COLOR_ELEMENTO[i] } }, String(i + 1)),
      nombre.el, archivo.el, estado, error);
    return { el, estado, error };
  });
  const refrescar = boton('↻ ACTUALIZAR LISTA', () => ctx.pedirArchivos(), { clase: 'chico', titulo: 'Vuelve a leer public/elementos/' });
  const cuantos = h('span', { class: 'nota fina' });
  // Sin servidor (GitHub Pages) no hay carpeta: los archivos se cargan acá y quedan en el navegador.
  let cargar = null;
  if (SIN_SERVIDOR) {
    const entrada = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true, style: { display: 'none' } });
    const bCargar = boton('＋ CARGAR ARCHIVO', () => entrada.click(), { clase: 'chico', titulo: 'Imágenes o videos: quedan guardados en este navegador' });
    entrada.addEventListener('change', async () => {
      const archivos = [...(entrada.files ?? [])];
      entrada.value = '';
      if (!archivos.length) return;
      bCargar.disabled = true;
      const texto = bCargar.textContent;
      bCargar.textContent = 'GUARDANDO…';
      try { await navigator.storage?.persist?.(); } catch { /* el navegador decide */ }
      let bien = 0;
      for (const f of archivos) {
        try { await guardarArchivo(f.name, f); bien++; }
        catch (e) { ctx.avisar(`No se pudo guardar ${f.name}: ${e?.message ?? e}`, 'error'); }
      }
      bCargar.textContent = texto;
      bCargar.disabled = false;
      if (bien) { ctx.pedirArchivos(); ctx.avisar(`${bien} archivo${bien === 1 ? '' : 's'} guardado${bien === 1 ? '' : 's'} en este navegador.`, 'info'); }
    });
    cargar = h('span', {}, entrada, bCargar);
  }
  const el = panel({
    id: 'elementos', titulo: 'ELEMENTOS', extra: SIN_SERVIDOR ? h('span', {}, cargar, refrescar) : refrescar,
    cuerpo: [
      h('div', { class: 'elementos' }, filas.map(f => f.el)),
      SIN_SERVIDOR
        ? h('p', { class: 'nota' }, 'Tocá ＋ CARGAR ARCHIVO para sumar imágenes o videos: quedan guardados en este navegador (la salida tiene que estar abierta en el mismo). ', cuantos)
        : h('p', { class: 'nota' }, 'Poné imágenes o videos en ', h('code', {}, 'itba/public/elementos/'), ' y tocá ACTUALIZAR LISTA. ', cuantos),
    ],
  });
  ctx.on('archivos', () => {
    const n = (S.archivos.elementos ?? []).length;
    poner(cuantos, n ? `Hay ${n} archivo${n === 1 ? '' : 's'}.` : 'Todavía no hay ninguno: se usan los visuales generados.');
  });
  ctx.on('estado', () => {
    const lista = ctx.estadoFresco()?.render?.elementos;
    filas.forEach((f, i) => {
      const r = Array.isArray(lista) ? lista[i] : null;
      let txt = '—', k = 'apagado';
      if (r) {
        const tipo = String(r.tipo ?? '?').toUpperCase();
        if (r.error) { txt = `⚠ ${tipo}`; k = 'error'; }
        else if (r.ok) { txt = `${tipo} ✓`; k = 'ok'; }
        else { txt = 'CARGANDO…'; k = 'alerta'; }
      }
      poner(f.estado, txt);
      f.estado.className = `chip ${k}`;
      poner(f.error, r?.error ? String(r.error) : '');
    });
  });
  return { el, activo: () => false };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// AUDIO: volúmenes, salida, MIDI de salida y los botones de escena del controlador
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelAudio(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const midiCanal = ctx.ligar('audio.midiCanal', new Numero({ etiqueta: 'Canal', min: 1, max: 16 }));
  const notas = [['bombo', 'Bombo'], ['snare', 'Snare'], ['shaker', 'Maracas']].map(([k, t]) => ctx.ligar(`audio.notas.${k}`, new Numero({ etiqueta: t, min: 0, max: 127 })));
  const probar = [['bombo', 'BOMBO'], ['snare', 'SNARE'], ['shaker', 'MARACAS']].map(([s, t]) => ctx.pad(s, new Pad({ texto: t, clase: `pad-chico pad-${s}`, alTocar: () => ctx.accion('golpe', { s }) })));
  const bRing = boton('RING', () => ctx.ring(), { clase: 'ring prueba' });
  ctx.on('estado', () => clase(bRing, 'activo', ctx.ringActual?.() ?? false));
  const err = h('div', { class: 'errores' });
  ctx.on('estado', () => {
    const t = ctx.estadoFresco()?.audio?.error ?? '';
    if (err.dataset.firma !== t) { err.dataset.firma = t; err.replaceChildren(...(t ? [h('div', {}, `Audio: ${t}`)] : [])); }
  });

  // Botones de escena del controlador MIDI: una fila por escena (APRENDER = el próximo botón que se toque).
  const filasEsc = ESCENAS.map(e => {
    const asign = chip('asignado');
    const ruta = `midi.escenas.${e.id}`;
    const el = h('div', { class: 'asignacion', 'data-id': e.id },
      h('span', { class: 'asig-esc' }, h('b', {}, e.id), ` ${e.nombre}`),
      asign,
      botonAprender(ctx, ruta, 'ESPERANDO…'),
      boton('OLVIDAR', () => { ctx.cambiar(ruta, ''); ctx.log('info', `MIDI: la escena ${e.id} ya no tiene botón`); }, { clase: 'chico olvidar' }));
    return { e, el, asign, ruta };
  });
  const pintarAsign = () => {
    for (const f of filasEsc) {
      if (S.aprendiendo?.ruta === f.ruta) ponerChip(f.asign, 'alerta', 'TOCÁ EL BOTÓN', 'Tocá el botón del controlador que va a disparar esta escena');
      else {
        const a = S.config.midi?.escenas?.[f.e.id] ?? '';
        ponerChip(f.asign, a ? 'vivo' : 'apagado', textoAsignacion(a), ayudaAsignacion(a));
      }
    }
  };
  ctx.on('config', pintarAsign);
  ctx.on('aprender', pintarAsign);

  const el = panel({
    id: 'audio', titulo: 'AUDIO',
    cuerpo: [
      ['audio.master', 'audio.grave', 'audio.bombo', 'audio.snare', 'audio.shaker', 'audio.ring'].map(r => F.desl(r).el),
      sub('Ambientes (escena 2) e interferencia (5)'),
      ['audio.agua', 'audio.fuego', 'audio.tierra', 'audio.aire', 'audio.vapor', 'audio.interferencia', 'audio.peces'].map(r => F.desl(r).el),
      err,
      F.sel('audio.salidaId', 'Salida de audio', () => [
        { valor: '', texto: '(la del sistema)' },
        ...(S.dispositivos.audio ?? []).map(d => ({ valor: d.id, texto: d.nombre || String(d.id).slice(0, 10) })),
      ]).el,
      sub('Botones de escena del controlador MIDI'),
      h('div', { class: 'asignaciones' }, filasEsc.map(f => f.el)),
      monitorMidi(ctx).el,
      sub('MIDI de salida (opcional: además del sonido, manda notas)'),
      F.sel('audio.midiSalida', 'Salida MIDI', () => [
        { valor: '', texto: '(ninguna)' },
        ...(S.dispositivos.midi ?? []).map(d => ({ valor: d.id, texto: d.nombre || String(d.id) })),
      ]).el,
      h('div', { class: 'dos' }, boton('BUSCAR MIDI', () => buscarMidi(ctx), { clase: 'chico buscar-midi', titulo: 'Pide el permiso de MIDI (una sola vez) y lista las entradas y salidas' }),
        h('div', { class: 'nota fina' }, 'Chrome pide permiso la primera vez: aceptalo acá, en la Mac de la salida (vale también para ella).')),
      h('div', { class: 'midi' }, midiCanal.el, notas.map(n => n.el)),
      sub('Probar'),
      h('div', { class: 'cuatro' }, probar.map(p => p.el), bRing),
    ],
  });
  pintarAsign();
  return { el, activo: () => false };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// SISTEMA
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelSistema(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const recargar = botonConfirmar('RECARGAR SALIDA', () => ctx.accion('recargar'), { clase: 'peligro' });
  const secciones = [{ valor: '', texto: 'TODO' }, ...Object.keys(CONFIG_DEFECTO).filter(k => k !== 'version').map(k => ({ valor: k, texto: NOMBRE_SECCION[k] ?? k }))];
  const selSeccion = new Selector({ opciones: secciones, alCambiar: () => restablecer.refrescar() });
  selSeccion.setValor('camara', true);
  const nombreSel = () => secciones.find(s => s.valor === selSeccion.valor)?.texto ?? '';
  const restablecer = botonConfirmar(() => `RESTABLECER ${nombreSel().toUpperCase()}`, () => {
    ctx.reset(selSeccion.valor);
  }, { clase: 'peligro' });

  const urls = h('div', { class: 'urls' });
  const urlsSimple = h('div', { class: 'urls urls-simple' });
  const registro = h('ol', { class: 'registro' });
  ctx.on('red', () => {
    const lista = S.red ?? [];
    const enlaces = l => (lista.length ? l.map(u => h('a', { href: u, target: '_blank', rel: 'noopener' }, u)) : [h('span', { class: 'nota' }, 'Sin red (sólo esta Mac).')]);
    urls.replaceChildren(...enlaces(lista));
    urlsSimple.replaceChildren(...enlaces(lista.map(u => String(u).replace(/control\.html$/, 'simple.html'))));
  });
  ctx.on('registro', item => {
    const li = h('li', { class: `reg-${item.tipo}` },
      h('time', {}, item.hora), h('span', { class: 'reg-tipo' }, item.tipo), h('span', { class: 'reg-txt' }, item.texto));
    registro.prepend(li);
    while (registro.childElementCount > 40) registro.lastElementChild.remove();
  });

  const el = panel({
    id: 'sistema', titulo: 'SISTEMA',
    cuerpo: [
      h('div', { class: 'dos' }, recargar, h('div', { class: 'nota fina' }, 'Recarga la página de la pantalla: retoma la escena en la que estaba.')),
      sub('Volver a los valores por defecto'),
      h('div', { class: 'reset' }, selSeccion.el, restablecer),
      plegable('Render de la salida', [F.desl('render.escala').el, F.desl('render.grano').el], { clave: 'sistema-render' }),
      ...(SIN_SERVIDOR
        ? [sub('Modo sin servidor'), h('p', { class: 'nota' }, 'La botonera y la salida tienen que estar en este mismo Chrome (mismo perfil, otra ventana). Para usar la botonera desde un iPad o un teléfono, usá el modo con servidor en la Mac (ABRIR ITBA.command).')]
        : [sub('Botonera SIMPLE para el iPad (misma red)'), urlsSimple, sub('Botonera completa desde otro dispositivo'), urls]),
      sub('Registro'),
      registro,
      h('p', { class: 'nota fina teclas' },
        'Teclas: ', h('kbd', {}, '0'), '–', h('kbd', {}, '6'), ' escenas · ', h('kbd', {}, 'V'), ' vista simple · ', h('kbd', {}, 'ESPACIO'), ' paso auto · ',
        h('kbd', {}, 'B'), ' bombo · ', h('kbd', {}, 'N'), ' snare · ', h('kbd', {}, 'M'), ' maracas · ',
        h('kbd', {}, 'R'), ' ring · ', h('kbd', {}, 'A'), ' atender · ', h('kbd', {}, 'C'), ' colgar · ', h('kbd', {}, 'Esc'), ' cancela'),
    ],
  });
  return { el, activo: () => false };
}

export { apretar };
