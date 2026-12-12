// Banco de prueba del render: estados armados a mano, captura y medición.
//
//   http://localhost:5190/pruebas/render.html?p=fuego_agua      (abre con ese estado, en vivo)
//   teclas: ← → cambian de estado, h muestra el HUD, b bombo, s snare, c chispas
//
// Lo maneja tools/render-prueba.mjs por CDP con window.prueba.
import { Render } from '../src/render/Render.js';

const canvas = document.getElementById('lienzo');
const hud = document.getElementById('hud');

const COSTURA = { alfa: 1, amplitud: 0.03, ancho: 0.09, desplazamiento: 0.05, linea: 1, grosor: 1 };
const HORIZONTAL = { altura: 0.5, grosor: 0.006, estilo: 'linea', pulso: 0.4 };

function evBase() {
  return {
    t: 0, fundido: 0, base: 'negro', nuevo: null,
    costura: { x: 0.5, ...COSTURA },
    horizontal: { ...HORIZONTAL },
    golpes: [], llamada: null, destello: 0, grano: 0.06, energia: [0, 0, 0, 0],
  };
}
const LLAMADA = { abre: 1, ring: 0, alto: 0.78, cy: 0.45, recorte: { l: 0, r: 0, t: 0, b: 0 }, espejo: false, destello: 0 };

// Cada estado: función (ev, t) que modifica el ev base. `golpes` con edad fija para las capturas.
const ESTADOS = {
  negro: ev => ev,
  fuego: ev => { ev.base = 'e0'; },
  agua: ev => { ev.base = 'e1'; },
  tierra: ev => { ev.base = 'e2'; },
  aire: ev => { ev.base = 'e3'; },
  linea03: ev => { ev.base = 'horizontal'; ev.horizontal.altura = 0.3; },
  linea07: ev => { ev.base = 'horizontal'; ev.horizontal.altura = 0.7; },
  horizonte: ev => { ev.base = 'horizontal'; ev.horizontal.estilo = 'horizonte'; ev.horizontal.altura = 0.42; },
  h_fuego: ev => { ev.base = 'horizontal'; ev.nuevo = 'e0'; ev.costura.x = 0.35; ev.horizontal.altura = 0.45; },
  fuego_agua: ev => { ev.base = 'e0'; ev.nuevo = 'e1'; ev.costura.x = 0.6; },
  tierra_aire: ev => { ev.base = 'e2'; ev.nuevo = 'e3'; ev.costura.x = 0.5; },
  bombo: ev => { ev.base = 'e1'; ev.golpes = [{ x: 0.3, edad: 0.08, fuerza: 1, capa: 'e2', tipo: 'bombo' }]; ev.energia = [0, 0, 0.6, 0]; },
  snare: ev => { ev.base = 'e1'; ev.golpes = [{ x: 0.68, edad: 0.08, fuerza: 1, capa: 'e3', tipo: 'snare' }]; ev.energia = [0, 0, 0, 0.6]; },
  llamada05: ev => { ev.base = 'e1'; ev.llamada = { ...LLAMADA, abre: 0.5 }; },
  llamada1: ev => { ev.base = 'e1'; ev.llamada = { ...LLAMADA, abre: 1 }; },
  llamada_espejo: ev => { ev.base = 'e0'; ev.llamada = { ...LLAMADA, abre: 1, espejo: true, recorte: { l: 0.1, r: 0.1, t: 0.05, b: 0.05 } }; },
  ring: ev => { ev.base = 'e1'; ev.llamada = { ...LLAMADA, abre: 0, ring: 0.8 }; },
  llamada_destello: ev => { ev.base = 'e3'; ev.nuevo = 'e2'; ev.costura.x = 0.3; ev.llamada = { ...LLAMADA, abre: 1, destello: 1 }; ev.golpes = [{ x: 0.85, edad: 0.12, fuerza: 1, capa: 'e0', tipo: 'bombo' }]; },
  chispas: ev => { ev.base = 'e2'; },
  fundido: ev => { ev.base = 'e0'; ev.fundido = 0.5; ev.destello = 0.3; },
  // El peor caso para medir: costura + 3 golpes de capas distintas + llamada abierta + chispas.
  pesado: (ev, t) => {
    ev.base = 'e1'; ev.nuevo = 'e0'; ev.costura.x = 0.5 + 0.3 * Math.sin(t * 0.4);
    ev.golpes = [
      { x: 0.2, edad: (t * 1.7) % 0.55, fuerza: 1, capa: 'e2', tipo: 'bombo' },
      { x: 0.8, edad: (t * 2.3 + 0.1) % 0.35, fuerza: 1, capa: 'e3', tipo: 'snare' },
      { x: 0.5, edad: (t * 1.3 + 0.2) % 0.55, fuerza: 0.7, capa: 'e3', tipo: 'bombo' },
    ];
    ev.llamada = { ...LLAMADA, abre: 1 };
    ev.energia = [0.3, 0.3, 0.3, 0.3];
  },
  // Recorrido de la escena 2: la costura cruza sola (para mirar en vivo).
  cruce: (ev, t) => { ev.base = 'horizontal'; ev.nuevo = 'e0'; ev.costura.x = -0.1 + ((t * 0.12) % 1.3); ev.horizontal.pulso = 0.5 + 0.5 * Math.sin(t * 3); },
  saltos: (ev, t) => {
    ev.base = 'e1';
    const k = Math.floor(t / 0.7), e = t - k * 0.7;
    ev.golpes = [{ x: k % 2 ? 0.72 : 0.28, edad: e, fuerza: 1, capa: k % 2 ? 'e3' : 'e2', tipo: k % 2 ? 'snare' : 'bombo' }];
  },
  apertura: (ev, t) => { ev.base = 'e1'; const c = (t * 0.25) % 1.5; ev.llamada = { ...LLAMADA, abre: Math.min(1, Math.max(0, c - 0.25)), ring: c < 0.25 ? 1 : 0 }; },
};
const NOMBRES = Object.keys(ESTADOS);

const prueba = {
  listo: false,
  render: null,
  estado: new URLSearchParams(location.search).get('p') || 'cruce',
  tFijo: null,                  // número = tiempo congelado (capturas reproducibles)
  cuadros: 0,
  extra: null,                  // función (ev) para retoques desde CDP
  marcas: [],                   // tiempos de cada rAF (para medir)
  error: null,
  poner(nombre, { t = null } = {}) {
    if (!(nombre in ESTADOS)) throw new Error(`estado desconocido: ${nombre}`);
    this.estado = nombre;
    this.tFijo = t;
    return nombre;
  },
  // Promesa que se cumple después de n cuadros dibujados.
  esperarCuadros(n = 3) {
    const meta = this.cuadros + n;
    return new Promise(r => { const f = () => (this.cuadros >= meta ? r(this.cuadros) : requestAnimationFrame(f)); f(); });
  },
  // Mide durante seg segundos: fps por rAF y ms de dibujar (CPU) + GPU si hay timer.
  async medir(seg = 3) {
    const t0 = performance.now();
    this.marcas = [];
    this.msDibujar = [];
    await new Promise(r => setTimeout(r, seg * 1000));
    const m = this.marcas.filter(x => x >= t0);
    const intervalos = m.slice(1).map((x, i) => x - m[i]).sort((a, b) => a - b);
    const p = q => intervalos[Math.min(intervalos.length - 1, Math.floor(q * intervalos.length))] ?? 0;
    const cpu = this.msDibujar.slice().sort((a, b) => a - b);
    const pc = q => cpu[Math.min(cpu.length - 1, Math.floor(q * cpu.length))] ?? 0;
    return {
      cuadros: m.length,
      fps: m.length > 1 ? (m.length - 1) / ((m[m.length - 1] - m[0]) / 1000) : 0,
      intervaloMediana: p(0.5), intervaloP95: p(0.95), intervaloMax: intervalos[intervalos.length - 1] ?? 0,
      dibujarCpuMediana: pc(0.5), dibujarCpuP95: pc(0.95),
      msGpu: this.render.msGpu, ms: this.render.ms, ancho: this.render.ancho, alto: this.render.alto,
    };
  },
  // Mide el costo de GPU de un estado bloqueando con readPixels (cuando no hay timer de GPU):
  // n cuadros seguidos sin esperar al rAF, cada uno terminado con gl.finish().
  costoGPU(nombre, n = 60) {
    const anterior = this.estado, tf = this.tFijo;
    this.estado = nombre;
    const gl = this.render.gl;
    const px = new Uint8Array(4);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      this.render.dibujar(this.armar(10 + i / 60));
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    const ms = (performance.now() - t0) / n;
    this.estado = anterior; this.tFijo = tf;
    return ms;
  },
  // Video de la llamada desde un archivo (en el show viene de WebRTC / cámara).
  async ponerVideo(url) {
    if (!url) { this.render.setVideoLlamada(null); return null; }
    const v = document.createElement('video');
    v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
    v.src = url;
    await new Promise((ok, mal) => { v.onloadeddata = ok; v.onerror = () => mal(new Error('video de llamada no cargó')); });
    await v.play().catch(() => {});
    this.render.setVideoLlamada(v);
    return { w: v.videoWidth, h: v.videoHeight };
  },
  armar(t) {
    const ev = evBase();
    ev.t = t;
    ESTADOS[this.estado](ev, t);
    this.extra?.(ev);
    return ev;
  },
};
window.prueba = prueba;

try {
  prueba.render = await Render.crear(canvas, { escala: 1 });
} catch (e) {
  prueba.error = String(e?.message ?? e);
  console.error(e);
}

const t0 = performance.now();
function cuadro(ahora) {
  requestAnimationFrame(cuadro);
  prueba.marcas.push(ahora);
  if (prueba.marcas.length > 2000) prueba.marcas.splice(0, 1000);
  const r = prueba.render;
  if (!r) return;
  const t = prueba.tFijo ?? (ahora - t0) / 1000;
  const a = performance.now();
  r.dibujar(prueba.armar(t));
  (prueba.msDibujar ??= []).push(performance.now() - a);
  if (prueba.msDibujar.length > 2000) prueba.msDibujar.splice(0, 1000);
  prueba.cuadros++;
  if (!document.body.classList.contains('limpio') && prueba.cuadros % 10 === 0) {
    hud.textContent = `${prueba.estado}  ${r.ancho}×${r.alto}  ${r.fps.toFixed(0)} fps  cpu ${r.msCpu.toFixed(2)} ms  gpu ${r.msGpu?.toFixed(2) ?? '—'} ms\n`
      + `${r.info.renderer}\n` + r.estadoElementos.map(e => `${e.nombre}: ${e.tipo}${e.error ? ' ✗ ' + e.error : ''}`).join('\n');
  }
}
requestAnimationFrame(cuadro);
prueba.listo = !!prueba.render;

// Golpes en vivo con el teclado (para mirar a mano).
const golpesVivos = [];
prueba.extra = ev => {
  const vivos = golpesVivos.filter(g => ev.t - g.nace < 0.6);
  golpesVivos.length = 0; golpesVivos.push(...vivos);
  for (const g of vivos) ev.golpes.push({ ...g, edad: ev.t - g.nace });
};
addEventListener('keydown', e => {
  const i = NOMBRES.indexOf(prueba.estado);
  const t = prueba.tFijo ?? (performance.now() - t0) / 1000;
  if (e.key === 'ArrowRight') prueba.poner(NOMBRES[(i + 1) % NOMBRES.length]);
  if (e.key === 'ArrowLeft') prueba.poner(NOMBRES[(i - 1 + NOMBRES.length) % NOMBRES.length]);
  if (e.key === 'h') document.body.classList.toggle('limpio');
  if (e.key === 'b') golpesVivos.push({ x: 0.3, nace: t, fuerza: 1, capa: 'e2', tipo: 'bombo' });
  if (e.key === 's') golpesVivos.push({ x: 0.7, nace: t, fuerza: 1, capa: 'e3', tipo: 'snare' });
  if (e.key === 'c') prueba.render?.chispas(Math.random(), 0.3 + Math.random() * 0.4, { n: 40, color: [1, 0.7, 0.3] });
});
