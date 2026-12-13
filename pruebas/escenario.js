// Página de prueba de src/vision/Escenario.js: video de la cámara con las personas encima (cajas,
// esqueleto, id, xPantalla, línea de piso, elevación) y registro de todo para medirlo desde
// tools/escenario-prueba.mjs contra la verdad de tools/medios/*.json.
//
// Parámetros de la URL: ?modelo=yolo11s-pose &backend=auto|webgpu|wasm &espejo=1 &xIzq=0.1 &xDer=0.9
// &yArriba=0.05 &yAbajo=0.88 &umbral=0.07 &deviceId=… &confianza=0.35 &pisoMin=0 &alturaMin=0.12
// &disparo=caida &exposicion=fija
// &zona=x0,y0,x1,y1 (norm de PANTALLA: esc.setZonasIgnoradas, como hace Show con la llamada abierta)
// &sinApariencia=1 (el tracker no ve los colores: como dos performers vestidos igual)
// &dets=1 (guarda las detecciones de cada inferencia: tools/escenario-cruce.mjs las reproduce en Node)
// &manual=1 (no llama a esc.iniciar: la prueba lo hace a mano, para probar setConfig antes de iniciar)
//
// Los videos de prueba traen el número de cuadro en binario en la esquina superior derecha: se lee en
// cada cuadro presentado (rVFC) para saber qué cuadro del archivo es (Chrome repite el archivo en
// bucle y puede saltear cuadros), y también en la imagen que entró a la red (la entrada letterbox
// del preproceso), así cada inferencia y cada salto quedan atados al cuadro EXACTO que se procesó.
import { Escenario } from '../src/vision/Escenario.js';
import { CONFIG_DEFECTO, mezclar } from '../src/comun/config.js';

const q = new URLSearchParams(location.search);
const num = (k, d) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : d);
let config = mezclar(CONFIG_DEFECTO, {
  camara: {
    modelo: q.get('modelo') || CONFIG_DEFECTO.camara.modelo,
    deviceId: q.get('deviceId') || '',
    espejo: q.get('espejo') === '1',
    xIzq: num('xIzq', 0), xDer: num('xDer', 1), yArriba: num('yArriba', 0), yAbajo: num('yAbajo', 1),
    exposicion: q.get('exposicion') || CONFIG_DEFECTO.camara.exposicion,
    confianza: num('confianza', CONFIG_DEFECTO.camara.confianza),
    pisoMin: num('pisoMin', 0), alturaMin: num('alturaMin', CONFIG_DEFECTO.camara.alturaMin),
  },
  saltos: { umbral: num('umbral', CONFIG_DEFECTO.saltos.umbral), disparo: q.get('disparo') || 'despegue' },
});

const prueba = {
  config,
  inferencias: [],     // una por inferencia
  saltos: [],          // cada alSalto
  presentados: [],     // cada cuadro presentado: { pf, cuadro, tPres, tCap, ahora }
  errores: [],
  listo: false,
};
window.prueba = prueba;
window.addEventListener('error', e => prueba.errores.push(String(e.message)));
window.addEventListener('unhandledrejection', e => prueba.errores.push('promesa: ' + String(e.reason)));

// Contadores para la prueba de arranque: cuántas veces se pidió la cámara y se bajó un modelo.
prueba.gum = 0;
prueba.onnx = 0;
const gumOrig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = c => { prueba.gum++; return gumOrig(c); };
const fetchOrig = window.fetch.bind(window);
window.fetch = (u, ...r) => { if (String(u?.url ?? u).includes('.onnx')) prueba.onnx++; return fetchOrig(u, ...r); };

const capCuadro = new Map();   // captureTime redondeado → número de cuadro del archivo
const pfCuadro = new Map();    // presentedFrames → número de cuadro

const esc = new Escenario({
  backend: q.get('backend') || 'auto',
  alSalto: ev => {
    const cuadro = codigoEntrada() ?? capCuadro.get(Math.round(ev.tCuadro * 1000)) ?? null;
    prueba.saltos.push({ ...ev, ahora: performance.now(), cuadro });
    golpes.push({ ...ev, hasta: performance.now() + 600 });
  },
  alActualizar: (personas, info) => {
    prueba.inferencias.push({
      t: info.t, ahora: performance.now(), pf: info.presentedFrames,
      cuadro: codigoEntrada() ?? pfCuadro.get(info.presentedFrames) ?? capCuadro.get(Math.round(info.t * 1000)) ?? null,
      ms: info.ms, dets: info.detecciones, descartadas: info.descartadas ?? 0,
      personas: personas.map(p => ({ id: p.id, x: p.x, xPantalla: p.xPantalla, vx: p.vx, pies: p.pies, alto: p.alto, elevacion: p.elevacion, enAire: p.enAire, perdida: p.perdida, edad: p.edad, caja: p.caja })),
      crudas: info.dets ? info.dets.map(d => ({
        conf: r4(d.conf), x0: r4(d.x0), y0: r4(d.y0), x1: r4(d.x1), y1: r4(d.y1),
        kp: Array.from(d.kp, r4), apariencia: d.apariencia ? Array.from(d.apariencia, r4) : null,
      })) : undefined,
      // Las que descartó la zona ignorada (para ver qué se sacó).
      fuera: info.todas && info.dets ? info.todas.filter(d => !info.dets.includes(d)).map(d => ({ conf: r4(d.conf), x0: r4(d.x0), y0: r4(d.y0), x1: r4(d.x1), y1: r4(d.y1) })) : undefined,
      aspecto: esc._pre?.lb ? esc._pre.lb.vw / esc._pre.lb.vh : null,
    });
    if (prueba.inferencias.length > 20000) prueba.inferencias.splice(0, 5000);
  },
});
prueba.esc = esc;
if (q.get('dets') === '1') esc._guardarDets = true;
if (q.has('zona')) {
  const z = q.get('zona').split(',').map(Number);
  esc.setZonasIgnoradas([{ x0: z[0], y0: z[1], x1: z[2], y1: z[3] }]);
}
if (q.get('sinApariencia') === '1') {
  // Dos performers vestidos igual: el tracker no puede usar los colores.
  const tr = esc._tracker, orig = tr.actualizar.bind(tr);
  tr.actualizar = (dets, ...r) => { for (const d of dets) d.apariencia = null; return orig(dets, ...r); };
}
prueba.setConfig = cambios => { config = mezclar(config, cambios); prueba.config = config; esc.setConfig(config); return config; };
prueba.limpiar = () => { prueba.inferencias.length = 0; prueba.saltos.length = 0; prueba.presentados.length = 0; };

// ── Lectura del código de cuadro ───────────────────────────────────────────────────────────────
const r4 = v => Math.round(v * 1e4) / 1e4;
const BITS = 16, BLOQUE = 14, CODIGO_Y = 4, CODIGO_X = 1280 - 8 - BITS * BLOQUE;
const lc = new OffscreenCanvas(BITS * BLOQUE, BLOQUE);
const lctx = lc.getContext('2d', { willReadFrequently: true });
function leerCodigo(v) {
  const k = v.videoWidth / 1280, kh = v.videoHeight / 720;
  lctx.drawImage(v, CODIGO_X * k, CODIGO_Y * kh, BITS * BLOQUE * k, BLOQUE * kh, 0, 0, BITS * BLOQUE, BLOQUE);
  const d = lctx.getImageData(0, 0, BITS * BLOQUE, BLOQUE).data;
  let n = 0;
  for (let i = 0; i < BITS; i++) {
    const j = ((BLOQUE >> 1) * BITS * BLOQUE + i * BLOQUE + (BLOQUE >> 1)) * 4;
    n = (n << 1) | (d[j] + d[j + 1] + d[j + 2] > 384 ? 1 : 0);
  }
  return n;
}
// El número de cuadro leído en la entrada de la red (640×384 con letterbox) de la última inferencia.
function codigoEntrada() {
  const pre = esc._pre, lb = pre?.lb, px = pre?.rgba;
  if (!lb || !px) return null;
  const k = lb.escala;
  let n = 0;
  for (let i = 0; i < BITS; i++) {
    const x = Math.round(lb.dx + (CODIGO_X + i * BLOQUE + BLOQUE / 2) * lb.vw / 1280 * k);
    const y = Math.round(lb.dy + (CODIGO_Y + BLOQUE / 2) * lb.vh / 720 * k);
    const j = (y * pre.ancho + x) * 4;
    n = (n << 1) | (px[j] + px[j + 1] + px[j + 2] > 384 ? 1 : 0);
  }
  return n;
}
function seguirCuadros() {
  const v = esc.video;
  const f = (ahora, meta) => {
    try {
      if (v.videoWidth) {
        const cuadro = leerCodigo(v);
        pfCuadro.set(meta.presentedFrames, cuadro);
        if (Number.isFinite(meta.captureTime)) capCuadro.set(Math.round(meta.captureTime), cuadro);
        prueba.presentados.push({ pf: meta.presentedFrames, cuadro, tPres: meta.presentationTime, tCap: meta.captureTime, ahora });
        if (prueba.presentados.length > 30000) prueba.presentados.splice(0, 10000);
        if (pfCuadro.size > 4000) { const k = pfCuadro.keys().next().value; pfCuadro.delete(k); }
        if (capCuadro.size > 4000) { const k = capCuadro.keys().next().value; capCuadro.delete(k); }
        prueba.cuadroActual = cuadro;
      }
    } catch (e) { prueba.errores.push('codigo: ' + e.message); }
    v.requestVideoFrameCallback(f);
  };
  v.requestVideoFrameCallback(f);
}

// ── Dibujo ─────────────────────────────────────────────────────────────────────────────────────
const lienzo = document.getElementById('lienzo');
const ctx = lienzo.getContext('2d');
const panel = document.getElementById('panel');
const golpes = [];
const HUESOS = [[5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 1], [0, 2], [1, 3], [2, 4], [0, 5], [0, 6]];
const COLORES = ['#ff5a5a', '#4fc3ff', '#ffd54a', '#7dff7a', '#ff8cf0', '#ffa040'];

function dibujar() {
  const W = lienzo.width, H = lienzo.height;
  const v = esc.video;
  const espejo = config.camara.espejo;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (v.videoWidth) {
    ctx.save();
    if (espejo) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(v, 0, 0, W, H);
    ctx.restore();
  }
  const c = config.camara;
  // Calibración: dónde caen los bordes de la pantalla y la división bombo/snare.
  const xCam = xp => c.xIzq + xp * (c.xDer - c.xIzq);
  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1;
  for (const xp of [0, 1]) { ctx.beginPath(); ctx.moveTo(xCam(xp) * W, 0); ctx.lineTo(xCam(xp) * W, H); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(255,220,80,.6)';
  const xd = xCam(config.saltos.division);
  ctx.beginPath(); ctx.moveTo(xd * W, 0); ctx.lineTo(xd * W, H); ctx.stroke();
  ctx.setLineDash([]);
  if (c.pisoMin > 0) { ctx.strokeStyle = 'rgba(255,80,80,.6)'; ctx.beginPath(); ctx.moveTo(0, c.pisoMin * H); ctx.lineTo(W, c.pisoMin * H); ctx.stroke(); }
  // La pantalla (calibración) y las zonas ignoradas (la ventana de la llamada), en coordenadas espejadas.
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.strokeRect(Math.min(c.xIzq, c.xDer) * W, c.yArriba * H, Math.abs(c.xDer - c.xIzq) * W, (c.yAbajo - c.yArriba) * H);
  ctx.strokeStyle = 'rgba(255,120,40,.9)'; ctx.setLineDash([10, 5]);
  for (const z of esc.estado.zonasIgnoradas ?? []) ctx.strokeRect(z.x0 * W, z.y0 * H, (z.x1 - z.x0) * W, (z.y1 - z.y0) * H);
  ctx.setLineDash([]);

  for (const p of esc.personas) {
    const col = COLORES[(p.id - 1) % COLORES.length];
    const { x0, y0, x1, y1 } = p.caja;
    ctx.globalAlpha = p.perdida > 0 ? 0.45 : 1;
    ctx.strokeStyle = col; ctx.lineWidth = p.enAire ? 5 : 2;
    ctx.strokeRect(x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H);
    if (p.kp) {
      ctx.lineWidth = 3;
      for (const [a, b] of HUESOS) {
        const ka = p.kp[a], kb = p.kp[b];
        if (ka[2] < 0.3 || kb[2] < 0.3) continue;
        ctx.beginPath(); ctx.moveTo(ka[0] * W, ka[1] * H); ctx.lineTo(kb[0] * W, kb[1] * H); ctx.stroke();
      }
      ctx.fillStyle = '#fff';
      for (const k of p.kp) if (k[2] >= 0.3) { ctx.beginPath(); ctx.arc(k[0] * W, k[1] * H, 3, 0, 7); ctx.fill(); }
    }
    // Línea de piso y pies.
    const piso = p.pies + p.elevacion * p.alto;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo((x0 - 0.02) * W, piso * H); ctx.lineTo((x1 + 0.02) * W, piso * H); ctx.stroke();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(p.x * W, p.pies * H, 6, 0, 7); ctx.fill();
    // x de la persona.
    ctx.strokeStyle = col; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(p.x * W, y0 * H); ctx.lineTo(p.x * W, y1 * H); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = 'bold 22px ui-monospace, Menlo, monospace';
    const txt = `#${p.id}  xP ${p.xPantalla.toFixed(2)}  el ${p.elevacion.toFixed(2)}${p.enAire ? '  AIRE' : ''}`;
    const tw = ctx.measureText(txt).width;
    ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(x0 * W, y0 * H - 30, tw + 10, 28);
    ctx.fillStyle = col; ctx.fillText(txt, x0 * W + 5, y0 * H - 9);
    ctx.globalAlpha = 1;
  }
  // Golpes recientes.
  const ahora = performance.now();
  for (let i = golpes.length - 1; i >= 0; i--) {
    const g = golpes[i];
    if (ahora > g.hasta) { golpes.splice(i, 1); continue; }
    const a = (g.hasta - ahora) / 600;
    const x = (c.xIzq + g.xPantalla * (c.xDer - c.xIzq)) * W;
    ctx.globalAlpha = a;
    ctx.fillStyle = g.lado === 'bombo' ? '#ff4040' : '#40c0ff';
    ctx.font = 'bold 54px ui-monospace, Menlo, monospace';
    ctx.fillText(g.lado.toUpperCase(), x - 90, 110);
    ctx.globalAlpha = 1;
  }

  const e = esc.estado, m = esc.metricas;
  const cl = v => (v === 'ok' ? 'ok' : v === 'error' ? 'mal' : 'medio');
  panel.innerHTML = [
    `<b>cámara</b> <span class="${cl(e.camara)}">${e.camara}</span> ${e.ancho}×${e.alto}`,
    e.camaraError ? `<span class="mal">${e.camaraError}</span>` : '',
    `<b>modelo</b> <span class="${cl(e.modelo)}">${e.modelo}</span> ${esc.modeloActivo ?? ''} · ${e.backend ?? '-'}`,
    e.modeloError ? `<span class="mal">${e.modeloError}</span>` : '',
    `<b>ms</b> ${e.ms}  <b>fps</b> ${e.fps}`,
    `  pre ${m.msPre} · red ${m.msModelo} · post ${m.msPost}`,
    `  inferencias ${m.inferencias} · salteados ${m.salteados} · errores ${m.errores}`,
    `<b>gpu</b> ${m.gpu ?? '-'}`,
    `<b>cuadro</b> ${prueba.cuadroActual ?? '-'}`,
    `<b>espejo</b> ${c.espejo} · xIzq ${c.xIzq} · xDer ${c.xDer}`,
    `<b>exposición</b> ${e.exposicion} · zonas ${(e.zonasIgnoradas ?? []).length} · descartadas ${e.descartadas ?? 0}`,
    `<b>umbral</b> ${config.saltos.umbral} · disparo ${config.saltos.disparo}`,
    '',
    `<b>personas</b> ${esc.personas.length}`,
    ...esc.personas.map(p => `  #${p.id} x ${p.x.toFixed(3)} xP ${p.xPantalla.toFixed(3)} vx ${p.vx.toFixed(2)}\n     pies ${p.pies.toFixed(3)} alto ${p.alto.toFixed(3)} el ${p.elevacion.toFixed(3)}${p.enAire ? ' AIRE' : ''}${p.perdida ? ' perdida ' + p.perdida.toFixed(2) : ''}`),
    '',
    `<b>saltos</b> ${prueba.saltos.length}`,
    ...prueba.saltos.slice(-8).map(s => `  #${s.id} ${s.lado} f ${s.fuerza} xP ${s.xPantalla.toFixed(2)} cuadro ${s.cuadro ?? '?'}`),
  ].filter(x => x !== '').join('\n');
}

function bucle() {
  try { dibujar(); } catch (e) { prueba.errores.push('dibujar: ' + e.message); }
  requestAnimationFrame(bucle);
}

if (q.get('manual') !== '1') await esc.iniciar(config);
seguirCuadros();
// Si la cámara se reabre (setConfig de resolución/dispositivo), rVFC sigue en el mismo elemento.
prueba.listo = true;
bucle();
