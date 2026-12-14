// VISTA SIMPLE de la botonera: lo justo para operar el show en vivo. Arriba las 7 escenas (número y
// nombre, sin la explicación); abajo el fader de la línea (la intro, escena 1), la cámara del
// escenario en chico y la llamada; y abajo de todo, la herramienta de DIBUJAR de la escena 6 (la
// misma página del iPad, ipad.html?embebido, en un iframe), así un solo iPad hace las dos cosas.
// En la escena 6 el fader, la cámara y la llamada se esconden y el dibujo ocupa la pantalla. El
// iframe existe sólo con la vista simple abierta (no suma un iPad fantasma desde la completa). Sin
// servidor (GitHub Pages) también anda, con la salida abierta en el mismo navegador: el dibujo le habla
// por el canal de la sala local (ipad.html?sinservidor).
//
// El resto de la botonera sigue armada y andando por debajo: los atajos de teclado (escenas, B N M,
// R A C, ESPACIO), la captura de la llamada, el MIDI y los avisos grandes. Sólo no se ve.
// Se cambia con SIMPLE / COMPLETA en la cabecera (o la tecla V) y queda recordada en este navegador;
// control.html?vista=simple la abre directo.
import { h, poner, clase, num, Lienzo, FaderAltura, botonConfirmar } from './ui.js';
import { dibujarCamara, dibujarLlamada } from './dibujos.js';
import { ccMueveLinea, textoTono } from './paneles.js';
import { SIN_SERVIDOR } from '../comun/modo.js';

const plural = (n, s) => `${n} ${s}${n === 1 ? '' : 'S'}`;

function ponerChip(el, nivel, texto) {
  const c = `chip ${nivel}`;
  if (el.className !== c) el.className = c;
  poner(el, texto);
}

// El aspecto del recuadro sigue al de la imagen (una llamada desde un teléfono viene vertical).
function ponerAspecto(vista, w, hh) {
  if (!w || !hh) return;
  const ar = `${w} / ${hh}`;
  if (vista.style.getPropertyValue('--ar') !== ar) vista.style.setProperty('--ar', ar);
}

export function vistaSimple(ctx, { camara, cabecera = null }) {
  const { S } = ctx;

  // ── El fader de la línea (escena 1): el mismo que el del panel LÍNEA (ctx.moverLinea) ───────────
  const fader = new FaderAltura({ etiqueta: 'LÍNEA', alCambiar: (v, final) => ctx.moverLinea?.(v, final) });
  const luzMidi = h('span', { class: 'fv-midi' }, 'MIDI');
  fader.zona.append(luzMidi);
  const tono = h('output', { class: 'tono-simple' });
  let timerLuz = 0;
  ctx.on('midi', m => {
    if (!ccMueveLinea(m, S.config.midi)) return;
    clase(luzMidi, 'vivo', true);
    clearTimeout(timerLuz);
    timerLuz = setTimeout(() => clase(luzMidi, 'vivo', false), 350);
  });

  // ── Cámara del escenario: la misma imagen y las mismas personas que el panel CÁMARA ─────────────
  const lCam = ctx.lienzo(new Lienzo('lienzo', (g, W, H) => dibujarCamara(g, W, H, {
    ...camara.fuente(), personas: ctx.personas(), cfg: S.config, estado: ctx.estadoFresco(), fijando: null, hover: null,
  })));
  camara.alCuadro(() => { lCam.sucio = true; });
  const vCam = h('div', { class: 'vista vista-chica vista-cam' }, lCam.canvas);
  const chipCam = h('span', { class: 'chip apagado' });

  // ── La llamada: lo que recibe la salida (con las manos de las maracas y el recorte) ─────────────
  const lLl = ctx.lienzo(new Lienzo('lienzo', (g, W, H) => dibujarLlamada(g, W, H, {
    img: S.miniLl.img, fresca: ctx.fresco('miniLl'), manos: ctx.manos(), cfg: S.config,
  })));
  const vLl = h('div', { class: 'vista vista-chica vista-ll' }, lLl.canvas);
  const chipLl = h('span', { class: 'chip apagado' });
  // (Sin nada de preparar la llamada: la captura y la fuente se arreglan en la vista completa de la Mac.)

  // ── El dibujo (escena 6) ─────────────────────────────────────────────────────────────────────────
  // Abajo de todo, LIMPIAR EL MAR (dos toques): todos los bichos y lo que esté a medio dibujar.
  const bLimpiar = botonConfirmar('LIMPIAR EL MAR', () => ctx.accion('peces', { op: 'limpiar' }), { clase: 'peligro limpiar-mar', armado: '¿SEGURO? TOCÁ OTRA VEZ' });
  const chipBichos = h('span', { class: 'chip apagado' });
  const pie = h('div', { class: 'simple-dibujo-pie' }, chipBichos, bLimpiar,
    h('span', { class: 'nota-pie' }, 'borra todos los bichos y lo que esté a medio dibujar'));
  const dibujo = h('div', { class: 'simple-dibujo' },
    h('div', { class: 'simple-dibujo-cab' }, h('b', {}, 'DIBUJO'), h('span', {}, 'lo que se dibuja acá aparece en la escena 6')));
  let marco = null;
  function ponerDibujo(si) {
    if (!dibujo) return;
    if (si && !marco) {
      marco = h('iframe', { class: 'marco-dibujo', src: `ipad.html?embebido${SIN_SERVIDOR ? '&sinservidor' : ''}`, title: 'Dibujar (escena 6)' });
      dibujo.append(marco, pie);
    } else if (!si && marco) { marco.remove(); marco = null; }
  }

  const vistas = h('div', { class: 'simple-vistas' },
      h('figure', { class: 'simple-fig simple-linea' }, fader.el,
        h('figcaption', {}, tono)),
      h('figure', { class: 'simple-fig simple-camara' }, vCam,
        h('figcaption', {}, h('b', {}, 'CÁMARA'), chipCam)),
      h('figure', { class: 'simple-fig simple-llamada' }, vLl,
        h('figcaption', {}, h('b', {}, 'LLAMADA'), chipLl)));
  const el = h('section', { class: 'simple', 'aria-label': 'Vista simple' }, vistas, dibujo);

  // El dibujo ocupa lo que queda de pantalla (con un mínimo): se miden la cabecera y las vistas.
  const raiz = document.documentElement.style;
  try {
    new ResizeObserver(() => {
      if (cabecera) raiz.setProperty('--cab', `${cabecera.offsetHeight}px`);
      raiz.setProperty('--vistas', `${vistas.offsetHeight}px`);
    }).observe(vistas);
    if (cabecera) new ResizeObserver(() => raiz.setProperty('--cab', `${cabecera.offsetHeight}px`)).observe(cabecera);
  } catch { /* sin ResizeObserver: alturas por defecto del CSS */ }

  function actualizar() {
    const e = ctx.estadoFresco();
    // La escena en pantalla (para el CSS: en la 6 el dibujo toma la pantalla).
    const esc = e?.escena ?? S.estado?.escena ?? '';
    if (document.body.dataset.escena !== esc) document.body.dataset.escena = esc;

    const hz_ = e?.horizontal;
    if (hz_ && Number.isFinite(hz_.altura)) fader.setValor(hz_.altura);
    fader.setManual(hz_?.modo === 'manual');
    poner(tono, textoTono(e, S.config));
    const nb = num(e?.peces?.organismos);
    ponerChip(chipBichos, nb > 0 ? 'ok' : 'apagado', e?.peces ? `${nb} BICHO${nb === 1 ? '' : 'S'}` : '—');

    const c = e?.camara;
    if (!c) ponerChip(chipCam, 'apagado', '—');
    else if (c.camara === 'error' || c.modelo === 'error') ponerChip(chipCam, 'error', c.camara === 'error' ? 'NO ABRE' : 'SIN MODELO');
    else if (c.camara !== 'ok' || c.modelo !== 'ok') ponerChip(chipCam, 'alerta', 'INICIANDO');
    else ponerChip(chipCam, num(e.personas) > 0 ? 'vivo' : 'ok', plural(num(e.personas), 'PERSONA'));
    const img = camara.fuente().img;
    ponerAspecto(vCam, img?.videoWidth || img?.naturalWidth, img?.videoHeight || img?.naturalHeight);

    const ll = e?.llamada;
    if (!e || !ll) ponerChip(chipLl, 'apagado', '—');
    else if (ll.abierta) ponerChip(chipLl, 'vivo', 'EN PANTALLA');
    else if (ll.ring) ponerChip(chipLl, 'alerta', 'SONANDO');
    else if (ll.conectada) ponerChip(chipLl, 'ok', 'LISTA');
    else ponerChip(chipLl, e.escena === '4' ? 'error' : 'apagado', 'SIN VIDEO');

    lCam.sucio = true;
  }
  ctx.on('estado', actualizar);
  ctx.on('tic', actualizar);
  ctx.on('config', actualizar);
  ctx.on('miniLl', img => { ponerAspecto(vLl, img?.naturalWidth, img?.naturalHeight); lLl.sucio = true; });
  ctx.on('vista', v => { clase(el, 'visible', v === 'simple'); ponerDibujo(v === 'simple'); lCam.sucio = true; lLl.sucio = true; });
  actualizar();
  return { el };
}
