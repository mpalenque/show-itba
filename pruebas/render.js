// Banco de prueba del render: estados armados a mano, captura y medición.
//
//   http://localhost:5212/pruebas/render.html?p=mezcla      (abre con ese estado, en vivo)
//   teclas: ← → cambian de estado, h muestra el HUD, b bombo, s snare, f flash, c chispas
//
// Lo manejan tools/render-v3.mjs (y render-prueba / render-perf) por CDP con window.prueba.
import { Render } from '../src/render/Render.js';

const canvas = document.getElementById('lienzo');
const hud = document.getElementById('hud');

const COSTURA = { amplitud: 0.03, ancho: 0.14, desplazamiento: 0.09, fusion: 0.7, linea: 0.8, grosor: 0.8 };
const HORIZONTAL = { altura: 0.5, grosor: 0.006, estilo: 'linea', pulso: 0.4, despliegue: 1 };
const AFUERA_IZQ = -0.08, AFUERA_DER = 1.08;

function evBase() {
  return {
    t: 0, fundido: 0, base: 'negro',
    territorios: [],
    costura: { ...COSTURA },
    horizontal: { ...HORIZONTAL },
    golpes: [], llamada: null, flash: null, quiebre: 0, quiebreFuerza: 1,
    grano: 0.06, energia: [0, 0, 0, 0],
  };
}
const LLAMADA = { abre: 1, ring: 0, alto: 0.78, cy: 0.45, recorte: { l: 0, r: 0, t: 0, b: 0 }, espejo: false, destello: 0 };
// Territorios de la escaleta: A = agua (entra por la izquierda), B = fuego (por la derecha).
const A = (x, alfa = 1) => ({ capa: 'e1', lado: 1, x, alfa });
const B = (x, alfa = 1) => ({ capa: 'e0', lado: -1, x, alfa });
const MEZCLA = () => [A(AFUERA_DER), B(AFUERA_IZQ)];
const ROJO = [1, 42 / 255, 42 / 255];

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
  // Escena 1: la línea desplegándose.
  despliegue03: ev => { ev.base = 'horizontal'; ev.horizontal.altura = 0.1; ev.horizontal.despliegue = 0.3; },
  despliegue1: ev => { ev.base = 'horizontal'; ev.horizontal.altura = 0.8; ev.horizontal.despliegue = 1; },
  despliegueVivo: (ev, t) => { ev.base = 'horizontal'; ev.horizontal.altura = 0.5 + 0.35 * Math.sin(t * 1.3); ev.horizontal.despliegue = Math.min(1, (t % 4) / 1.6); },
  // Escena 2: territorios.
  a_izq03: ev => { ev.territorios = [A(0.3)]; },
  b_der06: ev => { ev.territorios = [B(0.6)]; },
  separados: ev => { ev.territorios = [A(0.3), B(0.7)]; },
  contacto: ev => { ev.territorios = [A(0.5), B(0.5)]; },
  casiContacto: ev => { ev.territorios = [A(0.49), B(0.51)]; },
  superpuestos: ev => { ev.territorios = [A(0.65), B(0.35)]; },
  mezcla: ev => { ev.territorios = MEZCLA(); },
  mismoLado: ev => { ev.territorios = [A(0.7), { capa: 'e0', lado: 1, x: 0.4, alfa: 1 }]; },
  a_lleno_b_borde: ev => { ev.territorios = [A(AFUERA_DER), B(0.55)]; },
  a_alfa05: ev => { ev.base = 'horizontal'; ev.territorios = [A(0.6, 0.5)]; },
  // Escenas 3–5: la mezcla de fondo.
  mezcla_flash_blanco: ev => { ev.territorios = MEZCLA(); ev.flash = { color: [1, 1, 1] }; },
  mezcla_flash_rojo: ev => { ev.territorios = MEZCLA(); ev.flash = { color: ROJO }; },
  quiebre02: ev => { ev.territorios = MEZCLA(); ev.quiebre = 0.2; },
  quiebre06: ev => { ev.territorios = MEZCLA(); ev.quiebre = 0.6; },
  quiebre09: ev => { ev.territorios = MEZCLA(); ev.quiebre = 0.9; },
  quiebre095: ev => { ev.territorios = MEZCLA(); ev.quiebre = 0.95; },
  quiebreVivo: (ev, t) => { ev.territorios = MEZCLA(); ev.quiebre = Math.min(1, ((t % 12) / 10) ** 1.6); ev.fundido = (t % 12) > 10 ? 1 : 0; },
  llamada_mezcla: ev => { ev.territorios = MEZCLA(); ev.llamada = { ...LLAMADA, abre: 1 }; },
  // Escena 5 viniendo de la 4 con la llamada abierta: el quiebre rompe también la ventana.
  quiebre_llamada: ev => { ev.territorios = MEZCLA(); ev.llamada = { ...LLAMADA, abre: 1 }; ev.quiebre = 0.9; },
  // El recorrido de la escena 2 en vivo: entra A, entra B, se enfrentan, se cruzan y se mezclan.
  escena2: (ev, t) => {
    const s = t % 22;
    const ir = (a, b, t0, t1) => a + (b - a) * Math.min(1, Math.max(0, (s - t0) / (t1 - t0)));
    let xa = ir(AFUERA_IZQ, 0.95, 0, 4);
    xa = s > 5 ? ir(0.95, 0.3, 5, 7) : xa;
    let xb = s < 8 ? AFUERA_DER : ir(AFUERA_DER, 0.45, 8, 11);
    if (s > 11) xb = ir(0.45, 0.5, 11, 12);
    if (s > 12) xa = ir(0.3, 0.5, 12, 13.5);
    if (s > 14.5) { xa = ir(0.5, 0.75, 14.5, 16); xb = ir(0.5, 0.25, 14.5, 16); }
    if (s > 16.5) { xa = ir(0.75, AFUERA_DER, 16.5, 19); xb = ir(0.25, AFUERA_IZQ, 16.5, 19); }
    ev.territorios = [A(xa), B(xb)];
  },
  // ── Los de v2, en v3 ──
  h_fuego: ev => { ev.base = 'horizontal'; ev.territorios = [{ capa: 'e0', lado: 1, x: 0.35, alfa: 1 }]; ev.horizontal.altura = 0.45; },
  fuego_agua: ev => { ev.base = 'e0'; ev.territorios = [{ capa: 'e1', lado: 1, x: 0.6, alfa: 1 }]; },
  tierra_aire: ev => { ev.base = 'e2'; ev.territorios = [{ capa: 'e3', lado: 1, x: 0.5, alfa: 1 }]; },
  bombo: ev => { ev.base = 'e1'; ev.golpes = [{ x: 0.3, edad: 0.08, fuerza: 1, capa: 'e2', tipo: 'bombo' }]; ev.energia = [0, 0, 0.6, 0]; },
  snare: ev => { ev.base = 'e1'; ev.golpes = [{ x: 0.68, edad: 0.08, fuerza: 1, capa: 'e3', tipo: 'snare' }]; ev.energia = [0, 0, 0, 0.6]; },
  llamada05: ev => { ev.base = 'e1'; ev.llamada = { ...LLAMADA, abre: 0.5 }; },
  llamada1: ev => { ev.base = 'e1'; ev.llamada = { ...LLAMADA, abre: 1 }; },
  llamada_espejo: ev => { ev.base = 'e0'; ev.llamada = { ...LLAMADA, abre: 1, espejo: true, recorte: { l: 0.1, r: 0.1, t: 0.05, b: 0.05 } }; },
  ring: ev => { ev.territorios = MEZCLA(); ev.llamada = { ...LLAMADA, abre: 0, ring: 0.8 }; },
  llamada_destello: ev => { ev.base = 'e3'; ev.territorios = [{ capa: 'e2', lado: 1, x: 0.3, alfa: 1 }]; ev.llamada = { ...LLAMADA, abre: 1, destello: 1 }; ev.golpes = [{ x: 0.85, edad: 0.12, fuerza: 1, capa: 'e0', tipo: 'bombo' }]; },
  chispas: ev => { ev.base = 'e2'; },
  fundido: ev => { ev.base = 'e0'; ev.fundido = 0.5; },
  // Un ev de v2 tal cual lo mandaba Show (nuevo + costura.x/lado/alfa + invertir): no se rompe.
  v2: ev => {
    delete ev.territorios; delete ev.flash; delete ev.quiebre;
    ev.base = 'e0'; ev.nuevo = 'e1'; Object.assign(ev.costura, { x: 0.45, lado: 1, alfa: 1 }); ev.invertir = 0;
  },
  v2_invertir: ev => { delete ev.territorios; delete ev.flash; ev.base = 'e1'; ev.nuevo = null; ev.invertir = 1; },
  // El peor caso para medir: mezcla completa + llamada abierta + 3 golpes con ranura + flash.
  pesado: (ev, t) => {
    ev.territorios = MEZCLA();
    ev.golpes = [
      { x: 0.2, edad: (t * 1.7) % 0.55, fuerza: 1, capa: 'e2', tipo: 'bombo' },
      { x: 0.8, edad: (t * 2.3 + 0.1) % 0.35, fuerza: 1, capa: 'e3', tipo: 'snare' },
      { x: 0.5, edad: (t * 1.3 + 0.2) % 0.55, fuerza: 0.7, capa: 'e3', tipo: 'bombo' },
    ];
    ev.llamada = { ...LLAMADA, abre: 1 };
    ev.energia = [0.3, 0.3, 0.3, 0.3];
  },
  // Recorrido de la escena 2 de v2 (para el banco viejo de resistencia).
  cruce: (ev, t) => { ev.base = 'horizontal'; ev.territorios = [{ capa: 'e0', lado: 1, x: -0.1 + ((t * 0.12) % 1.3), alfa: 1 }]; ev.horizontal.pulso = 0.5 + 0.5 * Math.sin(t * 3); },
  saltos: (ev, t) => {
    ev.territorios = MEZCLA();
    const k = Math.floor(t / 0.7), e = t - k * 0.7;
    ev.flash = e < 0.09 ? { color: k % 2 ? ROJO : [1, 1, 1] } : null;
  },
  apertura: (ev, t) => { ev.territorios = MEZCLA(); const c = (t * 0.25) % 1.5; ev.llamada = { ...LLAMADA, abre: Math.min(1, Math.max(0, c - 0.25)), ring: c < 0.25 ? 1 : 0 }; },
};
const NOMBRES = Object.keys(ESTADOS);

const prueba = {
  listo: false,
  render: null,
  estado: new URLSearchParams(location.search).get('p') || 'escena2',
  tFijo: null,                  // número = tiempo congelado (capturas reproducibles)
  cuadros: 0,
  extra: null,                  // función (ev) para retoques desde CDP
  ajuste: null,                 // función (ev) que se aplica después del estado (desde CDP)
  marcas: [],                   // tiempos de cada rAF (para medir)
  error: null,
  estados: NOMBRES,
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
  // Lee los píxeles del último cuadro (dibuja uno nuevo con el estado y t pedidos y lee enseguida,
  // antes de que el navegador presente: preserveDrawingBuffer es false). Devuelve RGBA de una fila
  // o de un rectángulo: { w, h, datos: [...] } con y hacia ABAJO (como la imagen).
  leer(nombre, t, x0, y0, w, h) {
    const anterior = this.estado, tf = this.tFijo;
    this.estado = nombre;
    const r = this.render, gl = r.gl;
    r.dibujar(this.armar(t));
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(x0, r.alto - y0 - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this.estado = anterior; this.tFijo = tf;
    // readPixels da la fila de abajo primero: se invierte.
    const datos = new Array(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w * 4; i++) datos[(h - 1 - j) * w * 4 + i] = px[j * w * 4 + i];
    return { w, h, ancho: r.ancho, alto: r.alto, datos };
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
    this.ajuste?.(ev);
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

// Golpes y flashes en vivo con el teclado (para mirar a mano).
const golpesVivos = [];
let flashHasta = -1, flashColor = [1, 1, 1];
prueba.extra = ev => {
  const vivos = golpesVivos.filter(g => ev.t - g.nace < 0.6);
  golpesVivos.length = 0; golpesVivos.push(...vivos);
  for (const g of vivos) ev.golpes.push({ ...g, edad: ev.t - g.nace });
  if (ev.t < flashHasta) ev.flash = { color: flashColor };
};
addEventListener('keydown', e => {
  const i = NOMBRES.indexOf(prueba.estado);
  const t = prueba.tFijo ?? (performance.now() - t0) / 1000;
  if (e.key === 'ArrowRight') prueba.poner(NOMBRES[(i + 1) % NOMBRES.length]);
  if (e.key === 'ArrowLeft') prueba.poner(NOMBRES[(i - 1 + NOMBRES.length) % NOMBRES.length]);
  if (e.key === 'h') document.body.classList.toggle('limpio');
  if (e.key === 'b') { golpesVivos.push({ x: 0.3, nace: t, fuerza: 1, capa: 'e2', tipo: 'bombo' }); flashHasta = t + 0.09; flashColor = [1, 1, 1]; }
  if (e.key === 's') { golpesVivos.push({ x: 0.7, nace: t, fuerza: 1, capa: 'e3', tipo: 'snare' }); flashHasta = t + 0.09; flashColor = ROJO; }
  if (e.key === 'f') { flashHasta = t + 0.09; flashColor = ROJO; }
  if (e.key === 'c') prueba.render?.chispas(Math.random(), 0.3 + Math.random() * 0.4, { n: 40, color: [1, 0.7, 0.3] });
});
