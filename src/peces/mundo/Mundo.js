import { CONFIG } from '../config.js';
import { Organismo, suave, envolver } from './Organismo.js';
import { hex, separarIndividuos, clasificar, nombreDe } from './Especies.js';
import { medirRasgos } from './Rasgos.js';
import { Particulas } from './Particulas.js';

const MAX_PUNTOS_DIBUJO = 40000;
const ESCALA = 16384;   // máximo de puntos por línea que se arma de una vez

// Valida lo que llega del iPad: [u, v, presión, u, v, presión, ...] con u, v en 0..1 del cuadro.
function numeros(pts) {
  if (!Array.isArray(pts) || pts.length % 3 !== 0) return null;
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    const u = Number(pts[i]), v = Number(pts[i + 1]), p = Number(pts[i + 2]);
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    out[i] = Math.min(Math.max(u, -0.05), 1.05);
    out[i + 1] = Math.min(Math.max(v, -0.05), 1.05);
    out[i + 2] = Number.isFinite(p) ? Math.min(Math.max(p, 0), 1) : 0.5;
  }
  return out;
}

// EL MUNDO: los dibujos en vivo (uno por iPad), los organismos y las partículas.
// La salida es la dueña de todo: el iPad sólo manda trazos y la orden de soltar.
export class Mundo {
  constructor({ ritmo } = {}) {
    this.ritmo = ritmo;
    this.aspecto = 16 / 9;
    this.organismos = [];
    this.dibujos = new Map();       // sesión del iPad → { trazos: [{id, pts, fin}], fuera, cambio }
    this.particulas = new Particulas();
    this.alAviso = null;     // (sesión, texto, color) → al iPad que dibujó ese organismo
    this.capturas = 0;
    this.pausaCaza = 0;
    this.t = 0;
    this.creados = 0;
    const F = () => new Float32Array(ESCALA);
    this.tmp = { X: F(), Y: F(), HW: F(), R: F(), G: F(), B: F(), E: F() };
  }

  setAspecto(a) { this.aspecto = a; }

  // u, v del cuadro del iPad (v hacia abajo) → mundo (y hacia arriba). El cuadro del iPad tiene
  // el mismo aspecto que esta pantalla, así que el dibujo sale con sus proporciones.
  aMundo(pts) {
    const A = this.aspecto, out = new Array(pts.length);
    for (let i = 0; i < pts.length; i += 3) {
      out[i] = (pts[i] * 2 - 1) * A;
      out[i + 1] = 1 - pts[i + 1] * 2;
      out[i + 2] = pts[i + 2];
    }
    return out;
  }

  dibujo(sesion) {
    let d = this.dibujos.get(sesion);
    if (!d) { d = { trazos: [], fuera: null, cambio: this.t }; this.dibujos.set(sesion, d); }
    return d;
  }

  // Mensajes del iPad (ya con `de`, la sesión, que les pone la sala).
  mensaje(m) {
    if (!m || typeof m.de !== 'string') return;
    if (m.t === 'ipad-fuera') {
      const d = this.dibujos.get(m.de);
      if (d) d.fuera = this.t;
      return;
    }
    const ya = this.soltadosSolos?.get(m.de);
    if (ya && (m.t === 'dibujo' || m.t === 'hola')) {
      this.soltadosSolos.delete(m.de);
      if (this.alAviso) this.alAviso(m.de, 'Tu dibujo ya nadaba en la pantalla', '#9be7ff', { borrar: [...ya] });
    }
    if (ya && m.t === 'trazo' && ya.has(m.id)) return;
    const d = this.dibujo(m.de);
    d.fuera = null;
    d.cambio = this.t;
    switch (m.t) {
      case 'trazo': {
        const pts = numeros(m.pts ?? []);
        if (!pts || typeof m.id !== 'string') return;
        let tr = d.trazos.find(x => x.id === m.id);
        if (!tr) { tr = { id: m.id, pts: [], fin: false }; d.trazos.push(tr); }
        if (this.puntosDe(d) + pts.length / 3 > MAX_PUNTOS_DIBUJO) return;
        for (const n of pts) tr.pts.push(n);
        if (m.fin) { tr.fin = true; this.previa(m.de, d); }
        break;
      }
      case 'deshacer': d.trazos.pop(); if (d.trazos.length) this.previa(m.de, d); else { d.previa = null; d.textoPrevia = null; } break;
      case 'borrar': d.trazos = []; d.previa = null; d.textoPrevia = null; break;
      case 'dibujo': {
        // Al reconectar el iPad manda su dibujo entero: se reemplaza el que había.
        const trazos = [];
        let total = 0;
        for (const t of Array.isArray(m.trazos) ? m.trazos : []) {
          const pts = numeros(t?.pts ?? []);
          if (!pts || !pts.length || typeof t.id !== 'string' || ya?.has(t.id)) continue;
          total += pts.length / 3;
          if (total > MAX_PUNTOS_DIBUJO) break;
          trazos.push({ id: t.id, pts, fin: t.fin !== false });
        }
        d.trazos = trazos;
        break;
      }
      case 'soltar': this.soltar(m.de); break;
      default: break;
    }
  }

  puntosDe(d) { let n = 0; for (const t of d.trazos) n += t.pts.length / 3; return n; }

  // Mientras se dibuja: qué va a ser. El trazo en vivo se tiñe un poco del color de la especie y el
  // iPad lo dice ("Va a ser: Pez"), así el público aprende qué forma da qué bicho.
  previa(sesion, d) {
    const trazos = d.trazos.filter(t => t.pts.length >= 3).map(t => this.aMundo(t.pts));
    if (!trazos.length) return;
    const partes = separarIndividuos(trazos, medirRasgos);
    const especies = partes.map(p => clasificar(medirRasgos(p)));
    const primera = especies[0];
    d.previa = CONFIG.especies[primera]?.paleta[0] ?? null;
    const cuenta = {};
    for (const e of especies) cuenta[e] = (cuenta[e] ?? 0) + 1;
    const texto = especies.length === 1 ? `Va a ser: ${nombreDe(primera)}`
      : `Van a ser: ${Object.entries(cuenta).map(([k, v]) => (v > 1 ? `${v} ${nombreDe(k, true)}` : nombreDe(k))).join(' y ')}`;
    if (texto !== d.textoPrevia) { d.textoPrevia = texto; this.avisar(sesion, texto, d.previa ?? [1, 1, 1]); }
  }

  // El dibujo se vuelve organismo(s). Si tiene varios cuerpos, cada uno nace aparte y con su propia
  // especie. `opciones`: especie forzada y cabeza (dibujos de prueba), a qué iPad avisarle, sin crías.
  soltar(sesion, opciones = {}) {
    const d = this.dibujos.get(sesion);
    if (!d || !d.trazos.length) return null;
    const trazos = d.trazos.filter(t => t.pts.length >= 3).map(t => this.aMundo(t.pts));
    d.trazos = [];
    d.previa = null;
    d.textoPrevia = null;
    if (!trazos.length) return null;
    const partes = opciones.especie ? [trazos] : separarIndividuos(trazos, medirRasgos);
    const nacidos = [];
    for (const parte of partes) {
      const org = new Organismo(parte, { nacido: this.t, sesion: opciones.avisoA ?? sesion,
        especie: opciones.especie, frente: opciones.frente });
      if (!org.n) continue;
      this.nacer(org, true);
      nacidos.push(org);
    }
    if (!nacidos.length) return null;
    // Un pez solo llega con dos crías: el cardumen se ve enseguida.
    if (nacidos.length === 1 && nacidos[0].tipo === 'pez' && !opciones.sinCrias && this.cantidad <= 12) {
      this.crias(nacidos[0], 2);
    }
    const quien = opciones.avisoA ?? sesion;
    if (nacidos.length === 1) this.avisar(quien, `Nació: ${nacidos[0].E.nombre}`, nacidos[0].colores[0]);
    else {
      const cuenta = {};
      for (const o of nacidos) cuenta[o.tipo] = (cuenta[o.tipo] ?? 0) + 1;
      const texto = Object.entries(cuenta).map(([k, v]) => (v > 1 ? `${v} ${nombreDe(k, true)}` : nombreDe(k))).join(' y ');
      this.avisar(quien, `Nacieron: ${texto}`, nacidos[0].colores[0]);
    }
    return nacidos[0];
  }

  // Crías: copias más chicas del mismo dibujo, al lado, que nacen con su propio encendido.
  crias(madre, n) {
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2, dist = madre.R * (1.2 + Math.random() * 0.6);
      const ox = Math.cos(ang) * dist, oy = Math.sin(ang) * dist * 0.6;
      // Nacen ya chicas: el dibujo de la madre achicado alrededor de su centro.
      const e = 0.6 + Math.random() * 0.15;
      const trazos = madre.trazos.map(tr => {
        const pts = [];
        for (let i = tr.i0; i < tr.i0 + tr.n; i++) pts.push(madre.cx + (madre.x[i] - madre.cx) * e + ox, madre.cy + (madre.y[i] - madre.cy) * e + oy, madre.p[i]);
        return pts;
      });
      const cria = new Organismo(trazos, { especie: madre.tipo, nacido: this.t, sesion: madre.sesion, frente: madre.frente });
      cria.derivado = true;
      cria.edad = -0.4 * (k + 1);      // se encienden un poco después que la madre
      this.nacer(cria, false);
    }
  }

  nacer(org, chispas) {
    this.organismos.push(org);
    this.creados++;
    if (chispas) {
      const [a, b] = org.colores;
      const paso = Math.max(1, Math.round(org.n / 140));
      for (let i = 0; i < org.n; i += paso) {
        const m = Math.random();
        this.particulas.chispa(org.x[i], org.y[i], (Math.random() - 0.5) * 0.06, (Math.random() - 0.5) * 0.06,
          a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m, { dur: 1.2 + Math.random() * 1.8 });
      }
    }
    // Topes. Si sobran se disuelven (no desaparecen de golpe): primero las crías e hijas, después el
    // más viejo. Los tragados no cuentan. El plancton tiene su propio tope (es comida, no ocupa lugar).
    // Primero los topes propios (plancton, depredadores) y después el general: así un solo
    // nacimiento nunca saca a dos.
    const plancton = this.organismos.filter(o => o.libre && o.tipo === 'plancton');
    for (let i = 0; i < plancton.length - CONFIG.maxPlancton; i++) plancton[i].morir();
    const cazadores = this.organismos.filter(o => o.libre && o.tipo === 'depredador');
    for (let i = 0; i < cazadores.length - CONFIG.maxDepredadores; i++) cazadores[i].morir();
    if (org.tipo === 'plancton') return;      // el plancton no le saca el lugar a nadie
    const vivos = this.organismos.filter(o => o.libre && o.tipo !== 'plancton' && o !== org);
    const sobran = vivos.length + 1 - CONFIG.maxOrganismos;
    if (sobran > 0) {
      const orden = [...vivos.filter(o => o.derivado), ...vivos.filter(o => !o.derivado)];
      for (let i = 0; i < sobran; i++) orden[i]?.morir();
    }
  }

  avisar(sesion, texto, color) {
    if (sesion && this.alAviso) this.alAviso(sesion, texto, hex(color));
  }

  soltarTodos() { for (const s of [...this.dibujos.keys()]) this.soltar(s); }

  limpiar() { for (const o of this.organismos) o.morir(); }

  get cantidad() { return this.organismos.filter(o => o.libre && o.tipo !== 'plancton').length; }

  update(dt, t) {
    this.t = t;
    // Un iPad que se fue con un dibujo a medias: si no vuelve, se suelta solo.
    for (const [s, d] of this.dibujos) {
      if (d.fuera != null && t - d.fuera > CONFIG.esperaIpadFuera) {
        if (d.trazos.length) {
          // Se recuerdan los trazos soltados: si el iPad vuelve y los reenvía, se ignoran y se le
          // pide que los borre (si no, el mismo dibujo nacía dos veces).
          (this.soltadosSolos ??= new Map()).set(s, new Set(d.trazos.map(x => x.id)));
          this.soltar(s);
        }
        this.dibujos.delete(s);
      }
    }
    this.pausaCaza = Math.max(0, (this.pausaCaza ?? 0) - dt);
    this.brotar(dt);
    this.ecologia(dt, t);
    for (const o of this.organismos) o.update(dt, t, this);
    this.digestiones();
    this.organismos = this.organismos.filter(o => !o.muerto);
    this.particulas.update(dt, t, this.aspecto);
  }

  // La comida nunca se acaba: con poco plancton (y alguien que lo coma), cada tanto un copo de nieve
  // marina se enciende y se vuelve un plancton.
  brotar(dt) {
    this.brote = (this.brote ?? 0) + dt;
    if (this.brote < CONFIG.broteCada) return;
    this.brote = 0;
    const libres = this.organismos.filter(o => o.libre);
    const plancton = libres.filter(o => o.tipo === 'plancton').length;
    if (plancton >= 3 || !libres.some(o => o.tipo !== 'plancton')) return;
    const A = this.aspecto;
    const cx = (Math.random() * 2 - 1) * (A - 0.4), cy = (Math.random() * 2 - 1) * 0.7;
    const trazos = [];
    for (let k = 0; k < 3 + ((Math.random() * 3) | 0); k++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * 0.05;
      trazos.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0.5]);
    }
    const org = new Organismo(trazos, { especie: 'plancton', nacido: this.t });
    org.derivado = true;
    this.nacer(org, false);
  }

  // ── EL ECOSISTEMA ─────────────────────────────────────────────────────────────────────────────
  // Una pasada por organismo, O(n²) sobre organismos: decide hacia dónde quiere ir cada uno (`deseo`),
  // a qué velocidad (`vObj`) y qué tan rápido puede doblar (`wMax`). El cuerpo lo ejecuta en update.
  ecologia(dt, t) {
    const C = CONFIG, cz = C.caza;
    const libres = this.organismos.filter(o => o.libre);
    // Presas disponibles para el refugio: con muy pocas, nadie caza (que nunca quede la pantalla vacía).
    const presas = libres.filter(o => o.tipo !== 'depredador').length;
    for (const o of libres) {
      // Pudo dejar de ser libre en este mismo cuadro (lo atraparon, se dividió).
      if (!o.libre) continue;
      const E = o.E;
      const vivo = o.vida > 0.5;
      // Vagabundeo: el rumbo pasea despacio. Las medusas tienden a subir.
      o.rumbo += (Math.random() - 0.5) * dt * (E.nado ? 1.6 : 0.8);
      if (o.tipo === 'medusa') o.rumbo += envolver(Math.PI / 2 - o.rumbo) * dt * 0.05;
      let dx = Math.cos(o.rumbo), dy = Math.sin(o.rumbo);
      let vObj = E.crucero, wMax = E.giro[0];
      o.susto = Math.max(0, o.susto - dt * 0.8);

      // Paredes: lejos del borde el deseo apunta adentro.
      const A = this.aspecto, Rc = o.R * o.esc;
      const limX = Math.max(0.1, A - 0.2 - 0.4 * Rc), limY = Math.max(0.1, 0.85 - 0.4 * Rc);
      const fx = o.cx - Math.min(Math.max(o.cx, -limX), limX), fy = o.cy - Math.min(Math.max(o.cy, -limY), limY);
      dx -= fx * 8; dy -= fy * 8;

      // CARDUMEN (boids): separación, alineación y cohesión con los de su especie.
      if (E.cardumen) {
        let sx = 0, sy = 0, ax = 0, ay = 0, mx = 0, my = 0, nAli = 0, nCoh = 0;
        for (const q of libres) {
          if (q === o || q.tipo !== o.tipo) continue;
          const ex = o.cx - q.cx, ey = o.cy - q.cy, d = Math.hypot(ex, ey);
          const s = 1.6 * (o.tam + q.tam) + 0.05;
          if (d < s && d > 1e-4) { sx += ex / d * (s - d) / s; sy += ey / d * (s - d) / s; }
          if (d < 0.8) { const [hx, hy] = q.cabezaMundo(); ax += hx; ay += hy; nAli++; }
          if (d < 1.0) { mx += q.cx; my += q.cy; nCoh++; }
          // Contagio del susto: si uno se espanta, se espantan los de al lado.
          if (d < 0.7) o.susto = Math.max(o.susto, 0.6 * q.susto);
        }
        dx += 2 * sx; dy += 2 * sy;
        if (nAli) { const l = Math.hypot(ax, ay) || 1; dx += 1.3 * ax / l; dy += 1.3 * ay / l; }
        if (nCoh) { dx += 0.9 * (mx / nCoh - o.cx) / 0.6; dy += 0.9 * (my / nCoh - o.cy) / 0.6; }
      }

      // Buscar comida chica al pasar (peces tras el plancton).
      if (E.come.length && o.tipo !== 'depredador' && !o.digiriendo) {
        let mejor = null, md = 0.9;
        for (const q of libres) {
          if (!this.comestible(o, q)) continue;
          const d = Math.hypot(q.cx - o.cx, q.cy - o.cy);
          if (d < md) { md = d; mejor = q; }
        }
        if (mejor && o.tipo !== 'medusa') { dx += 2.5 * (mejor.cx - o.cx) / md; dy += 2.5 * (mejor.cy - o.cy) / md; }
      }

      // HUIDA: los que pueden ser comidos se escapan de un depredador cercano con hambre.
      if (E.huye) {
        let hx = 0, hy = 0;
        for (const q of libres) {
          if (q.tipo !== 'depredador' || !this.comestible(q, o, true)) continue;
          const ex = o.cx - q.cx, ey = o.cy - q.cy, d = Math.hypot(ex, ey);
          // Lo ven tarde: un cardumen no huye de cualquier sombra, sólo del que se acerca.
          const radio = 0.3 + 1.8 * q.tam;
          if (q.digiriendo) continue;    // el que está digiriendo no asusta
          if (d < radio && (q.hambre >= cz.umbral || d < 0.35)) {
            const f = (radio - d) / radio;
            hx += ex / d * f; hy += ey / d * f;
            // EFECTO FUENTE: además de alejarse, se corre al costado de la trompa del cazador; el
            // cardumen se abre a los dos lados y se vuelve a cerrar detrás.
            const [qx, qy] = q.cabezaMundo();
            const lado = Math.sign(qx * ey - qy * ex) || 1;
            hx += -qy * lado * 0.8 * f; hy += qx * lado * 0.8 * f;
            if (o.susto < 0.5) o.destello = 1;   // destello de susto: bioluminiscencia defensiva
            o.susto = 1;
          }
        }
        dx += 5 * hx; dy += 5 * hy;
      }
      // La huida cansa: a toda velocidad dura ~2.5 s y se recupera despacio. Sin esto un pez más
      // rápido que el depredador no era atrapado nunca.
      o.energia = Math.min(1, (o.energia ?? 1) + dt * 0.15);
      if (o.susto > 0.3 && o.energia > 0.15) { vObj = E.rapido; wMax = E.giro[1]; o.energia -= dt * 0.55; }

      // DEPREDADOR: hambre, elegir presa, perseguir, embestir, atrapar.
      if (o.tipo === 'depredador' && vivo) {
        if (!o.digiriendo) o.hambre = Math.min(1, o.hambre + dt * cz.hambreSube);
        // Hambruna: con el hambre al máximo mucho tiempo, se apaga y se va.
        o.hambreMax = o.hambre >= 1 ? (o.hambreMax ?? 0) + dt : 0;
        if (o.hambreMax > cz.hambruna) {
          o.morir();
          this.avisar(o.sesion, `Tu ${o.E.nombre.toLowerCase()} se fue al fondo sin comer`, o.colores[0]);
          continue;
        }
        o.descanso = Math.max(0, o.descanso - dt);
        const caza = o.hambre >= cz.umbral && !o.digiriendo && o.descanso <= 0 && presas > cz.refugio;
        if (!caza) { o.objetivo = null; o.persigue = 0; o.embiste = 0; }
        else {
          if (!o.objetivo || !this.comestible(o, o.objetivo) || (o.elegido = (o.elegido ?? 0) + dt) > 1) {
            o.elegido = 0;
            let mejor = null, md = cz.alcance;
            for (const q of libres) {
              if (!this.comestible(o, q)) continue;
              const d = Math.hypot(q.cx - o.cx, q.cy - o.cy);
              if (d < md * (o.objetivo === q ? 1.4 : 1)) { md = d; mejor = q; }
            }
            o.objetivo = mejor;
          }
          const q = o.objetivo;
          if (q) {
            o.persigue += dt;
            const [bx, by] = o.bocaMundo();
            const d = Math.hypot(q.cx - bx, q.cy - by);
            // Apunta adonde VA a estar la presa.
            const adelanto = Math.min(d / Math.max(E.rapido, 0.05), 1.2);
            const tx = q.cx + q.vcx * adelanto - o.cx, ty = q.cy + q.vcy * adelanto - o.cy, tl = Math.hypot(tx, ty) || 1;
            dx = dx * 0.3 + 4 * tx / tl; dy = dy * 0.3 + 4 * ty / tl;
            vObj = E.rapido; wMax = E.giro[1];
            const rCap = 0.3 * o.tam + 0.5 * q.tam + 0.04;
            if (d < rCap * 4 && o.embiste <= 1.1) {
              if (o.embiste === 0) o.destello = Math.max(o.destello, 1.2);   // la embestida se ve
              o.embiste += dt; vObj = E.embestida; wMax = E.giro[2];
            }
            if (d < rCap && this.pausaCaza <= 0) this.capturar(o, q);
            else if (o.persigue > cz.abandona || (o.embiste > 1.1 && d > rCap * 4)) {
              // Embestida fallida: descansa poco. Persecución larga sin éxito: descansa más.
              o.descanso = o.embiste > 1.1 ? 2.5 : 5;
              o.objetivo = null; o.persigue = 0; o.embiste = 0;
            }
          } else o.persigue = 0;
        }
      }

      // MEDUSA: no persigue; lo que se le enreda en los tentáculos, lo come.
      if (E.pica && vivo && !o.digiriendo && this.pausaCaza <= 0) {
        for (const q of libres) {
          if (!this.comestible(o, q)) continue;
          if (Math.hypot(q.cx - o.cx, q.cy - o.cy) > (o.R * o.esc + q.R * q.esc)) continue;
          const r = 0.5 * q.tam + 0.03;
          let toca = false;
          for (let i = 0; i < o.n && !toca; i += 4) if (o.w[i] > 0.35 && Math.hypot(o.x[i] - q.cx, o.y[i] - q.cy) < r) toca = true;
          if (toca) { this.capturar(o, q); break; }
        }
      }

      // Los que comen al pasar (pez tras plancton) atrapan con la boca.
      if (E.come.length && o.tipo !== 'depredador' && !E.pica && vivo && !o.digiriendo && this.pausaCaza <= 0) {
        const [bx, by] = o.bocaMundo();
        for (const q of libres) {
          if (!this.comestible(o, q)) continue;
          if (Math.hypot(q.cx - bx, q.cy - by) < 0.3 * o.tam + 0.5 * q.tam + 0.03) { this.capturar(o, q); break; }
        }
      }

      // NIEVE MARINA: la engloban la ameba, el pez, el gusano y el caracol. La ameba junta reserva
      // y al llenarla se divide.
      if (E.nieve && vivo) {
        const [bx, by] = o.bocaMundo();
        const comidos = this.particulas.comerNieve(bx, by, Math.max(0.05, 0.55 * o.tam), o);
        if (comidos) {
          o.reserva += comidos * (o.tipo === 'ameba' ? 0.09 : 0.03);
          o.destello = Math.max(o.destello, 0.35);
        }
        if (o.tipo === 'ameba' && o.reserva >= 1 && this.cantidad < C.maxOrganismos - 2) this.dividir(o);
      }

      // ACECHO: el cazador que persigue baja su luz (un rojo que se apaga es peligro).
      const acecha = o.tipo === 'depredador' && o.objetivo && o.embiste === 0 ? 1 : 0;
      o.acecho = (o.acecho ?? 0) + (acecha - (o.acecho ?? 0)) * Math.min(1, dt * 2);
      o.deseo = Math.atan2(dy, dx);
      o.vObj = vObj;
      o.wMax = wMax;
    }
  }

  // ¿P se puede comer a Q? (sinPausa: para la huida, que no depende de la pausa global).
  comestible(P, Q, sinPausa = false) {
    if (P === Q || !Q.libre || !P.libre || Q.digiriendo || P.tragadoPor) return false;
    if (!P.E.come.includes(Q.tipo)) return false;
    if (!sinPausa && Q.edad < CONFIG.caza.inmunidad) return false;
    const grandes = ['depredador', 'medusa'];
    const prop = grandes.includes(P.tipo) && grandes.includes(Q.tipo) ? 0.5 : CONFIG.caza.proporcion;
    return Q.tam <= prop * P.tam;
  }

  capturar(P, Q) {
    Q.atrapar(P);
    P.presas.push(Q);
    P.hambre = Math.max(0, P.hambre - 0.5);
    P.objetivo = null; P.persigue = 0; P.embiste = 0;
    P.destello = 1;
    this.pausaCaza = CONFIG.caza.pausaGlobal;
    this.capturas = (this.capturas ?? 0) + 1;
    // Lo que el atrapado tenía adentro muere con él.
    for (const r of Q.presas) r.muerte = 1;
    Q.presas = [];
    const [a] = Q.colores;
    for (let i = 0; i < 26; i++) {
      this.particulas.chispa(Q.cx, Q.cy, (Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.25, 1, 1, 1, { dur: 0.5 + Math.random() * 0.8 });
      this.particulas.chispa(Q.cx, Q.cy, (Math.random() - 0.5) * 0.12, (Math.random() - 0.5) * 0.12, a[0], a[1], a[2], { dur: 1 + Math.random() });
    }
    this.avisar(Q.sesion, `Se comieron a tu ${Q.E.nombre.toLowerCase()}`, P.colores[0]);
    this.avisar(P.sesion, `Tu ${P.E.nombre.toLowerCase()} atrapó un${Q.tipo === 'ameba' || Q.tipo === 'medusa' ? 'a' : ''} ${Q.E.nombre.toLowerCase()}`, P.colores[0]);
  }

  // Presas ya digeridas: se deshacen en chispas que van al cuerpo del que comió, y éste se transforma.
  digestiones() {
    for (const P of this.organismos) {
      if (!P.presas.length) continue;
      const listas = P.presas.filter(q => q.muerte >= 1);
      if (!listas.length) continue;
      P.presas = P.presas.filter(q => q.muerte < 1);
      if (P.muerte >= 1 || P.muriendo) continue;   // se está yendo: no crece ni tira chispas
      for (const Q of listas) this.transformar(P, Q);
    }
  }

  transformar(P, Q) {
    const rel = Math.min(1, Q.tam / Math.max(P.tam, 1e-6));
    // Crece (con tope), su reflejo toma el color de lo que comió y hereda sus fotóforos.
    P.escObj = Math.min(P.escObj * (1 + 0.22 * rel + 0.04), P.escInicial * 1.5, (P.E.radioMax * 1.35) / P.R);
    const m = 0.45;
    P.colores = [
      P.colores[0].map((c, i) => c + (Q.colores[0][i] - c) * 0.12),
      P.colores[1].map((c, i) => c + (Q.colores[0][i] - c) * m),
    ];
    if (Q.indiv.fotoforos) P.indiv.fotoforos = true;
    P.comidas++;
    P.destello = 1.4;
    const [a] = Q.colores;
    for (let i = 0; i < 40; i++) {
      const j = (Math.random() * P.n) | 0;
      this.particulas.chispa(Q.cx, Q.cy, (P.x[j] - Q.cx), (P.y[j] - Q.cy), a[0], a[1], a[2], { dur: 1 + Math.random() * 0.8 });
    }
  }

  // División celular: la ameba se parte en dos hijas un poco más chicas que se separan.
  dividir(o) {
    const [hx, hy] = [Math.cos(o.deseo + Math.PI / 2), Math.sin(o.deseo + Math.PI / 2)];
    const sep = o.R * o.esc * 0.55;
    for (const lado of [-1, 1]) {
      const trazos = o.trazos.map(tr => {
        const pts = [];
        for (let i = tr.i0; i < tr.i0 + tr.n; i++) pts.push(o.x[i] + hx * sep * lado, o.y[i] + hy * sep * lado, o.p[i]);
        return pts;
      });
      const hija = new Organismo(trazos, { especie: o.tipo, colores: o.colores.map(c => c.slice()), nacido: this.t,
        sesion: o.sesion, yaNacido: true, escala: 0.78 });
      for (let i = 0; i < hija.n; i++) { hija.vx[i] = hx * lado * 0.08; hija.vy[i] = hy * lado * 0.08; }
      hija.indiv.fotoforos = o.indiv.fotoforos;
      hija.destello = 1;
      hija.derivado = true;
      this.nacer(hija, false);
    }
    o.morir();
    o.muerte = 1;
    o.reserva = 0;
    const [a] = o.colores;
    for (let i = 0; i < 30; i++) this.particulas.chispa(o.cx, o.cy, (Math.random() - 0.5) * 0.1, (Math.random() - 0.5) * 0.1, a[0], a[1], a[2]);
    this.avisar(o.sesion, 'Tu ameba se dividió en dos', o.colores[0]);
  }

  dibujar(lote, t) {
    this.particulas.dibujar(lote, t, this.aspecto);
    for (const o of this.organismos) o.dibujar(lote, t, this.ritmo, this.tmp);
    this.dibujarEnVivo(lote, t);
  }

  // Lo que se está dibujando AHORA, en el color del dibujo y quieto. La punta del trazo abierto
  // lleva un brillo, para ver dónde está el lápiz.
  dibujarEnVivo(lote, t) {
    const C = CONFIG, D = C.colorDibujo, A = this.aspecto;
    const { X, Y, HW, R, G, B } = this.tmp;
    for (const d of this.dibujos.values()) {
      // 25 % hacia el color de la especie que va a ser.
      const Dd = d.previa ? D.map((c, i) => c * 0.75 + d.previa[i] * 0.25 * 1.3) : D;
      for (const tr of d.trazos) {
        // Un trazo enorme (un iPad puede mandar 40 000 puntos) se dibuja salteando puntos: el lote
        // de luz tiene tope y lo que no entra se deja de dibujar.
        const total = tr.pts.length / 3;
        const paso = Math.max(1, Math.ceil(total / 2000));
        const n = Math.min(Math.ceil(total / paso), ESCALA);
        if (!n) continue;
        let s = 0;
        for (let j = 0; j < n; j++) {
          const k = Math.min(j * paso, total - 1) * 3;
          X[j] = (tr.pts[k] * 2 - 1) * A;
          Y[j] = 1 - tr.pts[k + 1] * 2;
          if (j) s += Math.hypot(X[j] - X[j - 1], Y[j] - Y[j - 1]);
          HW[j] = s;      // largo acumulado, para afinar las puntas
        }
        for (let j = 0; j < n; j++) {
          const borde = Math.min(HW[j], s - HW[j]);
          const p = tr.pts[Math.min(j * paso, total - 1) * 3 + 2];
          HW[j] = (C.anchoDibujo[0] + C.anchoDibujo[1] * p) * (0.35 + 0.65 * suave(0, 0.012, borde)) / C.nucleo;
          R[j] = Dd[0]; G[j] = Dd[1]; B[j] = Dd[2];
        }
        if (n === 1) lote.punto(X[0], Y[0], HW[0] * 1.8, Dd[0], Dd[1], Dd[2], C.nucleo, 0.45);
        else lote.cinta(n, X, Y, HW, R, G, B, C.nucleo, 0.3);
        if (!tr.fin) {
          const b = 0.5 + 0.15 * Math.sin(t * 9);
          lote.punto(X[n - 1], Y[n - 1], 0.028, D[0] * b, D[1] * b, D[2] * b, 0.12, 0.8);
        }
      }
    }
  }
}
