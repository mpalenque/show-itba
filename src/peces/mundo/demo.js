// DIBUJOS DE PRUEBA, uno por especie (teclas 1–8 en la salida y los botones del iPad). Se dibujan de
// a poco por el MISMO camino que los del iPad (mensajes `trazo` al Mundo) y al terminar se sueltan
// con la especie forzada: así se puede pedir "un depredador" sin depender de cómo lo clasifique.
const TAU = Math.PI * 2;
const azar = (a, b) => a + Math.random() * (b - a);

// Cada forma devuelve { trazos: [[[x, y], ...], ...], frente } con el bicho mirando a la derecha;
// `lado` = -1 lo espeja.
const FORMAS = {
  pez(s) {
    const cuerpo = [];
    for (let a = 0; a <= TAU + 0.01; a += 0.12) cuerpo.push([Math.cos(a) * s, Math.sin(a) * s * 0.48]);
    const cola = [[-s * 0.95, 0], [-s * 1.6, s * 0.5], [-s * 1.42, 0], [-s * 1.6, -s * 0.5], [-s * 0.95, 0]];
    const aleta = [[-s * 0.1, s * 0.46], [-s * 0.4, s * 0.78], [-s * 0.45, s * 0.42]];
    return { trazos: [cuerpo, cola, aleta, [[s * 0.55, s * 0.1]]], frente: [1, 0] };
  },
  depredador(s) {
    const silueta = [[s * 1.35, 0], [s * 0.6, s * 0.3], [s * 0.15, s * 0.9], [-s * 0.05, s * 0.33], [-s * 0.95, s * 0.18],
      [-s * 1.5, s * 0.65], [-s * 1.22, 0], [-s * 1.5, -s * 0.55], [-s * 0.95, -s * 0.16], [-s * 0.1, -s * 0.3],
      [s * 0.05, -s * 0.7], [s * 0.35, -s * 0.28], [s * 1.35, 0]];
    const dientes = [];
    for (let i = 0; i <= 8; i++) dientes.push([s * (1.15 - i * 0.07), -s * (0.05 + (i % 2 ? 0.09 : 0))]);
    return { trazos: [silueta, dientes, [[s * 0.9, s * 0.1]]], frente: [1, 0] };
  },
  medusa(s) {
    const trazos = [];
    const campana = [];
    for (let a = Math.PI; a >= 0; a -= 0.08) campana.push([Math.cos(a) * s, Math.sin(a) * s * 0.65]);
    trazos.push(campana);
    const borde = [];
    for (let x = s; x >= -s; x -= 0.025) borde.push([x, -Math.abs(Math.sin(x / s * Math.PI * 2.5)) * s * 0.09]);
    trazos.push(borde);
    const n = 4 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const x0 = (k / (n - 1) - 0.5) * s * 1.5, L = s * azar(1.2, 1.9), f = Math.random() * TAU;
      const t = [];
      for (let d = 0; d <= L; d += 0.02) t.push([x0 + Math.sin(d / L * 7 + f) * s * 0.08 * (d / L), -s * 0.1 - d]);
      trazos.push(t);
    }
    return { trazos, frente: [0, 1] };
  },
  ameba(s) {
    const f1 = Math.random() * TAU, f2 = Math.random() * TAU;
    const cuerpo = [];
    for (let a = 0; a <= TAU + 0.01; a += 0.1) {
      const r = s * (1 + 0.2 * Math.sin(3 * a + f1) + 0.1 * Math.sin(5 * a + f2));
      cuerpo.push([Math.cos(a) * r, Math.sin(a) * r * 0.85]);
    }
    const vacuola = [];
    for (let a = 0; a <= TAU + 0.01; a += 0.35) vacuola.push([-s * 0.35 + Math.cos(a) * s * 0.14, s * 0.25 + Math.sin(a) * s * 0.12]);
    return { trazos: [cuerpo, vacuola, [[s * 0.15, -s * 0.1]]], frente: [0, 1] };
  },
  gusano(s) {
    const t = [];
    for (let x = s * 1.6; x >= -s * 1.6; x -= 0.02) t.push([x, Math.sin(x / s * 2.2) * s * 0.28]);
    return { trazos: [t], frente: [1, 0] };
  },
  caracol(s) {
    const t = [];
    const v = 3.4 * Math.PI;
    for (let a = 0; a <= v; a += 0.08) { const r = s * (0.08 + 0.92 * a / v); t.push([Math.cos(a) * r, Math.sin(a) * r]); }
    return { trazos: [t], frente: [0, 1] };
  },
  plancton(s) {
    const trazos = [];
    const n = 4 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) { const a = Math.random() * TAU, r = Math.random() * s; trazos.push([[Math.cos(a) * r, Math.sin(a) * r]]); }
    return { trazos, frente: [0, 1] };
  },
};
const TAMANO = { pez: [0.07, 0.1], depredador: [0.24, 0.3], medusa: [0.26, 0.34], ameba: [0.14, 0.2], gusano: [0.14, 0.2], caracol: [0.18, 0.24], plancton: [0.04, 0.07] };
export const ESPECIES_DEMO = ['pez', 'cardumen', 'depredador', 'medusa', 'ameba', 'gusano', 'caracol', 'plancton'];

let cuenta = 0;

export class Demo {
  constructor(mundo) {
    this.mundo = mundo;
    this.activos = [];
  }

  // especie: una de ESPECIES_DEMO, o al azar. `para`: el iPad al que avisarle qué nació.
  lanzar(especie, { para = null } = {}) {
    const lista = ESPECIES_DEMO;
    const pedido = lista.includes(especie) ? especie : lista[(Math.random() * lista.length) | 0];
    const A = this.mundo.aspecto;
    const cx = azar(-A + 0.5, A - 0.5), cy = azar(-0.55, 0.55);
    const lado = Math.random() < 0.5 ? 1 : -1;
    if (pedido === 'cardumen') {
      for (let k = 0; k < 6; k++) this._uno('pez', cx + azar(-0.35, 0.35), cy + azar(-0.25, 0.25), lado, para, 5, true);
      return;
    }
    this._uno(pedido, cx, cy, lado, para, 3);
  }

  _uno(especie, cx, cy, lado, para, velocidad, sinCrias = false) {
    const A = this.mundo.aspecto;
    const s = azar(...TAMANO[especie]);
    const { trazos, frente } = FORMAS[especie](s);
    const pts = trazos.map((t, k) => {
      const out = [];
      t.forEach(([x, y], i) => {
        const wx = cx + x * lado, wy = cy + y;
        out.push(((wx / A) + 1) / 2, (1 - wy) / 2, 0.45 + 0.3 * Math.sin(i * 0.08 + k));
      });
      return out;
    });
    this.activos.push({ sesion: `demo-${++cuenta}`, especie, frente: [frente[0] * lado, frente[1]], para, sinCrias,
      trazos: pts, trazo: 0, punto: 0, acumulado: 0, espera: 0, velocidad });
  }

  update(dt) {
    const A = this.mundo.aspecto;
    for (const d of this.activos) {
      if (d.trazo >= d.trazos.length) {
        d.espera += dt;
        if (d.espera > 0.5) {
          this.mundo.soltar(d.sesion, { especie: d.especie, frente: d.frente, avisoA: d.para, sinCrias: d.sinCrias });
          this.mundo.dibujos.delete(d.sesion);   // las sesiones de prueba no quedan en el mapa
          d.listo = true;
        }
        continue;
      }
      d.acumulado += dt * d.velocidad;
      const pts = d.trazos[d.trazo];
      const nuevos = [];
      while (d.punto < pts.length / 3) {
        const i = d.punto * 3;
        if (d.punto > 0) {
          const paso = Math.hypot((pts[i] - pts[i - 3]) * 2 * A, (pts[i + 1] - pts[i - 2]) * 2);
          if (d.acumulado < paso) break;
          d.acumulado -= paso;
        }
        nuevos.push(pts[i], pts[i + 1], pts[i + 2]);
        d.punto++;
      }
      const fin = d.punto >= pts.length / 3;
      if (nuevos.length || fin) this.mundo.mensaje({ t: 'trazo', de: d.sesion, id: `t${d.trazo}`, pts: nuevos, fin });
      if (fin) { d.trazo++; d.punto = 0; d.acumulado = -0.03; }
    }
    this.activos = this.activos.filter(d => !d.listo);
  }
}
