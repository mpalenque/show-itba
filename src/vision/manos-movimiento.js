// EL SHAKER SIN MODELO (modo 'movimiento'): diferencia de cuadros del video de la llamada en escala
// de grises a ~160×90. Respaldo para cuando MediaPipe no carga, o para usar cualquier movimiento
// (no sólo una mano) como shaker. Sacudir algo da un pico de energía por trazo (a mitad de camino,
// donde va más rápido): un golpe por pico, igual que un golpe por cambio de sentido en el modo 'mano'.
//
// La energía se mide "por 1/30 s" (se corrige por el tiempo real entre cuadros) para que no dependa
// de los cuadros por segundo de la llamada. Los píxeles que cambian menos que RUIDO (compresión,
// ruido de la cámara) no cuentan.

// Valores medidos con pruebas/medios/llamada-mano.mp4 (una mano de ~1/2 del alto del cuadro): quieta
// ≤ 0.0003, moviéndose lento ≤ 0.0045, sacudiendo picos de 0.008 (arriba-abajo) a 0.013 (de lado).
// La energía crece con el tamaño de lo que se mueve: con la mano más chica en el cuadro, subir la
// sensibilidad. (Es el respaldo: el modo 'mano' no depende del tamaño.)
export const PARAMS_MOV = {
  ruido: 10,          // 0..255: cambio mínimo de un píxel para contar como movimiento
  umbral: 0.006,      // energía pico mínima para un golpe (÷ sensibilidad)
  bajada: 0.7,        // un pico se confirma cuando la energía cae debajo de bajada × pico…
  subida: 1.35,       // …y se rearma cuando vuelve a subir sobre subida × el valle
  separacion: 0.07,   // s mínimos entre golpes
  sonajeroBajo: 0.002,// energía (÷ sensibilidad) donde empieza el sonajero
  sonajeroAlto: 0.010,// energía (÷ sensibilidad) del sonajero a 1
};

// El detector de picos (puro: se puede probar en Node con energías grabadas).
export class PicosMovimiento {
  constructor(params = {}) {
    this.P = { ...PARAMS_MOV, ...params };
    this.sensibilidad = 1;
    this.reiniciar();
  }

  setSensibilidad(s) {
    const n = Number(s);
    this.sensibilidad = Number.isFinite(n) ? Math.min(5, Math.max(0.1, n)) : 1;
  }

  reiniciar() {
    this._sube = true;
    this._max = 0;
    this._min = 0;
    this._ultimoGolpe = -1e9;
    this.objetivoSonajero = 0;
  }

  // e: energía de este cuadro; t: s. Devuelve { fuerza, pico } si hubo golpe, si no null.
  actualizar(e, t) {
    const P = this.P;
    if (!Number.isFinite(e) || !Number.isFinite(t)) return null;
    const U = P.umbral / this.sensibilidad;
    const bajo = P.sonajeroBajo / this.sensibilidad, alto = P.sonajeroAlto / this.sensibilidad;
    this.objetivoSonajero = Math.min(1, Math.max(0, (e - bajo) / (alto - bajo)));
    let golpe = null;
    if (this._sube) {
      if (e > this._max) this._max = e;
      else if (e < this._max * P.bajada) {
        if (this._max >= U && t - this._ultimoGolpe >= P.separacion) {
          this._ultimoGolpe = t;
          golpe = { fuerza: Math.min(1, Math.max(0.25, 0.25 + 0.75 * (this._max / U - 1) / 3)), pico: this._max };
        }
        this._sube = false;
        this._min = e;
      }
    } else if (e < this._min) this._min = e;
    else if (e > this._min * P.subida + U * 0.1) {
      this._sube = true;
      this._max = e;
    }
    return golpe;
  }
}

// La medición sobre el video (necesita un canvas 2D).
export class MedidorMovimiento {
  constructor(params = {}) {
    this.P = { ...PARAMS_MOV, ...params };
    this._lienzo = null;
    this._ctx = null;
    this._prev = null;
    this._gris = null;
  }

  reiniciar() { this._prev = null; }

  // vista (opcional) = { sx, sy, sw, sh } el recorte del video, en px. Devuelve { energia, x, y,
  // extension } (x, y norm DEL RECORTE: centro del movimiento) o null (primer cuadro, o no se pudo).
  medir(video, dt, vista = null) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!(vw > 0 && vh > 0)) return null;
    const rx = vista?.sx ?? 0, ry = vista?.sy ?? 0, rw = vista?.sw ?? vw, rh = vista?.sh ?? vh;
    const w = 160, h = Math.max(48, Math.min(160, Math.round(160 * rh / rw)));
    if (!this._ctx) {
      this._lienzo = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
      this._ctx = this._lienzo.getContext('2d', { willReadFrequently: true, alpha: false });
    }
    if (this._lienzo.width !== w || this._lienzo.height !== h) { this._lienzo.width = w; this._lienzo.height = h; this._prev = null; }
    this._ctx.drawImage(video, rx, ry, rw, rh, 0, 0, w, h);
    const d = this._ctx.getImageData(0, 0, w, h).data;
    const n = w * h;
    if (!this._gris || this._gris.length !== n) { this._gris = new Uint8Array(n); this._prev = null; }
    const g = this._gris;
    for (let i = 0, k = 0; i < n; i++, k += 4) g[i] = (d[k] * 77 + d[k + 1] * 150 + d[k + 2] * 29) >> 8;
    const prev = this._prev;
    // Doble búfer: el cuadro de ahora pasa a ser el anterior.
    this._gris = prev && prev.length === n ? prev : new Uint8Array(n);
    this._prev = g;
    if (!prev || prev.length !== n) return null;
    const ruido = this.P.ruido;
    let suma = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const dif = g[i] - prev[i];
        const e = (dif < 0 ? -dif : dif) - ruido;
        if (e > 0) { suma += e; sx += x * e; sy += y * e; sxx += x * x * e; syy += y * y * e; }
      }
    }
    const escalaT = Number.isFinite(dt) && dt > 0 ? Math.min(2, Math.max(0.25, (1 / 30) / dt)) : 1;
    const energia = (suma / (n * 255)) * escalaT;
    if (suma <= 0) return { energia: 0, x: 0.5, y: 0.5, extension: 0 };
    const mx = sx / suma, my = sy / suma;
    const vx = Math.max(0, sxx / suma - mx * mx), vy = Math.max(0, syy / suma - my * my);
    return { energia, x: (mx + 0.5) / w, y: (my + 0.5) / h, extension: Math.sqrt(vx / (w * w) + vy / (h * h)) };
  }
}
