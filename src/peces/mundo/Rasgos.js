// RASGOS DE UN DIBUJO: lo que se puede medir de los trazos para decidir qué bicho es.
//
// Todo se mide sobre los trazos REMUESTREADOS a paso parejo y suavizados (no sobre los puntos
// crudos del iPad, que vienen a la velocidad del dedo): así un trazo lento con temblor y uno
// rápido dan los mismos números. Las tolerancias son para dibujos torpes: un lazo que no llega a
// cerrar o se pasa, una esquina redondeada, un tentáculo dibujado de afuera hacia adentro.

const TAU = Math.PI * 2;

function largo(pts) {
  let L = 0;
  for (let i = 3; i < pts.length; i += 3) L += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2]);
  return L;
}

// Remuestreo a paso h (x, y solamente) + dos pasadas de suavizado: quita el temblor del dedo
// para medir curvatura sin que cada vibración cuente como esquina.
function parejo(pts, h) {
  const n = pts.length / 3;
  const out = [pts[0], pts[1]];
  let resto = 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[i * 3 - 3], ay = pts[i * 3 - 2], bx = pts[i * 3], by = pts[i * 3 + 1];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg === 0) continue;
    let d = h - resto;
    while (d <= seg) { const f = d / seg; out.push(ax + (bx - ax) * f, ay + (by - ay) * f); d += h; }
    resto = seg - (d - h);
  }
  const k = out.length - 2;
  if (Math.hypot(pts[(n - 1) * 3] - out[k], pts[(n - 1) * 3 + 1] - out[k + 1]) > h * 0.35) out.push(pts[(n - 1) * 3], pts[(n - 1) * 3 + 1]);
  const m = out.length / 2;
  if (m >= 5) {
    for (let pasada = 0; pasada < 2; pasada++) {
      const t = out.slice();
      for (let i = 1; i < m - 1; i++) for (let c = 0; c < 2; c++) out[i * 2 + c] = 0.25 * t[i * 2 - 2 + c] + 0.5 * t[i * 2 + c] + 0.25 * t[i * 2 + 2 + c];
    }
  }
  return out;
}

const angulo = (ax, ay, bx, by) => Math.atan2(ax * by - ay * bx, ax * bx + ay * by);

// Rasgos de UN trazo (ya parejo, [x, y, ...]).
function rasgosTrazo(p, h, cx, cy, ventana = 0.03) {
  const n = p.length / 2;
  let L = 0;
  for (let i = 1; i < n; i++) L += Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
  const x0 = p[0], y0 = p[1], x1 = p[(n - 1) * 2], y1 = p[(n - 1) * 2 + 1];
  const hueco = Math.hypot(x1 - x0, y1 - y0);
  // CERRADO: los extremos quedan cerca en relación al TAMAÑO del trazo (diagonal de su caja), no a
  // su largo: con el largo, una espiral larga tenía las puntas "cerca" y pasaba por lazo. Tolera el
  // lazo que no llega (20 % de la diagonal) y el que se pasa: el final cae cerca de algún punto del
  // primer 20 % del trazo.
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (let i = 0; i < n; i++) { minx = Math.min(minx, p[i * 2]); maxx = Math.max(maxx, p[i * 2]); miny = Math.min(miny, p[i * 2 + 1]); maxy = Math.max(maxy, p[i * 2 + 1]); }
  const diag = Math.hypot(maxx - minx, maxy - miny);
  const tol = Math.max(0.2 * diag, 0.03);
  let pasa = false;
  for (let i = 0; i < Math.floor(n * 0.2) && !pasa; i++) if (Math.hypot(x1 - p[i * 2], y1 - p[i * 2 + 1]) < tol * 0.6) pasa = true;
  for (let i = n - 1; i > n * 0.8 && !pasa; i--) if (Math.hypot(x0 - p[i * 2], y0 - p[i * 2 + 1]) < tol * 0.6) pasa = true;
  let areaC = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; areaC += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
  // Y que encierre algo: una raya repasada de ida y vuelta tiene las puntas juntas pero área cero.
  const cerrado = L > 0.12 && L > 1.8 * diag && (hueco < tol || pasa) && Math.abs(areaC) / 2 > 0.05 * diag * diag;

  // Curvatura: giro entre tangentes separadas ±k puntos (`ventana` de trazo, proporcional al dibujo). Se suma con signo para el
  // ENROLLAMIENTO (espiral: muchas vueltas en el mismo sentido) y en valor absoluto para las ESQUINAS.
  const k = Math.max(1, Math.round(ventana / h));
  let giro = 0, giroAbs = 0, esquinas = 0, enEsquina = false;
  const giros = [];
  for (let i = k; i < n - k; i++) {
    const ax = p[i * 2] - p[(i - k) * 2], ay = p[i * 2 + 1] - p[(i - k) * 2 + 1];
    const bx = p[(i + k) * 2] - p[i * 2], by = p[(i + k) * 2 + 1] - p[i * 2 + 1];
    if (Math.hypot(ax, ay) < 1e-6 || Math.hypot(bx, by) < 1e-6) continue;
    const g = angulo(ax, ay, bx, by);
    giros.push(g);
    // Una esquina es un giro de más de 60° en ~6 cm de trazo; se cuenta una vez por esquina.
    if (Math.abs(g) > 1.05) { if (!enEsquina) esquinas++; enEsquina = true; } else if (Math.abs(g) < 0.6) enEsquina = false;
  }
  // El giro total se mide entre tangentes consecutivas (no ventanas), para no contar dos veces.
  for (let i = 2; i < n; i++) {
    const ax = p[i * 2 - 2] - p[i * 2 - 4], ay = p[i * 2 - 1] - p[i * 2 - 3];
    const bx = p[i * 2] - p[i * 2 - 2], by = p[i * 2 + 1] - p[i * 2 - 1];
    if (Math.hypot(ax, ay) < 1e-7 || Math.hypot(bx, by) < 1e-7) continue;
    const g = angulo(ax, ay, bx, by);
    giro += g; giroAbs += Math.abs(g);
  }
  // PUNTAS: giros de más de 115° (una púa, la punta de una aleta, un diente). Máximo local, lejos
  // de los extremos de un trazo abierto (el gancho al levantar el dedo no cuenta) y, en un trazo
  // cerrado, sólo las convexas: el pico del medio de un corazón es cóncavo y no es una púa.
  let puntas = 0;
  {
    const sentido = Math.sign(giro) || 1;
    const lejos = Math.round(k * 1.5);
    for (let j = 0; j < giros.length; j++) {
      const g = giros[j], i = j + k;
      if (Math.abs(g) < 1.9) continue;
      let max = true;
      for (let q = Math.max(0, j - k); q <= Math.min(giros.length - 1, j + k); q++) if (Math.abs(giros[q]) > Math.abs(g)) { max = false; break; }
      if (!max) continue;
      if (!cerrado && (i < lejos || i > n - 1 - lejos)) continue;
      if (cerrado && Math.sign(g) !== sentido) continue;
      puntas++;
      j += k;   // una sola por púa
    }
  }
  // Zigzag: cambios de signo de curvatura fuerte (dientes, púas en serie).
  // Un lóbulo cuenta sólo si el giro fuerte dura al menos dos muestras seguidas: un tic del lápiz
  // en un pez chico ya no lo vuelve depredador.
  let zig = 0, signo = 0, racha = 0, sRacha = 0;
  for (const g of giros) {
    // 70°: las ondas suaves de un gusano no cuentan como dientes; un serrucho sí.
    if (Math.abs(g) < 1.2) { racha = 0; continue; }
    const s = Math.sign(g);
    racha = s === sRacha ? racha + 1 : 1;
    sRacha = s;
    if (racha === 2) { if (signo && s !== signo) zig++; signo = s; }
  }

  // Área encerrada (fórmula del cordón; si no cierra, se cierra con una recta: sirve igual para
  // saber si "rodea" algo).
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
  }
  area = Math.abs(area) / 2;
  const compacidad = cerrado ? Math.min(1, (4 * Math.PI * area) / (L * L)) : 0;   // 1 = círculo

  // Radialidad: cuánto se aleja del centro del organismo por unidad de largo (tentáculo = 1).
  const d0 = Math.hypot(x0 - cx, y0 - cy), d1 = Math.hypot(x1 - cx, y1 - cy);
  const radial = Math.min(1, Math.abs(d1 - d0) / Math.max(L, 1e-6) * 1.5);
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += p[i * 2]; my += p[i * 2 + 1]; }
  // Espiral: una punta adentro y la otra afuera (respecto del centro del propio trazo).
  const e0 = Math.hypot(x0 - mx / n, y0 - my / n), e1 = Math.hypot(x1 - mx / n, y1 - my / n);
  const razonExtremos = Math.max(e0, e1) / Math.max(Math.min(e0, e1), 0.01);
  return {
    razonExtremos,
    largo: L, cerrado, hueco, area, compacidad, radial, puntas,
    vueltas: Math.abs(giro) / TAU, giroAbs, esquinas, zigzag: zig,
    centro: [mx / n, my / n], dIni: d0, dFin: d1, n,
  };
}

// Punto adentro de un lazo (par/impar de cruces).
function adentro(x, y, p) {
  const n = p.length / 2;
  let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], yi = p[i * 2 + 1], xj = p[j * 2], yj = p[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// trazos: arrays [x, y, p, ...] en coordenadas del mundo (como los recibe Organismo).
export function medirRasgos(trazos) {
  let total = 0;
  for (const t of trazos) total += largo(t);
  const h = Math.min(Math.max(total / 600, 0.005), 0.02);
  const lineas = [], puntos = [];
  for (const t of trazos) {
    if (t.length < 3) continue;
    if (largo(t) < Math.max(h * 1.5, 0.02)) {
      let sx = 0, sy = 0; const m = t.length / 3;
      for (let i = 0; i < t.length; i += 3) { sx += t[i]; sy += t[i + 1]; }
      puntos.push([sx / m, sy / m]);
    } else lineas.push(parejo(t, h));
  }
  // Centro y dispersión sobre TODOS los puntos parejos (y los puntos sueltos con peso de un punto).
  let cx = 0, cy = 0, N = 0;
  for (const p of lineas) for (let i = 0; i < p.length; i += 2) { cx += p[i]; cy += p[i + 1]; N++; }
  for (const [x, y] of puntos) { cx += x; cy += y; N++; }
  if (!N) return null;
  cx /= N; cy /= N;
  let sxx = 0, syy = 0, sxy = 0, R = 0;
  const acumular = (x, y) => { const dx = x - cx, dy = y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; R = Math.max(R, Math.hypot(dx, dy)); };
  for (const p of lineas) for (let i = 0; i < p.length; i += 2) acumular(p[i], p[i + 1]);
  for (const [x, y] of puntos) acumular(x, y);
  sxx /= N; syy /= N; sxy /= N;
  // Eje principal (PCA 2×2): λ1 ≥ λ2 y la dirección del mayor.
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(tr / 2 - disc, 1e-9);
  const ejeAng = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const elongacion = Math.sqrt(l1 / l2);

  // Ventana de curvatura proporcional al dibujo: 6 % del radio de giro (entre 3 pasos y 6 cm). Con
  // una fija de 3 cm los dientes chicos y las esquinas de un dibujo chico quedaban redondeados.
  const RgPrev = Math.sqrt(Math.max(sxx + syy, 1e-9));
  const ventana = Math.min(Math.max(0.06 * RgPrev, 3 * h), 0.06);
  const rt = lineas.map(p => rasgosTrazo(p, h, cx, cy, ventana));
  const cerrados = rt.filter(r => r.cerrado);
  // Tentáculos: trazos abiertos que salen hacia afuera y son largos respecto del cuerpo.
  const tentaculos = rt.filter(r => !r.cerrado && r.radial > 0.55 && r.largo > 0.3 * R);
  const largoTotal = rt.reduce((s, r) => s + r.largo, 0);
  const esquinas = rt.reduce((s, r) => s + r.esquinas, 0);
  const zigzag = rt.reduce((s, r) => s + r.zigzag, 0);
  const mayor = rt.reduce((a, r) => (!a || r.largo > a.largo ? r : a), null);
  // Puntos sueltos adentro de algún lazo cerrado (núcleo de una célula, ojo de un pez).
  let puntosAdentro = 0;
  for (const [x, y] of puntos) if (lineas.some((p, i) => rt[i].cerrado && adentro(x, y, p))) puntosAdentro++;

  // APÉNDICES: trazos abiertos con UNA punta pegada al resto del dibujo y la otra suelta (tentáculos,
  // brazos, patas, rayos, aletas). La radialidad sola fallaba con las medusas: el centro del dibujo
  // cae entre los tentáculos y los de afuera no "se alejan del centro". Pegado = a menos de
  // max(5 cm, 12 % de R) de otro trazo; suelto = a más de 25 % de R de todos los demás.
  const pegue = Math.max(0.05, 0.12 * R);
  const distA = (x, y, salvo) => {
    let d = Infinity;
    lineas.forEach((p, j) => {
      if (j === salvo) return;
      for (let i = 0; i < p.length; i += 2) d = Math.min(d, Math.hypot(p[i] - x, p[i + 1] - y));
    });
    for (const [px, py] of puntos) d = Math.min(d, Math.hypot(px - x, py - y) + pegue * 0.5);
    return d;
  };
  const apendices = [];
  lineas.forEach((p, i) => {
    if (rt[i].cerrado || lineas.length < 2) return;
    const n = p.length / 2;
    const a = [p[0], p[1]], b = [p[(n - 1) * 2], p[(n - 1) * 2 + 1]];
    const da = distA(a[0], a[1], i), db = distA(b[0], b[1], i);
    const [raiz, punta, dr, dp] = da <= db ? [a, b, da, db] : [b, a, db, da];
    if (dr < pegue && dp > 0.25 * R) {
      const dx = punta[0] - raiz[0], dy = punta[1] - raiz[1], l = Math.hypot(dx, dy) || 1;
      apendices.push({ i, dir: [dx / l, dy / l], largo: rt[i].largo });
    }
  });
  // HEBRAS: trazos abiertos, largos y casi derechos que no tocan nada (la medusa dibujada como "∩"
  // con rayas abajo: los tentáculos cuelgan de la boca abierta de la campana, no de una línea).
  // Se orientan desde la punta más cercana al resto del dibujo hacia la más lejana.
  if (lineas.length >= 3) {
    let ox = 0, oy = 0, on = 0;
    lineas.forEach((p, i) => { if (!apendices.some(a => a.i === i)) for (let k = 0; k < p.length; k += 2) { ox += p[k]; oy += p[k + 1]; on++; } });
    lineas.forEach((p, i) => {
      const r = rt[i];
      if (r.cerrado || apendices.some(a => a.i === i) || r.vueltas > 0.4 || r.largo < 0.3 * R || r === mayor) return;
      const n = p.length / 2;
      // Centro de los OTROS trazos (sin este).
      let qx = ox, qy = oy, qn = on;
      for (let k = 0; k < p.length; k += 2) { qx -= p[k]; qy -= p[k + 1]; qn--; }
      if (qn <= 0) return;
      qx /= qn; qy /= qn;
      const a = [p[0], p[1]], b = [p[(n - 1) * 2], p[(n - 1) * 2 + 1]];
      const [raiz, punta] = Math.hypot(a[0] - qx, a[1] - qy) <= Math.hypot(b[0] - qx, b[1] - qy) ? [a, b] : [b, a];
      const dx = punta[0] - raiz[0], dy = punta[1] - raiz[1], l = Math.hypot(dx, dy) || 1;
      apendices.push({ i, dir: [dx / l, dy / l], largo: r.largo, hebra: true });
    });
  }
  // Coherencia de las direcciones: 1 = todos para el mismo lado (cuelgan, como en una medusa);
  // ~0 = salen para todos lados (estrella, sol, erizo).
  let sdx = 0, sdy = 0;
  for (const ap of apendices) { sdx += ap.dir[0]; sdy += ap.dir[1]; }
  const coherencia = apendices.length ? Math.hypot(sdx, sdy) / apendices.length : 0;

  const Rg = Math.sqrt(Math.max(sxx + syy, 1e-9));
  return {
    centro: [cx, cy], R, Rg, h, largoTotal,
    // Tinta por vuelta de radio: un círculo da 1, una estrella de rayos ~2, un ovillo/garabato > 3.
    densidad: largoTotal / (2 * Math.PI * Rg),
    puntas: rt.reduce((s, r) => s + r.puntas, 0),
    lineas, puntosSueltos: puntos,
    trazos: rt.length, puntos: puntos.length, puntosAdentro,
    cerrados: cerrados.length, tentaculos: tentaculos.length,
    elongacion, ejeAng,
    esquinas, zigzag,
    // Esquinas por unidad de largo: "anguloso" sin depender del tamaño del dibujo.
    filo: esquinas / Math.max(largoTotal, 1e-6),
    vueltasMax: rt.reduce((m, r) => Math.max(m, r.vueltas), 0),
    compacidadMax: cerrados.reduce((m, r) => Math.max(m, r.compacidad), 0),
    fraccionCerrada: cerrados.reduce((s, r) => s + r.largo, 0) / Math.max(largoTotal, 1e-6),
    fraccionTentaculos: tentaculos.reduce((s, r) => s + r.largo, 0) / Math.max(largoTotal, 1e-6),
    mayorCerrado: !!mayor?.cerrado,
    apendices: apendices.length,
    apendicesDir: apendices.length ? [sdx / apendices.length, sdy / apendices.length] : [0, 0],
    coherencia,
    fraccionApendices: apendices.reduce((s, a) => s + a.largo, 0) / Math.max(largoTotal, 1e-6),
    porTrazo: rt,
  };
}
