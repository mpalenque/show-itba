import { CONFIG } from '../config.js';

// QUÉ BICHO ES UN DIBUJO. Reglas en orden (gana la primera), pensadas para que el público las
// aprenda solo mirando:
//   puntitos sueltos → plancton · ovillo/garabato → ameba · con PUNTAS → depredador ·
//   espiral → caracol · rayas que cuelgan o salen → medusa · cerrado y redondo → ameba ·
//   alargado con cuerpo → pez · línea alargada → gusano.
// Los umbrales están medidos sobre dibujos de prueba (tools/clasificar.mjs los recorre).
export function clasificar(r) {
  if (!r) return 'plancton';
  if (r.trazos === 0 || (r.largoTotal < 0.1 && r.R < 0.06)) return 'plancton';
  // Un garabato enredado (mucha tinta en poco radio) es una ameba, no un depredador: si no, cada
  // garabato de un chico sería una invasión de depredadores.
  if (r.densidad >= 3 && r.trazos <= 2) return 'ameba';
  // Un pez común ya tiene 2–3 puntas (las de la cola, a veces la nariz): depredador es con DIENTES
  // (zigzag) o con muchas púas. Con muchos trazos (un cardumen dibujado de una vez) las puntas de
  // cada pececito se suman: ahí sólo cuentan los dientes.
  if (r.zigzag >= 3 || (r.trazos <= 3 && (r.puntas >= 5 || (r.puntas >= 4 && r.zigzag >= 1)))) return 'depredador';
  if (r.porTrazo.some(t => !t.cerrado && t.vueltas >= 1.2 && t.razonExtremos >= 2.5 && t.largo >= 0.35 * r.largoTotal)) return 'caracol';
  // Medusa: rayas que cuelgan o salen, y que son buena parte del dibujo (una ballena con dos aletas no).
  if (r.apendices >= 3 && r.fraccionApendices >= 0.3) return 'medusa';
  // Varios cuerpos cerrados dibujados juntos (un cardumen de una vez): pez.
  if (r.cerrados >= 3 && r.fraccionCerrada >= 0.6) return 'pez';
  if (r.fraccionCerrada >= 0.5 && r.elongacion < 1.5) return 'ameba';
  if (r.elongacion >= 1.5 && (r.fraccionCerrada >= 0.35 || r.trazos >= 2)) return 'pez';
  // Una sola línea alargada: gusano si es más o menos derecha; si se enrula (el pez "alfa"), pez.
  if (r.elongacion >= 1.7) return r.vueltasMax >= 0.6 && r.trazos === 1 ? 'pez' : 'gusano';
  if (r.apendices >= 3) return 'medusa';
  // Lo que queda: forma más o menos redonda sin tentáculos (un corazón de dos trazos, una X) → ameba;
  // con un par de rayas largas, medusa.
  return r.apendices >= 2 && r.fraccionApendices >= 0.4 ? 'medusa' : 'ameba';
}

// HACIA DÓNDE ESTÁ LA CABEZA (vector unitario en el marco del dibujo). `pantalla` es el centro de la
// pantalla relativo al dibujo: si no hay forma de saberlo, la cabeza mira hacia allá (no arranca
// nadando contra la pared).
export function cabeza(especie, r, pantalla = [0, 0]) {
  if (!r) return [0, 1];
  if (especie === 'medusa') {
    // La campana adelante y los tentáculos atrás: al revés de hacia donde cuelgan.
    const [dx, dy] = r.apendicesDir, l = Math.hypot(dx, dy);
    return l >= 0.35 ? [-dx / l, -dy / l] : [0, 1];
  }
  // Depredador redondo: la boca es el lado de los dientes (o del ojo).
  if (especie === 'depredador' && r.elongacion < 1.4) {
    let dx = 0, dy = 0;
    for (const t of r.porTrazo) if (t.zigzag > 0) { dx += t.zigzag * (t.centro[0] - r.centro[0]); dy += t.zigzag * (t.centro[1] - r.centro[1]); }
    if (Math.hypot(dx, dy) < 1e-4) for (const [x, y] of r.puntosSueltos) { dx += x - r.centro[0]; dy += y - r.centro[1]; }
    const l = Math.hypot(dx, dy);
    return l > 1e-4 ? [dx / l, dy / l] : [0, 1];
  }
  if (!['pez', 'gusano', 'depredador'].includes(especie) || r.elongacion < 1.4) return [0, 1];
  // Alargados: se puntúan los dos extremos del eje principal.
  const u = [Math.cos(r.ejeAng), Math.sin(r.ejeAng)], v = [-u[1], u[0]];
  const [cx, cy] = r.centro;
  let maxA = 0, minA = 0;
  for (const p of r.lineas) for (let i = 0; i < p.length; i += 2) {
    const a = (p[i] - cx) * u[0] + (p[i + 1] - cy) * u[1];
    maxA = Math.max(maxA, a); minA = Math.min(minA, a);
  }
  const semi = Math.max((maxA - minA) / 2, 1e-6);
  const ancho = lado => {
    // Dispersión perpendicular en el 15 % extremo de ese lado: la cola se abre en abanico.
    let s = 0, s2 = 0, n = 0;
    const borde = lado > 0 ? maxA - 0.3 * semi : minA + 0.3 * semi;
    for (const p of r.lineas) for (let i = 0; i < p.length; i += 2) {
      const a = (p[i] - cx) * u[0] + (p[i + 1] - cy) * u[1];
      if (lado > 0 ? a < borde : a > borde) continue;
      const b = (p[i] - cx) * v[0] + (p[i + 1] - cy) * v[1];
      s += b; s2 += b * b; n++;
    }
    return n ? Math.sqrt(Math.max(s2 / n - (s / n) ** 2, 0)) : 0;
  };
  const wMas = ancho(1), wMenos = ancho(-1), wMax = Math.max(wMas, wMenos, 1e-6);
  let sMas = 1.5 * (wMenos - wMas) / wMax, sMenos = 1.5 * (wMas - wMenos) / wMax;
  // EL OJO MARCA LA CABEZA: un punto suelto lejos del centro, del lado de ese extremo.
  for (const [x, y] of r.puntosSueltos) {
    const a = (x - cx) * u[0] + (y - cy) * u[1];
    if (Math.abs(a) < 0.3 * semi) continue;
    if (a > 0) sMas += 3; else sMenos += 3;
  }
  if (Math.abs(sMas - sMenos) < 0.5) {
    const a = pantalla[0] * u[0] + pantalla[1] * u[1];
    return a >= 0 ? u : [-u[0], -u[1]];
  }
  return sMas > sMenos ? u : [-u[0], -u[1]];
}

// Un color propio para cada individuo: el par de la especie con el tono corrido apenas.
export function coloresDe(especie, azar = Math.random) {
  const [a, b] = CONFIG.especies[especie]?.paleta ?? CONFIG.paleta[0];
  const j = () => (azar() - 0.5) * 0.08;
  const c = (x, d) => Math.min(1, Math.max(0, x + d));
  const d1 = j(), d2 = j(), d3 = j();
  return [[c(a[0], d1), c(a[1], d2), c(a[2], d3)], [c(b[0], d1), c(b[1], d2), c(b[2], d3)]];
}

export const hex = ([r, g, b]) => '#' + [r, g, b].map(x => Math.round(Math.min(1, x) * 255).toString(16).padStart(2, '0')).join('');

// SEPARAR EN INDIVIDUOS: un dibujo con varios cuerpos (tres peces, un pez y una medusa) son varios
// bichos. Dos trazos van juntos si se tocan (a menos de max(3 cm, 15 % del más chico)) o si el centro
// del más chico cae adentro del más grande (su caja, agrandada un 15 %) y cerca de su centro: así el
// ojo, la boca o los tentáculos sueltos quedan con su cuerpo, pero una línea larga (el fondo, un
// alga) no se traga todo lo que tiene alrededor.
// CUERPOS: grupos con algún trazo cerrado, salvo los chicos pegados a uno mayor (una cola apenas
// despegada, burbujas), y grupos abiertos que están lejos de todo (dos gusanos en puntas opuestas).
// Con dos o más cuerpos, cada uno nace aparte (hasta 6) y lo demás se pega al cuerpo más cercano.
// Sólo toques lejos entre sí: cada grupo es un plancton aparte.
export function separarIndividuos(trazos, medir) {
  const n = trazos.length;
  if (n < 2) return [trazos];
  const info = trazos.map(t => {
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (let i = 0; i < t.length; i += 3) {
      minx = Math.min(minx, t[i]); maxx = Math.max(maxx, t[i]); miny = Math.min(miny, t[i + 1]); maxy = Math.max(maxy, t[i + 1]);
    }
    // Hasta 60 puntos por trazo para medir distancias (O(n²) sobre trazos, con filtro por caja).
    const paso = Math.max(1, Math.floor(t.length / 3 / 60)) * 3;
    const muestra = [];
    for (let i = 0; i < t.length; i += paso) muestra.push(t[i], t[i + 1]);
    return { minx, maxx, miny, maxy, c: [(minx + maxx) / 2, (miny + maxy) / 2],
      R: Math.max(Math.hypot(maxx - minx, maxy - miny) / 2, 0.005), muestra };
  });
  const cerca = (A, B, lim) => {
    if (A.minx - lim > B.maxx || B.minx - lim > A.maxx || A.miny - lim > B.maxy || B.miny - lim > A.maxy) return false;
    const l2 = lim * lim;
    for (let i = 0; i < A.muestra.length; i += 2) {
      for (let j = 0; j < B.muestra.length; j += 2) {
        const dx = A.muestra[i] - B.muestra[j], dy = A.muestra[i + 1] - B.muestra[j + 1];
        if (dx * dx + dy * dy < l2) return true;
      }
    }
    return false;
  };
  const padre = trazos.map((_, i) => i);
  const raiz = i => (padre[i] === i ? i : (padre[i] = raiz(padre[i])));
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const A = info[a], B = info[b];
    const [G, Ch] = A.R >= B.R ? [A, B] : [B, A];
    const m = 0.15 * G.R;
    let juntos = Math.hypot(A.c[0] - B.c[0], A.c[1] - B.c[1]) < 0.8 * G.R
      && Ch.c[0] > G.minx - m && Ch.c[0] < G.maxx + m && Ch.c[1] > G.miny - m && Ch.c[1] < G.maxy + m;
    if (!juntos) juntos = cerca(A, B, Math.max(0.03, 0.15 * Math.min(A.R, B.R)));
    if (juntos) padre[raiz(a)] = raiz(b);
  }
  const grupos = new Map();
  trazos.forEach((t, i) => { const r = raiz(i); if (!grupos.has(r)) grupos.set(r, []); grupos.get(r).push(i); });
  const lista = [...grupos.values()];
  if (lista.length < 2) return [trazos];
  const rasgos = lista.map(g => medir(g.map(i => trazos[i])));
  // Sólo puntitos (o rayitas mínimas): cada grupo es un plancton.
  if (rasgos.every(r => !r || clasificar(r) === 'plancton')) return lista.slice(0, 8).map(g => g.map(i => trazos[i]));
  // Caja de cada grupo.
  const caja = lista.map(g => {
    const b = { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity, muestra: [] };
    for (const i of g) {
      const t = info[i];
      b.minx = Math.min(b.minx, t.minx); b.maxx = Math.max(b.maxx, t.maxx);
      b.miny = Math.min(b.miny, t.miny); b.maxy = Math.max(b.maxy, t.maxy);
      b.muestra.push(...t.muestra);
    }
    b.c = [(b.minx + b.maxx) / 2, (b.miny + b.maxy) / 2];
    b.R = Math.max(Math.hypot(b.maxx - b.minx, b.maxy - b.miny) / 2, 0.005);
    return b;
  });
  const tinta = rasgos.map(r => r?.largoTotal ?? 0);
  const maxTinta = Math.max(...tinta);
  // Segundo nivel: ZONAS. Grupos a menos de max(20 cm, mitad del más chico) forman una zona (los
  // tentáculos sueltos de una medusa se encadenan con su campana; un pez y una medusa dibujados lejos
  // quedan en zonas distintas).
  const pz = lista.map((_, k) => k);
  const rz = k => (pz[k] === k ? k : (pz[k] = rz(pz[k])));
  for (let a = 0; a < lista.length; a++) for (let b = a + 1; b < lista.length; b++) {
    if (cerca(caja[a], caja[b], Math.max(0.2, 0.5 * Math.min(caja[a].R, caja[b].R)))) pz[rz(a)] = rz(b);
  }
  const zonas = new Map();
  lista.forEach((_, k) => { const r = rz(k); if (!zonas.has(r)) zonas.set(r, []); zonas.get(r).push(k); });
  const dist = (a, b) => Math.hypot(caja[a].c[0] - caja[b].c[0], caja[a].c[1] - caja[b].c[1]);
  // Cuerpos: en cada zona, los grupos con lazo cerrado que no son un lazo chico pegado a otro mayor
  // (cola despegada, burbujas). Una zona sin lazos es UN cuerpo si tiene tinta de bicho.
  const cuerpos = [];   // { nucleo: [grupos], tinta }
  for (const zona of zonas.values()) {
    const lazos = zona.filter(k => rasgos[k] && rasgos[k].cerrados > 0);
    const propios = lazos.filter(k => caja[k].R >= 0.035 && !lazos.some(j => j !== k
      && caja[k].R < 0.5 * caja[j].R && dist(k, j) < 2.2 * caja[j].R));
    if (propios.length) for (const k of propios) cuerpos.push({ nucleo: [k], zona, tinta: tinta[k] });
    else {
      const t = zona.reduce((s, k) => s + tinta[k], 0);
      if (t >= 0.3 * maxTinta && zona.some(k => rasgos[k] && rasgos[k].trazos > 0)) cuerpos.push({ nucleo: [...zona], zona, tinta: t });
    }
  }
  if (cuerpos.length < 2) return [trazos];
  // Hasta 6: los de más tinta. Lo demás se pega al cuerpo más cercano (primero dentro de su zona).
  cuerpos.sort((a, b) => b.tinta - a.tinta);
  const elegidos = cuerpos.slice(0, 6);
  const usado = new Set(elegidos.flatMap(c => c.nucleo));
  const salida = elegidos.map(c => [...c.nucleo]);
  lista.forEach((_, k) => {
    if (usado.has(k)) return;
    let mejor = 0, md = Infinity;
    elegidos.forEach((c, q) => {
      const d = Math.min(...c.nucleo.map(j => dist(j, k))) + (c.zona.includes(k) ? 0 : 1000);
      if (d < md) { md = d; mejor = q; }
    });
    salida[mejor].push(k);
  });
  return salida.map(g => g.flatMap(k => lista[k]).map(i => trazos[i]));
}

export function nombreDe(especie, plural = false) {
  const nombre = CONFIG.especies[especie]?.nombre ?? especie;
  if (!plural) return nombre;
  return { Pez: 'Peces', Plancton: 'Plancton' }[nombre] ?? `${nombre}s`;
}
