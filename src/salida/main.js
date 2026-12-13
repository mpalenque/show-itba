import { normalizar } from '../comun/config.js';
import { Enlace } from '../comun/Enlace.js';
import { Render } from '../render/Render.js';
import { AudioMotor } from '../audio/AudioMotor.js';
import { Escenario } from '../vision/Escenario.js';
import { EscenarioRemoto } from '../vision/EscenarioRemoto.js';
import { Llamada } from '../vision/Llamada.js';
import { Manos } from '../vision/Manos.js';
import { Show } from './Show.js';
import { MidiEntrada } from './MidiEntrada.js';
import { Peces } from './Peces.js';
import { SIN_SERVIDOR } from '../comun/modo.js';
import { olvidarUrls } from '../comun/archivosLocales.js';

// LA SALIDA DEL SHOW ITBA: la página que va a la pantalla detrás de los performers.
//
//   botonera ─ sala (WebSocket) ─→ Show ─→ Render (WebGL2) ─→ pantalla
//   controlador MIDI ─→ MidiEntrada ─→ Show (fader de la línea, botones de escena)
//   cámara del escenario ─→ Escenario (YOLO11-pose) ─→ Show (territorios, saltos)
//   llamada (ventana capturada / dispositivo / archivo) ─→ Llamada ─→ Manos (MediaPipe) ─→ Show (maracas)
//   Show ─→ AudioMotor (pad, agua/fuego/vapor, bombo, snare, maracas, ring, interferencia)
//
// Teclas (respaldo de la botonera): H panel · F pantalla completa · 0–6 escenas (6 = dibujo) · B bombo · N snare
// · M maracas · R ring · A atender · C colgar · ESPACIO paso auto (escena 2).
//
// VARIAS SALIDAS (la del show y un monitor, en Chrome o en Safari): la sala elige una PRINCIPAL —la
// primera que se conectó sin ?monitor— y se lo dice a cada una ({ t:'rol', principal, midi, n }). La
// principal suena, abre la cámara, busca las manos y le habla a la botonera y a los iPads; las demás
// (monitores) muestran lo mismo, mudas, con lo que ve la principal (EscenarioRemoto) y sus saltos y
// golpes de mano (mensajes 'espejo'). La llamada capturada les llega a todas. El controlador MIDI lo
// lee UNA salida (la principal si tiene MIDI; si no, p. ej. Safari, otra que sí): aplica lo que manda y
// se lo pasa a las demás ('midi-comando'). Si la principal se cierra, otra toma su lugar sola.
// ?monitor arranca ya como monitor (sin abrir la cámara ni sonar) hasta que la sala diga otra cosa.

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const MONITOR = params.has('monitor');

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
  let enlace = null;
  // El rol (ver arriba). Sin sala que diga otra cosa (o sin servidor): principal, salvo ?monitor.
  let principal = !MONITOR, duenoMidi = !MONITOR, otras = 0, configLista = false;
  // Lo que la principal les pasa a los monitores (los saltos y los golpes de la mano hacen destellar).
  const espejo = m => { if (principal && otras > 0) enlace?.enviar({ t: 'espejo', m }); };
  const esc = new Escenario({ alSalto: ev => { show?.salto(ev); espejo({ t: 'salto', ev }); } });
  const escRemoto = new EscenarioRemoto();
  const manos = new Manos({ alGolpe: g => { show?.golpeMano(g); espejo({ t: 'golpe-mano', g: { fuerza: g.fuerza } }); } });
  let restaurado = false;
  const llamada = new Llamada({ enviar: m => enlace?.enviar(m) });
  // La cámara y la llamada arrancan con la configuración guardada (la manda la sala apenas conecta):
  // así no se abre primero la cámara por defecto para cambiar a la elegida un segundo después.
  let avisarConfig;
  const primeraConfig = new Promise(r => { avisarConfig = r; setTimeout(r, 2500); });

  // El fader y los botones del controlador MIDI entran por acá (nunca pide permiso: ver MidiEntrada).
  // Sólo la salida que lee el controlador (duenoMidi) aplica lo que manda, y se lo pasa a las otras.
  const porMidi = cmd => {
    if (!duenoMidi) return;
    show?.comando(cmd);
    if (otras > 0) enlace?.enviar({ t: 'midi-comando', m: cmd });
  };
  const midi = new MidiEntrada({
    alAltura: v => porMidi({ t: 'accion', a: 'altura', v }),
    alEscena: id => porMidi({ t: 'escena', id }),
    alMensaje: m => { if (duenoMidi) show?.evento('midi', '', { midi: m }); },
  });
  // Escena 6: los peces que se dibujan en el iPad (su propio canvas, encima del show). A los iPads
  // les habla sólo la principal (si no, el aviso «Nació: Pez» llegaría repetido).
  const peces = new Peces({ contenedor: $('peces'), enviar: m => (principal ? enlace?.enviar(m) ?? false : false) });
  show = new Show({ render, audio, esc, llamada, manos, enlace: null, config, midi, peces });
  midi.setConfig(config);

  function aplicarRol(p, d, n) {
    duenoMidi = d;
    otras = Math.max(0, n - 1);
    show.duenoMidi = d;
    show.monitores = p ? otras : 0;
    if (p === principal && show.principal === p) return;
    principal = p;
    show.principal = p;
    audio.silenciar(!p);
    document.title = p ? 'ITBA · Salida' : 'ITBA · Monitor';
    if (p) {
      // Pasa a ser la principal (la otra se cerró): abre su cámara y vuelve a sonar.
      show.esc = esc;
      if (configLista) esc.iniciar(config).catch(e => console.error('[salida] escenario', e));
      peces.conectado();
    } else {
      show.esc = escRemoto;
      esc.detener();
    }
  }
  if (MONITOR) { show.principal = false; show.duenoMidi = false; show.esc = escRemoto; audio.silenciar(true); document.title = 'ITBA · Monitor'; }

  // Si esta salida puede leer el controlador MIDI (para que la sala elija quién lo lee).
  let capacidadEnviada = '';
  const publicarCapacidad = (forzar = false) => {
    const e = midi.estado;
    const entradas = Array.isArray(e.entradas) ? e.entradas : [];
    const ok = e.permiso === 'granted' && entradas.length > 0;
    const firma = JSON.stringify([ok, e.permiso, entradas, e.error ?? null]);
    if (!forzar && firma === capacidadEnviada) return;
    if (enlace?.enviar({ t: 'capacidad', midi: ok, midiEstado: { permiso: e.permiso, entradas, error: e.error ?? null } })) capacidadEnviada = firma;
  };
  setInterval(() => { try { publicarCapacidad(); } catch { /* nada */ } }, 1000);

  enlace = new Enlace({
    rol: 'salida',
    params: MONITOR ? { monitor: '1' } : null,
    alConectar: () => { peces.conectado(); capacidadEnviada = ''; publicarCapacidad(true); },
    alMensaje: m => {
      try {
        switch (m.t) {
          case 'rol': aplicarRol(!!m.principal, !!m.midi, Number(m.n) || 1); break;
          // De la principal (sólo les llega a los monitores): lo que ve la cámara, saltos, golpes de mano.
          case 'espejo': {
            if (principal) break;
            const e = m.m;
            if (e?.t === 'vision') escRemoto.recibir(e);
            else if (e?.t === 'salto') show.salto(e.ev);
            else if (e?.t === 'golpe-mano') show.golpeMano(e.g);
            break;
          }
          case 'config': config = normalizar(m.config); show.setConfig(config); midi.setConfig(config); avisarConfig(); break;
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
            // p. ej. tras dar permiso de MIDI en la botonera: se reintenta la entrada y se publican.
            if (m.a === 'dispositivos') { midi.reintentar().finally(publicarDispositivos); break; }
            show.comando(m);
            break;
          case 'controles':
            show.setControles(m.n);
            llamada.mensaje(m);
            if (m.n > 0) publicarDispositivos();
            break;
          case 'rtc': llamada.mensaje(m); break;
          // El iPad que dibuja (escena 6): sus trazos, y cuántos iPads hay.
          case 'ipad': peces.mensaje(m.m); break;
          case 'ipads': peces.ipads = Number(m.n) || 0; break;
          default: break;
        }
      } catch (e) { console.error('[salida] mensaje', m?.t, e); }
    },
  });
  show.enlace = enlace;
  enlace.conectar();

  // Para la consola y las pruebas.
  window.itba = { show, render, audio, esc, escRemoto, llamada, manos, enlace, midi, peces, get config() { return config; }, get rol() { return { principal, duenoMidi, otras }; } };
  // El canvas de los peces (three.js) se arma en segundo plano, después del arranque del show: así la
  // escena 6 aparece al instante cuando se la pide.
  setTimeout(() => peces.iniciar(), 4000);

  // Los módulos arrancan en paralelo: ninguno frena al dibujo.
  audio.iniciar().then(() => { audio.setConfig(config); }).catch(e => console.error('[salida] audio', e));
  manos.iniciar().then(() => manos.setConfig(config)).catch(e => console.error('[salida] manos', e));
  primeraConfig.then(() => {
    configLista = true;
    // Un monitor no abre la cámara: usa lo que ve la principal.
    if (principal) esc.iniciar(config).catch(e => console.error('[salida] escenario', e));
    try { llamada.setConfig(config); } catch (e) { console.error('[salida] llamada', e); }
  });

  // Dispositivos para los selects de la botonera (las salidas MIDI del motor de audio y, además, las
  // entradas que ve la salida: el controlador de la operadora).
  async function publicarDispositivos() {
    try {
      const [camaras, salidasAudio, salidasMidi] = await Promise.all([
        esc.camaras().catch(() => []),
        audio.dispositivos?.().catch(() => []) ?? [],
        midiSiYaHayPermiso(audio),
      ]);
      enlace.enviar({ t: 'dispositivos', camaras, audio: salidasAudio, midi: salidasMidi, midiEntradas: midi.estado.entradas });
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
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if (/^[0-6]$/.test(k)) { show.comando({ t: 'escena', id: k }); return; }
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
      case ' ': e.preventDefault(); show.comando({ t: 'accion', a: 'paso' }); break;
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
  const md = s.midi ?? {};
  const h = s.horizontal ?? {};
  const en = s.entrada ?? {};
  const ok = (v, si, no) => (v ? `<span class="ok">${si}</span>` : `<span class="mal">${no}</span>`);
  const f2 = v => (Number.isFinite(v) ? v.toFixed(2) : '–');
  const terr = t => (t.lado === 0 ? `${t.cual} vacío`
    : `${t.cual} ${t.capa} ${t.lado > 0 ? '→' : '←'} ${f2(t.xVis)} ${t.modo}${t.id != null ? ` #${t.id}` : ''}${t.perdido ? ' (perdido)' : ''}`);
  const lineas = [
    `<b>ITBA · SALIDA</b>   escena <b>${s.escena}</b> (${s.escenaSeg.toFixed(0)} s) · ${fps.toFixed(0)} fps · ${s.render.ancho}×${s.render.alto}`,
    SIN_SERVIDOR
      ? `modo sin servidor · botoneras: ${show.controles}${show.controles ? '' : ' — abrí control.html en ESTE MISMO Chrome (otra ventana)'}`
      : `${ok(enlace.conectado, 'sala conectada', 'sin sala (¿está abierto ABRIR ITBA.command / npm run show?)')} · botoneras: ${show.controles} · ${show.principal ? `<b>PRINCIPAL</b>${show.monitores ? ` (+${show.monitores} monitor)` : ''}` : '<b>MONITOR</b> (muda; la cámara y el sonido son de la principal)'}${show.duenoMidi ? ' · lee el MIDI' : ''}`,
    `audio: ${ok(s.audio.estado === 'running', s.audio.estado, `${s.audio.estado} — hacé click acá para activarlo`)}${s.audio.error ? ` · ${s.audio.error}` : ''}`,
    `cámara: ${ok(c.camara === 'ok', 'ok', c.camaraError ?? c.camara ?? '…')} · modelo: ${ok(c.modelo === 'ok', `${c.backend ?? ''} ${(c.ms ?? 0).toFixed?.(1) ?? c.ms} ms · ${(c.fps ?? 0).toFixed?.(0) ?? c.fps} fps`, c.modeloError ?? c.modelo ?? '…')} · personas: <b>${s.personas}</b>`,
    `línea: altura ${f2(h.altura)} · ${h.modo} · ${h.tonoHz} Hz · despliegue ${f2(h.despliegue)} · fondo ${s.base}`,
    `entrada: ${(en.territorios ?? []).map(terr).join(' · ')}${en.mezclado ? ` · MEZCLADOS (silencio ${Math.round((en.silencio ?? 0) * 100)} %)` : en.mezcla > 0 ? ` · mezcla ${f2(en.mezcla)}` : ''}${s.saltosActivos ? ' · saltos ON' : ''}`,
    s.final ? `final: ${s.final.apagado ? '<b>APAGADO</b>' : `quiebre ${Math.round(s.final.progreso * 100)} %`}` : null,
    s.peces ? `dibujo: ${ok(s.peces.lienzo === 'ok', `${s.peces.backend} · ${s.peces.organismos} bicho(s)`, s.peces.error ?? s.peces.lienzo)} · iPads: <b>${s.peces.ipads}</b>${s.peces.dibujando ? ` · dibujando ${s.peces.dibujando}` : ''} · ${location.hostname === 'localhost' ? 'iPad: http://<ip-de-la-mac>:' + location.port + '/ipad.html' : `iPad: ${location.origin}/ipad.html`}` : null,
    `llamada: ${ok(ll.conectada, `${ll.fuente} ${ll.ancho}×${ll.alto}`, ll.detalle ?? `${ll.fuente ?? ''} sin video`)}${ll.abierta ? ' · ABIERTA' : ''}${ll.ring ? ' · RING' : ''} · manos: ${s.manos.modelo ?? '…'} (${s.manos.n})`,
    `MIDI: ${ok(md.permiso === 'granted' && !md.error, `permiso ok · ${(md.entradas ?? []).length} entrada(s)${(md.entradas ?? []).length ? ` (${md.entradas.map(i => i.nombre).join(', ')})` : ''}`, md.permiso === 'sin-midi' ? 'este navegador no tiene MIDI' : md.error ? `no abre: ${md.error}` : `sin permiso (${md.permiso ?? '?'}): BUSCAR MIDI en la botonera`)}${md.fader != null ? ` · fader ${f2(md.fader)}` : ''}`,
    '<span class="tenue">[H] panel  [F] pantalla completa  [0-6] escenas  [B/N/M] bombo/snare/maracas  [R] ring  [A] atender  [C] colgar  [ESPACIO] paso auto</span>',
  ];
  $('hud').innerHTML = lineas.filter(Boolean).join('\n');
}

arrancar();
