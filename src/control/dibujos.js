// Lo que la botonera dibuja en canvas: la cámara del escenario con lo que ve YOLO encima, la
// miniatura de la llamada con las manos, la pista de la línea (costura) y la pista de los saltos.
//
// Todo en coordenadas normalizadas (x 0 = izquierda → 1 = derecha, y 0 = arriba → 1 = abajo). La
// miniatura de la cámara ya viene espejada si camara.espejo, y las coordenadas de 'vision' también:
// están en el mismo espacio, así que se dibujan directo, sin transformar nada.
import { limitar, num, f2 } from './ui.js';

export const COLOR_ELEMENTO = ['#ff6a2a', '#2e8bff', '#c08b4c', '#b9a9ff'];
export const COLOR_GOLPE = { bombo: '#ff8a3d', snare: '#45c3ff', shaker: '#c8f25a' };
const AMBAR = '#f5b544';
const CIAN = '#4fd8c8';
const FUENTE = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif';

// Color estable por id de persona (ángulo dorado: ids consecutivos quedan lejos en el círculo).
export function colorId(id, alfa = 1) {
  const n = Number.isFinite(Number(id)) ? Number(id) : 0;
  return `hsla(${Math.round((n * 137.508 + 40) % 360)}, 90%, 62%, ${alfa})`;
}

export function colorCapa(capa) {
  const m = /^e([0-3])$/.exec(capa ?? '');
  if (m) return COLOR_ELEMENTO[Number(m[1])];
  return capa === 'horizontal' ? '#e9e9e4' : '#0b0b0c';
}

// Pares del esqueleto COCO (17 puntos).

function etiqueta(g, texto, x, y, { color = '#fff', fondo = 'rgba(0,0,0,0.72)', alinear = 'left', tam = 11, peso = 700 } = {}) {
  const W = g.canvas.clientWidth || 9999;
  g.font = `${peso} ${tam}px ${FUENTE}`;
  // Si no entra en el ancho (miniatura chica en el iPad / teléfono), achica la letra.
  const medido = g.measureText(texto).width + 8;
  if (medido > W - 2 && tam > 8) {
    tam = Math.max(8, Math.floor(tam * (W - 2) / medido));
    g.font = `${peso} ${tam}px ${FUENTE}`;
  }
  const w = g.measureText(texto).width + 8;
  const h = tam + 6;
  let x0 = alinear === 'center' ? x - w / 2 : alinear === 'right' ? x - w : x;
  x0 = Math.max(1, Math.min(W - w - 1, x0));
  g.fillStyle = fondo;
  g.fillRect(x0, y, w, h);
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(texto, x0 + 4, y + h / 2 + 0.5);
  return w;
}

function lineaV(g, x, H, { color = '#fff', ancho = 1.5, guiones = null, brillo = 0 } = {}) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = ancho;
  if (guiones) g.setLineDash(guiones);
  if (brillo) { g.shadowColor = color; g.shadowBlur = brillo; }
  g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
  g.restore();
}

function textoCentrado(g, W, H, texto, sub = '') {
  g.save();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.font = `800 ${Math.max(11, Math.min(15, W / 26))}px ${FUENTE}`;
  g.fillText(texto, W / 2, H / 2 - (sub ? 9 : 0));
  if (sub) {
    g.fillStyle = 'rgba(255,255,255,0.45)';
    g.font = `500 11px ${FUENTE}`;
    g.fillText(sub, W / 2, H / 2 + 11);
  }
  g.restore();
}

// ── Cámara del escenario ─────────────────────────────────────────────────────────────────────────
// d = { img, fresca, personas, cfg, estado, fijando: 'xIzq'|'xDer'|null, hoverX }
export function dibujarCamara(g, W, H, d) {
  const { img, fresca, espejar, personas = [], cfg, estado, fijando, hoverX } = d;
  g.fillStyle = '#060709';
  g.fillRect(0, 0, W, H);
  if (img) {
    g.save();
    g.globalAlpha = fresca ? 1 : 0.28;
    // La cámara en vivo de la botonera viene sin espejar (las miniaturas de la salida ya vienen espejadas).
    if (espejar) { g.translate(W, 0); g.scale(-1, 1); }
    try { g.drawImage(img, 0, 0, W, H); } catch { /* imagen rota: queda el fondo */ }
    g.restore();
  }

  const cam = cfg?.camara ?? {};
  const sal = cfg?.saltos ?? {};
  const xI = num(cam.xIzq, 0), xD = num(cam.xDer, 1);
  const escena = estado?.escena;
  const xc = v => (xI + v * (xD - xI)) * W;

  // Lo que queda fuera de la pantalla (fuera de la calibración), oscurecido.
  const a = limitar(Math.min(xI, xD)), b = limitar(Math.max(xI, xD));
  g.fillStyle = 'rgba(0,0,0,0.55)';
  if (a > 0) g.fillRect(0, 0, a * W, H);
  if (b < 1) g.fillRect(b * W, 0, (1 - b) * W, H);

  // Piso mínimo: las personas con los pies por encima de esta línea no cuentan.
  const piso = num(cam.pisoMin, 0);
  if (piso > 0) {
    g.fillStyle = 'rgba(79,216,200,0.08)';
    g.fillRect(0, 0, W, piso * H);
    g.save();
    g.strokeStyle = CIAN; g.lineWidth = 1.5; g.setLineDash([6, 4]);
    g.beginPath(); g.moveTo(0, piso * H); g.lineTo(W, piso * H); g.stroke();
    g.restore();
    etiqueta(g, `PISO MÍN ${f2(piso)}`, 6, Math.min(H - 18, piso * H + 3), { color: CIAN });
  }

  // División bombo | snare (llevada a x de cámara con la calibración).
  const div = num(sal.division, 0.5);
  const enSaltos = escena === '4a' || escena === '4b';
  const xDiv = xc(div);
  lineaV(g, xDiv, H, { color: enSaltos ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.3)', guiones: [5, 5], ancho: 1.5 });
  const izq = sal.invertir ? 'SNARE' : 'BOMBO', der = sal.invertir ? 'BOMBO' : 'SNARE';
  const colI = COLOR_GOLPE[izq.toLowerCase()], colD = COLOR_GOLPE[der.toLowerCase()];
  etiqueta(g, `◀ ${izq}`, xDiv - 4, H - 19, { alinear: 'right', color: enSaltos ? colI : 'rgba(255,255,255,0.55)' });
  etiqueta(g, `${der} ▶`, xDiv + 4, H - 19, { color: enSaltos ? colD : 'rgba(255,255,255,0.55)' });

  // La línea (costura) en x de cámara, en las escenas donde la lleva una persona.
  const cx = num(estado?.costura?.x, NaN);
  if ((escena === '2' || escena === '3') && estado?.nuevo && Number.isFinite(cx) && cx >= -0.05 && cx <= 1.05) {
    const x = xc(cx);
    lineaV(g, x, H, { color: '#ffffff', ancho: 2.5, brillo: 10 });
    etiqueta(g, 'LÍNEA', x, 3, { alinear: 'center', color: '#000', fondo: '#fff' });
  }

  // Bordes de la calibración. Los rótulos van del lado de AFUERA de cada línea (fuera de la
  // pantalla no hay nadie que importe); si no hay lugar, etiqueta() los corre adentro.
  lineaV(g, xI * W, H, { color: AMBAR, ancho: 2 });
  lineaV(g, xD * W, H, { color: AMBAR, ancho: 2 });
  etiqueta(g, `IZQ ${f2(xI)}`, xI * W - 3, H - 19, { color: '#000', fondo: AMBAR, alinear: 'right' });
  etiqueta(g, `DER ${f2(xD)}`, xD * W + 3, H - 19, { color: '#000', fondo: AMBAR });

  // Personas: caja, esqueleto, etiqueta.
  for (const p of personas) {
    const c = p?.caja;
    if (!c || ![c.x0, c.y0, c.x1, c.y1].every(Number.isFinite)) continue;
    const x0 = c.x0 * W, y0 = c.y0 * H, w = (c.x1 - c.x0) * W, hh = (c.y1 - c.y0) * H;
    const col = colorId(p.id);
    g.save();
    if (p.enAire) {
      g.fillStyle = colorId(p.id, 0.22);
      g.fillRect(x0, y0, w, hh);
      g.shadowColor = col; g.shadowBlur = 16;
    }
    g.strokeStyle = col;
    g.lineWidth = p.caminante ? 3.5 : p.enAire ? 3 : 1.6;
    if (p.caminante) g.setLineDash([]);
    g.strokeRect(x0, y0, w, hh);
    g.restore();

    // Sólo la posición: un punto en el centro de la persona y su x (sin esqueleto).
    {
      const cxp = (c.x0 + c.x1) / 2 * W, cyp = (c.y0 + c.y1) / 2 * H;
      g.save();
      g.strokeStyle = colorId(p.id, 0.55); g.lineWidth = 1; g.setLineDash([3, 4]);
      g.beginPath(); g.moveTo(cxp, 0); g.lineTo(cxp, H); g.stroke();
      g.setLineDash([]);
      g.fillStyle = col; g.strokeStyle = '#000'; g.lineWidth = 2;
      g.beginPath(); g.arc(cxp, cyp, 6, 0, Math.PI * 2); g.fill(); g.stroke();
      g.restore();
    }

    let texto = `#${p.id} · x ${f2(num(p.xPantalla, NaN))}`;
    if (p.caminante) texto += ' · CAMINA';
    if (p.enAire) texto += ' · ¡AIRE!';
    const ty = y0 > 20 ? y0 - 18 : y0 + 2;
    etiqueta(g, texto, x0, ty, { color: p.enAire || p.caminante ? '#000' : '#fff', fondo: p.enAire || p.caminante ? col : 'rgba(0,0,0,0.75)' });
  }

  if (!img || !fresca) textoCentrado(g, W, H, img ? 'LA IMAGEN DE LA CÁMARA NO SE ACTUALIZA' : 'SIN IMAGEN DE LA CÁMARA', 'la manda la salida');

  // Modo "fijar borde": la línea sigue al mouse y un cartel dice qué hacer.
  if (fijando) {
    g.fillStyle = 'rgba(245,181,68,0.10)';
    g.fillRect(0, 0, W, H);
    if (Number.isFinite(hoverX)) {
      lineaV(g, hoverX * W, H, { color: AMBAR, ancho: 2, guiones: [4, 3] });
      etiqueta(g, f2(hoverX), hoverX * W, H / 2, { alinear: 'center', color: '#000', fondo: AMBAR });
    }
    etiqueta(g, `CLICK EN EL BORDE ${fijando === 'xIzq' ? 'IZQUIERDO' : 'DERECHO'} DE LA PANTALLA · Esc cancela`,
      W / 2, H - 42, { alinear: 'center', color: '#000', fondo: AMBAR, tam: 12, peso: 800 });
  }
}

// ── Miniatura de la llamada ───────────────────────────────────────────────────────────────────────
// La miniatura es el video crudo (sin recorte ni espejo), igual que las coordenadas de las manos.
// d = { img, fresca, manos, cfg }
export function dibujarLlamada(g, W, H, d) {
  const { img, fresca, manos = [], cfg } = d;
  g.fillStyle = '#060709';
  g.fillRect(0, 0, W, H);
  if (img) {
    g.globalAlpha = fresca ? 1 : 0.28;
    try { g.drawImage(img, 0, 0, W, H); } catch { /* nada */ }
    g.globalAlpha = 1;
  }
  const r = cfg?.llamada?.recorte ?? {};
  const l = limitar(num(r.l)), rr = limitar(num(r.r)), t = limitar(num(r.t)), b = limitar(num(r.b));
  if (l + rr > 0 || t + b > 0) {
    const x0 = l * W, x1 = (1 - rr) * W, y0 = t * H, y1 = (1 - b) * H;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(0, 0, W, y0);
    g.fillRect(0, y1, W, H - y1);
    g.fillRect(0, y0, x0, y1 - y0);
    g.fillRect(x1, y0, W - x1, y1 - y0);
    g.save();
    g.strokeStyle = AMBAR; g.lineWidth = 1.5; g.setLineDash([5, 4]);
    g.strokeRect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    g.restore();
  }
  for (const m of manos) {
    if (!Number.isFinite(m?.x) || !Number.isFinite(m?.y)) continue;
    g.save();
    g.strokeStyle = COLOR_GOLPE.shaker;
    g.fillStyle = 'rgba(200,242,90,0.25)';
    g.shadowColor = COLOR_GOLPE.shaker; g.shadowBlur = 12;
    g.lineWidth = 2.5;
    g.beginPath(); g.arc(m.x * W, m.y * H, Math.max(8, W * 0.035), 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();
  }
  if (!img || !fresca) textoCentrado(g, W, H, img ? 'LA LLAMADA NO SE ACTUALIZA' : 'SIN VIDEO DE LA LLAMADA', 'lo que recibe la salida');
}

// ── Pista de la línea (costura) ───────────────────────────────────────────────────────────────────
// La pantalla de izquierda a derecha: a la izquierda de la línea el elemento nuevo, a la derecha lo
// anterior; las personas (por su x de pantalla) como puntos; la marca donde la línea termina sola.
// d = { estado, personas, cfg, nombre(capa) }
export function dibujarPistaCostura(g, W, H, d) {
  const { estado, personas = [], cfg, nombre } = d;
  const base = estado?.base ?? 'negro';
  const nuevo = estado?.nuevo ?? null;
  const x = num(estado?.costura?.x, NaN);
  // lado +1: lo nuevo a la izquierda de la línea; −1: a la derecha (la persona entró por ahí).
  const lado = num(estado?.costura?.lado, 1) < 0 ? -1 : 1;
  const lx = nuevo && Number.isFinite(x) ? limitar(x) * W : (lado > 0 ? 0 : W);

  if (lado > 0) {
    pintarCapa(g, base, lx, 0, W - lx, H);
    if (nuevo && lx > 0) pintarCapa(g, nuevo, 0, 0, lx, H);
  } else {
    pintarCapa(g, base, 0, 0, lx, H);
    if (nuevo && lx < W) pintarCapa(g, nuevo, lx, 0, W - lx, H);
  }

  // Nombres de las capas (si entran).
  g.save();
  g.font = `800 11px ${FUENTE}`;
  g.textBaseline = 'top';
  g.shadowColor = 'rgba(0,0,0,0.9)'; g.shadowBlur = 4;
  const nb = (nombre?.(base) ?? base).toUpperCase();
  if ((lado > 0 ? W - lx : lx) > g.measureText(nb).width + 16) {
    g.fillStyle = base === 'horizontal' ? '#fff' : 'rgba(255,255,255,0.92)';
    g.textAlign = lado > 0 ? 'right' : 'left'; g.fillText(nb, lado > 0 ? W - 8 : 8, 7);
  }
  if (nuevo) {
    const nn = (nombre?.(nuevo) ?? nuevo).toUpperCase();
    const lugar = lado > 0 ? lx : W - lx;
    if (lugar > g.measureText(nn).width + 16) {
      g.fillStyle = '#fff'; g.textAlign = lado > 0 ? 'left' : 'right'; g.fillText(nn, lado > 0 ? 8 : W - 8, 7);
    }
  }
  g.restore();

  // Marca de "completar desde".
  const cd = num(cfg?.costura?.completarDesde, NaN);
  if (Number.isFinite(cd)) {
    const mx = limitar(lado > 0 ? cd : 1 - cd) * W;
    g.fillStyle = AMBAR;
    g.beginPath(); g.moveTo(mx - 5, H); g.lineTo(mx + 5, H); g.lineTo(mx, H - 7); g.closePath(); g.fill();
  }

  // Personas.
  for (const p of personas) {
    const xp = num(p?.xPantalla, NaN);
    if (!Number.isFinite(xp)) continue;
    const fuera = xp < 0 || xp > 1;
    const px = limitar(xp) * W, py = H * 0.62;
    g.save();
    g.globalAlpha = fuera ? 0.45 : 1;
    g.fillStyle = colorId(p.id);
    g.beginPath(); g.arc(px, py, p.caminante ? 8 : 6, 0, Math.PI * 2); g.fill();
    if (p.caminante) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(px, py, 11, 0, Math.PI * 2); g.stroke(); }
    g.font = `700 10px ${FUENTE}`;
    g.textAlign = 'center'; g.textBaseline = 'top';
    g.shadowColor = 'rgba(0,0,0,0.9)'; g.shadowBlur = 3;
    g.fillStyle = '#fff';
    g.fillText(`#${p.id}`, Math.max(12, Math.min(W - 12, px)), py + 12);
    g.restore();
  }

  // La línea.
  if (nuevo && Number.isFinite(x)) {
    if (x < 0 || x > 1) {
      g.save();
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.font = `800 11px ${FUENTE}`;
      g.textBaseline = 'middle';
      g.textAlign = x < 0 ? 'left' : 'right';
      g.fillText(x < 0 ? '◀ la línea todavía no entró' : 'la línea ya salió ▶', x < 0 ? 8 : W - 8, H / 2 + 8);
      g.restore();
    } else {
      lineaV(g, lx, H, { color: '#fff', ancho: 2.5, brillo: 12 });
    }
  }
}

function pintarCapa(g, capa, x, y, w, h) {
  if (w <= 0) return;
  if (capa === 'horizontal') {
    g.fillStyle = '#000'; g.fillRect(x, y, w, h);
    g.fillStyle = '#fff'; g.fillRect(x, y + h * 0.5 - 1, w, 2);
    return;
  }
  if (!/^e[0-3]$/.test(capa ?? '')) {
    g.fillStyle = '#060607'; g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,0.04)';
    for (let i = Math.ceil(x / 12) * 12; i < x + w; i += 12) g.fillRect(i, y, 1, h);
    return;
  }
  const c = colorCapa(capa);
  const gr = g.createLinearGradient(0, y, 0, y + h);
  gr.addColorStop(0, c);
  gr.addColorStop(1, mezclarNegro(c, 0.55));
  g.fillStyle = gr;
  g.fillRect(x, y, w, h);
}

function mezclarNegro(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * (1 - k)), gg = Math.round(((n >> 8) & 255) * (1 - k)), b = Math.round((n & 255) * (1 - k));
  return `rgb(${r},${gg},${b})`;
}

// ── Pista de los saltos ───────────────────────────────────────────────────────────────────────────
// x = posición en la pantalla, y = elevación de los pies. La división parte bombo | snare; la línea
// punteada es el umbral: un punto que la cruza está en el aire.
// d = { personas, cfg }
export function dibujarPistaSaltos(g, W, H, d) {
  const { personas = [], cfg } = d;
  const sal = cfg?.saltos ?? {};
  const div = limitar(num(sal.division, 0.5));
  const inv = !!sal.invertir;
  const izq = inv ? 'snare' : 'bombo', der = inv ? 'bombo' : 'snare';
  const xd = div * W;

  g.fillStyle = '#0a0b0d';
  g.fillRect(0, 0, W, H);
  g.fillStyle = hexAlfa(COLOR_GOLPE[izq], 0.13); g.fillRect(0, 0, xd, H);
  g.fillStyle = hexAlfa(COLOR_GOLPE[der], 0.13); g.fillRect(xd, 0, W - xd, H);

  g.save();
  g.font = `800 11px ${FUENTE}`;
  g.textBaseline = 'top';
  g.fillStyle = COLOR_GOLPE[izq]; g.textAlign = 'left'; g.fillText(izq.toUpperCase(), 8, 7);
  g.fillStyle = COLOR_GOLPE[der]; g.textAlign = 'right'; g.fillText(der.toUpperCase(), W - 8, 7);
  g.restore();

  lineaV(g, xd, H, { color: 'rgba(255,255,255,0.7)', guiones: [4, 4] });

  const umbral = Math.max(0.005, num(sal.umbral, 0.07));
  const escala = Math.max(0.3, umbral * 3);
  const suelo = H - 12, alto = H - 30;
  g.fillStyle = 'rgba(255,255,255,0.25)';
  g.fillRect(0, suelo, W, 1);
  const yu = suelo - (umbral / escala) * alto;
  g.save();
  g.strokeStyle = AMBAR; g.globalAlpha = 0.8; g.setLineDash([3, 4]); g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, yu); g.lineTo(W, yu); g.stroke();
  g.restore();

  for (const p of personas) {
    const xp = num(p?.xPantalla, NaN);
    if (!Number.isFinite(xp)) continue;
    const px = limitar(xp) * W;
    const el = limitar(num(p.elevacion) / escala, -0.1, 1);
    const py = suelo - el * alto;
    const lado = xp < div ? izq : der;
    g.save();
    if (xp < 0 || xp > 1) g.globalAlpha = 0.45;
    if (p.enAire) { g.shadowColor = COLOR_GOLPE[lado]; g.shadowBlur = 18; }
    g.fillStyle = p.enAire ? COLOR_GOLPE[lado] : colorId(p.id);
    g.beginPath(); g.arc(px, py, p.enAire ? 9 : 6.5, 0, Math.PI * 2); g.fill();
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255,255,255,0.35)';
    g.fillRect(px - 0.5, py + 7, 1, Math.max(0, suelo - py - 7));
    g.font = `700 10px ${FUENTE}`;
    g.textAlign = 'center'; g.textBaseline = 'bottom';
    g.fillStyle = '#fff';
    g.fillText(`#${p.id}`, Math.max(12, Math.min(W - 12, px)), py - 10);
    g.restore();
  }
}

function hexAlfa(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
