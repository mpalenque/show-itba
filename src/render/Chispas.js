// Sistema de chispas: simulación en CPU (pocas, baratas) y dibujo instanciado con mezcla aditiva.
//
// Todo en norm de pantalla (x 0..1 izquierda→derecha, y 0..1 arriba→abajo). Las velocidades se
// sortean isótropas en PÍXELES (si no, en una pantalla ancha saldrían aplastadas) y después se
// pasan a norm con el aspecto.
const PASO = 12;   // floats por partícula: x, y, vx, vy, edad01, tam, semilla, brillo, r, g, b, vida(s)
const MAX = 3000;

export class Chispas {
  constructor() {
    this.datos = new Float32Array(MAX * PASO);
    this.n = 0;
    this.cursor = 0;
    this.gl = null;
    this.vao = null;
    this.buf = null;
  }

  emitir(x, y, { n = 24, fuerza = 1, color = [1, 1, 1] } = {}, aspecto = 16 / 9) {
    x = Number(x); y = Number(y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cant = Math.max(0, Math.min(400, Math.round(Number(n) || 0)));
    const f = Math.max(0.05, Math.min(3, Number.isFinite(Number(fuerza)) ? Number(fuerza) : 1));
    const col = Array.isArray(color) ? color.map(c => (Number.isFinite(Number(c)) ? Math.max(0, Math.min(4, Number(c))) : 1)) : [1, 1, 1];
    while (col.length < 3) col.push(1);
    const asp = Number.isFinite(aspecto) && aspecto > 0 ? aspecto : 16 / 9;
    for (let k = 0; k < cant; k++) {
      let i;
      if (this.n < MAX) i = this.n++;
      else { i = this.cursor; this.cursor = (this.cursor + 1) % MAX; }   // lleno: pisa las más viejas
      const o = i * PASO;
      const ang = Math.random() * Math.PI * 2;
      // Rapidez en altos de pantalla por segundo: muchas lentas, pocas rápidas.
      const r = Math.random();
      const rap = (0.12 + 0.75 * r * r) * f;
      const d = this.datos;
      d[o] = x + (Math.random() - 0.5) * 0.004;
      d[o + 1] = y + (Math.random() - 0.5) * 0.004;
      d[o + 2] = (Math.cos(ang) * rap) / asp;
      d[o + 3] = Math.sin(ang) * rap - 0.12 * f;          // un poco hacia arriba
      d[o + 4] = 0;
      d[o + 5] = 1.6 + Math.random() * 2.2;                 // px a 1080
      d[o + 6] = Math.random();
      d[o + 7] = 0.7 + Math.random() * 0.6;
      d[o + 8] = col[0]; d[o + 9] = col[1]; d[o + 10] = col[2];
      d[o + 11] = 0.6 + Math.random() * 0.6;                // vida 0.6–1.2 s
    }
  }

  avanzar(dt) {
    if (!(dt > 0)) return;
    const d = this.datos;
    const freno = Math.exp(-2.2 * dt);
    const g = 0.45 * dt;                                    // gravedad (altos/s²)
    for (let i = 0; i < this.n; i++) {
      const o = i * PASO;
      d[o + 4] += dt / d[o + 11];
      if (d[o + 4] >= 1) {
        // Muerta: la última ocupa su lugar.
        this.n--;
        if (i !== this.n) d.copyWithin(o, this.n * PASO, this.n * PASO + PASO);
        i--;
        continue;
      }
      d[o + 2] *= freno;
      d[o + 3] = d[o + 3] * freno + g;
      d[o] += d[o + 2] * dt;
      d[o + 1] += d[o + 3] * dt;
    }
    if (this.cursor >= this.n) this.cursor = 0;
  }

  // Recursos de GL (se recrean si el contexto se pierde y vuelve).
  crearGL(gl) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.buf = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.datos.byteLength, gl.DYNAMIC_DRAW);
    const B = PASO * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, B, 0); gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, B, 16); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, B, 32); gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  borrarGL() {
    const gl = this.gl;
    if (!gl) return;
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.buf) gl.deleteBuffer(this.buf);
    this.vao = this.buf = null;
  }

  // Dibuja sobre el destino actual (ya con viewport puesto). prog = { p, u }.
  dibujar(gl, prog, { ancho, alto, t, alfa }) {
    if (!this.n || !this.vao || !prog || alfa <= 0.001) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.datos, 0, this.n * PASO);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.useProgram(prog.p);
    gl.uniform2f(prog.u.uRes, ancho, alto);
    gl.uniform1f(prog.u.uT, t);
    gl.uniform1f(prog.u.uAlfa, alfa);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }
}
