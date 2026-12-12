// Worker del banco: detectForVideo sobre lo que le pasen, con tiempos.
let lm = null;
self.onmessage = async e => {
  const m = e.data;
  if (m.tipo === 'iniciar') {
    const mp = await import(new URL('vendor/mediapipe/vision_bundle.mjs', m.base).href);
    const fs = await mp.FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', m.base).href, true);
    lm = await mp.HandLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: new URL('modelos/hand_landmarker.task', m.base).href, delegate: m.delegate }, runningMode: 'VIDEO', numHands: m.numHands });
    // calentar: la primera detección compila todo
    const oc = new OffscreenCanvas(m.w ?? 640, m.h ?? 360); const g = oc.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, oc.width, oc.height);
    const b = await createImageBitmap(oc);
    const t0 = performance.now(); lm.detectForVideo(b, performance.now()); const calentar = performance.now() - t0; b.close();
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2'); const ext = gl.getExtension('WEBGL_debug_renderer_info');
    self.postMessage({ tipo: 'listo', calentar, gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) });
  } else if (m.tipo === 'detectar') {
    const t0 = performance.now();
    const r = lm.detectForVideo(m.cuadro, m.ts);
    const ms = performance.now() - t0;
    m.cuadro.close?.();
    self.postMessage({ tipo: 'r', ms, n: r.landmarks.length });
  } else if (m.tipo === 'cerrar') { lm.close(); self.close(); }
};
