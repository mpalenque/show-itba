// HILO APARTE PARA MEDIAPIPE. El HandLandmarker con numHands 2 tarda ~20 ms por cuadro en GPU (el
// detector de palmas corre en cada cuadro mientras haya menos de 2 manos) y ~100 ms en CPU: en el
// hilo principal de la salida se comería el tiempo del render y la escena 4b se trabaría. Acá corre
// aparte; el hilo principal sólo copia el cuadro (createImageBitmap, < 1 ms) y recibe los landmarks.
//
// Mensajes (los manda Manos.js):
//   → { tipo:'iniciar', base, modelo: ArrayBuffer, numHands }   ← { tipo:'listo', delegado, aviso, calentar } | { tipo:'error', error }
//   → { tipo:'detectar', id, cuadro: ImageBitmap, ts }           ← { tipo:'resultado', id, landmarks: [[{x,y,z}×21]], ms } | { …, error }
//   → { tipo:'cerrar' }
// El cuadro se cierra siempre acá (libera la memoria de video).

let lm = null;

// TFLite anuncia por console.error cosas como "INFO: Created TensorFlow Lite XNNPACK delegate for
// CPU.": no son errores. Sólo esas líneas se callan.
const errorOriginal = console.error;
console.error = (...a) => { if (!(typeof a[0] === 'string' && a[0].startsWith('INFO: '))) errorOriginal.apply(console, a); };

self.onmessage = async e => {
  const m = e.data ?? {};
  if (m.tipo === 'detectar') { detectar(m); return; }
  if (m.tipo === 'iniciar') {
    try { self.postMessage({ tipo: 'listo', ...(await iniciar(m)) }); }
    catch (err) { self.postMessage({ tipo: 'error', error: String(err?.message ?? err) }); }
    return;
  }
  if (m.tipo === 'cerrar') {
    try { lm?.close(); } catch { /* nada */ }
    lm = null;
    self.close();
  }
};

async function iniciar({ base, modelo, numHands = 2 }) {
  const mp = await import(/* @vite-ignore */ new URL('vendor/mediapipe/vision_bundle.mjs', base).href);
  // En un worker de módulo no hay importScripts: la variante "module" del wasm se carga con import().
  const archivos = await mp.FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', base).href, true);
  const bytes = new Uint8Array(modelo);
  const opciones = delegate => ({
    baseOptions: { modelAssetBuffer: bytes.slice(), delegate },
    runningMode: 'VIDEO',
    numHands,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  let aviso = null, delegado = 'GPU';
  try {
    // Sin canvas propio: MediaPipe arma un OffscreenCanvas con WebGL2 adentro del worker.
    lm = await mp.HandLandmarker.createFromOptions(archivos, opciones('GPU'));
  } catch (err) {
    aviso = `GPU no disponible (${err?.message ?? err}): uso CPU`;
    delegado = 'CPU';
    lm = await mp.HandLandmarker.createFromOptions(archivos, opciones('CPU'));
  }
  // Calentar: la primera detección compila los shaders y arma el grafo (en un worker puede tardar
  // segundos). Que pase ahora, al cargar, y no en el primer cuadro de la llamada.
  const t0 = performance.now();
  try {
    const lienzo = new OffscreenCanvas(1280, 720);
    const g = lienzo.getContext('2d');
    g.fillStyle = '#777';
    g.fillRect(0, 0, 1280, 720);
    const cuadro = lienzo.transferToImageBitmap();
    try { lm.detectForVideo(cuadro, 1); } finally { cuadro.close(); }
  } catch { /* si falla calentando, fallará (y se reporta) al detectar */ }
  return { delegado, aviso, calentar: Math.round(performance.now() - t0) };
}

function detectar({ id, cuadro, ts }) {
  if (!lm) {
    cerrarCuadro(cuadro);
    self.postMessage({ tipo: 'resultado', id, error: 'sin modelo' });
    return;
  }
  const t0 = performance.now();
  try {
    const r = lm.detectForVideo(cuadro, ts);
    // Copia liviana: sólo x, y, z (lo que viaja de vuelta al hilo principal).
    const landmarks = (r?.landmarks ?? []).map(mano => mano.map(p => ({ x: p.x, y: p.y, z: p.z })));
    self.postMessage({ tipo: 'resultado', id, landmarks, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ tipo: 'resultado', id, error: String(err?.message ?? err), ms: performance.now() - t0 });
  } finally {
    cerrarCuadro(cuadro);
  }
}

function cerrarCuadro(c) {
  try { c?.close?.(); } catch { /* nada */ }
}
