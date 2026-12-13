// LA INTERFERENCIA del final (escena 5): crece con n (0..1) y a n alto es caótica.
//
//   estática ─ g(n) ─┐
//   zumbido ── g(n) ─┤
//   cortes ─── g(n) ─┼─ corte ─ corte denso ─ volumen (botonera × CAL) → master
//   caos ───── g(n) ─┤     ↑          ↑
//   archivo ── g(n) ─┘     │ ×1.4     └── compuerta densa ─ profundidadDensa(n)
//   compuerta ─ profundidad(n) ─ × escala (volumen) ──→ ganancia de la "música" (todo lo demás)
//
// Las capas entran escalonadas (ver CURVAS): primero la estática (radio que se cuela), después el
// zumbido de masa y el di-di-di de celular, después los glitches sueltos y al final el caos encimado.
// La compuerta mete cortes cortos (15–110 ms) desde la mitad, a la vez en la interferencia (casi
// hasta el silencio: el corte digital) y en todo lo demás (hasta −10 dB): el sonido del show también
// se "quiebra", como la imagen, pero los saltos y las maracas siguen siendo parte del caos. Con el
// apagón todo a 0 (el motor corta el master; acá quedan en 0 para que al volver no reaparezca una
// interferencia vieja). Al final (n > 0.75) una segunda compuerta, densa, rompe la interferencia del
// todo justo antes del apagón. Los cortes en lo demás son parte de la interferencia: escalan con su
// volumen hasta el de fábrica (con el volumen en 0 no queda ni el sonido ni los cortes: si no, la
// operadora la "apaga" y los saltos siguen con pozos de −10 dB sin razón) y arriba no se profundizan. Las dos compuertas van en cascada (dos ganancias): sumadas sobre una
// sola podrían dar una ganancia negativa (la señal invertida) cuando coinciden.
import { limitar, num, rampa, rmsDe, seguir, suave, cerrarBucle } from './utiles.js';

export const CAPAS_INTERFERENCIA = ['estatica', 'zumbido', 'cortes', 'caos', 'archivo'];
export const CURVAS = {
  estatica: n => Math.pow(n, 0.9),
  zumbido: n => 0.8 * suave(0.12, 0.55, n),
  cortes: n => suave(0.3, 0.75, n),
  caos: n => suave(0.62, 1, n),
  archivo: n => n,
};
export const profundidadCortes = n => 0.68 * suave(0.5, 1, n);
export const profundidadDensa = n => 0.9 * suave(0.75, 1, n);
const TAU = 0.05;
const RMS_ARCHIVO = 0.14;

export class Interferencia {
  constructor() {
    this._ctx = null;
    this._offline = false;
    this._n = null;
    this._nivel = 0;
    this._enviado = Object.fromEntries([...CAPAS_INTERFERENCIA, 'prof', 'densa'].map(k => [k, NaN]));
    this._silencio = false;
    this._volumen = 0;
    this._escalaCortes = 1;
    this._hayArchivo = false;
    this.origen = 'sin-iniciar';
  }

  nivel(n) {
    try {
      this._nivel = limitar(num(n, 0), 0, 1);
      this._aplicar(false);
    } catch { /* nunca lanza */ }
  }

  get valor() { return this._silencio ? 0 : this._nivel; }

  // ── Para el motor ──

  // gananciaMusica: el AudioParam de la ganancia de todo lo que no es la interferencia (vale 1; la
  // compuerta le suma 0 o −profundidad).
  _construir(ctx, destino, gananciaMusica, offline = false) {
    this._ctx = ctx;
    this._offline = offline;
    const n = { capas: {}, fuentes: {} };
    n.bus = new GainNode(ctx, { gain: this._volumen });
    n.bus.connect(destino);
    n.corte = new GainNode(ctx, { gain: 1 });
    n.corteDenso = new GainNode(ctx, { gain: 1 });
    n.corte.connect(n.corteDenso).connect(n.bus);
    n.densa = new GainNode(ctx, { gain: 0 });
    n.densa.connect(n.corteDenso.gain);
    for (const k of CAPAS_INTERFERENCIA) {
      n.capas[k] = new GainNode(ctx, { gain: 0 });
      n.capas[k].connect(n.corte);
    }
    n.prof = new GainNode(ctx, { gain: 0 });
    n.profMusica = new GainNode(ctx, { gain: this._escalaCortes });
    if (gananciaMusica) n.prof.connect(n.profMusica).connect(gananciaMusica);
    n.profPropia = new GainNode(ctx, { gain: 1.4 });     // 0.68 × 1.4 = 0.95: −26 dB en cada corte
    n.prof.connect(n.profPropia).connect(n.corte.gain);
    this._n = n;
  }

  _usarTexturas(t) {
    if (!this._n || !t || this._hayArchivo) return;
    for (const k of ['estatica', 'zumbido', 'cortes', 'caos']) if (t[k]) this._bucle(k, t[k], this._n.capas[k]);
    if (t.compuerta) this._bucle('compuerta', t.compuerta, this._n.prof);
    if (t.compuertaDensa) this._bucle('compuertaDensa', t.compuertaDensa, this._n.densa);
    this.origen = 'sintetizado';
  }

  // audio/interferencia.* reemplaza a las cuatro capas (la compuerta sigue: los cortes son del motor).
  _usarArchivo(buffer, ruta) {
    if (!this._n || !buffer) return;
    const lazo = cerrarBucle(buffer, Math.min(0.5, buffer.duration / 4));
    const r = rmsDe(lazo);
    if (r > 1e-6) for (let c = 0; c < lazo.numberOfChannels; c++) { const d = lazo.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= RMS_ARCHIVO / r; }
    this._hayArchivo = true;
    for (const k of ['estatica', 'zumbido', 'cortes', 'caos']) this._parar(k);
    this._bucle('archivo', lazo, this._n.capas.archivo);
    this.origen = ruta;
    this._reaplicar();
  }

  _bucle(clave, buffer, destino) {
    this._parar(clave);
    const src = new AudioBufferSourceNode(this._ctx, { buffer, loop: true });
    src.connect(destino);
    src.start(this._ctx.currentTime);
    this._n.fuentes[clave] = src;
  }

  _parar(clave) {
    const src = this._n.fuentes[clave];
    if (!src) return;
    delete this._n.fuentes[clave];
    // Su capa ya está en 0 si no sonaba; si sonaba, el reemplazo (archivo) entra en el mismo cuadro.
    src.onended = () => { try { src.disconnect(); } catch { /* nada */ } };
    try { src.stop(this._ctx.currentTime + 0.05); } catch { /* nada */ }
  }

  // escalaCortes 0..1: cuánto de los cortes llega a la música (el motor pasa volumen / volumen de fábrica).
  _setVolumen(v, seg = 0.08, escalaCortes = 1) {
    this._volumen = Math.max(0, num(v, this._volumen));
    this._escalaCortes = limitar(num(escalaCortes, this._escalaCortes), 0, 1);
    if (!this._n) return;
    rampa(this._n.bus.gain, this._volumen, seg, this._ctx);
    rampa(this._n.profMusica.gain, this._escalaCortes, seg, this._ctx);
  }

  _silenciar(desde) {
    this._silencio = true;
    if (!this._n) return;
    for (const p of this._params()) { try { p.cancelAndHoldAtTime(desde); p.setValueAtTime(0, desde); } catch { /* nada */ } }
    for (const k of Object.keys(this._enviado)) this._enviado[k] = 0;
  }

  _desilenciar() {
    this._silencio = false;
    if (this._n) { const t = this._ctx.currentTime; for (const p of this._params()) { try { p.cancelAndHoldAtTime(t); } catch { /* nada */ } } }
    this._aplicar(true);
  }

  _reaplicar() {
    for (const k of Object.keys(this._enviado)) this._enviado[k] = NaN;
    this._aplicar(false);
  }

  _params() { return [...CAPAS_INTERFERENCIA.map(k => this._n.capas[k].gain), this._n.prof.gain, this._n.densa.gain]; }
  _corriendo() { return this._offline || this._ctx?.state === 'running'; }

  _aplicar(forzar) {
    if (!this._n) return;
    if (!this._corriendo()) { for (const k of Object.keys(this._enviado)) this._enviado[k] = NaN; return; }
    if (this._silencio) return;
    const n = this._nivel;
    const poner = (k, param, v) => {
      const e = this._enviado[k];
      if (!forzar && Math.abs(v - e) < 1e-3 && !(v === 0 && e !== 0)) return;
      seguir(param, v, TAU, this._ctx);
      this._enviado[k] = v;
    };
    for (const k of CAPAS_INTERFERENCIA) poner(k, this._n.capas[k].gain, k === 'archivo' ? (this._hayArchivo ? CURVAS.archivo(n) : 0) : (this._hayArchivo ? 0 : CURVAS[k](n)));
    poner('prof', this._n.prof.gain, profundidadCortes(n));
    poner('densa', this._n.densa.gain, profundidadDensa(n));
  }
}
