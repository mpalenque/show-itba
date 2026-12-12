import { normalizar } from '../comun/config.js';
import { Enlace } from '../comun/Enlace.js';
import { Render } from '../render/Render.js';
import { AudioMotor } from '../audio/AudioMotor.js';
import { Escenario } from '../vision/Escenario.js';
import { Llamada } from '../vision/Llamada.js';
import { Manos } from '../vision/Manos.js';
import { Show } from './Show.js';
import { SIN_SERVIDOR } from '../comun/modo.js';
import { olvidarUrls } from '../comun/archivosLocales.js';

// LA SALIDA DEL SHOW ITBA: la página que va a la pantalla detrás de los performers.
//
//   botonera ─ sala (WebSocket) ─→ Show ─→ Render (WebGL2) ─→ pantalla
//   cámara del escenario ─→ Escenario (YOLO11-pose) ─→ Show (caminante, saltos)
//   llamada (ventana capturada / dispositivo / archivo) ─→ Llamada ─→ Manos (MediaPipe) ─→ Show (shaker)
//   Show ─→ AudioMotor (grave filtrado, bombo, snare, shaker, ring)
//
// Teclas (respaldo de la botonera): H panel · F pantalla completa · 0–5 escenas · B bombo · N snare
// · M shaker · R ring · A atender · C colgar · ESPACIO barrido automático.

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

async function arrancar() {
  let config = normalizar({});
  let render;
  try {
    render = await Render.crear($('escena'), { escala: config.render.escala });
  } catch (e) {
    $('error').style.display = 'grid';
    $('error').textContent = `No se pudo iniciar WebGL2 en este navegador.\n${e?.message ?? e}\n\nReintento en 10 s…`;
    // Puede ser la GPU recuperándose: se reintenta solo (la sala la hace retomar la escena).
    setTimeout(() => location.reload(), 10000);
    throw e;
  }

  const audio = new AudioMotor();
  let show = null;
  const esc = new Escenario({ alSalto: ev => show?.salto(ev) });
  const manos = new Manos({ alGolpe: g => show?.golpeMano(g) });
  let enlace = null;
  let restaurado = false;
  const llamada = new Llamada({ enviar: m => enlace?.enviar(m) });
  // La cámara y la llamada arrancan con la configuración guardada (la manda la sala apenas conecta):
  // así no se abre primero la cámara por defecto para cambiar a la elegida un segundo después.
  let avisarConfig;
  const primeraConfig = new Promise(r => { avisarConfig = r; setTimeout(r, 2500); });

  show = new Show({ render, audio, esc, llamada, manos, enlace: null, config });
  enlace = new Enlace({
    rol: 'salida',
    alMensaje: m => {
      try {
        switch (m.t) {
          case 'config': config = normalizar(m.config); show.setConfig(config); avisarConfig(); break;
          // Sólo una vez por carga de página y si todavía no se pidió ninguna escena: una reconexión
          // del enlace (sin recarga) no puede pisar el show que está andando.
          case 'restaurar':
            if (!restaurado && !show.tocado) { restaurado = true; show.restaurar(m.estado); }
            break;
          case 'archivos-locales':
            // Sin servidor: una botonera cargó (o reemplazó) archivos en el navegador → recargarlos.
            olvidarUrls();
            config.elementos.forEach((el, i) => { if (String(el.archivo).startsWith('local:')) show.elementosCargados[i] = undefined; });
            show.setConfig(config);
            break;
          case 'escena': case 'accion':
            if (m.a === 'dispositivos') { publicarDispositivos(); break; }   // p. ej. tras dar permiso de MIDI
            show.comando(m);
            break;
          case 'controles':
            show.setControles(m.n);
            llamada.mensaje(m);
            if (m.n > 0) publicarDispositivos();
            break;
          case 'rtc': llamada.mensaje(m); break;
          default: break;
        }
      } catch (e) { console.error('[salida] mensaje', m?.t, e); }
    },
  });
  show.enlace = enlace;
  enlace.conectar();

  // Para la consola y las pruebas.
  window.itba = { show, render, audio, esc, llamada, manos, enlace, get config() { return config; } };

  // Los módulos arrancan en paralelo: ninguno frena al dibujo.
  audio.iniciar().then(() => { audio.setConfig(config); }).catch(e => console.error('[salida] audio', e));
  manos.iniciar().then(() => manos.setConfig(config)).catch(e => console.error('[salida] manos', e));
  primeraConfig.then(() => {
    esc.iniciar(config).catch(e => console.error('[salida] escenario', e));
    try { llamada.setConfig(config); } catch (e) { console.error('[salida] llamada', e); }
  });

  // Dispositivos para los selects de la botonera.
  async function publicarDispositivos() {
    try {
      const [camaras, salidasAudio, midi] = await Promise.all([
        esc.camaras().catch(() => []),
        audio.dispositivos?.().catch(() => []) ?? [],
        midiSiYaHayPermiso(audio),
      ]);
      enlace.enviar({ t: 'dispositivos', camaras, audio: salidasAudio, midi });
    } catch (e) { console.warn('[salida] dispositivos', e); }
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', () => setTimeout(publicarDispositivos, 500));
  setTimeout(publicarDispositivos, 2500);

  // El audio puede arrancar bloqueado (Chrome sin --autoplay-policy): cualquier toque lo destraba.
  const destrabar = () => { if (audio.estado === 'suspended') audio.reanudar(); };
  addEventListener('pointerdown', destrabar);
  addEventListener('keydown', destrabar);

  // ── Teclado ────────────────────────────────────────────────────────────────────────────────
  const hud = $('hud');
  const mostrarHud = v => {
    hud.hidden = !v;
    document.body.classList.toggle('con-hud', v);
    localStorage.setItem('itba.hud', v ? '1' : '0');
  };
  mostrarHud(localStorage.getItem('itba.hud') !== '0' && !params.has('limpio'));
  const ESC = { 0: '0', 1: '1', 2: '2', 3: '3', 4: '4a', 5: '4b' };
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if (k in ESC) { show.comando({ t: 'escena', id: ESC[k] }); return; }
    switch (k) {
      case 'h': mostrarHud(hud.hidden); break;
      case 'f':
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen().catch(() => {});
        break;
      case 'b': show.comando({ t: 'accion', a: 'golpe', s: 'bombo' }); break;
      case 'n': show.comando({ t: 'accion', a: 'golpe', s: 'snare' }); break;
      case 'm': show.comando({ t: 'accion', a: 'golpe', s: 'shaker' }); break;
      case 'r': show.comando({ t: 'accion', a: 'ring', on: !show.ringOn }); break;
      case 'a': show.comando({ t: 'accion', a: 'atender' }); break;
      case 'c': show.comando({ t: 'accion', a: 'colgar' }); break;
      case ' ': e.preventDefault(); show.comando({ t: 'accion', a: 'barrido' }); break;
      default: break;
    }
  });

  // ── Bucle ──────────────────────────────────────────────────────────────────────────────────
  let antes = performance.now();
  let fps = 60, ultimoHud = 0, ultimoError = 0;
  const cuadro = () => {
    requestAnimationFrame(cuadro);
    const ahora = performance.now();
    // Tope de 1/20 s: una pestaña que estuvo tapada no da un salto.
    const dt = Math.min((ahora - antes) / 1000, 0.05);
    antes = ahora;
    fps += ((dt > 0 ? 1 / dt : 60) - fps) * 0.05;
    show.fps = Math.round(fps);
    try {
      show.update(dt);
    } catch (e) {
      // Un error en un cuadro no puede parar el show: se registra (una vez por segundo) y sigue.
      if (ahora - ultimoError > 1000) { ultimoError = ahora; console.error('[salida] cuadro', e); }
    }
    if (!hud.hidden && ahora - ultimoHud > 250) { ultimoHud = ahora; pintarHud(show, enlace, fps); }
  };
  requestAnimationFrame(cuadro);
}

async function midiSiYaHayPermiso(audio) {
  // No se pide permiso de MIDI acá (aparecería un cartel en la pantalla del show): sólo si ya estaba dado.
  try {
    const p = await navigator.permissions?.query({ name: 'midi' });
    if (p?.state !== 'granted') return [];
    return await audio.midiSalidas?.() ?? [];
  } catch { return []; }
}

function pintarHud(show, enlace, fps) {
  const s = show.estado();
  const c = s.camara ?? {};
  const ll = s.llamada ?? {};
  const ok = (v, si, no) => (v ? `<span class="ok">${si}</span>` : `<span class="mal">${no}</span>`);
  $('hud').innerHTML = [
    `<b>ITBA · SALIDA</b>   escena <b>${s.escena}</b> (${s.escenaSeg.toFixed(0)} s) · ${fps.toFixed(0)} fps · ${s.render.ancho}×${s.render.alto}`,
    SIN_SERVIDOR
      ? `modo sin servidor · botoneras: ${show.controles}${show.controles ? '' : ' — abrí control.html en ESTE MISMO Chrome (otra ventana)'}`
      : `${ok(enlace.conectado, 'sala conectada', 'sin sala (¿está abierto ABRIR ITBA.command / npm run show?)')} · botoneras: ${show.controles}`,
    `audio: ${ok(s.audio.estado === 'running', s.audio.estado, `${s.audio.estado} — hacé click acá para activarlo`)}${s.audio.error ? ` · ${s.audio.error}` : ''}`,
    `cámara: ${ok(c.camara === 'ok', 'ok', c.camaraError ?? c.camara ?? '…')} · modelo: ${ok(c.modelo === 'ok', `${c.backend ?? ''} ${(c.ms ?? 0).toFixed?.(1) ?? c.ms} ms · ${(c.fps ?? 0).toFixed?.(0) ?? c.fps} fps`, c.modeloError ?? c.modelo ?? '…')} · personas: <b>${s.personas}</b>`,
    `línea: x ${s.costura.x.toFixed(2)} · ${s.costura.modo}${s.costura.caminante != null ? ` · sigue a #${s.costura.caminante}` : ''} · capas ${s.base}${s.nuevo ? ` ← ${s.nuevo}` : ''}`,
    `llamada: ${ok(ll.conectada, `${ll.fuente} ${ll.ancho}×${ll.alto}`, `${ll.fuente ?? ''} ${ll.detalle ?? 'sin video'}`)}${ll.abierta ? ' · ABIERTA' : ''}${ll.ring ? ' · RING' : ''} · manos: ${s.manos.modelo ?? '…'} (${s.manos.n})`,
    '<span class="tenue">[H] panel  [F] pantalla completa  [0-5] escenas  [B/N/M] bombo/snare/shaker  [R] ring  [A] atender  [C] colgar  [ESPACIO] barrido</span>',
  ].join('\n');
}

arrancar();
