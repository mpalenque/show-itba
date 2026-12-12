// EL RENDER del show (WebGL2): capas, elementos, costura, golpes, llamada, chispas y final.
//
//   const render = await Render.crear(canvas, { escala: 1 });   // lanza Error si no hay WebGL2
//   render.dibujar(ev)   // un cuadro; ev lo arma Show (ver SPEC.md §Render)
//
// Cómo se arma un cuadro:
//   1. Cada capa que se VE en este cuadro (base, nuevo, las de los golpes) y que es generada se
//      dibuja a su destino (FBO), y sólo en la franja de x que hace falta (tijera): con la costura a
//      la izquierda, "nuevo" se dibuja apenas en esa franja. Las generadas van a resolución reducida
//      (son suaves; el tope es ~1 Mpx); la horizontal, a resolución completa (la línea es fina).
//      Lo que tapa la ventana abierta de la llamada tampoco se genera.
//      Las imágenes y videos no pasan por un FBO: la composición las lee directo con "cover".
//   2. La composición (un pase, resolución completa) mezcla todo con la costura, las ranuras, la
//      llamada y el final (shaders/composicion.js). Las líneas blancas salen de acá: siempre nítidas.
//   3. Las chispas se suman encima.
//
// Robustez: dibujar() nunca lanza (los errores se cuentan y se avisan por consola como warning, a lo
// sumo uno cada 5 s); todos los números de ev se sanean (NaN → valor por defecto); si el contexto se
// pierde se deja de dibujar y al volver se recrea todo (programas, destinos, texturas de imágenes).
import { compilarProgramas, crearDestino, borrarDestino, texturaColor, subirImagen, subirVideo } from './gl.js';
import { VS_PANTALLA } from './shaders/comun.js';
import { FS_HORIZONTAL, FS_FUEGO, FS_AGUA, FS_TIERRA, FS_AIRE, FS_RESPALDO } from './shaders/elementos.js';
import { FS_COMPOSICION } from './shaders/composicion.js';
import { VS_CHISPAS, FS_CHISPAS } from './shaders/chispas.js';
import { Chispas } from './Chispas.js';
import { resolverArchivo, cargarImagen, cargarVideo, liberarVideo, FORMATOS } from './Medios.js';

const NOMBRES = ['Fuego', 'Agua', 'Tierra', 'Aire'];
const FS_ELEMENTO = [FS_FUEGO, FS_AGUA, FS_TIERRA, FS_AIRE];
const COLOR_RESPALDO = [[0.9, 0.3, 0.05], [0.05, 0.3, 0.6], [0.5, 0.33, 0.15], [0.72, 0.78, 0.93]];
const ID_CAPA = { negro: -1, horizontal: 0, e0: 1, e1: 2, e2: 3, e3: 4 };
const PX_CAPA = 1.0e6;          // tope de píxeles de una capa generada (1328×747 a 1080p)
const ESCALA_CAPA = 0.75;       // y nunca más que 3/4 de la resolución de la pantalla
const MAX_GOLPES = 6;
// Golpes: ancho de la ranura (fracción del ancho), duración total y apertura (s).
const GOLPE = {
  bombo: { ancho: 0.2, dura: 0.55, abre: 0.06, destello: 0.09 },
  snare: { ancho: 0.12, dura: 0.35, abre: 0.05, destello: 0.045 },
};
// Valores por defecto de la costura (= config.costura) por si ev viene incompleto.
const COSTURA = { x: 0.5, alfa: 1, amplitud: 0.03, ancho: 0.14, desplazamiento: 0.09, fusion: 0.7, linea: 0.8, grosor: 0.8, lado: 1 };

const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
const lim = (v, a, b) => Math.min(b, Math.max(a, v));
const n01 = (v, def = 0) => lim(num(v, def), 0, 1);
const suave = x => x * x * (3 - 2 * x);
const idCapa = c => (typeof c === 'string' && c in ID_CAPA ? ID_CAPA[c] : -1);

export class Render {
  static async crear(canvas, { escala = 1 } = {}) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new Error('Render.crear: falta el canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('No hay WebGL2 en este navegador (o la aceleración por hardware está apagada): no puedo dibujar.');
    const r = new Render(canvas, gl, escala);
    await r._iniciarGL();
    if (!r.listo) throw new Error(`El render no pudo arrancar: ${r.error ?? 'error desconocido'}`);
    return r;
  }

  constructor(canvas, gl, escala) {
    this.canvas = canvas;
    this.gl = gl;
    this._escala = lim(num(escala, 1), 0.5, 1);
    this.ancho = 1;
    this.alto = 1;
    this.aspecto = 16 / 9;
    this.ms = 0;                 // promedio de ms por cuadro (GPU si se puede medir; si no, CPU)
    this.msCpu = 0;
    this.msGpu = null;
    this.fps = 0;
    this.rectLlamada = null;
    this.listo = false;
    this.perdido = false;
    this.error = null;           // último error (texto) de dibujar o de arranque
    this.errores = 0;            // cuántos cuadros fallaron (para el HUD)
    this.info = { renderer: '', vendor: '', version: '', timerGPU: false };

    this.elem = NOMBRES.map(nombre => ({
      nombre, archivo: '', tipo: 'generado', ok: true, error: null, cargando: false,
      fuente: null, tex: null, ancho: 0, alto: 0, subido: null, tVideo: -1, token: 0, promesa: null,
      tiempo: 0, energia: 0, errorShader: null, reintento: 0,
    }));
    this.video = null;           // video de la llamada
    this.videoSubido = null;
    this.videoT = -1;
    this.texLlamada = null;

    this.prog = null;
    this.destinos = [null, null, null, null, null];
    this.negro = null;
    this.vacio = null;
    this._chispas = new Chispas();
    this._tPrev = null;
    this._costuraPrev = null;
    this._velCostura = 0;
    this._cuadro = 0;
    this._ultimoAviso = -1e9;
    this._ultimoCuadro = 0;
    this._consultas = [];
    this._cssW = canvas.clientWidth || canvas.width || 1;
    this._cssH = canvas.clientHeight || canvas.height || 1;
    // Buffers de uniformes reutilizados (nada de basura por cuadro).
    this._xf = new Float32Array(20);
    this._gan = new Float32Array(5);
    this._gA = new Float32Array(MAX_GOLPES * 4);
    this._gB = new Float32Array(MAX_GOLPES * 4);
    this._rangos = [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]];
    this._rects = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];

    if (typeof ResizeObserver === 'function') {
      this._obs = new ResizeObserver(entradas => {
        for (const e of entradas) {
          const caja = e.contentBoxSize?.[0];
          this._cssW = caja ? caja.inlineSize : e.contentRect.width;
          this._cssH = caja ? caja.blockSize : e.contentRect.height;
        }
      });
      this._obs.observe(canvas);
    }
    this._alPerder = e => {
      e.preventDefault();          // sin esto el navegador no lo devuelve nunca
      this.perdido = true;
      this.listo = false;
      this.error = 'se perdió el contexto WebGL (esperando que vuelva)';
      console.warn('[render] se perdió el contexto WebGL');
    };
    this._alVolver = () => {
      console.warn('[render] el contexto WebGL volvió: recreo todo');
      this.perdido = false;
      this._iniciarGL().catch(e => { this.error = `al recrear: ${e?.message ?? e}`; });
    };
    canvas.addEventListener('webglcontextlost', this._alPerder);
    canvas.addEventListener('webglcontextrestored', this._alVolver);
  }

  // ── Recursos de GL (al crear y cada vez que el contexto vuelve) ──────────────────────────────
  async _iniciarGL() {
    const gl = this.gl;
    this.listo = false;
    // Los objetos viejos (si los había) son de un contexto muerto: se descartan sin borrarlos.
    this.destinos = [null, null, null, null, null];
    this._consultas = [];
    this._midiendo = null;
    for (const el of this.elem) { el.tex = null; el.subido = null; }
    this.texLlamada = null;
    this.videoSubido = null;

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.info.renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.info.vendor = String(gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
    this.info.version = String(gl.getParameter(gl.VERSION));
    this._timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.info.timerGPU = !!this._timer;
    this._maxLado = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), 8192);

    const fuentes = {
      composicion: { vs: VS_PANTALLA, fs: FS_COMPOSICION },
      horizontal: { vs: VS_PANTALLA, fs: FS_HORIZONTAL },
      respaldo: { vs: VS_PANTALLA, fs: FS_RESPALDO },
      chispas: { vs: VS_CHISPAS, fs: FS_CHISPAS },
    };
    FS_ELEMENTO.forEach((fs, i) => { fuentes[`e${i}`] = { vs: VS_PANTALLA, fs }; });
    const p = await compilarProgramas(gl, fuentes);
    if (gl.isContextLost()) return;

    if (p.composicion.error) {
      this.error = `shader de composición: ${p.composicion.error}`;
      console.error('[render]', this.error);
      return;
    }
    const respaldo = p.respaldo.error ? null : p.respaldo;
    this.prog = {
      composicion: p.composicion,
      horizontal: p.horizontal.error ? respaldo : p.horizontal,
      chispas: p.chispas.error ? null : p.chispas,
      elem: FS_ELEMENTO.map((_, i) => (p[`e${i}`].error ? respaldo : p[`e${i}`])),
    };
    for (const [nombre, x] of Object.entries(p)) if (x.error) console.warn('[render] shader con error (uso el respaldo):', x.error);
    this.elem.forEach((el, i) => { el.errorShader = p[`e${i}`].error ?? null; });

    this.vacio = gl.createVertexArray();
    this.negro = texturaColor(gl, 0, 0, 0);
    this.texLlamada = gl.createTexture();
    this._chispas.crearGL(gl);
    // Las imágenes que ya estaban cargadas se vuelven a subir (el ImageBitmap sigue en memoria).
    for (const el of this.elem) {
      // (Si una carga terminó mientras compilaba, ya tiene textura del contexto nuevo: no se duplica.)
      if (el.tipo === 'imagen' && el.fuente && !el.tex) { el.tex = gl.createTexture(); subirImagen(gl, el.tex, el.fuente); }
      if (el.tipo === 'video' && el.fuente && !el.tex) { el.tex = gl.createTexture(); el.subido = null; el.tVideo = -1; }
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    this.error = null;
    this.listo = true;
  }

  // ── API ──────────────────────────────────────────────────────────────────────────────────────
  setEscala(e) {
    const v = Number(e);
    if (Number.isFinite(v)) this._escala = lim(v, 0.5, 1);
  }

  get estadoElementos() {
    return this.elem.map(el => ({
      nombre: el.nombre,
      tipo: el.tipo,
      ok: el.ok && !el.errorShader,
      error: el.error ?? (el.errorShader ? `shader: ${el.errorShader}` : null),
      archivo: el.archivo,
      cargando: el.cargando,
    }));
  }

  // i 0..3. archivo '' → generado. Nunca lanza: si falla queda el generado y el error en el estado.
  // Pedir lo mismo que ya está (o cargando) no recarga: Show puede llamarlo con cada config.
  cargarElemento(i, { nombre, archivo } = {}) {
    try {
      const k = Number(i);
      if (!Number.isInteger(k) || k < 0 || k > 3) return Promise.resolve();
      const el = this.elem[k];
      if (typeof nombre === 'string' && nombre.trim()) el.nombre = nombre.trim().slice(0, 60);
      const pedido = typeof archivo === 'string' ? archivo.trim() : '';
      if (pedido === el.archivo && (el.cargando || el.ok)) return el.promesa ?? Promise.resolve();
      const token = ++el.token;
      el.archivo = pedido;
      el.cargando = false;
      el.promesa = null;
      if (!pedido) {
        this._volverAGenerado(el);
        el.ok = true;
        el.error = null;
        return Promise.resolve();
      }
      const r = resolverArchivo(pedido);
      if (!r.tipo) {
        this._volverAGenerado(el);
        el.ok = false;
        el.error = `${pedido}: formato no soportado (usar ${FORMATOS})`;
        console.warn(`[render] elemento ${k} (${el.nombre}): ${el.error}`);
        return Promise.resolve();
      }
      el.cargando = true;
      el.error = null;
      const promesa = (async () => {
        try {
          if (r.tipo === 'imagen') {
            const bmp = await cargarImagen(r.url, { maxLado: Math.min(4096, this._maxLado || 4096) });
            if (token !== el.token) { bmp.close?.(); return; }
            this._ponerImagen(el, bmp);
          } else {
            const v = await cargarVideo(r.url, { mismoOrigen: r.mismoOrigen });
            if (token !== el.token) { liberarVideo(v); return; }
            this._ponerVideo(el, v);
          }
          el.ok = true;
          el.error = null;
        } catch (e) {
          if (token !== el.token) return;
          this._volverAGenerado(el);
          el.ok = false;
          el.error = `${r.ruta}: ${e?.message ?? e}`;
          console.warn(`[render] elemento ${k} (${el.nombre}): ${el.error} — queda el generado`);
        } finally {
          if (token === el.token) { el.cargando = false; el.promesa = null; }
        }
      })();
      el.promesa = promesa;
      return promesa;
    } catch (e) {
      console.warn('[render] cargarElemento:', e);
      return Promise.resolve();
    }
  }

  setVideoLlamada(video) {
    const v = video && typeof video === 'object' && 'videoWidth' in video ? video : null;
    if (v === this.video) return;
    this.video = v;
    this.videoSubido = null;
    this.videoT = -1;
  }

  chispas(x, y, opciones = {}) {
    try { this._chispas.emitir(x, y, opciones ?? {}, this.aspecto); } catch { /* nunca rompe al que llama */ }
  }

  // Suelta todo (por si la salida rearma el render).
  destruir() {
    this._obs?.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this._alPerder);
    this.canvas.removeEventListener('webglcontextrestored', this._alVolver);
    for (const el of this.elem) this._volverAGenerado(el);
    const gl = this.gl;
    if (!gl.isContextLost()) {
      for (const d of this.destinos) borrarDestino(gl, d);
      this._chispas.borrarGL();
      if (this.prog) {
        for (const pr of [this.prog.composicion, this.prog.horizontal, this.prog.chispas, ...this.prog.elem]) if (pr) gl.deleteProgram(pr.p);
      }
    }
    this.destinos = [null, null, null, null, null];
    this.listo = false;
  }

  dibujar(ev) {
    const t0 = performance.now();
    try {
      this._medirFps(t0);
      this._dibujar(ev && typeof ev === 'object' ? ev : {});
    } catch (e) {
      this.errores++;
      this.error = String(e?.message ?? e);
      // Una consulta de GPU abierta en un cuadro que falló queda colgada: se cierra acá.
      if (this._midiendo) {
        try { this.gl.endQuery(this._timer.TIME_ELAPSED_EXT); this.gl.deleteQuery(this._midiendo); } catch { /* nada */ }
        this._midiendo = null;
      }
      if (t0 - this._ultimoAviso > 5000) {
        this._ultimoAviso = t0;
        console.warn('[render] error dibujando (sigo):', e);
      }
    }
    const ms = performance.now() - t0;
    this.msCpu += (ms - this.msCpu) * 0.1;
    this.ms = this.msGpu ?? this.msCpu;
  }

  // ── Internos ─────────────────────────────────────────────────────────────────────────────────
  _medirFps(ahora) {
    if (this._ultimoCuadro) {
      const dt = ahora - this._ultimoCuadro;
      if (dt > 0 && dt < 1000) this.fps += (1000 / dt - this.fps) * 0.05;
    }
    this._ultimoCuadro = ahora;
  }

  _ajustarTamano() {
    // Un píxel por punto de pantalla (en una Retina, la mitad de lado: 4 veces menos trabajo; en un
    // proyector da igual). render.escala lo baja más si hace falta.
    const dpr = Math.min(Math.max(num(window.devicePixelRatio, 1), 0.5), 1);
    let w = Math.max(1, Math.round(this._cssW * dpr * this._escala));
    let h = Math.max(1, Math.round(this._cssH * dpr * this._escala));
    const tope = this._maxLado || 4096;
    if (w > tope || h > tope) { const k = tope / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.ancho = w;
    this.alto = h;
    this.aspecto = w / h;
  }

  // Destino de la capa id (0 horizontal, 1..4 elementos), del tamaño que corresponde hoy.
  _destino(id) {
    const gl = this.gl;
    let w = this.ancho, h = this.alto;
    if (id > 0) {
      const k = Math.min(ESCALA_CAPA, Math.sqrt(PX_CAPA / (w * h)));
      w = Math.max(1, Math.round(w * k));
      h = Math.max(1, Math.round(h * k));
    }
    const d = this.destinos[id];
    if (d && d.w === w && d.h === h) return d;
    borrarDestino(gl, d);
    this.destinos[id] = crearDestino(gl, w, h);
    return this.destinos[id];
  }

  _ponerImagen(el, bmp) {
    const gl = this.gl;
    this._soltarFuente(el);
    el.fuente = bmp;
    el.ancho = bmp.width;
    el.alto = bmp.height;
    el.tex = gl.createTexture();
    if (!gl.isContextLost()) subirImagen(gl, el.tex, bmp);
    el.tipo = 'imagen';
  }

  _ponerVideo(el, v) {
    const gl = this.gl;
    this._soltarFuente(el);
    el.fuente = v;
    el.ancho = v.videoWidth;
    el.alto = v.videoHeight;
    el.tex = gl.createTexture();
    el.subido = null;
    el.tVideo = -1;
    el.tipo = 'video';
  }

  _soltarFuente(el) {
    if (el.tipo === 'video') liberarVideo(el.fuente);
    else if (el.tipo === 'imagen') el.fuente?.close?.();
    if (el.tex && !this.gl.isContextLost()) this.gl.deleteTexture(el.tex);
    el.fuente = null;
    el.tex = null;
    el.subido = null;
  }

  _volverAGenerado(el) {
    this._soltarFuente(el);
    el.tipo = 'generado';
    el.ancho = el.alto = 0;
  }

  // Sube el cuadro del video del elemento si avanzó. Reintenta play() si se frenó solo.
  _actualizarVideo(el, ahora) {
    const v = el.fuente;
    if (!v || !el.tex) return;
    if (v.paused && !v.ended && ahora - el.reintento > 2000) { el.reintento = ahora; v.play().catch(() => {}); }
    if (el.subido && v.currentTime === el.tVideo) return;
    const s = subirVideo(this.gl, el.tex, v, el.subido);
    if (s) { el.subido = s; el.tVideo = v.currentTime; el.ancho = s.w; el.alto = s.h; }
  }

  _dibujar(ev) {
    const gl = this.gl;
    if (this.perdido || !this.listo || gl.isContextLost()) return;
    this._ajustarTamano();
    const W = this.ancho, H = this.alto, A = this.aspecto;
    const ahora = performance.now();

    // Tiempo: ev.t es monótono; dt se acota (pestaña dormida, cambio de reloj).
    const t = num(ev.t, this._tPrev ?? 0);
    let dt = this._tPrev === null ? 0 : t - this._tPrev;
    if (!(dt >= 0)) dt = 0;
    if (dt > 0.1) dt = 0.1;
    this._tPrev = t;
    this._cuadro++;

    const energia = Array.isArray(ev.energia) ? ev.energia : [];
    this.elem.forEach((el, i) => {
      el.energia = n01(energia[i], 0);
      el.tiempo += dt * (1 + 1.4 * el.energia);
    });
    this._chispas.avanzar(dt);
    this._medirGPU(true);

    const fundido = n01(ev.fundido, 0);
    const L = ev.llamada && typeof ev.llamada === 'object' ? ev.llamada : null;
    const rect = L ? this._rectLlamada(L) : null;
    this.rectLlamada = rect;

    if (fundido >= 0.999) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this._medirGPU(false);
      return;
    }

    // ── Qué capas se ven y en qué franja ──
    let base = idCapa(ev.base);
    const nuevoPedido = ev.nuevo == null ? null : idCapa(ev.nuevo);
    const c = ev.costura && typeof ev.costura === 'object' ? ev.costura : {};
    const cx = num(c.x, COSTURA.x);
    const cAmp = lim(num(c.amplitud, COSTURA.amplitud), 0, 0.3);
    const cAncho = lim(num(c.ancho, COSTURA.ancho), 0, 0.5);
    const cDesp = lim(num(c.desplazamiento, COSTURA.desplazamiento), 0, 0.3);
    const cAlfa = n01(c.alfa, COSTURA.alfa);
    const cLinea = lim(num(c.linea, COSTURA.linea), 0, 2);
    const cGros = lim(num(c.grosor, COSTURA.grosor), 0.2, 5);
    const cFusion = lim(num(c.fusion, COSTURA.fusion), 0, 1);
    // lado +1: lo nuevo a la izquierda del borde (entró por la izquierda); −1: a la derecha.
    const cLado = num(c.lado, COSTURA.lado) < 0 ? -1 : 1;
    let costuraOn = false;
    let nuevo = -1;
    if (nuevoPedido !== null) {
      const cruzo = cLado > 0 ? cx > 1.05 : cx < -0.05;      // ya cruzó: todo es lo nuevo
      const nada = cLado > 0 ? cx < -0.05 : cx > 1.05;       // todavía no entró: todo es lo de antes
      if (cruzo) base = nuevoPedido;
      else if (!nada) { costuraOn = true; nuevo = nuevoPedido; }
    }
    // Velocidad de la costura (para el arrastre líquido al caminar).
    if (costuraOn && this._costuraPrev !== null && dt > 0) {
      const v = lim((cx - this._costuraPrev) / dt, -2, 2);
      this._velCostura += (v - this._velCostura) * Math.min(1, dt / 0.15);
    } else this._velCostura *= 0.9;
    this._costuraPrev = costuraOn ? cx : null;
    // Entrar y salir por los bordes sin saltos: la línea y el desplazamiento se apagan afuera.
    const borde = costuraOn ? suave(lim((cx + 0.05) / 0.05, 0, 1)) * suave(lim((1.05 - cx) / 0.05, 0, 1)) : 0;

    const golpes = this._golpes(ev.golpes, t);
    let zoom = 0;
    for (const g of golpes) zoom += g.zoom;
    zoom = Math.min(zoom, 0.035);

    const rangos = this._rangos;
    for (const r of rangos) { r[0] = 1; r[1] = 0; }
    const pedir = (id, a, b) => {
      if (id < 0) return;
      const r = rangos[id];
      r[0] = Math.min(r[0], Math.max(0, a));
      r[1] = Math.max(r[1], Math.min(1, b));
    };
    // Márgenes: hasta dónde puede ir a leer la composición desde la línea (ondulación + desplazamiento
    // líquido, que el shader acota a D_MAX, + separación cromática). Más chico = menos píxeles generados.
    const D_MAX = 0.08;
    const margen = cAmp * 1.3 + cAncho * (1.2 + cFusion) + Math.min(cDesp * 1.1 / A, D_MAX) + 0.04;
    if (costuraOn) {
      if (cLado > 0) { pedir(nuevo, 0, cx + margen); pedir(base, cx - margen, 1); }
      else { pedir(nuevo, cx - margen, 1); pedir(base, 0, cx + margen); }
    } else pedir(base, 0, 1);
    const gAmp = cAmp * 0.7;
    for (const g of golpes) {
      const m = g.mitad + gAmp * 1.3 + Math.min(g.desp * 1.1 / A, D_MAX) + 0.045;
      pedir(g.capa, g.x - m, g.x + m);
    }
    // Lo que tapa la ventana de la llamada (bien adentro de sus bordes) no hace falta generarlo.
    const hueco = this._huecoLlamada(L, rect);

    // ── 1. Capas a sus destinos ──
    for (let id = 0; id < 5; id++) {
      const r = rangos[id];
      if (r[1] <= r[0]) continue;
      if (id > 0) {
        const el = this.elem[id - 1];
        if (el.tipo === 'video') { this._actualizarVideo(el, ahora); continue; }
        if (el.tipo === 'imagen') continue;
      }
      this._dibujarCapa(id, r[0], r[1], ev, t, hueco);
    }

    // ── 2. Composición a la pantalla ──
    const pc = this.prog.composicion;
    const u = pc.u;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(pc.p);
    gl.bindVertexArray(this.vacio);

    const xf = this._xf, gan = this._gan;
    for (let id = 0; id < 5; id++) {
      let tex = this.negro;
      xf[id * 4] = 1; xf[id * 4 + 1] = 1; xf[id * 4 + 2] = 0; xf[id * 4 + 3] = 0;
      gan[id] = 1;
      const usada = rangos[id][1] > rangos[id][0];
      if (id === 0) { if (usada && this.destinos[0]) tex = this.destinos[0].tex; }
      else {
        const el = this.elem[id - 1];
        if ((el.tipo === 'imagen' || (el.tipo === 'video' && el.subido)) && el.tex) {
          tex = el.tex;
          // "cover" centrado. La textura del medio tiene la fila 0 arriba: v = 0.5 − (y − 0.5)·sy.
          const a = el.ancho / Math.max(1, el.alto);
          const sx = a > A ? A / a : 1, sy = a > A ? 1 : a / A;
          xf[id * 4] = sx; xf[id * 4 + 1] = -sy; xf[id * 4 + 2] = 0.5 - 0.5 * sx; xf[id * 4 + 3] = 0.5 + 0.5 * sy;
          gan[id] = 1 + 0.35 * el.energia;
        } else if (el.tipo === 'video') {
          // Video que todavía no tiene cuadro: se ve el generado si ya está dibujado; si no, negro.
          if (usada && this.destinos[id]) tex = this.destinos[id].tex;
        } else if (usada && this.destinos[id]) tex = this.destinos[id].tex;
      }
      gl.activeTexture(gl.TEXTURE0 + id);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    gl.uniform1i(u.uC0, 0); gl.uniform1i(u.uC1, 1); gl.uniform1i(u.uC2, 2); gl.uniform1i(u.uC3, 3); gl.uniform1i(u.uC4, 4);
    gl.uniform4fv(u.uXf, xf);
    gl.uniform1fv(u.uGan, gan);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform1f(u.uAsp, A);
    gl.uniform1f(u.uT, t % 10000);
    gl.uniform1i(u.uBase, base);
    gl.uniform1i(u.uNuevo, nuevo);

    gl.uniform1f(u.uCOn, costuraOn ? 1 : 0);
    gl.uniform1f(u.uCx, cx);
    gl.uniform1f(u.uCAmp, cAmp);
    gl.uniform1f(u.uCAncho, cAncho);
    gl.uniform1f(u.uCDesp, cDesp * borde * (0.3 + 0.7 * cAlfa));
    gl.uniform1f(u.uCLinea, cLinea * cAlfa * borde);
    gl.uniform1f(u.uCGros, cGros);
    gl.uniform1f(u.uCVel, this._velCostura * borde);
    gl.uniform1f(u.uCLado, cLado);
    gl.uniform1f(u.uCFusion, cFusion * borde);

    const gA = this._gA, gB = this._gB;
    gA.fill(0); gB.fill(0);
    golpes.forEach((g, i) => {
      gA[i * 4] = g.x; gA[i * 4 + 1] = g.mitad; gA[i * 4 + 2] = g.linea; gA[i * 4 + 3] = g.desp;
      gB[i * 4] = g.semilla; gB[i * 4 + 1] = g.destello; gB[i * 4 + 2] = g.snare; gB[i * 4 + 3] = g.capa;
    });
    gl.uniform1i(u.uNG, golpes.length);
    gl.uniform4fv(u.uGA, gA);
    gl.uniform4fv(u.uGB, gB);
    gl.uniform1f(u.uGAmp, gAmp);

    this._uniformesLlamada(u, L, rect, t, ahora);

    gl.uniform1f(u.uZoom, zoom);
    gl.uniform1f(u.uDestello, n01(ev.destello, 0));
    gl.uniform1f(u.uInvertir, n01(ev.invertir, 0));
    gl.uniform1f(u.uGrano, lim(num(ev.grano, 0.06), 0, 1));
    gl.uniform1f(u.uFundido, fundido);
    gl.uniform1f(u.uSemilla, (this._cuadro % 997) + 0.5);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    // ── 3. Chispas ──
    if (this.prog.chispas) this._chispas.dibujar(gl, this.prog.chispas, { ancho: W, alto: H, t: t % 10000, alfa: 1 - fundido });

    // Desatar las texturas (que ningún FBO quede "en uso" al cuadro siguiente).
    for (let id = 0; id < 6; id++) { gl.activeTexture(gl.TEXTURE0 + id); gl.bindTexture(gl.TEXTURE_2D, null); }
    gl.activeTexture(gl.TEXTURE0);
    this._medirGPU(false);
  }

  // Rectángulo (norm, y abajo) que la ventana abierta de la llamada tapa por completo, achicado por el
  // alcance del desplazamiento de sus bordes. null si no hay ventana (o es angosta).
  _huecoLlamada(L, rect) {
    if (!L || !rect) return null;
    const abreE = suave(n01(L.abre, 0));
    if (abreE < 0.25) return null;
    const hv = (rect.x1 - rect.x0) * 0.5 * abreE;
    const h = { x0: 0.5 - hv + 0.05, x1: 0.5 + hv - 0.05, y0: rect.y0 + 0.04, y1: rect.y1 - 0.04 };
    return h.x1 > h.x0 + 0.02 && h.y1 > h.y0 + 0.02 ? h : null;
  }

  _dibujarCapa(id, a, b, ev, t, hueco) {
    const gl = this.gl;
    const d = this._destino(id);
    if (!d) return;
    const pr = id === 0 ? this.prog.horizontal : this.prog.elem[id - 1];
    if (!pr) return;
    // La franja [a, b] × alto completo, menos el hueco de la llamada: hasta 4 rectángulos de tijera.
    const rects = this._rects;
    let n = 0;
    const agregar = (xa, xb, ya, yb) => {            // norm, y abajo
      const x0 = lim(Math.floor(xa * d.w) - 2, 0, d.w), x1 = lim(Math.ceil(xb * d.w) + 2, 0, d.w);
      const y0 = lim(Math.floor((1 - yb) * d.h) - 2, 0, d.h), y1 = lim(Math.ceil((1 - ya) * d.h) + 2, 0, d.h);
      if (x1 > x0 && y1 > y0) { const r = rects[n++]; r[0] = x0; r[1] = y0; r[2] = x1 - x0; r[3] = y1 - y0; }
    };
    if (hueco && hueco.x1 > a && hueco.x0 < b) {
      if (hueco.x0 > a) agregar(a, hueco.x0, 0, 1);
      if (hueco.x1 < b) agregar(hueco.x1, b, 0, 1);
      const ma = Math.max(a, hueco.x0), mb = Math.min(b, hueco.x1);
      agregar(ma, mb, 0, hueco.y0);
      agregar(ma, mb, hueco.y1, 1);
    } else agregar(a, b, 0, 1);
    if (!n) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb);
    gl.viewport(0, 0, d.w, d.h);
    gl.enable(gl.SCISSOR_TEST);
    gl.useProgram(pr.p);
    gl.bindVertexArray(this.vacio);
    const u = pr.u;
    gl.uniform2f(u.uRes, d.w, d.h);
    if (id === 0) {
      const h = ev.horizontal && typeof ev.horizontal === 'object' ? ev.horizontal : {};
      gl.uniform1f(u.uT, t % 10000);
      gl.uniform1f(u.uAltura, n01(h.altura, 0.5));
      gl.uniform1f(u.uGrosor, lim(num(h.grosor, 0.006), 0.0005, 0.1));
      gl.uniform1f(u.uPulso, n01(h.pulso, 0));
      gl.uniform1f(u.uEstilo, h.estilo === 'horizonte' ? 1 : 0);
      if (u.uColor) gl.uniform3f(u.uColor, 0.8, 0.8, 0.8);
    } else {
      const el = this.elem[id - 1];
      gl.uniform1f(u.uAsp, this.aspecto);
      gl.uniform1f(u.uT, el.tiempo % 10000);
      gl.uniform1f(u.uEnergia, el.energia);
      if (u.uColor) gl.uniform3fv(u.uColor, COLOR_RESPALDO[id - 1]);
    }
    for (let k = 0; k < n; k++) {
      const r = rects[k];
      gl.scissor(r[0], r[1], r[2], r[3]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  // Golpes activos ya traducidos a lo que pide el shader, del más nuevo al más viejo (≤ 6).
  _golpes(lista, t) {
    const out = [];
    if (!Array.isArray(lista)) return out;
    for (const g of lista) {
      if (!g || typeof g !== 'object') continue;
      const tipo = g.tipo === 'snare' ? 'snare' : 'bombo';
      const P = GOLPE[tipo];
      const edad = Number(g.edad);
      if (!(edad >= 0) || edad >= P.dura) continue;
      const fuerza = n01(g.fuerza, 1);
      const x = num(g.x, 0.5);
      const capa = idCapa(g.capa);
      // Apertura: rápida (ease-out) y cierre suave hasta 0 al final.
      let ap;
      if (edad < P.abre) { const k = edad / P.abre; ap = 1 - (1 - k) * (1 - k) * (1 - k); }
      else ap = 1 - suave(lim((edad - P.abre) / (P.dura - P.abre), 0, 1));
      const vida = edad / P.dura;
      const mitad = 0.5 * P.ancho * ap * (0.6 + 0.4 * fuerza);
      const linea = Math.min(1, (1 - vida * vida) * (0.7 + 0.3 * fuerza) + 0.6 * Math.exp(-edad / 0.05));
      const desp = 0.05 * (0.5 + 1.3 * Math.exp(-edad / 0.12)) * (0.5 + 0.5 * fuerza);
      const destello = fuerza * Math.exp(-edad / P.destello) * (tipo === 'snare' ? 0.9 : 0.55);
      // El punch del bombo: sube en 25 ms y vuelve en ~0.3 s.
      const zoom = tipo === 'bombo' ? 0.015 * fuerza * (edad < 0.025 ? edad / 0.025 : Math.exp(-(edad - 0.025) / 0.11)) : 0;
      // Semilla estable durante toda la vida del golpe (su hora de nacimiento).
      const semilla = (((t - edad) * 7.31) % 97 + 97) % 97;
      out.push({ x, mitad, linea, desp, destello, snare: tipo === 'snare' ? 1 : 0, capa, semilla, zoom, edad });
    }
    out.sort((a, b) => a.edad - b.edad);
    if (out.length > MAX_GOLPES) out.length = MAX_GOLPES;
    return out;
  }

  // Rectángulo de la llamada en norm de pantalla (y abajo): centrado en x, alto pedido, ancho según
  // el aspecto del video ya recortado. Si no entra a lo ancho, se achica entero.
  _rectLlamada(L) {
    const alto = lim(num(L.alto, 0.78), 0.05, 1);
    const cy = lim(num(L.cy, 0.45), 0, 1);
    const rc = this._recorte(L.recorte);
    let aspV = 16 / 9;
    const v = this.video;
    if (v && v.videoWidth > 0 && v.videoHeight > 0) {
      const a = (v.videoWidth * (1 - rc.l - rc.r)) / (v.videoHeight * (1 - rc.t - rc.b));
      if (Number.isFinite(a) && a > 0.1 && a < 10) aspV = a;
    }
    let an = (alto * aspV) / this.aspecto;
    let al = alto;
    if (an > 0.96) { const k = 0.96 / an; an *= k; al *= k; }
    return { x0: 0.5 - an / 2, y0: cy - al / 2, x1: 0.5 + an / 2, y1: cy + al / 2 };
  }

  _recorte(r) {
    const o = r && typeof r === 'object' ? r : {};
    const l = lim(num(o.l, 0), 0, 0.45), rr = lim(num(o.r, 0), 0, 0.45);
    const tt = lim(num(o.t, 0), 0, 0.45), b = lim(num(o.b, 0), 0, 0.45);
    return { l, r: rr, t: tt, b };
  }

  _uniformesLlamada(u, L, rect, t, ahora) {
    const gl = this.gl;
    // La unidad 5 siempre tiene una textura válida (aunque no haya llamada).
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.negro);
    gl.uniform1i(u.uLTex, 5);
    if (!L || !rect) { gl.uniform1f(u.uLOn, 0); return; }
    const abre = n01(L.abre, 0), ring = n01(L.ring, 0), dest = n01(L.destello, 0);
    if (abre <= 0 && ring <= 0) { gl.uniform1f(u.uLOn, 0); return; }
    const rc = this._recorte(L.recorte);
    const abreE = suave(abre);
    // Video: se sube sólo si la ventana está abierta y el video avanzó. Si el video se traba un
    // instante (readyState < 2: vuelta del bucle, red, pestaña cargada) se sigue mostrando el último
    // cuadro subido: nunca un parpadeo negro.
    let hayVideo = false;
    const v = this.video;
    if (v && abre > 0 && this.texLlamada) {
      if (v.videoWidth > 0 && v.readyState >= 2 && (!this.videoSubido || v.currentTime !== this.videoT)) {
        const s = subirVideo(gl, this.texLlamada, v, this.videoSubido);
        if (s) { this.videoSubido = s; this.videoT = v.currentTime; }
      }
      hayVideo = !!this.videoSubido;
    }
    if (hayVideo) { gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.texLlamada); }
    // Ring: la línea late sola (~1.1 Hz) además de lo que module Show con `ring`.
    const latido = 0.78 + 0.22 * Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.1), 2);
    const abierta = suave(lim(abre / 0.04, 0, 1));
    const intensidad = lim(Math.max(abierta * 0.95, ring * latido), 0, 1);
    gl.uniform1f(u.uLOn, 1);
    gl.uniform4f(u.uLRect, rect.x0, 1 - rect.y1, rect.x1, 1 - rect.y0);
    gl.uniform1f(u.uLAbre, abreE);
    gl.uniform1f(u.uLLinea, lim(intensidad * (1 + 0.6 * dest), 0, 1));
    gl.uniform1f(u.uLDesp, 0.045 * Math.sin(Math.PI * abreE) + 0.006 * abreE + 0.008 * ring * (1 - abreE));
    gl.uniform1f(u.uLVideo, hayVideo ? 1 : 0);
    gl.uniform4f(u.uLRec, rc.l, rc.r, rc.t, rc.b);
    gl.uniform1f(u.uLEspejo, L.espejo ? 1 : 0);
  }

  // Tiempo de GPU con EXT_disjoint_timer_query_webgl2 (si el navegador lo da). Una consulta a la
  // vez; el resultado llega unos cuadros después.
  _medirGPU(empezar) {
    const gl = this.gl, ext = this._timer;
    if (!ext) return;
    if (empezar) {
      // Leer las terminadas.
      while (this._consultas.length) {
        const q = this._consultas[0];
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
        const disjunto = gl.getParameter(ext.GPU_DISJOINT_EXT);
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        gl.deleteQuery(q);
        this._consultas.shift();
        if (!disjunto && Number.isFinite(ns)) {
          const ms = ns / 1e6;
          this.msGpu = this.msGpu === null ? ms : this.msGpu + (ms - this.msGpu) * 0.1;
        }
      }
      if (this._consultas.length >= 3 || this._midiendo) return;
      const q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      this._midiendo = q;
    } else if (this._midiendo) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      this._consultas.push(this._midiendo);
      this._midiendo = null;
    }
  }
}
