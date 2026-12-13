import { corriente } from './Corriente.js';

const U = { x: 0, y: 0 };

// La "nieve marina" (lo que se ve flotar en cualquier toma del fondo del mar) y las chispas que
// sueltan los organismos. La nieve tiene profundidad z (0 lejos, 1 cerca): lo de cerca es más
// grande, más brillante, cae más rápido y la corriente lo mueve más. Eso solo ya arma el volumen.
export class Particulas {
  constructor({ nieve = 420, desenfocadas = 26, maxChispas = 1600 } = {}) {
    this.nN = nieve;
    this.nx = new Float32Array(nieve); this.ny = new Float32Array(nieve);
    this.nz = new Float32Array(nieve); this.nf = new Float32Array(nieve);
    for (let i = 0; i < nieve; i++) {
      this.nx[i] = Math.random() * 2 - 1;        // en unidades de ancho; se escala con el aspecto
      this.ny[i] = Math.random() * 2.1 - 1.05;
      this.nz[i] = Math.random() ** 1.6;         // más lejanas que cercanas
      this.nf[i] = Math.random() * 100;
    }
    // Unas pocas manchas grandes y muy tenues, fuera de foco, delante de todo.
    this.nD = desenfocadas;
    this.dx = new Float32Array(desenfocadas); this.dy = new Float32Array(desenfocadas);
    this.dr = new Float32Array(desenfocadas); this.df = new Float32Array(desenfocadas);
    for (let i = 0; i < desenfocadas; i++) {
      this.dx[i] = Math.random() * 2 - 1; this.dy[i] = Math.random() * 2 - 1;
      this.dr[i] = 0.03 + Math.random() * 0.05; this.df[i] = Math.random() * 100;
    }
    this.max = maxChispas;
    this.c = 0;
    const F = () => new Float32Array(maxChispas);
    Object.assign(this, { cx: F(), cy: F(), cvx: F(), cvy: F(), cedad: F(), cdur: F(), cr: F(), cg: F(), cb: F(), ct: F() });
  }

  chispa(x, y, vx, vy, r, g, b, { dur = 1.4 + Math.random() * 2.2, tam = 1 } = {}) {
    let i = this.c;
    if (i >= this.max) {
      // Lleno: se reemplaza la más vieja (proporcionalmente), nunca se deja de emitir.
      i = (Math.random() * this.max) | 0;
    } else this.c++;
    const ang = Math.random() * Math.PI * 2, vel = 0.01 + Math.random() * 0.03;
    this.cx[i] = x; this.cy[i] = y;
    this.cvx[i] = vx + Math.cos(ang) * vel; this.cvy[i] = vy + Math.sin(ang) * vel;
    this.cedad[i] = 0; this.cdur[i] = dur;
    this.cr[i] = r; this.cg[i] = g; this.cb[i] = b;
    this.ct[i] = tam * (0.7 + Math.random() * 0.6);
  }

  // Un organismo engloba la nieve que tiene en la boca: el copo desaparece (reaparece arriba) y
  // queda una chispa que entra al cuerpo. Devuelve cuántos comió. Sólo los copos cercanos (z > 0.35):
  // los lejanos están "detrás" y comerlos se vería raro.
  comerNieve(x, y, radio, org) {
    const A = this.A ?? 16 / 9;
    let n = 0;
    for (let i = 0; i < this.nN; i++) {
      if (this.nz[i] < 0.35) continue;
      const px = this.nx[i] * A, py = this.ny[i];
      if (Math.abs(px - x) > radio || Math.abs(py - y) > radio || Math.hypot(px - x, py - y) > radio) continue;
      const [a] = org.colores;
      this.chispa(px, py, (x - px) * 2, (y - py) * 2, a[0] * 1.3, a[1] * 1.3, a[2] * 1.3, { dur: 0.5, tam: 1.3 });
      this.ny[i] = 1.05; this.nx[i] = Math.random() * 2 - 1;
      n++;
    }
    return n;
  }

  update(dt, t, A) {
    this.A = A;
    for (let i = 0; i < this.nN; i++) {
      const z = this.nz[i];
      const x = this.nx[i] * A, y = this.ny[i];
      corriente(x, y, t, U);
      const m = 0.4 + 0.6 * z;
      const vx = U.x * m + Math.sin(t * 0.7 + this.nf[i]) * 0.004;
      const vy = U.y * m - (0.004 + 0.012 * z);
      this.nx[i] += vx * dt / A;
      this.ny[i] += vy * dt;
      if (this.ny[i] < -1.05) { this.ny[i] = 1.05; this.nx[i] = Math.random() * 2 - 1; }
      if (this.ny[i] > 1.06) this.ny[i] = -1.05;
      if (this.nx[i] > 1.03) this.nx[i] -= 2.06; else if (this.nx[i] < -1.03) this.nx[i] += 2.06;
    }
    for (let i = 0; i < this.nD; i++) {
      corriente(this.dx[i] * A, this.dy[i], t, U);
      this.dx[i] += U.x * 1.3 * dt / A;
      this.dy[i] += (U.y * 1.3 - 0.006) * dt;
      if (this.dy[i] < -1.15) { this.dy[i] = 1.15; this.dx[i] = Math.random() * 2 - 1; }
      if (this.dx[i] > 1.1) this.dx[i] -= 2.2; else if (this.dx[i] < -1.1) this.dx[i] += 2.2;
    }
    // Chispas: frenan contra la corriente, suben apenas (flotan) y se apagan.
    let j = 0;
    for (let i = 0; i < this.c; i++) {
      this.cedad[i] += dt;
      if (this.cedad[i] >= this.cdur[i]) continue;
      corriente(this.cx[i], this.cy[i], t, U);
      const f = Math.min(1, dt * 0.9);
      this.cvx[i] += (U.x - this.cvx[i]) * f;
      this.cvy[i] += (U.y + 0.008 - this.cvy[i]) * f;
      this.cx[i] += this.cvx[i] * dt; this.cy[i] += this.cvy[i] * dt;
      if (j !== i) {
        for (const k of ['cx', 'cy', 'cvx', 'cvy', 'cedad', 'cdur', 'cr', 'cg', 'cb', 'ct']) this[k][j] = this[k][i];
      }
      j++;
    }
    this.c = j;
  }

  dibujar(lote, t, A) {
    for (let i = 0; i < this.nN; i++) {
      const z = this.nz[i];
      const tw = 0.7 + 0.3 * Math.sin(t * (0.8 + z) + this.nf[i]);
      const I = (0.05 + 0.2 * z) * tw;
      lote.punto(this.nx[i] * A, this.ny[i], (0.0015 + 0.0035 * z) / 0.35, 0.55 * I, 0.78 * I, 0.95 * I, 0.35, 0.6);
    }
    for (let i = 0; i < this.nD; i++) {
      const I = 0.016 * (0.6 + 0.4 * Math.sin(t * 0.3 + this.df[i]));
      lote.punto(this.dx[i] * A, this.dy[i], this.dr[i], 0.5 * I, 0.8 * I, 1.0 * I, 0.001, 1);
    }
    for (let i = 0; i < this.c; i++) {
      const v = 1 - this.cedad[i] / this.cdur[i];
      const parpadeo = 0.75 + 0.25 * Math.sin(this.cedad[i] * 23 + i);
      const I = v * v * 1.6 * parpadeo;
      lote.punto(this.cx[i], this.cy[i], 0.0022 * this.ct[i] / 0.35, this.cr[i] * I, this.cg[i] * I, this.cb[i] * I, 0.35, 0.7);
    }
  }
}
