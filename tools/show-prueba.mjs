// PRUEBA DE LA MÁQUINA DE ESCENAS en Node, sin navegador: src/salida/Show.js (y MidiEntrada.js) con
// dobles de render, audio, visión, llamada, manos y enlace que anotan todo lo que reciben.
//
//   node tools/show-prueba.mjs
//
// Recorre 0 → 1 → 2 → 3 → 4 → 5 (apagón) → 0 → 1 revisando lo que arma Show para Render (ev:
// despliegue, territorios, flash con el color de cada golpe, quiebre, fundido), lo que le pide al
// audio (tono cada cuadro, ambiente, interferencia, apagar, ring durante ringSeg y después la llamada
// abierta), cuándo suenan los saltos (escena, trasMezcla, enLlamada, apagón), el MIDI (CC → altura,
// nota asignada → escena, anti-rebote, ritmo de los avisos, nunca pide permiso), persistente /
// restaurar (incluido el apagón), las acciones nuevas y el alias 'barrido'. Afirma que en ningún
// cuadro aparece un NaN en ev ni en estado.
import { Show } from '../src/salida/Show.js';
import { MidiEntrada } from '../src/salida/MidiEntrada.js';
import { normalizar, mezclar } from '../src/comun/config.js';

const DT = 1 / 60;
const fallas = [];
let afirmaciones = 0, cuadros = 0;
let seccion = '';
const afirmar = (cond, msg) => { afirmaciones++; if (!cond) fallas.push(`[${seccion}] ${msg}`); return !!cond; };
const cerca = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;
const dormir = ms => new Promise(r => setTimeout(r, ms));

// ── Dobles ───────────────────────────────────────────────────────────────────────────────────────
class RenderDoble {
  constructor() { Object.assign(this, { ev: null, n: 0, rectLlamada: null, video: null, cargados: [], ms: 1, ancho: 1920, alto: 1080, estadoElementos: [], escala: null }); }
  setEscala(e) { this.escala = e; }
  cargarElemento(i, el) { this.cargados.push([i, el]); return Promise.resolve(); }
  setVideoLlamada(v) { this.video = v; }
  // Como el de verdad: el rectángulo de la llamada existe mientras se la dibuja (aunque esté abriéndose).
  dibujar(ev) { this.ev = ev; this.n++; this.rectLlamada = ev.llamada ? { x0: 0.3, y0: 0.06, x1: 0.7, y1: 0.84 } : null; }
}

class AudioDoble {
  constructor() {
    const a = this;
    Object.assign(this, { estado: 'running', error: null, golpes: [], rings: [], apagados: [], interf: [], ambientes: 0, ult: null, sonajeros: [], reanudado: 0 });
    this.grave = {
      objetivos: [], tonos: [], cortes: [], nivelActual: 0.2, nivel: 0.5,
      objetivo(n, s) { a.grave.objetivos.push([n, s]); },
      tono(h) { a.grave.tonos.push(h); },
      corte(c) { a.grave.cortes.push(c); },
    };
  }
  setConfig() {}
  ambiente(x) { this.ambientes++; this.ult = x; }
  interferencia(n) { this.interf.push(n); }
  apagar(on) { this.apagados.push(on); }
  golpe(tipo, f) { this.golpes.push([tipo, f]); }
  sonajero(n) { this.sonajeros.push(n); }
  ring(on) { this.rings.push(on); }
  reanudar() { this.reanudado++; return Promise.resolve(); }
}

const nuevoEsc = () => ({ personas: [], estado: { camara: 'ok', modelo: 'ok', ancho: 1280, alto: 720 }, zonas: [], setZonasIgnoradas(z) { this.zonas.push(z); }, miniatura: () => null, setConfig() {} });
const nuevaLlamada = () => ({ video: null, estado: { fuente: 'archivo', conectada: false }, setConfig() {} });
const nuevasManos = () => ({ procesadas: 0, procesar() { this.procesadas++; }, sonajero: 0.6, manos: [{ x: 0.5, y: 0.5 }], estado: { modelo: 'ok' }, setConfig() {} });
const nuevoEnlace = () => ({ mensajes: [], enviar(m) { this.mensajes.push(JSON.parse(JSON.stringify(m))); return true; } });

function armar(cambios = {}) {
  const d = { render: new RenderDoble(), audio: new AudioDoble(), esc: nuevoEsc(), llamada: nuevaLlamada(), manos: nuevasManos(), enlace: nuevoEnlace() };
  let config = normalizar(cambios);
  const show = new Show({ ...d, config });
  const x = {
    show, ...d,
    get config() { return config; },
    set(c) { config = normalizar(mezclar(config, c)); show.setConfig(config); },
    correr(seg, cada) {
      const n = Math.round(seg / DT);
      for (let i = 0; i < n; i++) {
        show.update(DT);
        cuadros++;
        sinNaN(d.render.ev, 'ev');
        if (i % 6 === 0) sinNaN(show.estado(), 'estado');
        cada?.(x);
      }
    },
    ev: () => d.render.ev,
    avisos: () => d.enlace.mensajes.filter(m => m.t === 'evento' && m.tipo === 'aviso').map(m => m.texto),
    eventos: tipo => d.enlace.mensajes.filter(m => m.t === 'evento' && m.tipo === tipo),
    limpiar() { d.enlace.mensajes.length = 0; d.audio.golpes.length = 0; d.audio.rings.length = 0; d.audio.apagados.length = 0; },
  };
  return x;
}

function sinNaN(o, donde) {
  const malos = [];
  const ver = (v, ruta) => {
    if (typeof v === 'number') { if (!Number.isFinite(v)) malos.push(ruta); }
    else if (v && typeof v === 'object') for (const [k, w] of Object.entries(v)) ver(w, `${ruta}.${k}`);
  };
  ver(o, donde);
  if (malos.length) afirmar(false, `NaN/Infinity en ${malos.slice(0, 5).join(', ')}`);
}

// Personas sintéticas para la escena 2 (sin ruido: la robustez está en territorios-prueba.mjs).
function persona(id, x, vx, edad) { return { id, caja: { x0: x - 0.05, y0: 0.2, x1: x + 0.05, y1: 0.9 }, kp: null, x, xPantalla: x, vx, edad, perdida: 0, enAire: false, elevacion: 0 }; }

// ── 1. La escaleta completa ──────────────────────────────────────────────────────────────────────
{
  seccion = 'escaleta';
  const s = armar();
  const { show, audio, render, esc, llamada, manos } = s;
  const D = s.config.horizontal.despliegueSeg;
  s.correr(0.5);
  afirmar(show.escena === '0' && render.ev.fundido === 1 && render.ev.base === 'negro', 'arranca en 0, negro');
  afirmar(render.ev.territorios.length === 0 && render.ev.flash === null && render.ev.quiebre === 0, 'ev limpio en 0');

  // 1 · Línea: se despliega desde el centro con el pad; el fader mueve altura y tono.
  show.comando({ t: 'escena', id: '1' });
  const tonos0 = audio.grave.tonos.length;
  afirmar(render.ev.base !== undefined && show.base === 'horizontal', 'desde negro, la línea entra ya');
  afirmar(audio.grave.objetivos.some(([n, sg]) => n === 1 && sg === D), `pad a escenas.grave['1'] en despliegueSeg (${JSON.stringify(audio.grave.objetivos)})`);
  s.correr(D / 2);
  afirmar(cerca(render.ev.horizontal.despliegue, 0.5, 0.05), `despliegue a la mitad del tiempo ≈ 0.5 (${render.ev.horizontal.despliegue})`);
  afirmar(render.ev.fundido === 0, 'sin fundido');
  s.correr(D / 2 + 0.1);
  afirmar(render.ev.horizontal.despliegue === 1, 'línea desplegada');
  afirmar(audio.grave.tonos.length - tonos0 === Math.round((D + 0.1) / DT), `tono cada cuadro (${audio.grave.tonos.length - tonos0})`);
  show.comando({ t: 'accion', a: 'altura', v: 0.9 });
  s.correr(0.2);
  afirmar(cerca(render.ev.horizontal.altura, 0.9, 0.01) && cerca(audio.grave.tonos.at(-1), 0.9, 0.01), `el fader mueve la línea y el tono enseguida (altura ${render.ev.horizontal.altura})`);
  afirmar(cerca(show.estado().horizontal.tonoHz, 41.2 * 4 ** 0.9, 1), `tonoHz ${show.estado().horizontal.tonoHz}`);
  show.comando({ t: 'accion', a: 'altura', v: 0.0 });
  s.correr(0.05);
  afirmar(render.ev.horizontal.altura < 0.6, `responde en 50 ms (altura ${render.ev.horizontal.altura.toFixed(2)})`);
  s.correr(0.3);
  afirmar(render.ev.horizontal.altura < 0.01 && cerca(show.estado().horizontal.tonoHz, 41.2, 0.5), 'abajo de todo: el tono más grave');
  afirmar(audio.grave.cortes.at(-1) === audio.grave.tonos.at(-1), 'el filtro sigue a la altura');
  show.comando({ t: 'escena', id: '1' });
  afirmar(s.avisos().some(a => /Ya está en 1/.test(a)), 'apretar 1 de nuevo no hace nada');

  // 2 · Entrada: la línea y el pad se van; agua y fuego con dos personas; se cruzan y se mezclan.
  s.limpiar();
  show.comando({ t: 'escena', id: '2' });
  afirmar(audio.grave.objetivos.at(-1)[0] === 0 && audio.grave.objetivos.at(-1)[1] === D, 'el pad se va en despliegueSeg');
  s.correr(D / 2);
  afirmar(cerca(render.ev.horizontal.despliegue, 0.5, 0.05) && render.ev.base === 'horizontal', 'la línea se repliega');
  s.correr(D / 2 + 0.1);
  afirmar(render.ev.base === 'negro' && render.ev.horizontal.despliegue === 0, 'replegada: fondo negro');
  // Sin nadie: saltos no suenan en 2 antes de la mezcla.
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.8, id: 1 });
  afirmar(audio.golpes.length === 0, 'en 2 sin mezcla los saltos no suenan');
  // P1 entra por la izquierda.
  let x1 = -0.1, x2 = null, edad = 0;
  const mover = (v1, v2) => s.correr(0.5, () => {
    edad += DT;
    x1 += v1 * DT; if (x2 != null) x2 += v2 * DT;
    esc.personas = [persona(1, x1, v1, edad), ...(x2 != null ? [persona(2, x2, v2, edad)] : [])];
  });
  for (let i = 0; i < 4; i++) mover(0.25, 0);                      // P1 → 0.4
  let t = render.ev.territorios;
  afirmar(t.length === 1 && t[0].capa === 'e1' && t[0].lado === 1 && cerca(t[0].x, 0.45, 0.03), `agua desde la izquierda hasta P1 (${JSON.stringify(t)})`);
  let amb = audio.ult;
  afirmar(amb.capas.length === 1 && amb.capas[0].el === 1 && amb.capas[0].lo === 0 && cerca(amb.capas[0].hi, 0.45, 0.03) && cerca(amb.capas[0].nivel, 1, 0.01), `sonido del agua cada cuadro (${JSON.stringify(amb)})`);
  afirmar(show.estado().sonido.agua[1] === 0 && show.estado().sonido.agua[0] > 0.8, `medidor: agua sólo a la izquierda ${JSON.stringify(show.estado().sonido)}`);
  afirmar(show.vision().personas[0].territorio === 'A', 'vision: P1 → territorio A');
  // P2 entra por la derecha.
  x2 = 1.1; edad = 0;
  for (let i = 0; i < 3; i++) mover(0, -0.25);                    // P2 → 0.725
  t = render.ev.territorios;
  afirmar(t.length === 2 && t[1].capa === 'e0' && t[1].lado === -1 && cerca(t[1].x, 0.675, 0.03) && cerca(t[0].x, 0.45, 0.02), `fuego desde la derecha (${JSON.stringify(t)})`);
  amb = audio.ult;
  afirmar(amb.capas.length === 2 && amb.capas[1].el === 0 && amb.capas[1].hi === 1 && cerca(amb.capas[1].lo, 0.675, 0.03), `sonido del fuego a la derecha (${JSON.stringify(amb.capas[1])})`);
  // Se acercan hasta quedar enfrentados (una línea) y se cruzan.
  mover(0.2, -0.2);                                                // P1 0.5, P2 0.625
  afirmar(show.estado().entrada.territorios[0].xVis === show.estado().entrada.territorios[1].xVis, 'enfrentados: una sola línea');
  for (let i = 0; i < 4 && !show.terr.mezclado; i++) mover(0.3, -0.3);
  afirmar(show.terr.mezclado, 'al cruzarse se mezclan');
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.8, id: 1 });
  afirmar(audio.golpes.length === 0, 'mezclándose todavía: los saltos no suenan');
  s.correr(s.config.entrada.mezclaSeg + 0.1);
  afirmar(show.terr.mezclaCompleta && render.ev.territorios[0].x === 1.08 && render.ev.territorios[1].x === -0.08, `mezcla a toda la pantalla (${JSON.stringify(render.ev.territorios)}, completa ${show.terr.mezclaCompleta})`);
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.8, id: 1 });
  afirmar(audio.golpes.length === 1 && audio.golpes[0][0] === 'bombo', 'mezcla terminada + trasMezcla: los saltos suenan');
  afirmar(show.estado().saltosActivos === true, 'estado.saltosActivos');
  s.set({ saltos: { trasMezcla: false } });
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.8, id: 2 });
  afirmar(audio.golpes.length === 1, 'trasMezcla false: no suenan en 2');
  s.set({ saltos: { trasMezcla: true } });
  s.correr(s.config.entrada.silencioSeg);
  amb = audio.ult;
  afirmar(amb.vapor === 0 && amb.capas.every(c => c.nivel === 0) && show.estado().entrada.silencio === 1, `silencio (${JSON.stringify(amb)})`);

  // 3 · Saltos: flash del color de cada golpe; los ambientes ya estaban callados.
  s.limpiar();
  show.comando({ t: 'escena', id: '3' });
  afirmar(show.terr.mezclado, 'en 3 el fondo es la mezcla');
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  s.correr(0.05);
  afirmar(audio.golpes.at(-1)?.[0] === 'bombo' && JSON.stringify(render.ev.flash) === JSON.stringify({ color: [1, 1, 1] }), `bombo: flash blanco (${JSON.stringify(render.ev.flash)})`);
  s.correr(0.06);
  afirmar(render.ev.flash === null, `el flash dura flashMs (90 ms): a los 110 ms ya no (${JSON.stringify(render.ev.flash)})`);
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.9, id: 2 });
  s.correr(0.02);
  const rojo = [1, 0x2a / 255, 0x2a / 255];
  afirmar(render.ev.flash && render.ev.flash.color.every((c, i) => cerca(c, rojo[i], 1e-6)), `snare: flash rojo (${JSON.stringify(render.ev.flash)})`);
  afirmar(s.eventos('bombo').length === 1 && s.eventos('snare').length === 1, 'eventos bombo/snare a la botonera');
  s.set({ saltos: { colorSnare: '#00ff00', flashMs: 0 } });
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.9, id: 2 });
  s.correr(0.2);
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.9, id: 2 });
  s.correr(0.02);
  afirmar(render.ev.flash === null && audio.golpes.at(-1)[0] === 'snare', 'flashMs 0: suena sin flash');
  s.set({ saltos: { flashMs: 90, colorSnare: '#00ff00' } });
  show.comando({ t: 'accion', a: 'golpe', s: 'snare' });
  s.correr(0.02);
  afirmar(JSON.stringify(render.ev.flash?.color) === JSON.stringify([0, 1, 0]), 'golpe manual con el color nuevo');
  s.set({ saltos: { activo: false } });
  const ng = audio.golpes.length;
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  afirmar(audio.golpes.length === ng, 'saltos.activo false: no suenan');
  s.set({ saltos: { activo: true } });
  show.comando({ t: 'accion', a: 'paso' });
  afirmar(s.avisos().some(a => /sólo en la escena 2/.test(a)), 'PASO fuera de 2 avisa');

  // 4 · Llamada: ring ringSeg, después se abre; maracas; zona ignorada.
  s.limpiar();
  const ringSeg = s.config.llamada.ringSeg;
  llamada.video = { videoWidth: 640, videoHeight: 360 };
  const procesadas0 = manos.procesadas;
  show.comando({ t: 'escena', id: '4' });
  afirmar(audio.rings.at(-1) === true && !show.llamadaAbierta, 'suena el ring, la llamada todavía cerrada');
  s.correr(ringSeg - 0.1);
  afirmar(!show.llamadaAbierta && render.ev.llamada?.ring > 0 && render.ev.llamada.abre === 0, 'durante ringSeg: late la línea del ring');
  afirmar(manos.procesadas > procesadas0, 'las manos se buscan durante el ring');
  show.comando({ t: 'escena', id: '4' });
  afirmar(s.avisos().some(a => /Ya está en 4/.test(a)), 'apretar 4 durante el ring no hace nada');
  // Ring → abierta sin parpadeo: ningún cuadro con llamada null, y la línea (máx(abierta·0.95, ring)
  // como la arma el render) no cae por debajo de 0.4 mientras abre.
  let nulos = 0, lineaMin = 1, ringDespues = null;
  s.correr(0.7, () => {
    const L = render.ev.llamada;
    if (!L) { nulos++; return; }
    const abierta = Math.min(1, L.abre / 0.04), k = abierta * abierta * (3 - 2 * abierta);
    if (show.llamadaAbierta) { lineaMin = Math.min(lineaMin, Math.max(k * 0.95, L.ring * 0.78)); if (L.abre > 0.3) ringDespues = L.ring; }
  });
  afirmar(show.llamadaAbierta && audio.rings.at(-1) === false, 'pasado ringSeg: ring apagado y llamada abierta');
  afirmar(nulos === 0 && lineaMin > 0.3 && ringDespues === 0, `ring → llamada sin parpadeo (cuadros null ${nulos}, línea mín ${lineaMin.toFixed(2)}, ring ya abierta ${ringDespues})`);
  afirmar(esc.zonas.length && esc.zonas.at(-1).length === 1 && esc.zonas.at(-1)[0].x0 === 0.3, `con la llamada abriéndose (> 0.3) se ignora su zona (${JSON.stringify(esc.zonas.at(-1))})`);
  s.correr(1.0);
  afirmar(render.ev.llamada.abre === 1, 'llamada abierta del todo');
  const nz = esc.zonas.length;
  s.correr(0.5);
  afirmar(esc.zonas.length === nz, 'la zona se manda sólo cuando cambia');
  show.golpeMano({ fuerza: 0.8 });
  afirmar(audio.golpes.at(-1)[0] === 'shaker' && audio.sonajeros.at(-1) === manos.sonajero, 'maracas por la mano + sonajero');
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  afirmar(audio.golpes.at(-1)[0] === 'bombo', 'en 4 con enLlamada los saltos suenan');
  s.set({ saltos: { enLlamada: false } });
  const n4 = audio.golpes.length;
  show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  afirmar(audio.golpes.length === n4, 'enLlamada false: no');
  s.set({ saltos: { enLlamada: true }, camara: { ignorarLlamada: false } });
  s.correr(0.05);
  afirmar(esc.zonas.at(-1).length === 0, 'ignorarLlamada false: sin zonas');
  s.set({ camara: { ignorarLlamada: true } });
  s.correr(0.05);
  show.comando({ t: 'accion', a: 'colgar' });
  s.correr(0.05);
  afirmar(!show.llamadaAbierta && esc.zonas.at(-1).length === 0, 'COLGAR cierra y suelta la zona');
  s.correr(1);
  show.comando({ t: 'escena', id: '4' });
  afirmar(show.llamadaAbierta && audio.rings.filter(r => r).length === 1, '4 después de colgar la reabre (sin ring)');
  s.correr(1.5);

  // 5 · Final: quiebre que acelera, interferencia, apagón.
  s.limpiar();
  const seg = s.config.final.seg;
  show.comando({ t: 'escena', id: '5' });
  s.correr(seg / 2);
  afirmar(cerca(render.ev.quiebre, 0.25, 0.02) && cerca(audio.interf.at(-1), 0.5 ** 1.4, 0.02), `a la mitad: quiebre ${render.ev.quiebre.toFixed(3)} (k²), interferencia ${audio.interf.at(-1).toFixed(3)}`);
  afirmar(render.ev.quiebreFuerza === s.config.final.intensidad, 'quiebreFuerza = final.intensidad');
  afirmar(show.llamadaAbierta && render.ev.llamada?.abre === 1, 'la llamada sigue durante el quiebre');
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.9, id: 2 });
  show.golpeMano({ fuerza: 0.8 });
  afirmar(audio.golpes.at(-2)?.[0] === 'snare' && audio.golpes.at(-1)?.[0] === 'shaker', 'saltos y maracas siguen en el quiebre');
  afirmar(show.estado().final.progreso > 0.45 && !show.estado().final.apagado, 'estado.final');
  s.correr(seg / 2 + 0.05);
  afirmar(show.apagado && audio.apagados.at(-1) === true && render.ev.fundido === 1, 'apagón: audio cortado y negro total');
  afirmar(!show.llamadaAbierta && render.ev.llamada === null && audio.interf.at(-1) === 0, 'apagón: llamada cerrada, interferencia 0');
  const na = audio.golpes.length;
  show.salto({ lado: 'snare', xPantalla: 0.8, fuerza: 0.9, id: 2 });
  show.golpeMano({ fuerza: 0.8 });
  show.comando({ t: 'accion', a: 'golpe', s: 'bombo' });
  afirmar(audio.golpes.length === na, 'apagón: nada suena (ni saltos, ni maracas, ni golpes manuales)');
  afirmar(s.avisos().some(a => /Apagón/.test(a)), 'golpe manual en el apagón avisa');
  const pApagon = show.persistente();
  afirmar(pApagon.apagado === true && pApagon.escena === '5' && pApagon.mezclado === true, `persistente del apagón ${JSON.stringify(pApagon)}`);
  afirmar(JSON.stringify(show.estado().final) === JSON.stringify({ progreso: 1, apagado: true }), 'estado.final apagado');
  s.correr(1);
  afirmar(show.apagado && render.ev.fundido === 1, 'queda apagado');

  // 0 · del apagón a la normalidad, en negro; 1 · la línea de nuevo.
  s.limpiar();
  show.comando({ t: 'escena', id: '0' });
  afirmar(audio.apagados.at(-1) === false && !show.apagado, '0 des-apaga el audio');
  s.correr(0.5);
  afirmar(render.ev.fundido === 1 && render.ev.quiebre === 0 && audio.interf.at(-1) === 0, 'en negro, sin quiebre ni interferencia');
  afirmar(audio.ult.capas.every(c => c.nivel === 0) && audio.ult.vapor === 0, 'ambientes en 0');
  show.comando({ t: 'escena', id: '1' });
  afirmar(render.ev.territorios.length === 2, '(el cuadro anterior todavía tenía la mezcla)');
  s.correr(0.1);
  afirmar(render.ev.territorios.length === 0 && show.base === 'horizontal', 'en 1 no hay territorios');
  s.correr(D / 2 - 0.1);
  afirmar(cerca(render.ev.horizontal.despliegue, 0.5, 0.05), `la línea se despliega de nuevo (${render.ev.horizontal.despliegue})`);
}

// ── 2. Acciones de la escena 2 y alias ──────────────────────────────────────────────────────────
{
  seccion = 'acciones';
  const s = armar();
  const { show, render } = s;
  show.comando({ t: 'escena', id: '1' });
  s.correr(2);
  show.comando({ t: 'escena', id: '2' });
  s.correr(0.2);
  show.comando({ t: 'accion', a: 'barrido' });           // alias de 'paso'
  afirmar(show.terr.A.modo === 'auto' && s.avisos().some(a => /PASO: entra A/.test(a)), 'barrido = paso: entra A');
  s.correr(s.config.entrada.pasoSeg + 0.1);
  afirmar(cerca(render.ev.territorios[0].x, 0.5, 1e-6), 'A en 0.5');
  show.comando({ t: 'accion', a: 'paso' });
  s.correr(s.config.entrada.pasoSeg + 0.1);
  const [a, b] = show.estado().entrada.territorios;
  afirmar(b.lado === -1 && a.xVis === b.xVis, 'paso 2: B se encuentra con A');
  show.comando({ t: 'accion', a: 'paso' });
  afirmar(show.terr.mezclado, 'paso 3: mezcla');
  show.comando({ t: 'accion', a: 'paso' });
  afirmar(s.avisos().includes('Ya están mezclados'), 'paso 4: aviso');
  show.comando({ t: 'accion', a: 'reiniciar' });
  afirmar(!show.terr.activo && !show.terr.mezclado, 'reiniciar');
  show.comando({ t: 'accion', a: 'territorio', cual: 'B', x: 0.7 });
  s.correr(0.6);
  afirmar(show.terr.B.modo === 'manual' && show.terr.B.lado === -1 && cerca(show.terr.B.x, 0.7, 0.01), 'territorio B manual');
  show.comando({ t: 'accion', a: 'territorio', cual: 'B', x: NaN });
  afirmar(show.terr.B.manualX === 0.7, 'x inválida no hace nada');
  show.comando({ t: 'accion', a: 'seguir' });
  afirmar(show.terr.B.modo === 'persona', 'seguir');
  show.comando({ t: 'accion', a: 'mezclar' });
  afirmar(show.terr.mezclado, 'mezclar');
  show.comando({ t: 'accion', a: 'completar' });
  afirmar(s.avisos().some(a => /ya no existe/.test(a)), 'acciones viejas avisan');
  show.comando({ t: 'accion', a: 'audio' });
  afirmar(s.audio.reanudado === 1, 'audio → reanudar');
  show.comando({ t: 'accion', a: 'ring', on: true });
  afirmar(s.audio.rings.at(-1) === true && show.estado().llamada.ring, 'ring manual');
  show.comando({ t: 'accion', a: 'ring', on: false });
  // ATENDER desde otra escena: pasa a 4 y abre sin que suene el ring.
  s.limpiar();
  s.llamada.video = { videoWidth: 640, videoHeight: 360 };
  show.comando({ t: 'accion', a: 'atender' });
  afirmar(show.escena === '4' && show.llamadaAbierta && !s.audio.rings.includes(true), `atender: escena 4 abierta sin ring (${JSON.stringify(s.audio.rings)})`);
  s.correr(0.1);
  show.comando({ t: 'accion', a: 'golpe', s: 'shaker' });
  afirmar(s.audio.golpes.at(-1)[0] === 'shaker', 'maracas manual');
  // Escena 3 directo desde 1 (sin pasar por 2): la mezcla entra barriendo desde los dos lados.
  const s2 = armar();
  s2.show.comando({ t: 'escena', id: '1' });
  s2.correr(3);
  s2.show.comando({ t: 'escena', id: '3' });
  afirmar(s2.show.terr.mezclado && s2.show.terr.A.lado === 1 && s2.show.terr.B.lado === -1, '3 sin mezcla la arma');
  s2.correr(s2.config.entrada.mezclaSeg / 2 + 0.1);
  afirmar(s2.show.terr.mezclaCompleta, 'en mezclaSeg/2, mezcla completa');
  s2.correr(s2.config.horizontal.despliegueSeg - s2.config.entrada.mezclaSeg / 2);
  afirmar(s2.render.ev.base === 'negro' && s2.render.ev.horizontal.despliegue === 0, 'y la línea se replegó (despliegueSeg)');
  afirmar(s2.audio.ult.vapor === 0 || s2.show.ambiente.v < 0.6, 'los ambientes no suenan fuerte en 3');
  // De 3 al final: los saltos siguen aunque enLlamada sea false (se venía de 3).
  s2.set({ saltos: { enLlamada: false } });
  s2.show.comando({ t: 'escena', id: '5' });
  s2.show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  afirmar(s2.audio.golpes.length === 1, 'en 5 viniendo de 3 los saltos suenan');
  s2.show.comando({ t: 'escena', id: '4' });
  s2.show.comando({ t: 'escena', id: '5' });
  s2.show.salto({ lado: 'bombo', xPantalla: 0.2, fuerza: 0.9, id: 1 });
  afirmar(s2.audio.golpes.length === 1, 'en 5 viniendo de 4 con enLlamada false: no');
  // Salir del final antes del apagón: el quiebre y la interferencia se van en 0.3 s.
  s2.correr(7);
  const q = s2.render.ev.quiebre;
  s2.show.comando({ t: 'escena', id: '3' });
  s2.correr(0.1);
  afirmar(s2.render.ev.quiebre < q && s2.render.ev.quiebre > 0 && s2.audio.interf.at(-1) > 0, `el quiebre baja (no corta seco): ${q.toFixed(2)} → ${s2.render.ev.quiebre.toFixed(2)}`);
  s2.correr(0.25);
  afirmar(s2.render.ev.quiebre === 0 && s2.audio.interf.at(-1) === 0, 'y se va');
}

// ── 3. lineaSeVa 'entrada' ──────────────────────────────────────────────────────────────────────
{
  seccion = 'lineaSeVa';
  const s = armar({ entrada: { lineaSeVa: 'entrada' } });
  const { show, render, audio } = s;
  show.comando({ t: 'escena', id: '1' });
  s.correr(2);
  const nObj = audio.grave.objetivos.length;
  show.comando({ t: 'escena', id: '2' });
  s.correr(2);
  afirmar(render.ev.horizontal.despliegue === 1 && audio.grave.objetivos.length === nObj && render.ev.base === 'horizontal', 'la línea y el pad quedan hasta que entra alguien');
  show.comando({ t: 'accion', a: 'paso' });
  s.correr(0.05);
  afirmar(audio.grave.objetivos.at(-1)[0] === 0 && render.ev.horizontal.despliegue < 1, 'entra alguien: la línea y el pad se van');
  s.correr(s.config.horizontal.despliegueSeg);
  afirmar(render.ev.base === 'negro', 'y el fondo queda negro');
}

// ── 4. persistente / restaurar ──────────────────────────────────────────────────────────────────
{
  seccion = 'restaurar';
  // Apagón.
  const s = armar();
  s.show.restaurar({ escena: '5', base: 'negro', territorios: [{ capa: 'e1', lado: 1, x: 1.08, modo: 'mezcla' }, { capa: 'e0', lado: -1, x: -0.08, modo: 'mezcla' }], mezclado: true, llamadaAbierta: false, apagado: true, despliegue: 0 });
  s.correr(0.2);
  afirmar(s.show.apagado && s.audio.apagados.at(-1) === true && s.render.ev.fundido === 1, 'restaura el apagón');
  // Escena 2 a medio cruzar: los territorios vuelven donde estaban y toman a las personas.
  const s2 = armar();
  s2.esc.personas = [persona(4, 0.3, 0, 9), persona(5, 0.7, 0, 9)];
  s2.show.restaurar({ escena: '2', base: 'negro', territorios: [{ capa: 'e1', lado: 1, x: 0.35, modo: 'persona' }, { capa: 'e0', lado: -1, x: 0.65, modo: 'persona' }], mezclado: false, llamadaAbierta: false, apagado: false, despliegue: 0 });
  s2.correr(0.5);
  const [a, b] = s2.show.estado().entrada.territorios;
  afirmar(a.id === 4 && b.id === 5 && cerca(a.x, 0.35, 0.02) && cerca(b.x, 0.65, 0.02) && s2.render.ev.fundido === 0, `escena 2 restaurada (${JSON.stringify([a, b])})`);
  afirmar(s2.audio.ult.capas.length === 2 && s2.show.ambiente.v > 0.9, 'con su sonido');
  // Escena 4 con la llamada abierta.
  const s3 = armar();
  s3.llamada.video = { videoWidth: 640, videoHeight: 360 };
  s3.show.restaurar({ escena: '4', base: 'negro', territorios: [], mezclado: false, llamadaAbierta: true, apagado: false, despliegue: 0 });
  s3.correr(0.1);
  afirmar(s3.show.llamadaAbierta && s3.render.ev.llamada?.abre === 1 && s3.show.terr.mezclaCompleta, '4 restaurada: llamada abierta y fondo mezclado (aunque no viniera)');
  // Escena 1 con la línea a medio desplegar; y el final a mitad.
  const s4 = armar();
  s4.show.restaurar({ escena: '1', base: 'horizontal', territorios: [], mezclado: false, despliegue: 0.5 });
  s4.correr(0.05);
  afirmar(s4.render.ev.horizontal.despliegue > 0.5 && s4.render.ev.base === 'horizontal', 'línea a medio desplegar sigue');
  const s5 = armar();
  s5.show.restaurar({ escena: '5', base: 'negro', territorios: [], mezclado: true, despliegue: 0, apagado: false, finalSeg: 9.5, previaFinal: '3' });
  s5.correr(0.6);
  afirmar(s5.show.apagado, 'el final restaurado a los 9.5 s termina enseguida');
  // Basura.
  const s6 = armar();
  for (const p of [null, {}, { escena: 'x' }, { escena: '3', territorios: 7, despliegue: 'a', finalSeg: NaN }]) s6.show.restaurar(p);
  s6.correr(0.2);
  afirmar(s6.show.escena === '3' && s6.show.terr.mezclaCompleta, 'restaurar con basura no rompe (3 con su mezcla)');
  // La forma de persistente.
  const p = s2.show.persistente();
  afirmar(['escena', 'base', 'territorios', 'mezclado', 'llamadaAbierta', 'apagado', 'despliegue'].every(k => k in p) && p.territorios.length === 2 && ['capa', 'lado', 'x', 'modo'].every(k => k in p.territorios[0]), `forma de persistente ${JSON.stringify(p)}`);
  const e = s2.show.estado();
  afirmar(['horizontal', 'entrada', 'saltosActivos', 'final', 'midi', 'sonido', 'persistente'].every(k => k in e) && !('costura' in e) && !('nuevo' in e), 'forma de estado (sin costura/nuevo)');
  afirmar(['altura', 'modo', 'despliegue', 'tonoHz'].every(k => k in e.horizontal), 'estado.horizontal');
  afirmar(['cual', 'capa', 'lado', 'x', 'xVis', 'modo', 'id', 'perdido'].every(k => k in e.entrada.territorios[0]), 'estado.entrada.territorios');
}

// ── 4b. La línea al volver de negro y al restaurar (revisión) ───────────────────────────────────
{
  seccion = 'linea-bordes';
  // lineaSeVa 'entrada' viniendo de negro (1 → 0 → 2): la línea no reaparece muda (el pad se fue en 0).
  const s = armar({ entrada: { lineaSeVa: 'entrada' } });
  s.show.comando({ t: 'escena', id: '1' }); s.correr(2);
  s.show.comando({ t: 'escena', id: '0' }); s.correr(2);
  s.show.comando({ t: 'escena', id: '2' }); s.correr(0.1);
  afirmar(s.render.ev.horizontal.despliegue === 0 && s.render.ev.base === 'negro' && !s.show.lineaEspera, `1 → 0 → 2 (entrada): sin línea (despliegue ${s.render.ev.horizontal.despliegue}, base ${s.render.ev.base})`);
  // Restaurar 3 con la línea a medio replegar: termina de irse (no queda a medias para siempre).
  const s2 = armar();
  s2.show.restaurar({ escena: '3', base: 'horizontal', territorios: [], mezclado: true, llamadaAbierta: false, apagado: false, despliegue: 0.4 });
  s2.correr(s2.config.horizontal.despliegueSeg + 0.1);
  afirmar(s2.render.ev.horizontal.despliegue === 0 && s2.render.ev.base === 'negro', `restaurar 3 a medio replegar: se termina de ir (${s2.render.ev.horizontal.despliegue}, ${s2.render.ev.base})`);
  // Restaurar 1 con una foto del negro corto (base 'negro'): la línea se ve igual.
  const s3 = armar();
  s3.show.restaurar({ escena: '1', base: 'negro', territorios: [], mezclado: false, llamadaAbierta: false, apagado: false, despliegue: 0 });
  s3.correr(0.1);
  afirmar(s3.render.ev.base === 'horizontal', `restaurar 1 con base negro: la línea se ve (${s3.render.ev.base})`);
  // ATENDER en el final: abre la llamada ahí (no vuelve a la 4 ni cancela el quiebre); en el apagón, nada.
  const s4 = armar({ final: { seg: 2 } });
  s4.llamada.video = { videoWidth: 640, videoHeight: 360 };
  s4.show.comando({ t: 'escena', id: '3' }); s4.correr(1);
  s4.show.comando({ t: 'escena', id: '5' }); s4.correr(0.5);
  s4.show.comando({ t: 'accion', a: 'atender' });
  s4.correr(0.1);
  afirmar(s4.show.escena === '5' && s4.show.llamadaAbierta && s4.render.ev.quiebre > 0, `ATENDER en 5: sigue en 5 con la llamada abierta (escena ${s4.show.escena})`);
  s4.correr(2);
  afirmar(s4.show.apagado, 'y el final llega al apagón');
  s4.show.comando({ t: 'accion', a: 'atender' });
  s4.correr(0.1);
  afirmar(s4.show.escena === '5' && s4.show.apagado && s4.render.ev.fundido === 1 && !s4.show.llamadaAbierta, 'ATENDER en el apagón no hace nada');
}

// ── 5. MIDI ──────────────────────────────────────────────────────────────────────────────────────
function navFalso(estado = 'prompt') {
  const permiso = { state: estado, onchange: null };
  const entradas = new Map();
  const acceso = { inputs: entradas, onstatechange: null };
  const n = { pedidos: 0 };
  return {
    n, permiso, entradas, acceso,
    permissions: { query: async ({ name }) => { if (name !== 'midi') throw new Error('?'); return permiso; } },
    requestMIDIAccess: async () => { n.pedidos++; if (permiso.state !== 'granted') throw new Error('¡pidió permiso en la salida!'); return acceso; },
    conectar(id, name) { const i = { id, name, state: 'connected', onmidimessage: null }; entradas.set(id, i); acceso.onstatechange?.({ port: i }); return i; },
  };
}
const msg = (...b) => ({ data: new Uint8Array(b) });

{
  seccion = 'midi';
  const s = armar();
  const { show } = s;
  let reloj = 1000;
  const nav = navFalso('prompt');
  const eventosMidi = [];
  const midi = new MidiEntrada({
    navegador: nav, ahora: () => reloj,
    alAltura: v => show.comando({ t: 'accion', a: 'altura', v }),
    alEscena: id => show.comando({ t: 'escena', id }),
    alMensaje: m => { eventosMidi.push(m); show.evento('midi', '', { midi: m }); },
  });
  show.midi = midi;
  midi.setConfig(s.config);
  await dormir(10);
  afirmar(midi.estado.permiso === 'prompt' && nav.n.pedidos === 0, 'sin permiso no abre (ni lo pide)');
  midi.setConfig(s.config); midi.setConfig(s.config);
  await dormir(10);
  afirmar(nav.n.pedidos === 0, 'config repetida: sigue sin pedir');
  nav.entradas.set('x1', { id: 'x1', name: 'nanoKONTROL', state: 'connected', onmidimessage: null });
  nav.permiso.state = 'granted';
  nav.permiso.onchange?.();                 // la botonera dio el permiso
  await dormir(10);
  afirmar(nav.n.pedidos === 1 && midi.estado.permiso === 'granted' && midi.estado.entradas.length === 1, `con permiso abre y lista (${JSON.stringify(midi.estado)})`);
  afirmar(show.estado().midi.permiso === 'granted', 'estado.midi');
  const ent = nav.entradas.get('x1');
  afirmar(typeof ent.onmidimessage === 'function', 'escucha la entrada');
  // Una entrada que se conecta después se engancha sola.
  const ent2 = nav.conectar('x2', 'Launch Control');
  afirmar(typeof ent2.onmidimessage === 'function' && midi.estado.entradas.length === 2, 'reengancha entradas nuevas');
  // CC → altura (sin fader asignado: cualquier CC).
  show.comando({ t: 'escena', id: '1' });
  ent.onmidimessage(msg(0xB0, 7, 127));
  s.correr(0.2);
  afirmar(cerca(show.altura, 1, 0.01) && midi.estado.fader === 1, `CC 127 → línea arriba (${show.altura})`);
  ent2.onmidimessage(msg(0xB3, 21, 0));
  s.correr(0.2);
  afirmar(show.altura < 0.01, 'cualquier CC de cualquier canal mueve la línea');
  // Fader asignado + invertir.
  s.set({ midi: { fader: 'cc:1:7', invertirFader: true, escenas: { '2': 'nota:10:36', '3': 'cc:1:20' } } });
  midi.setConfig(s.config);
  ent.onmidimessage(msg(0xB0, 8, 127));
  s.correr(0.1);
  afirmar(show.altura < 0.01, 'con fader asignado, otro CC no la mueve');
  ent.onmidimessage(msg(0xB0, 7, 32));
  s.correr(0.2);
  afirmar(cerca(show.altura, 1 - 32 / 127, 0.01), `invertido: CC 32 → ${1 - 32 / 127} (${show.altura.toFixed(3)})`);
  ent.onmidimessage(msg(0xB1, 7, 100));
  s.correr(0.1);
  afirmar(cerca(show.altura, 1 - 32 / 127, 0.01), 'el mismo CC en otro canal no');
  // Nota asignada → escena, con anti-rebote.
  s.limpiar();
  ent.onmidimessage(msg(0x99, 36, 100));
  afirmar(show.escena === '2', 'nota:10:36 → escena 2');
  reloj += 100;
  show.comando({ t: 'escena', id: '1' });
  ent.onmidimessage(msg(0x99, 36, 90));
  afirmar(show.escena === '1', 'anti-rebote: otra nota a los 100 ms no dispara');
  reloj += 300;
  ent.onmidimessage(msg(0x89, 36, 0));
  ent.onmidimessage(msg(0x99, 36, 0));
  afirmar(show.escena === '1', 'nota apagada (0x80 / velocidad 0) no dispara');
  ent.onmidimessage(msg(0x99, 36, 64));
  afirmar(show.escena === '2', 'pasado el anti-rebote, sí');
  // CC asignado a una escena: flanco de subida.
  reloj += 400;
  ent.onmidimessage(msg(0xB0, 20, 127));
  afirmar(show.escena === '3', 'cc:1:20 ≥ 64 → escena 3');
  reloj += 400;
  show.comando({ t: 'escena', id: '2' });
  ent.onmidimessage(msg(0xB0, 20, 127));
  afirmar(show.escena === '2', 'sin bajar de 64 no vuelve a disparar');
  reloj += 400;
  ent.onmidimessage(msg(0xB0, 20, 0));
  ent.onmidimessage(msg(0xB0, 20, 100));
  afirmar(show.escena === '3', 'bajó y subió: dispara');
  // Reloj MIDI (0xF8) y basura: se ignoran sin lanzar.
  let lanzo = null;
  try { for (const d of [[0xF8], [0xFE], [0x90], [], null, [0xE0, 0, 64], [0xB0, 200, 300]]) ent.onmidimessage(d ? msg(...d) : { data: null }); } catch (e) { lanzo = e; }
  afirmar(!lanzo, 'mensajes raros no lanzan');
  // Los eventos 'midi' a la botonera.
  const ev = s.eventos('midi');
  afirmar(ev.length > 0 && ev.every(m => m.texto === '' && ['cc', 'nota'].includes(m.midi.tipo) && m.midi.canal >= 1 && m.midi.canal <= 16 && m.midi.valor >= 0 && m.midi.valor <= 127), `eventos midi con la forma del contrato (${JSON.stringify(ev[0])})`);
  afirmar(ev.filter(m => m.midi.tipo === 'nota').length === 5, `las notas siempre (${ev.filter(m => m.midi.tipo === 'nota').length})`);
  // Entrada elegida: sólo esa.
  s.set({ midi: { entrada: 'Launch Control' } });
  midi.setConfig(s.config);
  afirmar(ent.onmidimessage === null && typeof ent2.onmidimessage === 'function', 'midi.entrada por nombre: escucha sólo esa');
  midi.cerrar();
  afirmar(ent2.onmidimessage === null, 'cerrar suelta todo');
  await dormir(80);    // timers pendientes del ritmo
}
{
  // Ritmo de los CC hacia la botonera (reloj de verdad).
  seccion = 'midi-ritmo';
  const nav = navFalso('granted');
  const avisos = [];
  const midi = new MidiEntrada({ navegador: nav, alMensaje: m => avisos.push({ m, t: performance.now() }) });
  const ent = nav.conectar('a', 'fader');
  midi.setConfig(normalizar({}));
  await dormir(10);
  const t0 = performance.now();
  for (let v = 0; v <= 127; v++) ent.onmidimessage(msg(0xB0, 1, v));          // 128 CC de golpe
  for (let i = 0; i < 6; i++) ent.onmidimessage(msg(0x90, 60 + i, 100));   // y 6 notas
  await dormir(120);
  const cc = avisos.filter(a => a.m.tipo === 'cc');
  afirmar(cc.length === 2 && cc.at(-1).m.valor === 127, `128 CC de golpe → ${cc.length} avisos (el primero ya y el último a los ~50 ms, valor ${cc.at(-1)?.m.valor})`);
  afirmar(cc.length < 2 || cerca(cc[1].t - t0, 50, 25), `el último llega a los ~50 ms (${(cc[1]?.t - t0).toFixed(0)} ms)`);
  afirmar(avisos.filter(a => a.m.tipo === 'nota').length === 6, 'las notas todas');
  // Un fader movido a mano durante 1 s (un CC cada 5 ms): ~20 avisos.
  avisos.length = 0;
  const t1 = performance.now();
  let v = 0;
  while (performance.now() - t1 < 1000) { ent.onmidimessage(msg(0xB0, 1, v++ & 127)); await dormir(5); }
  await dormir(80);
  const n = avisos.length;
  afirmar(n >= 15 && n <= 23, `1 s de fader → ${n} avisos (~20/s)`);
  midi.cerrar();
  // Sin Web MIDI.
  const sin = new MidiEntrada({ navegador: {} });
  sin.setConfig(normalizar({}));
  await dormir(5);
  afirmar(sin.estado.permiso === 'sin-midi', 'sin Web MIDI: permiso sin-midi');
  const raro = new MidiEntrada({ navegador: { requestMIDIAccess: async () => { throw new Error('no'); }, permissions: { query: async () => { throw new Error('no sé'); } } } });
  raro.setConfig(normalizar({}));
  await dormir(5);
  afirmar(raro.estado.permiso === '?', 'si no se puede saber el permiso, no se arriesga');
  // Permiso dado pero el navegador no abre (pasa en Chrome sin ventana): el error queda a la vista.
  const niega = new MidiEntrada({ navegador: { requestMIDIAccess: async () => { const e = new Error('Permission to use Web MIDI API was not granted.'); e.name = 'NotAllowedError'; throw e; }, permissions: { query: async () => ({ state: 'granted' }) } } });
  niega.setConfig(normalizar({}));
  await dormir(5);
  afirmar(niega.estado.permiso === 'granted' && /NotAllowedError/.test(niega.estado.error ?? ''), `error a la vista (${JSON.stringify(niega.estado)})`);
  // Como Chrome: cada query da un PermissionStatus nuevo. Sólo el último queda con oyente.
  const estados = [];
  const nuevo = new MidiEntrada({ navegador: { requestMIDIAccess: async () => ({ inputs: new Map() }), permissions: { query: async () => { const st = { state: 'prompt', onchange: null }; estados.push(st); return st; } } } });
  for (let i = 0; i < 4; i++) { await nuevo.reintentar(); }
  afirmar(estados.length === 4 && estados.slice(0, 3).every(st => st.onchange === null) && typeof estados[3].onchange === 'function', `un solo PermissionStatus con oyente (${estados.map(st => typeof st.onchange).join(',')})`);
}

// ── 6. Basura ────────────────────────────────────────────────────────────────────────────────────
{
  seccion = 'basura';
  const s = armar();
  let lanzo = null;
  try {
    for (const m of [null, {}, { t: 'escena' }, { t: 'escena', id: '9' }, { t: 'accion' }, { t: 'accion', a: 'altura', v: 'x' }, { t: 'accion', a: 'territorio' }, { t: 'accion', a: 'golpe', s: 'x' }]) s.show.comando(m);
    s.esc.personas = [{ id: 1 }, null, { id: 2, xPantalla: NaN, vx: Infinity }, { id: 3, xPantalla: 0.4, caja: null }];
    s.show.comando({ t: 'escena', id: '2' });
    s.show.update(NaN); s.show.update(-1); s.show.update(Infinity);
    s.correr(1);
    s.show.salto(null); s.show.salto({ lado: 'bombo', xPantalla: NaN, fuerza: NaN });
    s.show.golpeMano(undefined);
    s.show.vision();
  } catch (e) { lanzo = e; }
  afirmar(!lanzo, `nunca lanza (${lanzo?.stack})`);
}

console.log(`${afirmaciones} afirmaciones (y ${cuadros} cuadros revisados sin NaN en ev; estado cada 6), ${fallas.length} fallas`);
if (fallas.length) { console.log(fallas.join('\n')); process.exit(1); }
