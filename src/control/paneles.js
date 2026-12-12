// Los paneles de la botonera. Cada uno arma su DOM con las piezas de ui.js, liga sus controles a
// rutas de la configuración (ctx.ligar) y se actualiza con lo que manda la salida (ctx.on('estado'),
// 'vision', etc.). Ninguno habla directo con el WebSocket: todo pasa por ctx (ver main.js).
//
// Cada panel devuelve { el, activo(estado, config) → bool }: el panel de la escena en pantalla se
// resalta, para que en vivo el ojo vaya directo a lo que importa.
import { CONFIG_DEFECTO, ESCENAS } from '../comun/config.js';
import { SIN_SERVIDOR } from '../comun/modo.js';
import { PREFIJO, guardarArchivo } from '../comun/archivosLocales.js';
import {
  h, poner, clase, ahora, num, limitar, f2, f3, hz, seg, seg1, pct, veces, mmss,
  Deslizador, FaderAltura, Interruptor, Segmentado, Selector, Numero, Texto, Medidor, Pad, Pastilla, Lienzo,
  boton, botonConfirmar, plegable, apretar,
} from './ui.js';
import { COLOR_ELEMENTO, COLOR_GOLPE, colorId, dibujarCamara, dibujarLlamada, dibujarPistaCostura, dibujarPistaSaltos } from './dibujos.js';

// ── Rangos de los deslizadores (por ruta: el mismo valor puede aparecer en dos paneles) ──────────
const pantallasPorSeg = v => (Number.isFinite(v) ? `${v.toFixed(2)} p/s` : '—');
const q = v => (Number.isFinite(v) ? `Q ${v.toFixed(1)}` : '—');
export const DESL = {
  'camara.confianza': { etiqueta: 'Confianza mín.', min: 0.1, max: 0.9, paso: 0.01, formato: f2, ayuda: 'Confianza mínima de YOLO para aceptar a una persona' },
  'camara.alturaMin': { etiqueta: 'Alto mínimo', min: 0, max: 0.6, paso: 0.01, formato: pct, ayuda: 'Descarta personas cuya caja mide menos que esto (fracción del alto de la imagen): gente lejos, público' },
  'camara.pisoMin': { etiqueta: 'Piso mínimo', min: 0, max: 1, paso: 0.005, formato: f3, ayuda: 'Sólo cuentan las personas con los pies por debajo de esta línea (0 = no filtra)' },
  'camara.xIzq': { etiqueta: 'Borde izq.', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'x de la imagen de la cámara que cae en el borde IZQUIERDO de la pantalla' },
  'camara.xDer': { etiqueta: 'Borde der.', min: 0, max: 1, paso: 0.001, formato: f3, ayuda: 'x de la imagen de la cámara que cae en el borde DERECHO de la pantalla' },
  'costura.desfase': { etiqueta: 'Desfase', min: -0.3, max: 0.3, paso: 0.005, formato: f3, centro: 0, ayuda: 'Dónde va la línea respecto de la persona (fracción de pantalla; negativo = atrás de ella)' },
  'costura.velocidadMax': { etiqueta: 'Velocidad máx.', min: 0.1, max: 6, paso: 0.05, formato: pantallasPorSeg, ayuda: 'Tope de velocidad de la línea, en anchos de pantalla por segundo' },
  'costura.suavizado': { etiqueta: 'Suavizado', min: 0, max: 0.5, paso: 0.005, formato: seg, ayuda: 'Cuánto tarda la línea en alcanzar a la persona (chico = pegada a ella)' },
  'costura.completarDesde': { etiqueta: 'Completa desde', min: 0.5, max: 1, paso: 0.01, formato: f2, ayuda: 'Si la persona sale de cuadro pasado este punto del otro lado, la línea termina de cruzar sola' },
  'costura.barridoSeg': { etiqueta: 'Duración barrido', min: 1, max: 20, paso: 0.5, formato: seg1, ayuda: 'Cuánto tarda el BARRIDO AUTO en cruzar la pantalla' },
  'costura.amplitud': { etiqueta: 'Ondulación', min: 0, max: 0.15, paso: 0.001, formato: f3, ayuda: 'Cuánto ondula la línea a lo largo de su alto' },
  'costura.ancho': { etiqueta: 'Ancho fusión', min: 0.01, max: 0.4, paso: 0.005, formato: f3, ayuda: 'Ancho de la zona donde los dos contenidos se funden, a cada lado del borde' },
  'costura.desplazamiento': { etiqueta: 'Desplazamiento', min: 0, max: 0.3, paso: 0.002, formato: f3, ayuda: 'Fuerza del desplazamiento líquido cerca del borde' },
  'costura.fusion': { etiqueta: 'Fusión', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: 'Cuánto se meten los contenidos uno en el otro (0 = corte nítido)' },
  'costura.linea': { etiqueta: 'Línea', min: 0, max: 1, paso: 0.05, formato: f2, ayuda: 'Intensidad de la línea fina del borde (0 = sin línea)' },
  'costura.grosor': { etiqueta: 'Grosor línea', min: 0.2, max: 4, paso: 0.05, formato: veces },
  'horizontal.velocidad': { etiqueta: 'Velocidad auto', min: 0, max: 0.3, paso: 0.005, formato: f3, ayuda: 'Qué tan rápido deriva la línea en modo AUTO' },
  'horizontal.grosor': { etiqueta: 'Grosor', min: 0.001, max: 0.05, paso: 0.001, formato: f3, ayuda: 'Grosor de la línea (fracción del alto de la pantalla)' },
  'horizontal.corteMin': { etiqueta: 'Filtro abajo', min: 20, max: 400, paso: 1, log: true, formato: hz, ayuda: 'Frecuencia del pasabajos con la línea abajo de todo' },
  'horizontal.corteMax': { etiqueta: 'Filtro arriba', min: 200, max: 12000, paso: 10, log: true, formato: hz, ayuda: 'Frecuencia del pasabajos con la línea arriba de todo' },
  'horizontal.resonancia': { etiqueta: 'Resonancia', min: 0.5, max: 20, paso: 0.1, formato: q },
  'saltos.umbral': { etiqueta: 'Umbral', min: 0.02, max: 0.3, paso: 0.005, formato: f3, ayuda: 'Cuánto se tienen que elevar los pies (fracción del alto del cuerpo) para contar como salto' },
  'saltos.enfriamiento': { etiqueta: 'Enfriamiento', min: 0.05, max: 1.5, paso: 0.01, formato: seg, ayuda: 'Tiempo mínimo entre dos golpes de la misma persona' },
  'saltos.flashMs': { etiqueta: 'Flash invertido', min: 0, max: 400, paso: 10, formato: v => `${Math.round(v)} ms`, ayuda: 'Cuánto dura el negativo de la pantalla con cada golpe (0 = sin flash)' },
  'saltos.division': { etiqueta: 'División', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: 'x de pantalla que separa el bombo (izquierda) del snare (derecha)' },
  'shaker.sensibilidad': { etiqueta: 'Sensibilidad', min: 0.3, max: 3, paso: 0.05, formato: f2, ayuda: '0.3 = hay que sacudir fuerte · 3 = cualquier gesto suena' },
  'llamada.recorte.l': { etiqueta: 'Recorte izq.', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.r': { etiqueta: 'Recorte der.', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.t': { etiqueta: 'Recorte arriba', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.recorte.b': { etiqueta: 'Recorte abajo', min: 0, max: 0.45, paso: 0.005, formato: pct },
  'llamada.alto': { etiqueta: 'Alto ventana', min: 0.2, max: 1, paso: 0.01, formato: pct, ayuda: 'Alto de la ventana de la llamada en la pantalla' },
  'llamada.cy': { etiqueta: 'Centro vertical', min: 0, max: 1, paso: 0.01, formato: f2, ayuda: '0 = arriba · 1 = abajo' },
  'audio.master': { etiqueta: 'Master', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.grave': { etiqueta: 'Grave', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'Volumen del grave (drone)' },
  'audio.bombo': { etiqueta: 'Bombo', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.snare': { etiqueta: 'Snare', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.shaker': { etiqueta: 'Shaker', min: 0, max: 1, paso: 0.01, formato: pct },
  'audio.ring': { etiqueta: 'Ring', min: 0, max: 1, paso: 0.01, formato: pct, ayuda: 'Volumen del tono de llamada' },
  'render.escala': { etiqueta: 'Resolución', min: 0.5, max: 1, paso: 0.05, formato: pct, ayuda: 'Resolución interna del render respecto de la ventana (bajala si no llega a 60 fps)' },
  'render.grano': { etiqueta: 'Grano', min: 0, max: 0.3, paso: 0.005, formato: f3 },
};

const NOMBRE_SECCION = {
  camara: 'Cámara', costura: 'Línea / costura', escenas: 'Escenas', elementos: 'Elementos', horizontal: 'Horizontal',
  saltos: 'Saltos', shaker: 'Shaker', llamada: 'Llamada', audio: 'Audio', render: 'Render',
};

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;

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
const fila = (...hijos) => h('div', { class: 'botonera-fila' }, hijos);
const nota = (texto, c = '') => h('p', { class: `nota ${c}` }, texto);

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
      ctx.on('config', refrescar); ctx.on('archivos', refrescar); ctx.on('dispositivos', refrescar);
      return ctx.ligar(ruta, s);
    },
  };
}

export function opcionesElementos(ctx) {
  return (ctx.S.config.elementos ?? []).map((e, i) => ({ valor: i, texto: `${i + 1} · ${e?.nombre || `Elemento ${i + 1}`}` }));
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// CABECERA: marca, pastillas de estado, avisos grandes y la barra de escenas
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function cabecera(ctx) {
  const { S } = ctx;
  const P = {
    servidor: new Pastilla('SERVIDOR'), salida: new Pastilla('SALIDA'), audio: new Pastilla('AUDIO'),
    camara: new Pastilla('CÁMARA'), llamada: new Pastilla('LLAMADA'), manos: new Pastilla('MANOS'), render: new Pastilla('RENDER'),
  };
  const activar = h('button', { type: 'button', class: 'pas-boton', hidden: true }, 'ACTIVAR');
  activar.addEventListener('click', () => ctx.accion('audio'));
  P.audio.el.append(activar);
  const reloj = h('div', { class: 'reloj' });
  const avisos = h('div', { class: 'avisos' });
  let firmaAvisos = '';

  const escenas = barraEscenas(ctx);
  const el = h('header', { class: 'cabecera' },
    h('div', { class: 'barra' },
      h('div', { class: 'marca' }, 'ITBA', h('span', {}, '·'), 'BOTONERA'),
      h('div', { class: 'pastillas' }, Object.values(P).map(p => p.el)),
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
    else if (S.salida.n > 1) P.salida.set('alerta', `${S.salida.n} ABIERTAS`, 'hay más de una salida conectada');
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

    // Cámara
    const c = e?.camara;
    const [nc, tc, ttc] = textoCamara(c);
    P.camara.set(e ? nc : 'apagado', e ? tc : '—', ttc);

    // Llamada
    const ll = e?.llamada;
    if (!e || !ll) P.llamada.set('apagado', '—');
    else if (ll.conectada) P.llamada.set('ok', ll.ancho && ll.alto ? `${ll.ancho}×${ll.alto}` : 'OK', ll.detalle ?? '');
    else P.llamada.set(e.escena === '4b' ? 'error' : 'apagado', 'SIN VIDEO', ll.detalle ?? '');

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
      if (S.salida.n > 1) lista.push(['alerta', `HAY ${S.salida.n} SALIDAS ABIERTAS`, 'Responden y suenan todas: cerrá las que sobran.']);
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
    const espera = e?.pendiente ?? null;           // la salida espera que la línea termine de cruzar
    const loc = S.pendienteLocal;
    for (const x of items) {
      const id = x.e.id;
      const esActiva = id === activa;
      const esperando = espera === id;
      const enviando = loc?.id === id && !esActiva && !esperando;
      clase(x.b, 'activa', esActiva);
      clase(x.b, 'dudosa', esActiva && !e);
      clase(x.b, 'pendiente', enviando || esperando);
      poner(x.estado, esActiva ? (e ? 'EN PANTALLA' : 'SIN CONFIRMAR') : esperando ? 'ESPERA A LA LÍNEA' : enviando ? 'ENVIANDO…' : '');
      poner(x.tiempo, esActiva && e ? mmss(num(e.escenaSeg, NaN)) : '');
    }
  }
  return { el, actualizar, boton: id => items.find(x => x.e.id === id)?.b };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 3) HORIZONTAL (escena 1)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelHorizontal(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const fader = new FaderAltura({
    etiqueta: 'ALTURA',
    alCambiar: (v, final) => {
      // Mover el fader pasa la horizontal a MANUAL de verdad (en la config): el botón lo muestra y
      // AUTO vuelve a la deriva. La sala reenvía en orden: llega la config y después la acción.
      if (S.config.horizontal.modo !== 'manual') ctx.cambiar('horizontal.modo', 'manual');
      ctx.accion('altura', { v }, { clave: 'altura', final });
    },
  });
  const modo = F.seg('horizontal.modo', 'Modo', [
    { valor: 'auto', texto: 'AUTO', ayuda: 'La línea deriva sola' },
    { valor: 'manual', texto: 'MANUAL', ayuda: 'La mueve el fader ALTURA' },
  ]);
  const estilo = F.seg('horizontal.estilo', 'Estilo', [
    { valor: 'linea', texto: 'LÍNEA' }, { valor: 'horizonte', texto: 'HORIZONTE' },
  ]);
  const grave = F.desl('audio.grave', { etiqueta: 'Nivel grave' });
  const medNivel = new Medidor({ etiqueta: 'Suena', clase: 'med-grave' });
  const medCorte = new Medidor({ etiqueta: 'Filtro', clase: 'med-corte' });
  const modoReal = h('div', { class: 'nota fina' });

  const porEscena = ESCENAS.map(e => F.desl(`escenas.grave.${e.id}`, {
    etiqueta: `${e.id.toUpperCase()} · ${e.nombre}`, min: 0, max: 1, paso: 0.01, formato: pct,
    ayuda: `Nivel del grave al entrar a la escena ${e.id} (× el nivel grave)`,
  }));

  const el = panel({
    id: 'horizontal', titulo: 'HORIZONTAL', chip: 'ESC. 1',
    cuerpo: [
      h('div', { class: 'horiz' },
        fader.el,
        h('div', { class: 'horiz-der' }, modo.el, estilo.el, grave.el, medNivel.el, medCorte.el, modoReal,
          F.desl('horizontal.velocidad').el, F.desl('horizontal.grosor').el)),
      plegable('Avanzado: filtro y grave por escena', [
        F.desl('horizontal.corteMin').el, F.desl('horizontal.corteMax').el, F.desl('horizontal.resonancia').el,
        sub('Nivel del grave al entrar a cada escena'),
        porEscena.map(d => d.el),
      ], { clave: 'horizontal-avanzado' }),
    ],
  });

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const hz_ = e?.horizontal;
    if (hz_ && Number.isFinite(hz_.altura)) fader.setValor(hz_.altura);
    fader.setManual(hz_?.modo === 'manual');
    poner(modoReal, hz_ ? (hz_.modo === 'manual' ? 'La línea está en MANUAL (la mueve el fader).' : 'La línea deriva sola (AUTO). Mover el fader la pasa a manual.') : '');
    const nivel = num(e?.grave?.nivel);
    medNivel.set(nivel, pct(nivel));
    const corte = num(e?.grave?.corte, NaN);
    const H = S.config.horizontal;
    const fHz = Number.isFinite(corte) ? H.corteMin * Math.pow(Math.max(1e-6, H.corteMax / Math.max(1e-6, H.corteMin)), limitar(corte)) : NaN;
    medCorte.set(Number.isFinite(corte) ? corte : 0, hz(fHz));
  });
  ctx.on('config', c => fader.setEstilo(c.horizontal?.estilo));
  return { el, activo: e => e?.escena === '1' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 4) LÍNEA / COSTURA (escenas 2 y 3)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const MODOS_COSTURA = {
  persona: 'SIGUE PERSONA', manual: 'MANUAL', barrido: 'BARRIDO', completando: 'COMPLETANDO', quieta: 'QUIETA',
};

export function panelCostura(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const pista = ctx.lienzo(new Lienzo('pista pista-costura', (g, W, H) => dibujarPistaCostura(g, W, H, {
    estado: ctx.estadoFresco(), personas: ctx.personas(), cfg: S.config, nombre: ctx.nombreCapa,
  })));
  const manual = new Deslizador({
    etiqueta: 'MANUAL', min: 0, max: 1, paso: 0.001, formato: f3, apilado: true,
    ayuda: 'Arrastrá para llevar la línea a mano (pasa a modo manual). SEGUIR PERSONA la devuelve.',
    alCambiar: (v, final) => ctx.accion('costura', { x: v }, { clave: 'costura', final }),
  });
  const chipModo = h('span', { class: 'chip' });
  const chipCam = h('span', { class: 'chip' });
  const chipX = h('span', { class: 'chip cifra' });
  const chipCompleta = h('span', { class: 'chip' });

  const bSeguir = boton('SEGUIR PERSONA', () => ctx.accion('seguir'), { titulo: 'La línea vuelve a seguir a la persona' });
  const bBarrido = boton('BARRIDO AUTO', () => ctx.accion('barrido'), { titulo: 'La línea cruza sola (respaldo si la cámara falla)' });
  const bCompletar = boton('COMPLETAR', () => ctx.accion('completar'), { titulo: 'La línea termina de cruzar ya (≈ 1 s)' });

  const e2 = F.sel('escenas.e2.elemento', 'Escena 2 despliega', () => opcionesElementos(ctx), { numero: true });
  const e3 = F.sel('escenas.e3.elemento', 'Escena 3 despliega', () => opcionesElementos(ctx), { numero: true });

  const el = panel({
    id: 'costura', titulo: 'LÍNEA / COSTURA', chip: 'ESC. 2 · 3',
    cuerpo: [
      h('div', { class: 'pista-marco' }, pista.canvas),
      manual.el,
      h('div', { class: 'chips una-linea' }, chipModo, chipCam, chipX, chipCompleta),
      fila(bSeguir, bBarrido, bCompletar),
      h('div', { class: 'dos' }, e2.el, e3.el),
      plegable('Avanzado: seguimiento', [
        F.desl('costura.desfase').el, F.int('costura.soloAvanza', 'Sólo avanza', { ayuda: 'Apagado: la línea va y viene con la persona. Prendido: nunca retrocede' }).el,
        F.desl('costura.velocidadMax').el, F.desl('costura.suavizado').el,
        F.desl('costura.completarDesde').el, F.desl('costura.barridoSeg').el,
      ], { clave: 'costura-seguimiento' }),
      plegable('Avanzado: aspecto de la línea', [
        F.desl('costura.amplitud').el, F.desl('costura.ancho').el, F.desl('costura.desplazamiento').el,
        F.desl('costura.fusion').el, F.desl('costura.linea').el, F.desl('costura.grosor').el,
      ], { clave: 'costura-aspecto' }),
    ],
  });

  ctx.on('estado', () => {
    const e = ctx.estadoFresco();
    const c = e?.costura;
    const x = num(c?.x, NaN);
    if (Number.isFinite(x)) manual.setValor(limitar(x));
    const hay = !!(e?.nuevo);
    poner(chipModo, c ? (hay ? MODOS_COSTURA[c.modo] ?? String(c.modo ?? '?').toUpperCase() : 'SIN LÍNEA') : '—');
    clase(chipModo, 'vivo', hay && !c?.completa);
    poner(chipCam, c?.caminante != null ? `#${c.caminante} CAMINA` : 'NADIE CAMINA');
    clase(chipCam, 'apagado', c?.caminante == null);
    poner(chipX, `x ${f3(x)}`);
    poner(chipCompleta, c?.completa ? 'COMPLETA ✓' : hay ? 'CRUZANDO' : '—');
    clase(chipCompleta, 'ok', !!c?.completa);
    clase(bSeguir, 'activo', hay && c?.modo === 'persona');
    clase(bBarrido, 'activo', hay && c?.modo === 'barrido');
    clase(bCompletar, 'activo', hay && c?.modo === 'completando');
    clase(manual.el, 'activo', hay && c?.modo === 'manual');
  });
  return { el, activo: e => e?.escena === '2' || e?.escena === '3' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 5) SALTOS (escena 4a)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelSaltos(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const padBombo = ctx.pad('bombo', new Pad({ texto: 'BOMBO', tecla: 'B', clase: 'pad-bombo', alTocar: () => ctx.accion('golpe', { s: 'bombo' }) }));
  const padSnare = ctx.pad('snare', new Pad({ texto: 'SNARE', tecla: 'N', clase: 'pad-snare', alTocar: () => ctx.accion('golpe', { s: 'snare' }) }));
  const pista = ctx.lienzo(new Lienzo('pista pista-saltos', (g, W, H) => dibujarPistaSaltos(g, W, H, { personas: ctx.personas(), cfg: S.config })));
  const filas = h('div', { class: 'personas' });
  const vacio = nota('Nadie a la vista de la cámara.', 'vacio');
  const porId = new Map();
  const suena = h('div', { class: 'chips' });

  const bombo = F.sel('escenas.e4a.bombo', 'Bombo muestra', () => opcionesElementos(ctx), { numero: true, ayuda: 'Qué elemento asoma en la ranura de cada golpe de bombo' });
  const snare = F.sel('escenas.e4a.snare', 'Snare muestra', () => opcionesElementos(ctx), { numero: true, ayuda: 'Qué elemento asoma en la ranura de cada golpe de snare' });

  const el = panel({
    id: 'saltos', titulo: 'SALTOS', chip: 'ESC. 4A',
    extra: suena,
    cuerpo: [
      h('div', { class: 'pads dos' }, padBombo.el, padSnare.el),
      h('div', { class: 'pista-marco alto' }, pista.canvas),
      h('div', { class: 'personas-marco' }, filas, vacio),
      h('div', { class: 'dos' }, F.int('saltos.activo', 'Saltos activos').el, F.int('saltos.en4b', 'Suenan en 4B', { ayuda: 'Los saltos siguen sonando durante la llamada' }).el),
      F.desl('saltos.umbral').el,
      F.seg('saltos.disparo', 'Suena al', [{ valor: 'caida', texto: 'CAER' }, { valor: 'despegue', texto: 'DESPEGAR' }]).el,
      F.desl('saltos.flashMs').el,
      F.int('saltos.ranura', 'Ranura con otro elemento', { ayuda: 'Además del flash, abrir una ranura donde asoma otro elemento' }).el,
      F.desl('saltos.enfriamiento').el,
      F.desl('saltos.division').el,
      F.int('saltos.invertir', 'Invertir lados', { si: 'SNARE | BOMBO', no: 'BOMBO | SNARE', ayuda: 'Bombo a la derecha y snare a la izquierda' }).el,
      h('div', { class: 'dos' }, bombo.el, snare.el),
    ],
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
    const vale = cfg.activo && (e?.escena === '4a' || (e?.escena === '4b' && cfg.en4b));
    const txt = !cfg.activo ? 'APAGADOS' : vale ? 'SUENAN' : 'NO SUENAN EN ESTA ESCENA';
    if (suena.textContent !== txt) suena.replaceChildren(h('span', { class: `chip ${vale ? 'vivo' : 'apagado'}` }, txt));
  });
  return { el, activo: (e, c) => e?.escena === '4a' || (e?.escena === '4b' && c?.saltos?.en4b) };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 6) LLAMADA (escena 4b)
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelLlamada(ctx) {
  const { S, captura: cap } = ctx;
  const F = fabricas(ctx);

  // Ring / atender / colgar.
  let ringLocal = null;                           // { on, t }: lo que se tocó, hasta que la salida confirme
  const ringActual = () => (ringLocal && ahora() - ringLocal.t < 1500 ? ringLocal.on : !!ctx.estadoFresco()?.llamada?.ring);
  const bRing = boton('RING', () => ctx.ring(), { clase: 'grande ring', tecla: 'R', titulo: 'Tono de llamada entrante + línea que late (tocá de nuevo para cortarlo)' });
  const bAtender = boton('ATENDER', () => ctx.accion('atender'), { clase: 'grande atender', tecla: 'A', titulo: 'Abre la llamada (= escena 4B)' });
  const bColgar = boton('COLGAR', () => ctx.accion('colgar'), { clase: 'grande colgar', tecla: 'C', titulo: 'Cierra la ventana de la llamada' });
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
  const bloqueRtc = h('div', { class: 'bloque' }, bCapturar, noDisp, fila(bDejar), capInfo);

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

  // Shaker.
  const padShaker = ctx.pad('shaker', new Pad({ texto: 'SHAKER', tecla: 'M', clase: 'pad-shaker', alTocar: () => ctx.accion('golpe', { s: 'shaker' }) }));
  const medSon = new Medidor({ etiqueta: 'Sonajero', clase: 'med-shaker' });
  const manosTxt = h('div', { class: 'chips' });

  const el = panel({
    id: 'llamada', titulo: 'LLAMADA', chip: 'ESC. 4B', extra: estadoLl,
    cuerpo: [
      // Lo que se toca en vivo arriba (no se mueve); la preparación de la fuente, abajo.
      h('div', { class: 'tres' }, bRing, bAtender, bColgar),
      h('div', { class: 'shaker' }, padShaker.el, h('div', { class: 'shaker-der' }, manosTxt, medSon.el,
        F.int('shaker.activo', 'Shaker activo').el)),
      F.seg('shaker.modo', 'Shaker detecta', [
        { valor: 'mano', texto: 'MANO', ayuda: 'MediaPipe Hands: suena cuando la mano de quien llama cambia de sentido' },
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
  return { el, activo: e => e?.escena === '4b' };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 7) CÁMARA DEL ESCENARIO
// ═════════════════════════════════════════════════════════════════════════════════════════════════
const RESOLUCIONES = [
  [1280, 720, 30], [1920, 1080, 30], [1280, 720, 60], [960, 540, 30], [640, 480, 30], [1920, 1080, 60],
];

export function panelCamara(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  // Vista fluida: si la botonera está en la misma compu que la salida (localhost, o sin servidor en el
  // mismo Chrome), abre la MISMA cámara directo (30 cuadros por segundo) en vez de las miniaturas que
  // manda la salida. Encima van las personas que detecta la salida. Desde un iPad: miniaturas.
  const local = SIN_SERVIDOR || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  let video = null, idAbierto = null;
  const enVivo = () => video && video.readyState >= 2;
  const lienzo = ctx.lienzo(new Lienzo('lienzo', (g, W, H) => dibujarCamara(g, W, H, {
    img: enVivo() ? video : S.mini.img, fresca: enVivo() || ctx.fresco('mini'), espejar: enVivo() && !!S.config.camara.espejo,
    personas: ctx.personas(), cfg: S.config, estado: ctx.estadoFresco(), fijando: S.fijando, hoverX: S.hoverX,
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
      const marcar = () => { if (video !== v) return; lienzo.sucio = true; v.requestVideoFrameCallback(marcar); };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(marcar);
      else { const bucle = () => { if (video !== v) return; lienzo.sucio = true; requestAnimationFrame(bucle); }; bucle(); }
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
  const fraccionX = e => { const r = vista.getBoundingClientRect(); return limitar((e.clientX - r.left) / Math.max(1, r.width)); };
  vista.addEventListener('pointermove', e => { if (S.fijando) { S.hoverX = fraccionX(e); lienzo.sucio = true; } });
  vista.addEventListener('pointerleave', () => { if (S.hoverX != null) { S.hoverX = null; lienzo.sucio = true; } });
  vista.addEventListener('click', e => {
    if (!S.fijando) return;
    const x = Math.round(fraccionX(e) * 1000) / 1000;
    const ruta = `camara.${S.fijando}`;
    ctx.cambiar(ruta, x, true);
    ctx.log('info', `${S.fijando === 'xIzq' ? 'Borde izquierdo' : 'Borde derecho'} fijado en ${f3(x)}`);
    ctx.fijar(null);
  });

  const bIzq = boton(['FIJAR BORDE IZQ', h('small', {}, 'con un click en la imagen')], () => ctx.fijar(S.fijando === 'xIzq' ? null : 'xIzq'),
    { clase: 'fijar fijar-izq', titulo: 'El próximo click en la imagen fija el borde izquierdo de la pantalla' });
  const bDer = boton(['FIJAR BORDE DER', h('small', {}, 'con un click en la imagen')], () => ctx.fijar(S.fijando === 'xDer' ? null : 'xDer'),
    { clase: 'fijar fijar-der', titulo: 'El próximo click en la imagen fija el borde derecho de la pantalla' });
  ctx.on('fijar', () => {
    clase(bIzq, 'activo', S.fijando === 'xIzq');
    clase(bDer, 'activo', S.fijando === 'xDer');
    clase(vista, 'fijando', !!S.fijando);
    lienzo.sucio = true;
  });

  const estadoCam = h('div', { class: 'chips' });
  const errores = h('div', { class: 'errores' });
  const resumen = h('span', { class: 'resumen' });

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
    id: 'camara', titulo: 'CÁMARA DEL ESCENARIO', chip: 'ESC. 2 · 3 · 4A', extra: estadoCam,
    cuerpo: [
      vista,
      errores,
      h('div', { class: 'dos' }, bIzq, bDer),
      plegable(h('span', {}, 'Calibración y detección ', resumen), [
        F.desl('camara.xIzq').el, F.desl('camara.xDer').el,
        F.desl('camara.pisoMin').el, F.desl('camara.alturaMin').el, F.desl('camara.confianza').el,
        F.seg('camara.modelo', 'Modelo', [
          { valor: 'yolo11n-pose', texto: 'RÁPIDO (n)', ayuda: 'yolo11n-pose: más rápido' },
          { valor: 'yolo11s-pose', texto: 'PRECISO (s)', ayuda: 'yolo11s-pose: más preciso, más lento' },
        ]).el,
        F.int('camara.espejo', 'Espejo', { ayuda: 'Invierte izquierda/derecha de la imagen antes de todo lo demás' }).el,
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
    poner(resumen, `· ${f2(k.xIzq)}–${f2(k.xDer)} · ${k.modelo === 'yolo11s-pose' ? 'preciso' : 'rápido'}${k.espejo ? ' · espejo' : ''}`);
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
  });
  return { el, activo: e => ['2', '3', '4a'].includes(e?.escena) };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 8) ELEMENTOS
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
// 9) AUDIO
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelAudio(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const midiCanal = ctx.ligar('audio.midiCanal', new Numero({ etiqueta: 'Canal', min: 1, max: 16 }));
  const notas = ['bombo', 'snare', 'shaker'].map(k => ctx.ligar(`audio.notas.${k}`, new Numero({ etiqueta: k[0].toUpperCase() + k.slice(1), min: 0, max: 127 })));
  const probar = ['bombo', 'snare', 'shaker'].map(s => ctx.pad(s, new Pad({ texto: s.toUpperCase(), clase: `pad-chico pad-${s}`, alTocar: () => ctx.accion('golpe', { s }) })));
  const bRing = boton('RING', () => ctx.ring(), { clase: 'ring prueba' });
  ctx.on('estado', () => clase(bRing, 'activo', ctx.ringActual?.() ?? false));
  const err = h('div', { class: 'errores' });
  ctx.on('estado', () => {
    const t = ctx.estadoFresco()?.audio?.error ?? '';
    if (err.dataset.firma !== t) { err.dataset.firma = t; err.replaceChildren(...(t ? [h('div', {}, `Audio: ${t}`)] : [])); }
  });

  const el = panel({
    id: 'audio', titulo: 'AUDIO',
    cuerpo: [
      ['audio.master', 'audio.grave', 'audio.bombo', 'audio.snare', 'audio.shaker', 'audio.ring'].map(r => F.desl(r).el),
      err,
      F.sel('audio.salidaId', 'Salida de audio', () => [
        { valor: '', texto: '(la del sistema)' },
        ...(S.dispositivos.audio ?? []).map(d => ({ valor: d.id, texto: d.nombre || String(d.id).slice(0, 10) })),
      ]).el,
      sub('MIDI (opcional: además del sonido, manda notas)'),
      F.sel('audio.midiSalida', 'Salida MIDI', () => [
        { valor: '', texto: '(ninguno)' },
        ...(S.dispositivos.midi ?? []).map(d => ({ valor: d.id, texto: d.nombre || String(d.id) })),
      ]).el,
      h('div', { class: 'dos' }, boton('BUSCAR MIDI', () => buscarMidi(ctx), { clase: 'chico', titulo: 'Pide el permiso de MIDI (una sola vez) y lista las salidas' }),
        h('div', { class: 'nota fina' }, 'Chrome pide permiso la primera vez: aceptalo acá (vale también para la salida).')),
      h('div', { class: 'midi' }, midiCanal.el, notas.map(n => n.el)),
      sub('Probar'),
      h('div', { class: 'cuatro' }, probar.map(p => p.el), bRing),
    ],
  });
  return { el, activo: () => false };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// 10) SISTEMA
// ═════════════════════════════════════════════════════════════════════════════════════════════════
export function panelSistema(ctx) {
  const { S } = ctx;
  const F = fabricas(ctx);
  const recargar = botonConfirmar('RECARGAR SALIDA', () => ctx.accion('recargar'), { clase: 'peligro' });
  const secciones = [{ valor: '', texto: 'TODO' }, ...Object.keys(CONFIG_DEFECTO).map(k => ({ valor: k, texto: NOMBRE_SECCION[k] ?? k }))];
  const selSeccion = new Selector({ opciones: secciones, alCambiar: () => restablecer.refrescar() });
  selSeccion.setValor('camara', true);
  const nombreSel = () => secciones.find(s => s.valor === selSeccion.valor)?.texto ?? '';
  const restablecer = botonConfirmar(() => `RESTABLECER ${nombreSel().toUpperCase()}`, () => {
    ctx.reset(selSeccion.valor);
  }, { clase: 'peligro' });

  const urls = h('div', { class: 'urls' });
  const registro = h('ol', { class: 'registro' });
  ctx.on('red', () => {
    const lista = S.red ?? [];
    urls.replaceChildren(...(lista.length ? lista.map(u => h('a', { href: u, target: '_blank', rel: 'noopener' }, u)) : [h('span', { class: 'nota' }, 'Sin red (sólo esta Mac).')]));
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
        : [sub('Abrir la botonera desde otro dispositivo (misma red)'), urls]),
      sub('Registro'),
      registro,
      h('p', { class: 'nota fina teclas' },
        'Teclas: ', h('kbd', {}, '0'), '–', h('kbd', {}, '5'), ' escenas · ', h('kbd', {}, 'B'), ' bombo · ', h('kbd', {}, 'N'), ' snare · ',
        h('kbd', {}, 'M'), ' shaker · ', h('kbd', {}, 'R'), ' ring · ', h('kbd', {}, 'A'), ' atender · ', h('kbd', {}, 'C'), ' colgar · ', h('kbd', {}, 'ESPACIO'), ' barrido · ', h('kbd', {}, 'Esc'), ' cancela'),
    ],
  });
  return { el, activo: () => false };
}

// Pide el permiso de MIDI desde la botonera (el cartel sale acá y no en la pantalla del show; mismo
// origen y perfil que la salida, así que el permiso le sirve a ella) y le pide a la salida que vuelva a
// publicar los dispositivos.
async function buscarMidi(ctx) {
  if (!navigator.requestMIDIAccess) { ctx.avisar('Este navegador no tiene MIDI: usá Chrome en la Mac de la salida.', 'error'); return; }
  try {
    const acceso = await navigator.requestMIDIAccess({ sysex: false });
    const n = acceso.outputs.size;
    ctx.avisar(n ? `MIDI: ${n} salida${n === 1 ? '' : 's'} disponible${n === 1 ? '' : 's'}.` : 'MIDI: no hay salidas (¿IAC Driver activado en Configuración de Audio MIDI?).', n ? 'info' : 'aviso');
    ctx.accion('dispositivos');
  } catch (e) { ctx.avisar(`MIDI sin permiso: ${e?.message ?? e}`, 'error'); }
}

export { apretar };
