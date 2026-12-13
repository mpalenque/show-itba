// Análisis de las pruebas de la visión del escenario contra la verdad de tools/medios/*.json (lo usan
// tools/escenario-prueba.mjs, con Chrome, y tools/escenario-cruce.mjs, que reproduce detecciones
// guardadas en Node). Todo trabaja con lo que registra pruebas/escenario.js:
//   d.inferencias[i] = { cuadro (número de cuadro del archivo), ahora (ms), personas: [Persona] }
//   d.saltos[i]      = { id, lado, ahora, cuadro, tipo, xPantalla }
//   d.presentados[i] = { cuadro, tPres, tCap } (para saber cuándo entregó la cámara cada cuadro)
export const FPS = 30;

export const med = (xs, q = 0.5) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(2); };
export const prom = xs => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4) : null);

// Pasadas del video (Chrome lo repite): se corta cuando el número de cuadro vuelve atrás.
export function pasadas(presentados) {
  const out = [];
  let cur = null;
  for (const pr of presentados) {
    if (!cur || pr.cuadro < cur.ultimo - 30) { cur = { cuadros: [], ultimo: -1 }; out.push(cur); }
    cur.cuadros.push(pr);
    cur.ultimo = pr.cuadro;
  }
  return out;
}

// Hora (ms, línea de performance.now) en que la cámara entregó el cuadro F en esa pasada. Si ese
// cuadro no se presentó (salteado), se extrapola desde el más cercano.
export function tiempoEnPasada(pas, F) {
  let mejor = null;
  for (const pr of pas.cuadros) { const d = Math.abs(pr.cuadro - F); if (!mejor || d < mejor.d) mejor = { d, pr }; }
  if (!mejor || mejor.d > 5) return null;
  return (mejor.pr.tCap ?? mejor.pr.tPres) + (F - mejor.pr.cuadro) * 1000 / FPS;
}

// Saltos detectados contra los verdaderos. momento: 'despegue' (cuadroDespegue) o 'aterrizaje'
// (cuadroAterrizaje, con saltos.disparo = 'caida').
export function analizarSaltos(d, v, { tDesde, tHasta, invertidoPorEspejo = false, momento = 'despegue' } = {}) {
  const pres = d.presentados;
  const usados = new Set();
  const filas = [];
  const cuadroDe = s => (momento === 'aterrizaje' ? s.cuadroAterrizaje : s.cuadroDespegue);
  const ladoDe = s => (invertidoPorEspejo ? (s.lado === 'bombo' ? 'snare' : 'bombo') : s.lado);
  const t0 = pres[0]?.tCap ?? pres[0]?.tPres, t1 = pres.at(-1)?.tCap ?? pres.at(-1)?.tPres;
  for (const pas of pasadas(pres)) {
    for (const s of v.saltos) {
      const tReal = tiempoEnPasada(pas, cuadroDe(s));
      if (tReal == null || tReal < (tDesde ?? t0) + 300 || tReal > (tHasta ?? t1) - 800) continue;
      const lado = ladoDe(s);
      const ev = d.saltos.find((e, i) => !usados.has(i) && e.lado === lado && e.ahora >= tReal - 60 && e.ahora <= tReal + 700 && usados.add(i));
      filas.push({
        persona: s.persona, lado, cuadro: cuadroDe(s), detectado: !!ev,
        latenciaMs: ev ? +(ev.ahora - tReal).toFixed(1) : null,
        cuadrosTarde: ev && ev.cuadro != null ? ev.cuadro - cuadroDe(s) : null,
        fuerza: ev?.fuerza ?? null,
      });
    }
  }
  // Un golpe sobrante es falso sólo si no hay NINGÚN salto verdadero (aunque haya quedado fuera de la
  // ventana evaluada) del mismo lado en los 700 ms anteriores.
  const todos = [];
  for (const pas of pasadas(pres)) for (const s of v.saltos) {
    const t = tiempoEnPasada(pas, cuadroDe(s));
    if (t != null) todos.push({ t, lado: ladoDe(s) });
  }
  const sobrantes = d.saltos.filter((e, i) => !usados.has(i) && e.ahora >= (tDesde ?? t0) && e.ahora <= (tHasta ?? t1)
    && !todos.some(g => g.lado === e.lado && e.ahora >= g.t - 60 && e.ahora <= g.t + 700));
  const ladoMal = d.saltos.filter((e, i) => !usados.has(i) && todos.some(g => g.lado !== e.lado && e.ahora >= g.t - 60 && e.ahora <= g.t + 700)).length;
  const lat = filas.filter(f => f.detectado).map(f => f.latenciaMs);
  const cdr = filas.filter(f => f.cuadrosTarde != null).map(f => f.cuadrosTarde);
  const out = {
    momento,
    verdaderos: filas.length,
    detectados: filas.filter(f => f.detectado).length,
    ladoEquivocado: ladoMal,
    falsos: sobrantes.length,
    falsosDetalle: sobrantes.map(e => ({ lado: e.lado, id: e.id, cuadro: e.cuadro, xP: e.xPantalla })),
    latenciaMs: { mediana: med(lat), p90: med(lat, 0.9), max: lat.length ? Math.max(...lat) : null, min: lat.length ? Math.min(...lat) : null },
    cuadrosDespues: { mediana: med(cdr), max: cdr.length ? Math.max(...cdr) : null, min: cdr.length ? Math.min(...cdr) : null },
    perdidos: filas.filter(f => !f.detectado).map(f => ({ persona: f.persona, cuadro: f.cuadro })),
  };
  out.ok = out.verdaderos > 0 && out.detectados === out.verdaderos && out.falsos === 0 && out.ladoEquivocado === 0;
  return out;
}

// ── Emparejar personas detectadas con las verdaderas de un cuadro ───────────────────────────────

const iou = (a, b) => {
  const iw = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), ih = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (iw <= 0 || ih <= 0) return 0;
  const i = iw * ih, u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
  return u > 0 ? i / u : 0;
};
const cajaP = p => [p.caja.x0, p.caja.y0, p.caja.x1, p.caja.y1];

// verdad: { nombre: { x, caja } } · personas: Persona[] → { asig: { nombre: persona }, libres: [persona] }
// La mejor asignación (probando todas: son pocas) por caja y x; una pareja vale si se superponen bien.
export function emparejar(personas, verdad) {
  const nombres = Object.keys(verdad).filter(k => verdad[k]);
  const costo = (p, g) => {
    const o = iou(cajaP(p), g.caja);
    const dx = Math.abs(p.x - (g.x ?? (g.caja[0] + g.caja[2]) / 2));
    return o < 0.25 || dx > 0.12 ? Infinity : (1 - o) + 2 * dx;
  };
  let mejor = { c: Infinity, asig: {} };
  const rec = (i, usados, asig, c) => {
    if (i === nombres.length) {
      // Primero las que emparejan más personas, después el menor costo.
      const n = Object.keys(asig).length, nm = Object.keys(mejor.asig).length;
      if (n > nm || (n === nm && c < mejor.c)) mejor = { c, asig: { ...asig } };
      return;
    }
    const g = verdad[nombres[i]];
    for (const p of personas) {
      if (usados.has(p)) continue;
      const k = costo(p, g);
      if (k === Infinity) continue;
      usados.add(p); asig[nombres[i]] = p;
      rec(i + 1, usados, asig, c + k);
      usados.delete(p); delete asig[nombres[i]];
    }
    rec(i + 1, usados, asig, c);
  };
  rec(0, new Set(), {}, 0);
  return { asig: mejor.asig, libres: personas.filter(p => !Object.values(mejor.asig).includes(p)) };
}

// ── 'cruce' ──────────────────────────────────────────────────────────────────────────────────────
// Ids: en los cuadros "claros" (las dos personas a más de 0.12 de imagen o una sola en escena) se anota
// el id de cada una; un cambio de id es que una persona pase a otro id; un INTERCAMBIO, que una pase al
// id que tenía la otra. En los enfrentados (16.6–18.4 s) además se mira el orden: el id que era de P1
// tiene que estar a la izquierda del de P2 (P1 en 0.40, P2 en 0.50 de pantalla).
export function analizarCruce(d, v) {
  const nombres = ['P1', 'P2'];
  const res = { inferencias: 0, sinCuadro: 0, pasadas: 0, fantasmas: 0, fantasmasDetalle: [], cambios: [], intercambios: [], enfrentados: { cuadros: 0, dos: 0, ordenMal: 0 }, cruce: { cuadros: 0, dos: 0 }, cobertura: {} };
  for (const k of nombres) res.cobertura[k] = { visibles: 0, detectadas: 0 };
  let pasada = 0, prev = -1, n = 0;
  let ult = {};                  // nombre → id (último claro)
  const errX = [];
  const errFase = { enfrentados: [], cruce: [] };   // |xPantalla − verdad| mientras están juntos
  for (const inf of d.inferencias) {
    if (inf.cuadro == null || inf.cuadro >= v.cuadros) { res.sinCuadro++; continue; }
    if (inf.cuadro < prev - 30) { if (n) pasada++; n = 0; ult = {}; }
    prev = inf.cuadro; n++;
    res.inferencias++;
    const g = v.personas[inf.cuadro];
    const t = inf.cuadro / FPS;
    const verdad = {};
    for (const k of nombres) if (g[k]) verdad[k] = { x: g[k].x, caja: g[k].caja };
    const { asig, libres } = emparejar(inf.personas, verdad);
    // Fantasma: alguien visto en este cuadro (no una pista perdida que se arrastra) lejos de toda
    // persona verdadera.
    for (const p of libres) {
      if (p.perdida === 0 && !nombres.some(k => g[k] && Math.abs(p.x - g[k].x) < 0.15)) {
        res.fantasmas++;
        if (res.fantasmasDetalle.length < 20) res.fantasmasDetalle.push({ pasada, cuadro: inf.cuadro, id: p.id, x: p.x, efecto: g.efecto });
      }
    }
    for (const k of nombres) {
      if (!g[k] || g[k].caja[0] < 0.01 || g[k].caja[2] > 0.99) continue;
      res.cobertura[k].visibles++;
      if (asig[k]) {
        res.cobertura[k].detectadas++;
        errX.push(asig[k].xPantalla - g[k].xs);
        // Por id (no por emparejamiento): la x que reporta la pista de esa persona.
      }
      const pid = inf.personas.find(p => p.id === ult[k]);
      if (pid && t >= 16.6 && t <= 18.4) errFase.enfrentados.push(Math.abs(pid.xPantalla - g[k].xs));
      if (pid && t >= 18.5 && t <= 21.0) errFase.cruce.push(Math.abs(pid.xPantalla - g[k].xs));
    }
    const claro = !(g.P1 && g.P2) || Math.abs(g.P1.x - g.P2.x) > 0.12;
    if (claro) {
      const antes = { ...ult };
      for (const k of nombres) {
        const p = asig[k];
        if (!p) continue;
        if (antes[k] != null && antes[k] !== p.id) {
          const otro = nombres.find(o => o !== k);
          const ev = { pasada, cuadro: inf.cuadro, t: +t.toFixed(2), persona: k, de: antes[k], a: p.id };
          // Un intercambio de las dos cuenta una vez (lo anota P1, o P2 si P1 no se vio).
          if (antes[otro] === p.id) { if (k === 'P1' || !asig.P1 || asig.P1.id !== antes.P2) res.intercambios.push(ev); } else res.cambios.push(ev);
        }
        ult[k] = p.id;
      }
    }
    if (t >= 16.6 && t <= 18.4) {
      const e = res.enfrentados;
      e.cuadros++;
      const vistos = inf.personas.filter(p => p.perdida === 0);
      if (vistos.length >= 2) e.dos++;
      const a = inf.personas.find(p => p.id === ult.P1), b = inf.personas.find(p => p.id === ult.P2);
      if (a && b && a.x > b.x) e.ordenMal++;
    }
    if (t >= 18.5 && t <= 21.0) {
      res.cruce.cuadros++;
      if (inf.personas.filter(p => p.perdida === 0).length >= 2) res.cruce.dos++;
    }
  }
  res.pasadas = pasada + 1;
  for (const k of nombres) res.cobertura[k] = +(res.cobertura[k].detectadas / Math.max(1, res.cobertura[k].visibles)).toFixed(3);
  res.errorXPantalla = { medio: prom(errX.map(Math.abs)), max: errX.length ? +Math.max(...errX.map(Math.abs)).toFixed(3) : null };
  for (const f of ['enfrentados', 'cruce']) res.errorXPantalla[f] = { medio: prom(errFase[f]), p90: med(errFase[f], 0.9), max: errFase[f].length ? +Math.max(...errFase[f]).toFixed(3) : null };
  res.enfrentados.fraccionConDos = +(res.enfrentados.dos / Math.max(1, res.enfrentados.cuadros)).toFixed(3);
  res.cruce.fraccionConDos = +(res.cruce.dos / Math.max(1, res.cruce.cuadros)).toFixed(3);
  res.ok = res.intercambios.length === 0 && res.cambios.length === 0 && res.fantasmas === 0 && res.enfrentados.ordenMal === 0;
  return res;
}

// ── 'pantalla' ───────────────────────────────────────────────────────────────────────────────────
// Por inferencia: ¿aparece la persona de la llamada (caja que se superpone con la verdadera del que
// llama) entre las personas? ¿Están P1 y P2 (sobre todo P1 cuando está delante de la ventana)?
export function analizarPantalla(d, v) {
  const res = { inferencias: 0, conLlamante: 0, idsLlamante: new Set(), fantasmas: 0, cobertura: {}, delante: { cuadros: 0, conP1: 0 }, cambios: [], descartadasMedia: 0 };
  const nombres = ['P1', 'P2'];
  for (const k of nombres) res.cobertura[k] = { visibles: 0, detectadas: 0 };
  let prev = -1, ult = {}, descartadas = 0;
  for (const inf of d.inferencias) {
    if (inf.cuadro == null || inf.cuadro >= v.cuadros) continue;
    if (inf.cuadro < prev - 30) ult = {};
    prev = inf.cuadro;
    res.inferencias++;
    descartadas += inf.descartadas ?? 0;
    const g = v.personas[inf.cuadro];
    const t = inf.cuadro / FPS;
    const verdad = {};
    for (const k of nombres) if (g[k]) verdad[k] = { x: g[k].x, caja: g[k].caja };
    if (g.llamante?.caja?.length === 4) verdad.L = { caja: g.llamante.caja };
    const { asig, libres } = emparejar(inf.personas, verdad);
    if (asig.L) { res.conLlamante++; res.idsLlamante.add(asig.L.id); }
    res.fantasmas += libres.filter(p => p.perdida === 0).length;
    for (const k of nombres) {
      if (!g[k]) continue;
      res.cobertura[k].visibles++;
      const p = asig[k];
      if (!p) continue;
      res.cobertura[k].detectadas++;
      if (ult[k] != null && ult[k] !== p.id) res.cambios.push({ cuadro: inf.cuadro, persona: k, de: ult[k], a: p.id });
      ult[k] = p.id;
    }
    // P1 parado delante de la persona de la llamada (en el medio de la ventana).
    if (t >= 13.2 && t <= 16.3) { res.delante.cuadros++; if (asig.P1) res.delante.conP1++; }
  }
  for (const k of nombres) res.cobertura[k] = +(res.cobertura[k].detectadas / Math.max(1, res.cobertura[k].visibles)).toFixed(3);
  res.delante.fraccion = +(res.delante.conP1 / Math.max(1, res.delante.cuadros)).toFixed(3);
  res.fraccionConLlamante = +(res.conLlamante / Math.max(1, res.inferencias)).toFixed(3);
  res.idsLlamante = [...res.idsLlamante];
  res.descartadasMedia = +(descartadas / Math.max(1, res.inferencias)).toFixed(2);
  return res;
}
