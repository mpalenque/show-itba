import { CONFIG } from '../config.js';
import { corriente } from './Corriente.js';
import { medirRasgos } from './Rasgos.js';
import { clasificar, cabeza, coloresDe } from './Especies.js';

const TAU = Math.PI * 2;
export const suave = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
export const envolver = a => a - TAU * Math.round(a / TAU);
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const U = { x: 0, y: 0 };

// El latido de una medusa: contracción rápida (seno hasta `contraccion` del ciclo) y relajación
// lenta (coseno el resto). Continuo en los dos extremos (vale 0 en 0 y en 1), así el reloj MIDI
// puede ajustar la fase sin que el cuerpo salte.
function contraccion(fase) {
  const a = CONFIG.contraccion;
  return fase < a ? Math.sin(Math.PI / 2 * fase / a) : 0.5 + 0.5 * Math.cos(Math.PI * (fase - a) / (1 - a));
}

function largo(pts) {
  let L = 0;
  for (let i = 3; i < pts.length; i += 3) L += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2]);
  return L;
}

// Puntos cada `h` a lo largo del trazo: el iPad manda los puntos a la velocidad del dedo (muchos
// donde va lento, pocos donde va rápido) y la física y las ondas necesitan un paso parejo.
function remuestrear(pts, h) {
  const n = pts.length / 3;
  const out = [pts[0], pts[1], pts[2]];
  let resto = 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[i * 3 - 3], ay = pts[i * 3 - 2], ap = pts[i * 3 - 1];
    const bx = pts[i * 3], by = pts[i * 3 + 1], bp = pts[i * 3 + 2];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg === 0) continue;
    let d = h - resto;
    while (d <= seg) {
      const f = d / seg;
      out.push(ax + (bx - ax) * f, ay + (by - ay) * f, ap + (bp - ap) * f);
      d += h;
    }
    resto = seg - (d - h);
  }
  const k = out.length - 3;
  const ex = pts[(n - 1) * 3], ey = pts[(n - 1) * 3 + 1];
  if (Math.hypot(ex - out[k], ey - out[k + 1]) > h * 0.35) out.push(ex, ey, pts[(n - 1) * 3 + 2]);
  return out;
}

// Dos pasadas de [¼ ½ ¼]: saca el temblor del dedo sin redondear la forma. Las puntas quedan fijas.
function suavizar(pts, pasadas) {
  const n = pts.length / 3;
  if (n < 5) return;
  const tmp = new Float64Array(pts.length);
  for (let p = 0; p < pasadas; p++) {
    for (let i = 0; i < pts.length; i++) tmp[i] = pts[i];
    for (let i = 1; i < n - 1; i++) {
      for (let c = 0; c < 3; c++) pts[i * 3 + c] = 0.25 * tmp[i * 3 - 3 + c] + 0.5 * tmp[i * 3 + c] + 0.25 * tmp[i * 3 + 3 + c];
    }
  }
}

// UN ORGANISMO: el dibujo soltado, convertido en un cuerpo elástico de una ESPECIE.
//
// La física es "shape matching" (Müller 2005) con resortes: en cada paso se calcula cómo está
// girada la forma entera, y cada punto es tirado hacia donde le tocaría estar en la forma dibujada
// girada así. La forma puede rotar y viajar entera, pero siempre vuelve a ser el dibujo. Encima:
//   · la forma de reposo NO es fija: según la especie late (medusa), ondula de cabeza a cola
//     (pez, gusano, depredador) o se deforma en seudópodos (ameba);
//   · la corriente empuja cada punto por separado (deforma y hace girar);
//   · el Mundo decide hacia dónde quiere ir (`deseo`), a qué velocidad (`vObj`) y qué tan rápido
//     puede doblar (`wMax`): cardumen, huida, caza. El cuerpo lo hace con un empuje sobre el centro
//     (las puntas se atrasan y arrastran) y un torque que gira la cabeza hacia el rumbo.
//
// TRAGADO: desde que lo atrapan, el organismo deja de tener física. Sus puntos se llevan "a mano"
// dentro del marco del depredador (entran por la boca, se acomodan en la panza, se achican y se
// tiñen). Sin resortes rígidos no hay nada que pueda explotar numéricamente.
export class Organismo {
  constructor(trazosMundo, { especie, colores, nacido = 0, sesion = null, frente = null, yaNacido = false, escala = 1 } = {}) {
    const C = CONFIG;
    this.rasgos = medirRasgos(trazosMundo);
    this.tipo = CONFIG.especies[especie] ? especie : clasificar(this.rasgos);
    this.E = CONFIG.especies[this.tipo];
    this.sesion = sesion;

    // Tope duro: como mucho 300 trazos y ~1.5 × maxPuntos puntos, dibuje lo que dibuje (con el paso
    // topado en 0.03 un dibujo larguísimo crecía sin límite y llenaba el lote de luz).
    if (trazosMundo.length > 300) trazosMundo = trazosMundo.slice(0, 300);
    let total = 0;
    for (const tr of trazosMundo) total += largo(tr);
    const h = Math.max(Math.min(Math.max(total / C.maxPuntos, 0.007), 0.03), total / (1.5 * C.maxPuntos));
    const muestras = [];
    for (const tr of trazosMundo) {
      if (tr.length < 3) continue;
      if (largo(tr) < h * 1.5) {
        // Un toque sin arrastrar es un PUNTO: queda como una manchita de luz que acompaña al cuerpo.
        let sx = 0, sy = 0, sp = 0; const m = tr.length / 3;
        for (let i = 0; i < tr.length; i += 3) { sx += tr[i]; sy += tr[i + 1]; sp += tr[i + 2]; }
        muestras.push({ punto: true, pts: [sx / m, sy / m, sp / m] });
      } else {
        const r = remuestrear(tr, h);
        suavizar(r, 2);
        muestras.push({ punto: false, pts: r });
      }
    }
    const n = muestras.reduce((s, m) => s + m.pts.length / 3, 0);
    this.n = n;
    const F = () => new Float32Array(n);
    Object.assign(this, {
      x: F(), y: F(), vx: F(), vy: F(), p: F(),
      rx: F(), ry: F(), nx: F(), ny: F(),       // forma de reposo (marco del cuerpo) y su normal
      gx: F(), gy: F(),                         // forma de reposo animada
      w: F(),                                   // 0 centro … 1 punta (qué tan tentáculo es)
      sAbs: F(), sNorm: F(), afina: F(), afinaDibujo: F(),
      xi: F(),                                  // 0 cabeza … 1 cola (para nadar y para entrar por la boca)
      fi: F(),                                  // ángulo polar en reposo (seudópodos de la ameba)
      ax: F(), ay: F(),                         // tragado: dónde lo atraparon, en el marco del depredador
    });

    this.trazos = [];
    let i0 = 0;
    for (const m of muestras) {
      const k = m.pts.length / 3;
      for (let j = 0; j < k; j++) {
        this.x[i0 + j] = m.pts[j * 3];
        this.y[i0 + j] = m.pts[j * 3 + 1];
        this.p[i0 + j] = m.pts[j * 3 + 2];
      }
      this.trazos.push({ i0, n: k, punto: m.punto, fase: Math.random() * TAU, largo: 0, radial: 0 });
      i0 += k;
    }

    let cx = 0, cy = 0;
    for (let i = 0; i < n; i++) { cx += this.x[i]; cy += this.y[i]; }
    cx /= n || 1; cy /= n || 1;
    let R = 0, Rg = 0;
    for (let i = 0; i < n; i++) {
      this.rx[i] = this.x[i] - cx;
      this.ry[i] = this.y[i] - cy;
      const d = Math.hypot(this.rx[i], this.ry[i]);
      R = Math.max(R, d); Rg += d * d;
      this.fi[i] = Math.atan2(this.ry[i], this.rx[i]);
    }
    this.R = Math.max(R, 0.03);
    this.Rg = Math.max(Math.sqrt(Rg / (n || 1)), 0.02);
    this.cx = cx; this.cy = cy;
    this.vcx = 0; this.vcy = 0;

    for (const tr of this.trazos) {
      const { i0: a, n: k } = tr;
      if (tr.punto) { this.afina[a] = 1; this.afinaDibujo[a] = 1; continue; }
      // Largo acumulado en el orden en que se dibujó (para el frente de encendido)...
      const s = new Float32Array(k);
      for (let j = 1; j < k; j++) s[j] = s[j - 1] + Math.hypot(this.rx[a + j] - this.rx[a + j - 1], this.ry[a + j] - this.ry[a + j - 1]);
      const Ls = s[k - 1] || 1e-6;
      tr.largo = Ls;
      // ...y desde la RAÍZ: el extremo más cerca del centro. Las ondas y la luz viajan de la raíz a
      // la punta, como en un tentáculo, sin importar para qué lado se dibujó el trazo.
      const dIni = Math.hypot(this.rx[a], this.ry[a]), dFin = Math.hypot(this.rx[a + k - 1], this.ry[a + k - 1]);
      const desdeInicio = dIni <= dFin;
      // Qué tan TENTÁCULO es el trazo: cuánto se aleja del centro por unidad de largo.
      tr.radial = Math.min(1, Math.max(0, (Math.abs(dFin - dIni) / Ls) * 1.5));
      const finTaper = Math.min(0.22, Ls * 0.4);
      for (let j = 0; j < k; j++) {
        const i = a + j;
        this.sNorm[i] = s[j] / Ls;
        const sa = desdeInicio ? s[j] : Ls - s[j];
        this.sAbs[i] = sa;
        this.afina[i] = (0.45 + 0.55 * suave(0, Math.min(0.04, Ls * 0.2), sa)) * (0.22 + 0.78 * suave(0, finTaper, Ls - sa));
        const borde = Math.min(s[j], Ls - s[j]);
        this.afinaDibujo[i] = 0.35 + 0.65 * suave(0, 0.012, borde);
        const jA = Math.max(j - 1, 0), jB = Math.min(j + 1, k - 1);
        const tx = this.rx[a + jB] - this.rx[a + jA], ty = this.ry[a + jB] - this.ry[a + jA];
        const l = Math.hypot(tx, ty) || 1;
        this.nx[i] = -ty / l; this.ny[i] = tx / l;
      }
    }
    for (let i = 0; i < n; i++) this.w[i] = suave(0.25, 1.0, Math.hypot(this.rx[i], this.ry[i]) / this.R);
    let sw = 0;
    for (let i = 0; i < n; i++) sw += 1 - 0.75 * this.w[i];
    this.pesoMedio = sw / (n || 1);

    // ── La cabeza: hacia dónde nada. Viene dada (dibujos de prueba) o se deduce del dibujo.
    let f = frente ?? cabeza(this.tipo, this.rasgos, [-cx, -cy]);
    const lf = Math.hypot(f[0], f[1]) || 1;
    this.frente = [f[0] / lf, f[1] / lf];
    this.angFrente = Math.atan2(this.frente[1], this.frente[0]);
    let amax = -Infinity, amin = Infinity;
    for (let i = 0; i < n; i++) {
      const al = this.rx[i] * this.frente[0] + this.ry[i] * this.frente[1];
      amax = Math.max(amax, al); amin = Math.min(amin, al);
    }
    this.semilargo = Math.max((amax - amin) / 2, 0.02);
    this.largoCuerpo = Math.max(amax - amin, 0.04);
    this.boca = amax;                         // distancia del centro a la boca, sobre la cabeza
    for (let i = 0; i < n; i++) {
      const al = this.rx[i] * this.frente[0] + this.ry[i] * this.frente[1];
      this.xi[i] = (amax - al) / Math.max(amax - amin, 1e-6);
    }

    this.colores = colores ?? coloresDe(this.tipo);
    // Pequeñas diferencias de carácter entre individuos de la misma especie.
    this.indiv = {
      fotoforos: this.tipo === 'medusa' || this.tipo === 'pez' ? Math.random() < 0.6 : Math.random() < C.fotoforos.prob * 0.6,
      peine: 0.6 + Math.random() * 0.7,
      onda: 0.8 + Math.random() * 0.5,
    };
    this.edad = yaNacido ? 6 : 0;
    this.nacido = nacido;
    this.vida = yaNacido ? 1 : 0;
    this.muerte = 0;
    this.muriendo = false;
    this.fase = 0.55 + Math.random() * 0.2;
    this.kappa = contraccion(this.fase);
    this.periodo = C.periodoLibre[0] + Math.random() * (C.periodoLibre[1] - C.periodoLibre[0]);
    this.rumbo = Math.atan2(this.frente[1], this.frente[0]);
    this.angulo = 0;
    this.torque = 0;
    this.agx = 0; this.agy = 0;
    this.prop = 0;                            // empuje a lo largo de la cabeza (u/s²)
    this.propX = 0; this.propY = 0;           // empuje uniforme (especies sin cabeza)
    this.escInicial = Math.min(1, this.E.radioMax / this.R) * escala;
    this.escObj = this.escInicial;
    this.esc = yaNacido ? this.escObj : 1;
    this.chispas = 0;
    this.faseNado = Math.random() * TAU;
    this.seudo = [Math.random() * TAU, Math.random() * TAU, Math.random() * TAU];

    // Conducta (la escribe el Mundo cada cuadro).
    this.deseo = this.rumbo;
    this.vObj = this.E.crucero;
    this.wMax = this.E.giro[0];
    this.susto = 0;
    this.destello = 0;           // destello de luz (susto, comer, capturar)
    this.hambre = this.tipo === 'depredador' ? C.caza.hambreInicial : 0;
    this.reserva = 0;            // comida acumulada (la ameba se divide al llegar a 1)
    this.comidas = 0;
    this.presas = [];
    this.objetivo = null;
    this.persigue = 0;
    this.descanso = 0;
    this.embiste = 0;
    // Tragado
    this.tragadoPor = null;
    this.tTrago = 0;
    this.tDig = 10;
    this.flashBlanco = 0;
  }

  get muerto() { return this.muerte >= 1; }
  // Tamaño "de comer": radio de giro escalado (un gusano largo y finito pesa menos que su largo).
  get tam() { return this.Rg * this.esc; }
  get libre() { return !this.tragadoPor && !this.muriendo && this.muerte < 1 && this.n > 0; }
  get digiriendo() { return this.presas.length > 0; }

  morir() { this.muriendo = true; }

  // La cabeza en el mundo.
  cabezaMundo() {
    const c = Math.cos(this.angulo), s = Math.sin(this.angulo);
    return [c * this.frente[0] - s * this.frente[1], s * this.frente[0] + c * this.frente[1]];
  }
  bocaMundo() {
    const [hx, hy] = this.cabezaMundo();
    const d = this.E.nado ? this.boca * this.esc * 0.9 : 0;
    return [this.cx + hx * d, this.cy + hy * d];
  }

  update(dt, t, mundo) {
    const C = CONFIG;
    const n = this.n;
    if (!n) { this.muerte = 1; return; }
    if (this.tragadoPor) { this._dentro(dt, t); return; }
    this.edad += dt;
    const vida = suave(C.vidaRampa[0], C.vidaRampa[1], this.edad);
    this.vida = vida;
    if (this.muriendo) this.muerte = Math.min(1, this.muerte + dt / 3.5);
    this.destello *= Math.exp(-dt / 0.5);
    this.flashBlanco *= Math.exp(-dt / 0.15);

    // ── El latido. Con reloj MIDI se engancha al compás de Ableton como un PLL.
    const reloj = mundo.ritmo?.reloj();
    if (reloj) {
      const negras = 4 * C.compasesPorLatido;
      const periodo = negras * 60 / reloj.bpm;
      const objetivo = (reloj.beat / negras) % 1;
      let dif = objetivo - this.fase; dif -= Math.round(dif);
      this.fase += dt / periodo + dif * Math.min(1, dt * 1.5);
    } else {
      this.fase += dt / this.periodo;
    }
    this.fase -= Math.floor(this.fase);
    const k = contraccion(this.fase);
    const dk = Math.max(0, k - this.kappa) / Math.max(dt, 1e-4);
    this.kappa = k;

    // Tamaño: crece al nacer hasta su tamaño adulto, y después sigue suave a `escObj` (que cambia
    // cuando come).
    if (this.edad < 3.2) this.esc = 1 + (this.escObj - 1) * suave(0.2, 3.2, this.edad);
    else this.esc += (this.escObj - this.esc) * (1 - Math.exp(-dt / 2));

    // ── La forma de reposo de este cuadro, en el marco del cuerpo.
    const E = this.E;
    const lat = E.latido * vida;
    const sx = this.esc * (1 - C.aprietaX * k * lat);
    const sy = this.esc * (1 + C.estiraY * k * lat);
    const { onda, vaiven } = C;
    const velO = onda.velocidad * this.indiv.onda;
    const tentaculos = E.nado ? 0.25 : 1;
    // Nado: una onda que corre de la cabeza a la cola, más rápida cuanto más apurado va.
    let nadoAmp = 0;
    if (E.nado) {
      const apuro = clamp(this.vObj / Math.max(E.rapido, 1e-3), 0, 1.5);
      this.faseNado += TAU * E.nado.hz * (0.7 + 1.6 * apuro) * dt;
      nadoAmp = E.nado.amp * this.largoCuerpo * this.esc * vida * (0.8 + 0.5 * apuro);
    }
    const fx = this.frente[0], fy = this.frente[1];
    const ameb = (E.ameboide ?? 0) * vida;
    // Seudópodo: la ameba se estira hacia donde quiere ir (en su marco).
    const beta = this.deseo - this.angulo;
    for (const tr of this.trazos) {
      const tent = (0.3 + 0.7 * tr.radial) * tentaculos;
      for (let i = tr.i0; i < tr.i0 + tr.n; i++) {
        const ww = this.w[i];
        let bx = this.rx[i] * sx, by = this.ry[i] * sy;
        if (ameb > 0) {
          const f = this.fi[i];
          const m = 1 + ameb * (0.5 * Math.sin(2 * f - 0.35 * t + this.seudo[0]) + 0.35 * Math.sin(3 * f + 0.27 * t + this.seudo[1])
            + 0.2 * Math.sin(5 * f - 0.6 * t + this.seudo[2]) + 0.9 * Math.max(0, Math.cos(f - beta)) ** 4);
          bx *= m; by *= m;
        }
        const a1 = (onda.base + onda.amplitud * ww * tent) * (1 + 0.5 * k) * vida * this.esc;
        const a2 = vaiven.amplitud * ww * vida * this.esc * tentaculos;
        let d = Math.sin(TAU * this.sAbs[i] / onda.largo - velO * t + tr.fase) * a1
          + Math.sin(TAU * this.sAbs[i] / vaiven.largo - vaiven.velocidad * t + tr.fase * 1.7) * a2;
        bx += this.nx[i] * d; by += this.ny[i] * d;
        if (nadoAmp) {
          const xi = this.xi[i];
          const lateral = nadoAmp * (0.12 + 0.88 * xi * xi) * Math.sin(TAU * xi / E.nado.onda - this.faseNado);
          bx += -fy * lateral; by += fx * lateral;
        }
        this.gx[i] = bx; this.gy[i] = by;
      }
    }

    // ── Centro y velocidad del centro, para la conducta.
    let cx = 0, cy = 0, vcx = 0, vcy = 0;
    for (let i = 0; i < n; i++) { cx += this.x[i]; cy += this.y[i]; vcx += this.vx[i]; vcy += this.vy[i]; }
    this.cx = cx / n; this.cy = cy / n; this.vcx = vcx / n; this.vcy = vcy / n;

    // Paredes blandas y no encimarse con los otros (fuerza uniforme).
    const Rc = this.R * this.esc;
    const A = mundo.aspecto;
    const limX = Math.max(0.1, A - 0.1 - 0.4 * Rc), limY = Math.max(0.1, 0.92 - 0.4 * Rc);
    const px = this.cx - clamp(this.cx, -limX, limX);
    const py = this.cy - clamp(this.cy, -limY, limY);
    let agx = -px * 1.2, agy = -py * 1.2;
    for (const o of mundo.organismos) {
      if (o === this || !o.libre || o.presas.includes(this)) continue;
      const ex = this.cx - o.cx, ey = this.cy - o.cy;
      const dist = Math.hypot(ex, ey), min = 0.6 * (Rc + o.R * o.esc);
      if (dist < min && dist > 1e-4) {
        const f = (min - dist) / min;
        agx += ex / dist * f * C.separacion; agy += ey / dist * f * C.separacion;
      }
    }
    this.agx = agx * vida; this.agy = agy * vida;

    // ── Rumbo: girar la cabeza hacia `deseo` y empujar.
    const [hx, hy] = this.cabezaMundo();
    const tragando = this.presas.some(p => p.tTrago < C.caza.trago);
    const vObj = this.vObj * (tragando ? 0.4 : 1);
    if (E.nado || this.tipo === 'medusa') {
      const err = envolver(this.deseo - Math.atan2(hy, hx));
      // El amortiguamiento de una rotación rígida es amort + arrastre (2.6): ω ≈ τ / 2.6.
      this.torque = 2.6 * clamp(1.2 * err, -this.wMax, this.wMax);
    } else {
      this.torque = 2.6 * (E.gira ?? 0.03) * (this.indiv.onda > 1.05 ? 1 : -1);
    }
    if (E.nado) {
      // Propulsión que alcanza vObj en ~0.3 s y no la pasa.
      const vh = this.vcx * hx + this.vcy * hy;
      this.prop = clamp(C.arrastre * vObj + 3 * (vObj - vh), -0.3, 0.9) * vida / this.pesoMedio;
      this.propX = 0; this.propY = 0;
    } else {
      this.prop = 0;
      const dx = Math.cos(this.deseo), dy = Math.sin(this.deseo);
      const vd = this.vcx * dx + this.vcy * dy;
      const a = clamp(C.arrastre * vObj + 2 * (vObj - vd), -0.1, 0.4) * vida;
      this.propX = dx * a; this.propY = dy * a;
    }

    // ── Física, en pasos de ≤ 1/120 s.
    const pasos = Math.min(4, Math.max(1, Math.ceil(dt * 120 - 0.01)));
    const h = dt / pasos;
    const empuje = (E.empuje ?? 0) * dk;
    for (let s = 0; s < pasos; s++) this._paso(h, t + s * h, empuje, vida);

    // Chispas que se desprenden de las puntas, más en cada contracción y al asustarse; muchas al morir.
    this.chispas += dt * (1.2 + 4 * k * E.latido + 10 * this.susto) * vida * (1 - this.muerte) * Math.min(1.5, Rc / 0.3) + (this.muriendo ? dt * 50 : 0);
    while (this.chispas >= 1) {
      this.chispas -= 1;
      let i = (Math.random() * n) | 0;
      if (this.w[i] < 0.4 && !this.muriendo) i = (Math.random() * n) | 0;
      const [a, b] = this.colores;
      const m = Math.random();
      mundo.particulas.chispa(this.x[i], this.y[i], this.vx[i] * 0.4, this.vy[i] * 0.4,
        a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m);
    }
  }

  _paso(h, t, empuje, vida) {
    const C = CONFIG;
    const { n, x, y, vx, vy, gx, gy, w } = this;
    let cx = 0, cy = 0, vcx = 0, vcy = 0;
    for (let i = 0; i < n; i++) { cx += x[i]; cy += y[i]; vcx += vx[i]; vcy += vy[i]; }
    cx /= n; cy /= n; vcx /= n; vcy /= n;
    // Rotación óptima de la forma de reposo sobre los puntos actuales (shape matching en 2D).
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) {
      const qx = x[i] - cx, qy = y[i] - cy;
      a += qx * gx[i] + qy * gy[i];
      b += qy * gx[i] - qx * gy[i];
    }
    const th = Math.atan2(b, a);
    this.angulo = th;
    const cs = Math.cos(th), sn = Math.sin(th);
    const vivo = 1 - this.muerte;            // al morir se suelta la forma: se disuelve en la corriente
    const hx = cs * this.frente[0] - sn * this.frente[1], hy = sn * this.frente[0] + cs * this.frente[1];
    // Empuje por la cabeza: el del nado (continuo) + el del latido (medusa).
    const ex = hx * (this.prop + empuje * vida) * vivo, ey = hy * (this.prop + empuje * vida) * vivo;
    const tau = this.torque * vida * vivo;
    const K0 = (this.E.rigidez ?? C.rigidez), Kn = C.rigidezNacer, puntas = 1 - (this.E.puntas ?? C.rigidezPuntas);
    const amort = C.amortiguacion, arr = C.arrastre;
    // Los que nadan tienen mucho más roce de costado que de frente: doblan en curva y no derrapan.
    const costado = this.E.nado ? 0.9 * vida : 0;
    const gxu = this.agx + this.propX, gyu = this.agy + this.propY;
    for (let i = 0; i < n; i++) {
      const ww = w[i];
      const K = (Kn + (K0 * (1 - puntas * ww) - Kn) * vida) * vivo;
      const ox = cs * gx[i] - sn * gy[i], oy = sn * gx[i] + cs * gy[i];
      const rx = x[i] - cx, ry = y[i] - cy;
      corriente(x[i], y[i], t, U);
      const peso = 1 - 0.75 * ww;
      let ax = K * (cx + ox - x[i]) - amort * (vx[i] - vcx) + arr * (U.x * vida - vx[i])
        + ex * peso - ry * tau + gxu;
      let ay = K * (cy + oy - y[i]) - amort * (vy[i] - vcy) + arr * (U.y * vida - vy[i])
        + ey * peso + rx * tau + gyu;
      if (costado) {
        const lado = (vx[i] - U.x) * -hy + (vy[i] - U.y) * hx;
        ax -= -hy * lado * costado; ay -= hx * lado * costado;
      }
      vx[i] += ax * h; vy[i] += ay * h;
      x[i] += vx[i] * h; y[i] += vy[i] * h;
    }
  }

  // ── TRAGADO ─────────────────────────────────────────────────────────────────────────────────
  // Lo llama el Mundo al atraparlo. Guarda dónde estaba cada punto en el marco del depredador.
  atrapar(P) {
    const C = CONFIG.caza;
    this.tragadoPor = P;
    this.tTrago = 0;
    this.flashBlanco = 1;
    const rel = Math.min(1, this.tam / Math.max(P.tam, 1e-6));
    this.tDig = C.digestion[0] + (C.digestion[1] - C.digestion[0]) * rel;
    const cs = Math.cos(-P.angulo), sn = Math.sin(-P.angulo);
    // Boca del depredador en su marco: lo más cercano a ella entra primero, como un fideo.
    const bocaD = P.E.nado ? P.boca * P.esc * 0.9 : 0;
    const mx = P.frente[0] * bocaD, my = P.frente[1] * bocaD;
    this.rho = new Float32Array(this.n);
    let maxRho = 1e-6;
    for (let i = 0; i < this.n; i++) {
      const qx = this.x[i] - P.cx, qy = this.y[i] - P.cy;
      this.ax[i] = cs * qx - sn * qy; this.ay[i] = sn * qx + cs * qy;
      this.vx[i] = 0; this.vy[i] = 0;
      this.rho[i] = Math.hypot(this.ax[i] - mx, this.ay[i] - my);
      maxRho = Math.max(maxRho, this.rho[i]);
    }
    for (let i = 0; i < this.n; i++) this.rho[i] /= maxRho;
    // Adentro ocupa ~45 % del radio del que lo come, girado para que su cabeza mire a la cola del otro.
    this.escDentro = Math.min(this.esc, 0.45 * P.R * P.esc / this.R);
    this.giroDentro = Math.atan2(-P.frente[1], -P.frente[0]) - this.angFrente;
    this.escAntes = this.esc;
  }

  get digestion() { return this.tragadoPor ? clamp((this.tTrago - CONFIG.caza.trago) / this.tDig, 0, 1) : 0; }

  _dentro(dt, t) {
    const P = this.tragadoPor;
    const C = CONFIG.caza;
    this.tTrago += dt;
    this.flashBlanco *= Math.exp(-dt / 0.15);
    const u0 = Math.min(1, this.tTrago / C.trago);
    const d = this.digestion;
    const cs = Math.cos(P.angulo), sn = Math.sin(P.angulo);
    // Boca y panza en el marco del depredador. La panza queda un poco atrás del centro.
    const mx = P.frente[0] * P.boca * P.esc * (P.E.nado ? 0.9 : 0), my = P.frente[1] * P.boca * P.esc * (P.E.nado ? 0.9 : 0);
    const exP = -P.frente[0] * 0.1 * P.semilargo * P.esc, eyP = -P.frente[1] * 0.1 * P.semilargo * P.esc;
    const s = this.escDentro * (1 - 0.65 * d) * (1 - 0.08 * P.kappa);
    const g = this.giroDentro + 0.3 * Math.sin(0.4 * t + this.faseNado);
    const gc = Math.cos(g), gs = Math.sin(g);
    const k = 1 - Math.exp(-10 * dt);
    let cx = 0, cy = 0;
    for (let i = 0; i < this.n; i++) {
      // Dentro (marco del depredador): forma propia, achicada y girada.
      const bx = exP + s * (gc * this.rx[i] - gs * this.ry[i]);
      const by = eyP + s * (gs * this.rx[i] + gc * this.ry[i]);
      let tx = bx, ty = by;
      if (u0 < 1) {
        // Cada punto viaja por una curva que pasa cerca de la boca (embudo), y lo más lejos de la
        // boca sale más tarde: la presa se estira al entrar.
        const u = suave(0, 1, (u0 - 0.5 * this.rho[i]) / 0.5);
        const a0 = (1 - u) * (1 - u), a1 = 2 * u * (1 - u), a2 = u * u;
        tx = a0 * this.ax[i] + a1 * mx + a2 * bx;
        ty = a0 * this.ay[i] + a1 * my + a2 * by;
      }
      const wx = P.cx + cs * tx - sn * ty, wy = P.cy + sn * tx + cs * ty;
      let dx = (wx - this.x[i]) * k, dy = (wy - this.y[i]) * k;
      const l = Math.hypot(dx, dy);
      if (l > 0.05) { dx *= 0.05 / l; dy *= 0.05 / l; }
      this.x[i] += dx; this.y[i] += dy;
      this.vx[i] = dx / Math.max(dt, 1e-4); this.vy[i] = dy / Math.max(dt, 1e-4);
      cx += this.x[i]; cy += this.y[i];
    }
    this.cx = cx / this.n; this.cy = cy / this.n;
    // Si el que lo comió se está disolviendo, se disuelve con él.
    if (P.muriendo || P.muerte > 0) this.muerte = Math.max(this.muerte, P.muerte);
    if (d >= 1 || P.muerte >= 1) this.muerte = 1;
  }

  // Arma las líneas de luz. El color se calcula acá (CPU) y la GPU sólo pinta el perfil de la
  // línea (núcleo + halo).
  dibujar(lote, t, ritmo, tmp) {
    const C = CONFIG;
    const vivo = 1 - this.muerte;
    if (vivo <= 0 || !this.n) return;
    const { X, Y, HW, R, G, B, E } = tmp;
    const frente = this.edad / C.encendido * 1.1 - 0.05;
    const k = this.kappa, vida = this.vida;
    let [cA, cB] = this.colores;
    const D = C.colorDibujo;
    const pulso = ritmo?.pulso ?? 0;
    const pe = C.peine, peineAmp = pe.intensidad * this.indiv.peine * vida;
    // Tragado: se va tiñendo del color del que se lo comió y se apaga.
    const P = this.tragadoPor, dig = this.digestion;
    let brillo = 1, ancho = 1;
    if (P) {
      const m = Math.min(1, dig * 1.3);
      const mezcla = (a, b) => [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m];
      cA = mezcla(cA, P.colores[0]); cB = mezcla(cB, P.colores[1]);
      brillo = 0.9 * Math.sqrt(1 - dig);
      ancho = 0.6;
    }
    const extra = this.destello * 1.4 + (this.susto ? 0.6 * this.susto : 0);
    const blanco = this.flashBlanco * 2.5;
    const raiz = Math.sqrt(this.esc);
    // El depredador que acecha baja su luz: un rojo que se apaga es peligro.
    const ver = vivo * brillo * (1 - 0.55 * (this.acecho ?? 0));
    for (const tr of this.trazos) {
      for (let j = 0; j < tr.n; j++) {
        const i = tr.i0 + j;
        const sn = this.sNorm[i];
        const enc = 1 - suave(frente - 0.06, frente, sn);
        E[j] = enc;
        const flash = (frente < 1.2 ? Math.exp(-(((sn - frente) / 0.035) ** 2)) * 2.2 : 0) + blanco;
        const tor = (0.5 + 0.5 * Math.sin(TAU * this.sAbs[i] / 0.8 + 0.5 * t + tr.fase)) * 0.75;
        const peine = Math.pow(Math.max(0, Math.sin(TAU * this.sAbs[i] / pe.largo - pe.velocidad * t + tr.fase)), pe.filo) * peineAmp;
        const I = 0.7 + 0.45 * k * vida * this.E.latido + peine + pulso * 0.8 + extra;
        const e1 = 1 - enc;
        R[j] = (D[0] * e1 + (cA[0] + (cB[0] - cA[0]) * tor) * I * enc + flash) * ver;
        G[j] = (D[1] * e1 + (cA[1] + (cB[1] - cA[1]) * tor) * I * enc + flash) * ver;
        B[j] = (D[2] * e1 + (cA[2] + (cB[2] - cA[2]) * tor) * I * enc + flash) * ver;
        const p = this.p[i];
        const wD = (C.anchoDibujo[0] + C.anchoDibujo[1] * p) * this.afinaDibujo[i];
        const wO = (C.anchoOrganismo[0] + C.anchoOrganismo[1] * p) * this.afina[i] * (1 + 0.2 * k * this.E.latido) * raiz * ancho;
        HW[j] = (wD + (wO - wD) * enc) / C.nucleo;
        X[j] = this.x[i]; Y[j] = this.y[i];
      }
      if (tr.punto) { lote.punto(X[0], Y[0], HW[0] * 1.8, R[0], G[0], B[0], C.nucleo, 0.5); continue; }
      lote.cinta(tr.n, X, Y, HW, R, G, B, C.nucleo, 0.45);

      if (this.indiv.fotoforos && !P) {
        const paso = C.fotoforos.paso;
        for (let j = 1; j < tr.n; j++) {
          const i = tr.i0 + j;
          if (Math.floor(this.sAbs[i] / paso) === Math.floor(this.sAbs[i - 1] / paso)) continue;
          const ola = Math.pow(0.5 + 0.5 * Math.sin(TAU * this.sAbs[i] / 0.55 - 2.4 * t + tr.fase), 8);
          const f = (0.35 + 1.7 * ola + pulso + extra) * E[j] * vida * vivo;
          lote.punto(X[j], Y[j], HW[j] * C.nucleo * 4.2,
            (cA[0] * 0.65 + 0.35) * f, (cA[1] * 0.65 + 0.35) * f, (cA[2] * 0.65 + 0.35) * f, 0.3, 0.55);
        }
      }

      // Membrana: la misma línea, muy ancha y tenue. La ameba la tiene mucho más (cuerpo gelatinoso).
      const mem = C.membrana.intensidad * (this.E.membrana ?? 1) * (0.7 + 0.6 * k * vida) * vida * ver;
      if (mem > 0.0005) {
        for (let j = 0; j < tr.n; j++) {
          const i = tr.i0 + j;
          HW[j] = C.membrana.ancho * raiz * (0.55 + 0.45 * this.afina[i]) * (1 + 0.15 * k) * (P ? 0.6 : 1);
          const m = mem * E[j];
          R[j] = cA[0] * m; G[j] = cA[1] * m; B[j] = cA[2] * m;
        }
        lote.cinta(tr.n, X, Y, HW, R, G, B, 0.001, 1);
      }
    }
    if (P) return;
    // Resplandor de cuerpo. Mientras digiere, la panza brilla con el color de lo que comió.
    const g = (0.05 + 0.07 * k * this.E.latido + 0.1 * this.destello) * vida * vivo;
    lote.punto(this.cx, this.cy, this.R * this.esc * 1.1, cA[0] * g, cA[1] * g, cA[2] * g, 0.001, 1);
    for (const presa of this.presas) {
      const q = 0.18 * (1 - presa.digestion) * vivo;
      const [pc] = presa.colores;
      lote.punto(presa.cx, presa.cy, presa.R * presa.escDentro * 1.6, pc[0] * q, pc[1] * q, pc[2] * q, 0.001, 1);
    }
  }
}
