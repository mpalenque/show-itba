// EL SHAKER A PARTIR DE LAS MANOS: convierte el centro y el tamaño de cada mano (cuadro a cuadro) en
// golpes de shaker y en un nivel continuo de "sonajero". Es puro (sin navegador): Manos.js le pasa lo
// que mide MediaPipe, y las pruebas le pasan detecciones grabadas para afinar los umbrales en Node.
//
// Unidades: posiciones "iso" (x · aspecto del video, y), o sea en ALTOS del video en los dos ejes, y
// velocidades en TAMAÑOS DE MANO POR SEGUNDO (tam/s): la misma sacudida da lo mismo con la mano cerca
// o lejos de la cámara de quien llama.
//
// Un shaker suena cuando las semillas pegan contra la pared: al FRENAR Y CAMBIAR DE SENTIDO. Por eso
// un golpe = un cambio de sentido (la velocidad apunta contra la dirección que tenía el trazo en su
// pico) de un trazo que fue RÁPIDO o BRUSCO:
//   · rápido: pico ≥ umbral (sacudidas amplias, 2–4 cambios por segundo), o
//   · brusco: pico / duración del trazo ≥ umbralBrusco (sacudidas cortas y rápidas, 6–8 cambios por
//     segundo, que van menos rápido porque recorren poco), siempre que el pico pase velMin.
// Un saludo lento o gesticular al hablar tiene trazos largos (≥ 0.5 s) y lentos: no pasa ninguna de las
// dos. El ruido de los landmarks (≤ 0.4 tam/s con la mano quieta) queda debajo de velMin.
//
// Valores elegidos con los videos de prueba (pruebas/medios/llamada-*.mp4, ver tools/llamada-afinar.mjs):
// sacudidas de 2 a 8 cambios de sentido por segundo dan picos de 3.5–9 tam/s y brusquedad ≥ 10 tam/s²;
// un saludo lento, picos ≤ 2–3 tam/s con brusquedad ≤ 4; gesticular o mover lento, < 1.5 tam/s.
//
// ANTICIPAR (2026-12-13): un trazo claramente fuerte (el doble del umbral) suena cuando la mano FRENA
// (la velocidad cae a menos de 0.2 del pico), no un cuadro después del cambio de sentido; los dudosos
// siguen esperando el cambio. Con el filtro más abierto (beta 8) suena junto con lo que se ve. Medido
// con las detecciones grabadas (tools/llamada-afinar.mjs; la verdad de cada video marca cada cambio):
//   salida real con YOLO y el render (~23 detecciones/s desparejas): 40/40, de 65 ms de atraso a 19 ms
//   llamada-ritmos (2 a 8 sacudidas/s) a ~28/s: de 101/106 con 101 ms a 104/106 con 33 ms
//   llamada-ritmos a ~14/s (la Mac muy cargada): de 72/106 a 100/106
//   gesticular, saludo lento, mano lenta o quieta: 0 golpes (antes y ahora)
// Al dejar de sacudir suena el último frenazo (como un shaker de verdad).
export const PARAMS = {
  umbral: 3.5,        // tam/s: pico del trazo que alcanza para sonar (÷ sensibilidad)
  umbralBrusco: 9,    // tam/s²: pico / duración del trazo que alcanza para sonar (÷ sensibilidad)…
  velMin: 1.5,        // …si el pico pasa esto (tam/s, ÷ sensibilidad)
  durMin: 0.05,       // s: un trazo se considera de al menos esto (un cuadro no hace un trazo)
  margen: 0.12,       // el cambio cuenta cuando la velocidad va en contra más que margen × pico…
  margenMin: 0.3,     // …y que esto (tam/s): un temblor alrededor de cero no es un cambio
  separacion: 0.07,   // s mínimos entre golpes (de todas las manos juntas)
  calma: 0.4,         // × velMin: por debajo, la mano está "parada"…
  calmaSeg: 0.15,     // …y parada más que esto termina el trazo sin golpe (frenó, no rebotó)
  trazoMax: 0.7,      // s desde el pico sin cambiar de sentido: el trazo se olvida
  anticipa: 0.2,      // × pico: un trazo que ya alcanza para sonar suena cuando la velocidad cae debajo de
                      //   esto (FRENÓ: las semillas pegan ahí), sin esperar el cuadro del cambio de sentido
  rearma: Infinity,   // × pico: rearmar un trazo que ya sonó si vuelve a acelerar (no: con el ritmo desparejo de
                      //   la salida cargada eso duplicaba golpes; un trazo suena una vez, el próximo es al volver)
  anticipaExceso: 2,  // anticipar sólo trazos que pasan el umbral por el doble: los dudosos esperan el cambio de
                      //   sentido (con 1, una mano lenta a veces sonaba en la salida real)
  sonajeroBajo: 1.5,  // tam/s (÷ sensibilidad) donde empieza el sonajero
  sonajeroAlto: 6.0,  // tam/s (÷ sensibilidad) donde el sonajero llega a 1
  sonajeroCaida: 0.12,// s: el sonajero de una mano retiene su pico así (entre sacudida y sacudida no se apaga)
  tamMin: 0.03,       // altos del video: una mano más chica se trata como de este tamaño (no divide por ~0)
  tamSuave: 0.25,     // s: suavizado del tamaño de la mano (gira, se acerca)
  minCorte: 1.5,      // Hz: filtro One Euro de la posición con la mano lenta (mata el ruido)…
  beta: 8,            // …y cuánto se abre con la velocidad (tam/s) para no atrasar las sacudidas (con 1.5 el
                      //   golpe llegaba ~100 ms tarde; con 8, ~50 ms antes de anticipar; quieta igual < 0.3 tam/s)
  dCorte: 3.0,        // Hz: filtro de la derivada que usa el One Euro
  perdidaSeg: 0.2,    // s sin ver una mano antes de olvidarla
  saltoMax: 2.5,      // tam: más que esto (o > 40 tam/s) entre dos cuadros es OTRA mano, no la misma
};

const alfa = (corte, dt) => 1 / (1 + 1 / (2 * Math.PI * corte * dt));
const fin = v => Number.isFinite(v);

// Una mano seguida en el tiempo.
class Pista {
  constructor(id, m, t) {
    this.id = id;
    this.cx = m.cx; this.cy = m.cy;       // última medición (iso)
    this.fx = m.cx; this.fy = m.cy;       // filtrada
    this.dx = 0; this.dy = 0;             // derivada filtrada del One Euro (iso/s)
    this.vx = 0; this.vy = 0;             // velocidad (tam/s)
    this.vel = 0;
    this.tam = m.tam;
    this.visto = t;
    this.nueva = true;
    this.trazo = null;                    // { ux, uy, pico, tPico, tInicio, tCalma }
    this.envolvente = 0;                  // pico retenido de la velocidad (para el sonajero)
  }

  actualizar(m, t, dt, P) {
    this.tam += (m.tam - this.tam) * (1 - Math.exp(-dt / P.tamSuave));
    const T = Math.max(this.tam, P.tamMin);
    // One Euro en 2D: corte bajo con la mano lenta (sin ruido), alto con la mano rápida (sin atraso).
    const rx = (m.cx - this.fx) / dt, ry = (m.cy - this.fy) / dt;
    const ad = alfa(P.dCorte, dt);
    this.dx += (rx - this.dx) * ad;
    this.dy += (ry - this.dy) * ad;
    const corte = P.minCorte + P.beta * Math.hypot(this.dx, this.dy) / T;
    const a = alfa(corte, dt);
    const nx = this.fx + (m.cx - this.fx) * a, ny = this.fy + (m.cy - this.fy) * a;
    this.vx = (nx - this.fx) / dt / T;
    this.vy = (ny - this.fy) / dt / T;
    this.vel = Math.hypot(this.vx, this.vy);
    this.fx = nx; this.fy = ny;
    this.cx = m.cx; this.cy = m.cy;
    this.visto = t;
    this.nueva = false;
    this.envolvente = Math.max(this.vel, this.envolvente * Math.exp(-dt / P.sonajeroCaida));
  }

  // ¿Este cuadro es un golpe? Devuelve el trazo que terminó ({ pico, dur }) o null. Un trazo suena una
  // vez: al frenar (anticipa, si `califica` dice que alcanza) o, si no, al cambiar de sentido.
  trazar(t, dt, Vmin, P, califica = () => false) {
    const { vx, vy, vel } = this;
    const tr = this.trazo;
    const nuevo = () => ({ ux: vx / vel, uy: vy / vel, pico: vel, tPico: t, tInicio: t, tCalma: 0 });
    if (!tr) {
      if (vel > Vmin * P.calma) this.trazo = nuevo();
      return null;
    }
    const proy = vx * tr.ux + vy * tr.uy;
    if (proy < -Math.max(P.margenMin, P.margen * tr.pico)) {
      this.trazo = nuevo();
      return tr.sono ? null : { pico: tr.pico, dur: t - tr.tInicio };
    }
    if (vel > tr.pico) { tr.pico = vel; tr.ux = vx / vel; tr.uy = vy / vel; tr.tPico = t; }
    if (tr.sono && proy > P.rearma * tr.pico) tr.sono = false;
    if (!tr.sono && P.anticipa > 0 && proy < P.anticipa * tr.pico && tr.pico >= Vmin && califica(tr.pico, t - tr.tInicio)) {
      tr.sono = true;
      return { pico: tr.pico, dur: t - tr.tInicio, anticipado: true };
    }
    if (vel < Vmin * P.calma) { tr.tCalma += dt; if (tr.tCalma > P.calmaSeg) this.trazo = null; }
    else tr.tCalma = 0;
    if (this.trazo && t - tr.tPico > P.trazoMax) this.trazo = null;
    return null;
  }
}

export class DetectorShaker {
  constructor(params = {}) {
    this.P = { ...PARAMS, ...params };
    this.sensibilidad = 1;
    this.pistas = [];
    this.objetivoSonajero = 0;     // 0..1 de este cuadro (Manos lo suaviza)
    this._sig = 1;
    this._ultimoGolpe = -1e9;
  }

  setSensibilidad(s) {
    const n = Number(s);
    this.sensibilidad = fin(n) ? Math.min(5, Math.max(0.1, n)) : 1;
  }

  reiniciar() {
    this.pistas = [];
    this.objetivoSonajero = 0;
  }

  // manos: [{ cx, cy, tam }] (iso) medidas en este cuadro; t: s (reloj del video); dt: s desde el
  // cuadro anterior. Devuelve los golpes de este cuadro: [{ fuerza, cx, cy, pico, pista }].
  actualizar(manos, t, dt) {
    const P = this.P;
    const golpes = [];
    if (!fin(t) || !fin(dt) || dt <= 0) return golpes;
    const U = P.umbral / this.sensibilidad;
    const B = P.umbralBrusco / this.sensibilidad;
    const Vmin = P.velMin / this.sensibilidad;
    const medidas = (manos ?? []).filter(m => m && fin(m.cx) && fin(m.cy) && fin(m.tam) && m.tam > 0);

    // Asociar mediciones con pistas: el par más cercano primero (en tamaños de mano).
    const pares = [];
    for (let i = 0; i < this.pistas.length; i++) {
      const p = this.pistas[i];
      const T = Math.max(p.tam, P.tamMin);
      const lim = Math.max(P.saltoMax, 40 * Math.max(dt, t - p.visto));
      for (let j = 0; j < medidas.length; j++) {
        const d = Math.hypot(medidas[j].cx - p.cx, medidas[j].cy - p.cy) / T;
        if (d < lim) pares.push([d, i, j]);
      }
    }
    pares.sort((a, b) => a[0] - b[0]);
    const usadaP = new Set(), usadaM = new Set();
    for (const [, i, j] of pares) {
      if (usadaP.has(i) || usadaM.has(j)) continue;
      usadaP.add(i); usadaM.add(j);
      const p = this.pistas[i];
      const dtp = Math.max(1e-3, t - p.visto);   // si se perdió un cuadro, el tiempo real desde que la vi
      p.actualizar(medidas[j], t, dtp, P);
      // cuánto pasó el umbral (rápido o brusco, lo que más): ≥ 1 suena, y la fuerza crece con eso
      const excesoDe = (pico, dur) => Math.max(pico / U, pico / Math.max(dur, P.durMin) / B);
      const tr = p.trazar(t, dtp, Vmin, P, (pico, dur) => excesoDe(pico, dur) >= P.anticipaExceso && t - this._ultimoGolpe >= P.separacion);
      if (!tr || tr.pico < Vmin) continue;
      const exceso = excesoDe(tr.pico, tr.dur);
      if (exceso >= 1 && t - this._ultimoGolpe >= P.separacion) {
        this._ultimoGolpe = t;
        const fuerza = Math.min(1, Math.max(0.25, 0.25 + 0.75 * (exceso - 1) / 3));
        golpes.push({ fuerza, cx: p.fx, cy: p.fy, pico: tr.pico, dur: tr.dur, pista: p.id });
      }
    }
    // Mediciones sin pista: manos nuevas. Pistas sin medición: se olvidan al rato.
    medidas.forEach((m, j) => { if (!usadaM.has(j)) this.pistas.push(new Pista(this._sig++, m, t)); });
    this.pistas = this.pistas.filter(p => t - p.visto <= P.perdidaSeg);

    // Sonajero: la mano más movida que se está viendo AHORA (una que se perdió no suma: cae enseguida).
    let s = 0;
    const bajo = P.sonajeroBajo / this.sensibilidad, alto = P.sonajeroAlto / this.sensibilidad;
    for (const p of this.pistas) {
      if (p.visto !== t || p.nueva) continue;
      s = Math.max(s, (p.envolvente - bajo) / (alto - bajo));
    }
    this.objetivoSonajero = Math.min(1, Math.max(0, s));
    return golpes;
  }

  // Las manos vistas en el último cuadro (iso; velocidad en tam/s).
  visibles(t) {
    return this.pistas.filter(p => p.visto === t);
  }
}

// Centro y tamaño de una mano de MediaPipe (21 landmarks norm del video) en iso (x · aspecto, y).
// Centro = promedio de muñeca (0) y nudillos (5, 9, 17). Tamaño = muñeca → nudillo medio (9); como
// ese segmento se acorta en la imagen cuando la mano se inclina hacia la cámara, se toma el mayor
// entre él y el ancho de los nudillos (5 → 17) llevado a la misma escala: el tamaño no se achica al
// girar la mano y la velocidad (en tamaños por segundo) no se dispara.
// De frente, en los landmarks de MediaPipe, muñeca → nudillo medio ≈ 1.05–1.3 × nudillo índice →
// nudillo meñique: el largo manda con la mano de frente y el ancho sólo cuando el largo se acorta
// (mano inclinada hacia la cámara).
export const ANCHO_A_LARGO = 1.0;

export function medirMano(lm, asp) {
  if (!Array.isArray(lm) || lm.length < 21 || !(asp > 0)) return null;
  const a = lm[0], b = lm[5], c = lm[9], d = lm[17];
  for (const p of [a, b, c, d]) if (!p || !fin(p.x) || !fin(p.y)) return null;
  const cx = (a.x + b.x + c.x + d.x) / 4 * asp;
  const cy = (a.y + b.y + c.y + d.y) / 4;
  const largo = Math.hypot((a.x - c.x) * asp, a.y - c.y);
  const ancho = Math.hypot((b.x - d.x) * asp, b.y - d.y) * ANCHO_A_LARGO;
  const tam = Math.max(largo, ancho);
  return tam > 0 && fin(tam) ? { cx, cy, tam, largo, ancho } : null;
}
