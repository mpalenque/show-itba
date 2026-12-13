// Lo que la botonera dibuja en canvas: la cámara del escenario con lo que ve YOLO encima, la
// miniatura de la llamada con las manos, la pista de la ENTRADA (los dos territorios) y la pista de
// los saltos.
//
// Todo en coordenadas normalizadas (x 0 = izquierda → 1 = derecha, y 0 = arriba → 1 = abajo). La
// miniatura de la cámara ya viene espejada si camara.espejo, y las coordenadas de 'vision' también:
// están en el mismo espacio, así que se dibujan directo, sin transformar nada.
//
// Sin brillos ni sombras difusas (como en la pantalla): líneas nítidas y rótulos con fondo sólido.
import { limitar, num, f2 } from './ui.js';

export const COLOR_ELEMENTO = ['#ff6a2a', '#2e8bff', '#c08b4c', '#b9a9ff'];
export const COLOR_GOLPE = { bombo: '#ff8a3d', snare: '#45c3ff', shaker: '#c8f25a' };
const AMBAR = '#f5b544';
const CIAN = '#4fd8c8';
const VIOLETA = '#c28cff';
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

// Los territorios que existen (entró alguien): lado ±1 y una capa de elemento.
export function territoriosActivos(entrada) {
  const lista = Array.isArray(entrada?.territorios) ? entrada.territorios : [];
  return lista.filter(t => t && (t.lado === 1 || t.lado === -1) && /^e[0-3]$/.test(t.capa ?? ''));
}

// El borde visible de un territorio (xVis si la salida lo manda; si no, x).
const bordeVis = t => num(t?.xVis, num(t?.x, t?.lado > 0 ? -0.08 : 1.08));

function etiqueta(g, texto, x, y, { color = '#fff', fondo = 'rgba(0,0,0,0.78)', alinear = 'left', tam = 11, peso = 700 } = {}) {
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

function lineaV(g, x, H, { color = '#fff', ancho = 1.5, guiones = null, y0 = 0, y1 = H } = {}) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = ancho;
  if (guiones) g.setLineDash(guiones);
  g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke();
  g.restore();
}

function lineaH(g, y, x0, x1, { color = '#fff', ancho = 1.5, guiones = null } = {}) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = ancho;
  if (guiones) g.setLineDash(guiones);
  g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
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

// Rayado diagonal dentro de un rectángulo (la zona donde se ven dos cosas a la vez).
function rayado(g, x, y, w, h, color, { paso = 10, grosor = 5 } = {}) {
  if (w <= 0 || h <= 0) return;
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = color;
  g.beginPath();
  for (let k = x - h; k < x + w + paso; k += paso) {
    g.moveTo(k, y + h); g.lineTo(k + grosor, y + h); g.lineTo(k + grosor + h, y); g.lineTo(k + h, y); g.closePath();
  }
  g.fill();
  g.restore();
}

// Dónde se dibuja la ventana de la llamada en la PANTALLA (norm). Si la salida lo manda, ese; si no,
// se calcula como el render: centrada en x, alto `llamada.alto`, ancho según el aspecto del video
// recortado y el de la pantalla.
export function rectLlamada(estado, cfg) {
  const r = estado?.llamada?.rect ?? estado?.render?.rectLlamada;
  if (r && [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite)) return r;
  const ll = cfg?.llamada;
  if (!ll) return null;
  const vw = num(estado?.llamada?.ancho) > 0 ? estado.llamada.ancho : 16;
  const vh = num(estado?.llamada?.alto) > 0 ? estado.llamada.alto : 9;
  const rec = ll.recorte ?? {};
  const aspVideo = (vw * Math.max(0.05, 1 - num(rec.l) - num(rec.r))) / Math.max(1e-6, vh * Math.max(0.05, 1 - num(rec.t) - num(rec.b)));
  const aspPant = (num(estado?.render?.ancho) > 0 ? estado.render.ancho : 16) / Math.max(1, num(estado?.render?.alto) > 0 ? estado.render.alto : 9);
  const alto = limitar(num(ll.alto, 0.78)), cy = num(ll.cy, 0.45);
  const ancho = Math.min(1, alto * aspVideo / aspPant);
  return { x0: 0.5 - ancho / 2, x1: 0.5 + ancho / 2, y0: cy - alto / 2, y1: cy + alto / 2 };
}

// ── Cámara del escenario ─────────────────────────────────────────────────────────────────────────
// d = { img, fresca, espejar, personas, cfg, estado, fijando: 'xIzq'|'xDer'|'yArriba'|'yAbajo'|null, hover: {x, y}|null }
export function dibujarCamara(g, W, H, d) {
  const { img, fresca, espejar, personas = [], cfg, estado, fijando, hover } = d;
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
  const yA = num(cam.yArriba, 0), yB = num(cam.yAbajo, 1);
  const escena = estado?.escena;
  // De la pantalla a la imagen de la cámara (la calibración).
  const xc = v => (xI + v * (xD - xI)) * W;
  const yc = v => (yA + v * (yB - yA)) * H;

  // Lo que queda fuera de la pantalla (fuera de la calibración en x), oscurecido: ahí nadie cuenta.
  const a = limitar(Math.min(xI, xD)), b = limitar(Math.max(xI, xD));
  g.fillStyle = 'rgba(0,0,0,0.55)';
  if (a > 0) g.fillRect(0, 0, a * W, H);
  if (b < 1) g.fillRect(b * W, 0, (1 - b) * W, H);

  // Piso mínimo: las personas con los pies por encima de esta línea no cuentan.
  const piso = num(cam.pisoMin, 0);
  if (piso > 0) {
    g.fillStyle = 'rgba(79,216,200,0.08)';
    g.fillRect(0, 0, W, piso * H);
    lineaH(g, piso * H, 0, W, { color: CIAN, guiones: [6, 4] });
    etiqueta(g, `PISO MÍN ${f2(piso)}`, 6, Math.min(H - 18, piso * H + 3), { color: CIAN });
  }

  // La ventana de la llamada (en la imagen de la cámara): con la llamada abierta y «ignorar» prendido,
  // lo que se ve adentro no cuenta. Si la salida manda las zonas que está filtrando (ya en el espacio de
  // la miniatura), se dibujan ésas, que son las de verdad; si no, la ventana calculada con la
  // calibración. Cerrada, sólo el contorno (sirve para calibrar arriba/abajo).
  // (Una salida que informa las zonas manda: lista vacía = ahora no se ignora nada, aunque la llamada
  // esté abriéndose. Una que no las informa: se deduce de llamada abierta + «ignorar».)
  const informa = Array.isArray(estado?.camara?.zonasIgnoradas);
  const zonas = (informa ? estado.camara.zonasIgnoradas : []).filter(z => z && [z.x0, z.y0, z.x1, z.y1].every(Number.isFinite));
  const rl = rectLlamada(estado, cfg);
  const ventanas = zonas.length
    ? zonas.map(z => ({ x0: z.x0 * W, x1: z.x1 * W, y0: z.y0 * H, y1: z.y1 * H, ignora: true }))
    : rl ? [{ x0: xc(rl.x0), x1: xc(rl.x1), y0: yc(rl.y0), y1: yc(rl.y1), ignora: !informa && !!estado?.llamada?.abierta && cam.ignorarLlamada !== false }] : [];
  for (const v of ventanas) {
    const { x0, x1, y0, y1, ignora } = v;
    const abierta = !!estado?.llamada?.abierta;
    if (ignora) {
      g.save(); g.globalAlpha = 0.28; rayado(g, Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0), VIOLETA, { paso: 12, grosor: 4 }); g.restore();
    }
    g.save();
    g.strokeStyle = VIOLETA; g.lineWidth = ignora ? 2 : 1.25; g.globalAlpha = abierta ? 1 : 0.6;
    if (!ignora) g.setLineDash([5, 4]);
    g.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    g.restore();
    const txt = ignora ? 'ZONA IGNORADA · LLAMADA' : abierta ? 'LLAMADA (NO SE IGNORA)' : 'LLAMADA';
    etiqueta(g, txt, Math.min(x0, x1) + 3, Math.min(y0, y1) + 3, { color: ignora ? '#000' : VIOLETA, fondo: ignora ? VIOLETA : 'rgba(0,0,0,0.72)', tam: 10 });
  }

  // División bombo | snare (llevada a x de cámara con la calibración).
  const div = num(sal.division, 0.5);
  const enSaltos = estado?.saltosActivos === true || ['3', '4', '5'].includes(escena);
  const xDiv = xc(div);
  lineaV(g, xDiv, H, { color: enSaltos ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.3)', guiones: [5, 5], ancho: 1.5 });
  const izq = sal.invertir ? 'SNARE' : 'BOMBO', der = sal.invertir ? 'BOMBO' : 'SNARE';
  const colI = COLOR_GOLPE[izq.toLowerCase()], colD = COLOR_GOLPE[der.toLowerCase()];
  etiqueta(g, `◀ ${izq}`, xDiv - 4, H - 19, { alinear: 'right', color: enSaltos ? colI : 'rgba(255,255,255,0.55)' });
  etiqueta(g, `${der} ▶`, xDiv + 4, H - 19, { color: enSaltos ? colD : 'rgba(255,255,255,0.55)' });

  // Los bordes de los territorios (escena 2), en x de cámara.
  const ts = territoriosActivos(estado?.entrada);
  const capaDe = {};
  for (const t of ts) capaDe[t.cual] = t.capa;
  if (escena === '2' && !estado?.entrada?.mezclado) {
    for (const t of ts) {
      const xv = bordeVis(t);
      if (xv < -0.02 || xv > 1.02) continue;
      const col = colorCapa(t.capa);
      lineaV(g, xc(xv), H, { color: col, ancho: 2.5 });
      etiqueta(g, String(t.cual ?? '?'), xc(xv), 3, { alinear: 'center', color: '#000', fondo: col, peso: 900 });
    }
  }

  // Bordes de la calibración: el rectángulo de la pantalla. Los rótulos de x van del lado de AFUERA de
  // cada línea (fuera de la pantalla no hay nadie que importe); si no hay lugar, etiqueta() los corre.
  lineaV(g, xI * W, H, { color: AMBAR, ancho: 2 });
  lineaV(g, xD * W, H, { color: AMBAR, ancho: 2 });
  if (yA > 0.002) lineaH(g, yA * H, Math.min(xI, xD) * W, Math.max(xI, xD) * W, { color: AMBAR, ancho: 2 });
  if (yB < 0.998) lineaH(g, yB * H, Math.min(xI, xD) * W, Math.max(xI, xD) * W, { color: AMBAR, ancho: 2 });
  etiqueta(g, `IZQ ${f2(xI)}`, xI * W - 3, H - 19, { color: '#000', fondo: AMBAR, alinear: 'right' });
  etiqueta(g, `DER ${f2(xD)}`, xD * W + 3, H - 19, { color: '#000', fondo: AMBAR });
  if (yA > 0.002) etiqueta(g, `ARRIBA ${f2(yA)}`, Math.max(xI, xD) * W + 3, Math.max(0, yA * H - 8), { color: '#000', fondo: AMBAR, tam: 10 });
  if (yB < 0.998) etiqueta(g, `ABAJO ${f2(yB)}`, Math.max(xI, xD) * W + 3, Math.min(H - 34, yB * H - 8), { color: '#000', fondo: AMBAR, tam: 10 });

  // Personas: caja, un punto en el centro con su línea vertical, etiqueta.
  for (const p of personas) {
    const c = p?.caja;
    if (!c || ![c.x0, c.y0, c.x1, c.y1].every(Number.isFinite)) continue;
    const x0 = c.x0 * W, y0 = c.y0 * H, w = (c.x1 - c.x0) * W, hh = (c.y1 - c.y0) * H;
    const col = colorId(p.id);
    const terr = p.territorio === 'A' || p.territorio === 'B' ? p.territorio : null;
    const colT = terr && capaDe[terr] ? colorCapa(capaDe[terr]) : col;
    g.save();
    if (p.enAire) { g.fillStyle = colorId(p.id, 0.22); g.fillRect(x0, y0, w, hh); }
    g.strokeStyle = terr ? colT : col;
    g.lineWidth = terr ? 3.5 : p.enAire ? 3 : 1.6;
    g.strokeRect(x0, y0, w, hh);
    g.restore();

    const cxp = (c.x0 + c.x1) / 2 * W, cyp = (c.y0 + c.y1) / 2 * H;
    g.save();
    g.strokeStyle = colorId(p.id, 0.55); g.lineWidth = 1; g.setLineDash([3, 4]);
    g.beginPath(); g.moveTo(cxp, 0); g.lineTo(cxp, H); g.stroke();
    g.setLineDash([]);
    g.fillStyle = col; g.strokeStyle = '#000'; g.lineWidth = 2;
    g.beginPath(); g.arc(cxp, cyp, 6, 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();

    let texto = `#${p.id} · x ${f2(num(p.xPantalla, NaN))}`;
    if (terr) texto += ` · ${terr}`;
    if (p.enAire) texto += ' · ¡AIRE!';
    const ty = y0 > 20 ? y0 - 18 : y0 + 2;
    const resaltar = p.enAire || terr;
    etiqueta(g, texto, x0, ty, { color: resaltar ? '#000' : '#fff', fondo: resaltar ? (terr ? colT : col) : 'rgba(0,0,0,0.75)' });
  }

  if (!img || !fresca) textoCentrado(g, W, H, img ? 'LA IMAGEN DE LA CÁMARA NO SE ACTUALIZA' : 'SIN IMAGEN DE LA CÁMARA', 'la manda la salida');

  // Modo "fijar borde": la línea sigue al puntero y un cartel dice qué hacer.
  if (fijando) {
    const enX = fijando === 'xIzq' || fijando === 'xDer';
    g.fillStyle = 'rgba(245,181,68,0.10)';
    g.fillRect(0, 0, W, H);
    if (enX && Number.isFinite(hover?.x)) {
      lineaV(g, hover.x * W, H, { color: AMBAR, ancho: 2, guiones: [4, 3] });
      etiqueta(g, f2(hover.x), hover.x * W, H / 2, { alinear: 'center', color: '#000', fondo: AMBAR });
    }
    if (!enX && Number.isFinite(hover?.y)) {
      lineaH(g, hover.y * H, 0, W, { color: AMBAR, ancho: 2, guiones: [4, 3] });
      etiqueta(g, f2(hover.y), W / 2, Math.max(0, hover.y * H - 20), { alinear: 'center', color: '#000', fondo: AMBAR });
    }
    const borde = { xIzq: 'IZQUIERDO', xDer: 'DERECHO', yArriba: 'DE ARRIBA', yAbajo: 'DE ABAJO' }[fijando] ?? '';
    etiqueta(g, `CLICK EN EL BORDE ${borde} DE LA PANTALLA · Esc cancela`,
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
    g.lineWidth = 2.5;
    g.beginPath(); g.arc(m.x * W, m.y * H, Math.max(8, W * 0.035), 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();
  }
  if (!img || !fresca) textoCentrado(g, W, H, img ? 'LA LLAMADA NO SE ACTUALIZA' : 'SIN VIDEO DE LA LLAMADA', 'lo que recibe la salida');
}

// ── Pista de la ENTRADA (escena 2) ───────────────────────────────────────────────────────────────
// La pantalla de izquierda a derecha. Cada territorio, en el color de su elemento, desde el borde por
// donde entró hasta su borde visible; donde se superponen, rayado con los dos colores (la mezcla). Las
// personas como puntos con su id; la que lleva un territorio, con un aro del color de ese elemento y la
// letra del territorio.
// d = { estado, personas, cfg, nombre(capa) }
export function dibujarPistaEntrada(g, W, H, d) {
  const { estado, personas = [], nombre } = d;
  const en = estado?.entrada;
  const base = estado?.base ?? 'negro';
  pintarFondo(g, base, estado?.horizontal, W, H);

  const ts = territoriosActivos(en);
  const region = t => {
    const x = limitar(bordeVis(t));
    return t.lado > 0 ? [0, x] : [x, 1];
  };
  // El 2.º (B) se dibuja encima, como en la pantalla.
  const orden = [...ts].sort((p, q) => (p.cual === 'B') - (q.cual === 'B'));
  for (const t of orden) {
    const [lo, hi] = region(t);
    pintarCapa(g, t.capa, lo * W, 0, (hi - lo) * W, H);
  }

  // Zona mezclada: los dos de lados opuestos que se superponen (o todo, si ya se mezclaron).
  const izq = ts.find(t => t.lado > 0), der = ts.find(t => t.lado < 0);
  let zona = null;
  if (izq && der) {
    const lo = region(der)[0], hi = region(izq)[1];
    if (hi - lo > 0.0005) zona = [lo, hi];
    if (zona) {
      // Abajo el de la izquierda, rayado el de la derecha: se leen los dos.
      pintarCapa(g, izq.capa, zona[0] * W, 0, (zona[1] - zona[0]) * W, H);
      rayado(g, zona[0] * W, 0, (zona[1] - zona[0]) * W, H, gradiente(g, colorCapa(der.capa), H));
    }
  }

  // Bordes visibles: líneas finas blancas (una sola si coinciden).
  const xs = [];
  for (const t of ts) {
    const xv = bordeVis(t);
    if (xv < 0 || xv > 1) continue;
    if (xs.some(x => Math.abs(x - xv) * W < 1.5)) continue;
    xs.push(xv);
    lineaV(g, Math.round(xv * W) + 0.5, H, { color: '#fff', ancho: 1.5 });
  }

  // Rótulos de cada territorio (si entran) y de la mezcla.
  g.save();
  const tam = W < 360 ? 10 : 11;
  for (const t of ts) {
    const [lo, hi] = region(t);
    const txt = `${t.cual ?? '?'} · ${(nombre?.(t.capa) ?? t.capa).toUpperCase()}`;
    g.font = `800 ${tam}px ${FUENTE}`;
    const ancho = g.measureText(txt).width + 8;
    const lugar = (zona ? (t.lado > 0 ? zona[0] : 1 - zona[1]) : hi - lo) * W;
    if (lugar >= ancho + 10 || (en?.mezclado && W > 240)) {
      etiqueta(g, txt, t.lado > 0 ? 5 : W - 5, 5, { alinear: t.lado > 0 ? 'left' : 'right', tam, peso: 800 });
    }
  }
  if (zona && (zona[1] - zona[0]) * W > 64) {
    etiqueta(g, en?.mezclado ? 'MEZCLADOS' : 'MEZCLA', (zona[0] + zona[1]) / 2 * W, H - 21, { alinear: 'center', tam, peso: 800 });
  }
  g.restore();

  // Un territorio activo todavía afuera (entrando): una flecha de su color en el borde.
  for (const t of ts) {
    const xv = bordeVis(t);
    const afuera = t.lado > 0 ? xv <= 0 : xv >= 1;
    if (!afuera) continue;
    etiqueta(g, t.lado > 0 ? `▶ ${t.cual}` : `${t.cual} ◀`, t.lado > 0 ? 4 : W - 4, H / 2 - 9,
      { alinear: t.lado > 0 ? 'left' : 'right', color: '#000', fondo: colorCapa(t.capa), peso: 900 });
  }

  // Personas.
  const sigue = {};
  for (const t of ts) if (t.modo === 'persona' && t.id != null) sigue[t.id] = t;
  const py = H * 0.66;
  for (const p of personas) {
    const xp = num(p?.xPantalla, NaN);
    if (!Number.isFinite(xp)) continue;
    const fuera = xp < 0 || xp > 1;
    const px = limitar(xp) * W;
    const t = sigue[p.id] ?? ts.find(x => x.cual === p.territorio) ?? null;
    g.save();
    g.globalAlpha = fuera ? 0.5 : 1;
    if (t) {
      g.fillStyle = '#000';
      g.beginPath(); g.arc(px, py, 11, 0, Math.PI * 2); g.fill();
      g.strokeStyle = colorCapa(t.capa); g.lineWidth = 3;
      g.beginPath(); g.arc(px, py, 10, 0, Math.PI * 2); g.stroke();
    }
    g.fillStyle = colorId(p.id);
    g.strokeStyle = '#000'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(px, py, t ? 6 : 5.5, 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();
    etiqueta(g, t ? `#${p.id} · ${t.cual}` : `#${p.id}`, px, py + 13, { alinear: 'center', tam: 10, color: t ? '#000' : '#fff', fondo: t ? colorCapa(t.capa) : 'rgba(0,0,0,0.78)' });
  }

  if (!estado) textoCentrado(g, W, H, 'SIN DATOS DE LA SALIDA');
  else if (!ts.length && !personas.length) textoCentrado(g, W, H, estado.escena === '2' ? 'ESPERANDO QUE ENTRE ALGUIEN' : 'SIN TERRITORIOS');
}

// Fondo de la pista: la capa base (negro con una trama tenue, o la línea horizontal si todavía está).
function pintarFondo(g, base, hor, W, H) {
  if (base === 'horizontal') {
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const des = limitar(num(hor?.despliegue, 1));
    const y = (1 - limitar(num(hor?.altura, 0.5))) * H;
    g.fillStyle = '#fff'; g.fillRect(W * (0.5 - des / 2), Math.round(y) - 1, W * des, 2);
    return;
  }
  if (/^e[0-3]$/.test(base ?? '')) { pintarCapa(g, base, 0, 0, W, H); return; }
  g.fillStyle = '#060607'; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,0.045)';
  for (let i = 0; i < W; i += 12) g.fillRect(i, 0, 1, H);
}

function gradiente(g, c, H) {
  const gr = g.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0, c);
  gr.addColorStop(1, mezclarNegro(c, 0.55));
  return gr;
}

function pintarCapa(g, capa, x, y, w, h) {
  if (w <= 0) return;
  if (!/^e[0-3]$/.test(capa ?? '')) {
    g.fillStyle = '#060607'; g.fillRect(x, y, w, h);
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
    g.fillStyle = p.enAire ? COLOR_GOLPE[lado] : colorId(p.id);
    g.beginPath(); g.arc(px, py, p.enAire ? 9 : 6.5, 0, Math.PI * 2); g.fill();
    if (p.enAire) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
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
