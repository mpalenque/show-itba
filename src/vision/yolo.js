// VISIÓN DEL ESCENARIO, parte 1: YOLO11-pose con ONNX Runtime Web.
//
//   const modelo = await crearModelo('yolo11n-pose', { backend: 'auto' });   // lanza si no puede
//   const pre = new Preproceso(modelo.ancho, modelo.alto);
//   const lb = pre.preparar(video, modelo.entrada);        // dibuja + letterbox + CHW float, sin esperar
//   const { datos, dims } = await modelo.correr();         // salida cruda 1×56×N
//   const dets = decodificar(datos, dims, lb, confMin);    // personas en norm de cámara (SIN espejo)
//   modelo.liberar();
//
// ONNX Runtime se importa por URL desde public/vendor/ort (no pasa por Vite): primero el bundle de
// WebGPU; si este navegador no tiene WebGPU o la sesión no se puede crear, el bundle sólo-wasm. La
// página no tiene COOP/COEP (no hay SharedArrayBuffer), así que ORT usa un hilo en wasm: con WebGPU
// eso no importa (la red corre en la GPU); wasm corre en un Worker de ORT para no trabar la página.
//
// Todas las llamadas a un mismo ORT (crear sesión, correr, soltar) van DE A UNA por una cola: ver
// enCola.

const RELLENO = 114;                 // gris del letterbox, igual que ultralytics
const ARCHIVOS_ORT = {
  webgpu: 'vendor/ort/ort.webgpu.bundle.min.mjs',   // usa ort-wasm-simd-threaded.asyncify.wasm
  wasm: 'vendor/ort/ort.wasm.bundle.min.mjs',       // usa ort-wasm-simd-threaded.wasm
};

const modulosOrt = new Map();        // 'webgpu' | 'wasm' → Promise<módulo ort> (se importa una vez)

// ORT no aguanta dos llamadas a la vez dentro del mismo wasm: el bundle de WebGPU usa "asyncify", y
// una corrida que está esperando a la GPU deja el wasm a medio camino; crear otra sesión en ese
// momento lo rompe ("RuntimeError: memory access out of bounds", visto al cambiar de modelo en vivo
// con el viejo corriendo a 30 Hz). Por eso todo pasa por una cola por cada ORT. Una llamada que no
// vuelve en `ms` se da por perdida y la cola sigue: si no, una GPU colgada trabaría también la
// recarga del modelo (que igual, a la segunda, pasa a wasm, que es otro módulo).
const colas = new Map();             // 'webgpu' | 'wasm' → Promise del turno anterior (nunca rechaza)
function enCola(tipo, fn, ms) {
  const anterior = colas.get(tipo) ?? Promise.resolve();
  let soltar;
  colas.set(tipo, new Promise(r => { soltar = r; }));
  return anterior.then(async () => {
    const to = setTimeout(soltar, ms);
    try { return await fn(); } finally { clearTimeout(to); soltar(); }
  });
}
const COLA_CORRER = 8000, COLA_CREAR = 60000;   // ms

function cargarOrt(tipo) {
  if (!modulosOrt.has(tipo)) {
    const p = import(/* @vite-ignore */ new URL(ARCHIVOS_ORT[tipo], document.baseURI).href).then(ort => {
      ort.env.wasm.wasmPaths = new URL('vendor/ort/', document.baseURI).href;
      // Sin avisos de ORT en la consola (asignación de nodos a la CPU, etc.): en el show la consola
      // tiene que quedar limpia para ver los errores de verdad.
      ort.env.logLevel = 'error';
      // wasm (el respaldo sin GPU) corre en un Worker de ORT ("proxy"): en el hilo principal cada
      // inferencia lo trababa ~100 ms (yolo11n; ~280 ms la s) y con eso se frenaban el dibujo y hasta
      // los cuadros de la cámara. WebGPU no lo necesita (la red corre en la GPU y no traba el hilo).
      if (tipo === 'wasm') ort.env.wasm.proxy = true;
      return ort;
    });
    // Si el import falla (archivo que falta), que el próximo intento lo vuelva a probar.
    p.catch(() => modulosOrt.delete(tipo));
    modulosOrt.set(tipo, p);
  }
  return modulosOrt.get(tipo);
}

// Descripción del adaptador WebGPU (para el informe y el HUD) o null si no hay.
let adaptador = null;
export async function infoGPU() {
  try {
    if (!navigator.gpu) return null;
    if (!adaptador) adaptador = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adaptador) return null;
    const i = adaptador.info ?? {};
    return [i.vendor, i.architecture, i.description].filter(Boolean).join(' ') || 'webgpu';
  } catch { return null; }
}

export const mensaje = e => (e && (e.message || e.name)) ? String(e.message || e.name) : String(e);

async function bajarModelo(nombre) {
  const ruta = `modelos/${nombre}.onnx`;
  let r;
  try { r = await fetch(new URL(ruta, document.baseURI).href); } catch (e) { throw new Error(`no pude bajar ${ruta}: ${mensaje(e)}`); }
  if (!r.ok) throw new Error(`no encuentro ${ruta} (HTTP ${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

// Crea la sesión con el primer backend que ande y la "calienta" (la primera corrida en WebGPU compila
// los shaders y tarda; mejor que pase acá y no en el primer cuadro del show). Lanza con un mensaje
// que junta los motivos de cada backend si ninguno anduvo.
// wasmLiviano: si se termina usando wasm, cargar ESE modelo en lugar de `nombre` (yolo11s en wasm va
// a ~3 inferencias por segundo: no alcanza ni para seguir a alguien ni para los saltos). El modelo
// devuelto dice cuál cargó (m.nombre).
export async function crearModelo(nombre, { backend = 'auto', wasmLiviano = null } = {}) {
  const valido = n => typeof n === 'string' && /^[\w.-]+$/.test(n);
  if (!valido(nombre)) throw new Error(`nombre de modelo inválido: "${nombre}"`);
  const intentos = backend === 'wasm' ? ['wasm'] : backend === 'webgpu' ? ['webgpu'] : ['webgpu', 'wasm'];
  // Primero el pedido: si el archivo no está, se lanza ya (no se prueba otro backend ni otro modelo).
  let bytes = await bajarModelo(nombre);
  const motivos = [];
  for (const b of intentos) {
    const nom = b === 'wasm' && valido(wasmLiviano) ? wasmLiviano : nombre;
    let sesion = null;
    try {
      if (b === 'webgpu' && !(await infoGPU())) throw new Error('este navegador no tiene WebGPU');
      const ort = await cargarOrt(b);
      // La sesión puede quedarse con el buffer (wasm en el Worker lo transfiere): si quedó vacío, se
      // vuelve a bajar.
      if (nom === nombre && !bytes.byteLength) bytes = await bajarModelo(nombre);
      const datos = nom === nombre ? bytes : await bajarModelo(nom);
      sesion = await enCola(b, () => ort.InferenceSession.create(datos, {
        executionProviders: [b],
        graphOptimizationLevel: 'all',
        logSeverityLevel: 3,
      }), COLA_CREAR);
      const m = new ModeloPose(ort, sesion, b, nom);
      await m.calentar();
      return m;
    } catch (e) {
      motivos.push(`${b}: ${mensaje(e)}`);
      if (sesion) { const ses = sesion; enCola(b, () => ses.release(), COLA_CORRER).catch(() => {}); }
    }
  }
  throw new Error(`no pude cargar ${nombre} (${motivos.join(' · ')})`);
}

class ModeloPose {
  constructor(ort, sesion, backend, nombre) {
    this.ort = ort;
    this.sesion = sesion;
    this.backend = backend;
    this.nombre = nombre;
    // Nombres reales de la entrada y la salida ('images' y 'output0' en los exportados por
    // ultralytics, pero no se asumen).
    this.nombreEntrada = sesion.inputNames[0];
    this.nombreSalida = sesion.outputNames[0];
    // Tamaño de la entrada: de los metadatos si están (1×3×alto×ancho), si no 384×640.
    const forma = sesion.inputMetadata?.[0]?.shape;
    const alto = Number.isInteger(forma?.[2]) && forma[2] > 0 ? forma[2] : 384;
    const ancho = Number.isInteger(forma?.[3]) && forma[3] > 0 ? forma[3] : 640;
    this.alto = alto;
    this.ancho = ancho;
    // Un solo buffer de entrada para siempre: el preproceso escribe acá y el tensor lo envuelve.
    this.entrada = new Float32Array(3 * alto * ancho);
    this.tensor = new ort.Tensor('float32', this.entrada, [1, 3, alto, ancho]);
    // Con wasm en el Worker de ORT, la entrada viaja TRANSFERIDA (el buffer queda inservible acá):
    // cada corrida manda una copia.
    this.proxy = backend === 'wasm' && !!ort.env.wasm.proxy;
    this.tCorrida = 0;
    this.liberado = false;
  }

  async correr() {
    const tensor = this.proxy ? new this.ort.Tensor('float32', this.entrada.slice(), this.tensor.dims) : this.tensor;
    // tCorrida: cuándo arrancó de verdad (después de esperar su turno en la cola), para que quien
    // vigila no confunda "esperando turno" (detrás de la carga de otro modelo) con "colgada".
    this.tCorrida = 0;
    const res = await enCola(this.backend, () => {
      if (this.liberado) throw new Error('la sesión ya se soltó');
      this.tCorrida = performance.now();
      return this.sesion.run({ [this.nombreEntrada]: tensor });
    }, COLA_CORRER);
    this.tCorrida = 0;
    const t = res[this.nombreSalida];
    let datos = t.data;
    // Con salida en la GPU (no es el caso por defecto) hay que bajarla.
    if (!(datos instanceof Float32Array) && typeof t.getData === 'function') datos = await t.getData(true);
    const dims = t.dims;
    // Las demás salidas (si las hubiera) y los tensores de la GPU se sueltan ya.
    for (const k of Object.keys(res)) if (k !== this.nombreSalida || t.location !== 'cpu') { try { res[k].dispose?.(); } catch { /* nada */ } }
    return { datos, dims };
  }

  async calentar() {
    this.entrada.fill(RELLENO / 255);
    const { datos, dims } = await this.correr();
    if (dims.length !== 3 || (dims[1] !== 56 && dims[2] !== 56)) throw new Error(`salida inesperada [${dims.join('×')}] (espero 1×56×N de YOLO11-pose)`);
    if (!datos || datos.length !== dims[1] * dims[2]) throw new Error('la salida no trae datos');
  }

  async liberar() {
    if (this.liberado) return;
    this.liberado = true;
    try { await enCola(this.backend, () => this.sesion.release(), COLA_CORRER); } catch { /* ya estaba suelta */ }
  }
}

// ── Preproceso: video → letterbox 640×384 → CHW float 0..1 (RGB) ────────────────────────────────

export class Preproceso {
  constructor(ancho = 640, alto = 384) {
    this.ancho = ancho;
    this.alto = alto;
    // OffscreenCanvas acelerado (SIN willReadFrequently): el cuadro de la cámara ya está en la GPU, así
    // que el escalado a 640×384 lo hace la GPU y se lee sólo la imagen chica. Medido en la M4 Pro con
    // una cámara de 1280×720: 1.7 ms contra 3.7 ms del lienzo en CPU (que lee el cuadro entero y lo
    // escala con la CPU).
    const lienzo = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(ancho, alto) : Object.assign(document.createElement('canvas'), { width: ancho, height: alto });
    this.ctx = lienzo.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingEnabled = true;
    this.lb = null;            // { escala, dx, dy, w, h, vw, vh } del último cuadro
    this.rgba = null;          // píxeles RGBA de la última entrada (para la apariencia del tracker)
    this.lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) this.lut[i] = i / 255;
  }

  // Dibuja el cuadro actual de `fuente` (video) con letterbox centrado y lo pasa a `destino`
  // (Float32Array 3×alto×ancho, planos R, G, B). Devuelve el letterbox usado.
  preparar(fuente, destino) {
    const vw = fuente.videoWidth || fuente.width, vh = fuente.videoHeight || fuente.height;
    if (!(vw > 0 && vh > 0)) throw new Error('el video todavía no tiene imagen');
    const { ancho: W, alto: H, ctx } = this;
    let lb = this.lb;
    if (!lb || lb.vw !== vw || lb.vh !== vh) {
      const escala = Math.min(W / vw, H / vh);
      const w = Math.round(vw * escala), h = Math.round(vh * escala);
      // Mismo redondeo que ultralytics (LetterBox con center=True).
      const dx = Math.round((W - w) / 2 - 0.1), dy = Math.round((H - h) / 2 - 0.1);
      lb = this.lb = { escala, dx, dy, w, h, vw, vh };
      // El relleno se pinta una vez: cada cuadro sólo pisa el rectángulo de la imagen.
      ctx.fillStyle = `rgb(${RELLENO},${RELLENO},${RELLENO})`;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.drawImage(fuente, lb.dx, lb.dy, lb.w, lb.h);
    const px = ctx.getImageData(0, 0, W, H).data;
    this.rgba = px;
    const n = W * H, lut = this.lut;
    const r = destino, g = n, b = 2 * n;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      r[i] = lut[px[j]];
      r[g + i] = lut[px[j + 1]];
      r[b + i] = lut[px[j + 2]];
    }
    return lb;
  }
}

// ── Postproceso: salida cruda → detecciones (NMS) en norm de cámara ──────────────────────────────

// Deteccion = { conf, x0, y0, x1, y1, kp: Float32Array(51) [x, y, c]×17, entrada: [x0,y0,x1,y1] px de la entrada }
// Coordenadas normalizadas de la imagen de la cámara (0..1), SIN espejo; las de keypoints pueden
// caer apenas fuera de [0, 1] si el modelo los predice fuera de cuadro (se recortan).
export function decodificar(datos, dims, lb, confMin, { iou = 0.5, maxDet = 20 } = {}) {
  // ultralytics exporta 1×56×N (canales primero); por las dudas también se acepta 1×N×56.
  const canalesPrimero = dims[1] === 56;
  const N = canalesPrimero ? dims[2] : dims[1];
  const C = 56;
  const at = canalesPrimero ? (c, i) => datos[c * N + i] : (c, i) => datos[i * C + c];
  const umbral = Math.max(0.01, Number.isFinite(confMin) ? confMin : 0.25);

  // Candidatos sobre el umbral (normalmente unas decenas de las 5040 columnas).
  const cand = [];
  for (let i = 0; i < N; i++) {
    const conf = at(4, i);
    if (conf >= umbral && conf <= 1.0001) cand.push(i);
  }
  if (!cand.length) return [];
  cand.sort((a, b) => at(4, b) - at(4, a));
  if (cand.length > 300) cand.length = 300;

  const { escala, dx, dy, vw, vh } = lb;
  const sx = 1 / (escala * vw), sy = 1 / (escala * vh);
  const nx = x => clamp01((x - dx) * sx), ny = y => clamp01((y - dy) * sy);
  const cajas = [];
  for (const i of cand) {
    const cx = at(0, i), cy = at(1, i), w = at(2, i), h = at(3, i);
    if (!(w > 1 && h > 1) || !Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const e0 = cx - w / 2, e1 = cy - h / 2, e2 = cx + w / 2, e3 = cy + h / 2;
    // NMS en píxeles de la entrada.
    let tapada = false;
    for (const k of cajas) {
      if (iouCajas(e0, e1, e2, e3, k.entrada[0], k.entrada[1], k.entrada[2], k.entrada[3]) > iou) { tapada = true; break; }
    }
    if (tapada) continue;
    const kp = new Float32Array(51);
    for (let k = 0; k < 17; k++) {
      const x = at(5 + 3 * k, i), y = at(6 + 3 * k, i), c = at(7 + 3 * k, i);
      kp[3 * k] = nx(Number.isFinite(x) ? x : cx);
      kp[3 * k + 1] = ny(Number.isFinite(y) ? y : cy);
      kp[3 * k + 2] = Number.isFinite(c) ? clamp01(c) : 0;
    }
    const x0 = nx(e0), y0 = ny(e1), x1 = nx(e2), y1 = ny(e3);
    if (x1 - x0 < 1e-4 || y1 - y0 < 1e-4) continue;
    cajas.push({ conf: at(4, i), x0, y0, x1, y1, kp, entrada: [e0, e1, e2, e3] });
    if (cajas.length >= maxDet) break;
  }
  return cajas;
}

export function iouCajas(a0, a1, a2, a3, b0, b1, b2, b3) {
  const iw = Math.min(a2, b2) - Math.max(a0, b0);
  const ih = Math.min(a3, b3) - Math.max(a1, b1);
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  const u = (a2 - a0) * (a3 - a1) + (b2 - b0) * (b3 - b1) - inter;
  return u > 0 ? inter / u : 0;
}

// Apariencia de una detección: histograma RGB 4×4×4 del torso (centro de la caja) sobre la imagen
// de la entrada. Sirve para no confundir a dos personas que se cruzan. Float32Array(64) que suma 1, o
// null si la zona es demasiado chica.
export function apariencia(rgba, anchoEntrada, altoEntrada, entrada) {
  if (!rgba) return null;
  const [e0, e1, e2, e3] = entrada;
  const w = e2 - e0, h = e3 - e1;
  const x0 = Math.max(0, Math.floor(e0 + 0.28 * w)), x1 = Math.min(anchoEntrada, Math.ceil(e2 - 0.28 * w));
  const y0 = Math.max(0, Math.floor(e1 + 0.18 * h)), y1 = Math.min(altoEntrada, Math.ceil(e1 + 0.62 * h));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  const hist = new Float32Array(64);
  const paso = (x1 - x0) * (y1 - y0) > 4000 ? 2 : 1;
  let n = 0;
  for (let y = y0; y < y1; y += paso) {
    let j = (y * anchoEntrada + x0) * 4;
    for (let x = x0; x < x1; x += paso, j += 4 * paso) {
      hist[((rgba[j] >> 6) << 4) | ((rgba[j + 1] >> 6) << 2) | (rgba[j + 2] >> 6)]++;
      n++;
    }
  }
  if (n < 9) return null;
  for (let i = 0; i < 64; i++) hist[i] /= n;
  return hist;
}

// Coeficiente de Bhattacharyya: 1 = mismos colores, 0 = nada en común.
export function parecido(a, b) {
  if (!a || !b) return 0.5;
  let s = 0;
  for (let i = 0; i < 64; i++) s += Math.sqrt(a[i] * b[i]);
  return Math.min(1, s);
}

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
