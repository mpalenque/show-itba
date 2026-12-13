// VISTA SIMPLE de la botonera: lo justo para operar el show en vivo. Arriba las 7 escenas (número y
// nombre, sin la explicación); abajo el fader de la línea (la intro, escena 1), la cámara del
// escenario en chico y la llamada.
//
// El resto de la botonera sigue armada y andando por debajo: los atajos de teclado (escenas, B N M,
// R A C, ESPACIO), la captura de la llamada, el MIDI y los avisos grandes. Sólo no se ve.
// Se cambia con SIMPLE / COMPLETA en la cabecera (o la tecla V) y queda recordada en este navegador;
// control.html?vista=simple la abre directo.
import { h, poner, clase, num, Lienzo, FaderAltura } from './ui.js';
import { dibujarCamara, dibujarLlamada } from './dibujos.js';
import { ccMueveLinea, textoTono } from './paneles.js';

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

export function vistaSimple(ctx, { camara }) {
  const { S, captura: cap } = ctx;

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
  // Si la llamada se captura desde esta botonera y todavía no se capturó, un solo botón para hacerlo
  // sin volver a la vista completa.
  const bCapturar = h('button', { type: 'button', class: 'boton capturar-simple', hidden: true }, 'CAPTURAR');
  bCapturar.addEventListener('click', () => cap.capturar());

  const el = h('section', { class: 'simple', 'aria-label': 'Vista simple' },
    h('div', { class: 'simple-vistas' },
      h('figure', { class: 'simple-fig simple-linea' }, fader.el,
        h('figcaption', {}, tono)),
      h('figure', { class: 'simple-fig simple-camara' }, vCam,
        h('figcaption', {}, h('b', {}, 'CÁMARA'), chipCam)),
      h('figure', { class: 'simple-fig simple-llamada' }, vLl,
        h('figcaption', {}, h('b', {}, 'LLAMADA'), chipLl, bCapturar))));

  function actualizar() {
    const e = ctx.estadoFresco();

    const hz_ = e?.horizontal;
    if (hz_ && Number.isFinite(hz_.altura)) fader.setValor(hz_.altura);
    fader.setManual(hz_?.modo === 'manual');
    poner(tono, textoTono(e, S.config));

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

    const capturable = S.config.llamada?.fuente === 'rtc' && cap.disponible && !cap.capturando && !ll?.conectada;
    bCapturar.hidden = !capturable;
    bCapturar.disabled = cap.ocupada;
    poner(bCapturar, cap.ocupada ? 'ELEGÍ LA VENTANA…' : 'CAPTURAR');
    lCam.sucio = true;
  }
  ctx.on('estado', actualizar);
  ctx.on('tic', actualizar);
  ctx.on('captura', actualizar);
  ctx.on('config', actualizar);
  ctx.on('miniLl', img => { ponerAspecto(vLl, img?.naturalWidth, img?.naturalHeight); lLl.sucio = true; });
  ctx.on('vista', v => { clase(el, 'visible', v === 'simple'); lCam.sucio = true; lLl.sucio = true; });
  actualizar();
  return { el };
}
