import { Mundo } from '../peces/mundo/Mundo.js';
import { Demo } from '../peces/mundo/demo.js';

// LOS PECES (escena 6 · DIBUJO): la herramienta de dibujo de la muestra (showmisiones/muestra, copiada
// en src/peces/, no importada) adentro de la salida del show. Una chica dibuja en el iPad
// (public/ipad.html → http://<ip-de-la-mac>:5190/ipad.html); el trazo aparece en vivo y al soltarlo
// se vuelve un bicho de mar que nada (pez, cardumen, medusa, depredador…).
//
//   iPad ─ trazos ─→ sala (rol 'ipad') ─ { t:'ipad', m } ─→ salida/main ─→ Peces.mensaje ─→ Mundo
//   Peces ─ { t:'peces', m: pantalla | estado | aviso } ─→ sala ─→ el iPad (o el iPad que dibujó)
//
// El dibujo va en su propio canvas (three.js WebGPU, con caída a WebGL2), ENCIMA del canvas del show,
// que en la escena 6 queda en negro. three se carga aparte (import dinámico) para no frenar el
// arranque de la salida, y sólo se dibuja mientras se ve (o se está apagando): fuera de la escena 6
// no cuesta nada. Los bichos quedan guardados (sin moverse) hasta volver a la 6 o hasta LIMPIAR.
//
// Sin Ableton: cada bicho late a su ritmo (la muestra se engancha al reloj MIDI; acá no hace falta).
// Cada bicho además SUENA: Show le pasa paraMusica() al motor de audio cada cuadro (src/audio/MusicaPeces.js).
// Nada lanza hacia afuera: si el canvas no arranca, la escena 6 queda en negro y el error va al estado.
const FUNDIDO_SEG = 0.6;

export class Peces {
  static _ids = 0;
  constructor({ contenedor, enviar }) {
    this.contenedor = contenedor;
    this.enviar = typeof enviar === 'function' ? enviar : () => false;
    this.ritmo = { pulso: 0, reloj: () => null };
    this.mundo = new Mundo({ ritmo: this.ritmo });
    this.demo = new Demo(this.mundo);
    // Avisos al iPad que dibujó ("Nació: Pez", "Se comieron a tu pez"): la pantalla no muestra texto.
    this.mundo.alAviso = (de, texto, color, extra = {}) => this._aIpad({ t: 'aviso', de, texto, color, ...extra });
    this.lienzo = null;
    this.estadoLienzo = 'sin-iniciar';   // 'sin-iniciar' | 'cargando' | 'ok' | 'error'
    this.error = null;
    this.visible = false;
    this.opacidad = 0;
    this.ipads = 0;
    this.t = 0;
    this.brillo = 1;
    this._ultimoN = -1;
    this._opacidadPuesta = -1;
    this._aplicarOpacidad(0);
    this.mundo.setAspecto(this._aspecto());
  }

  // Carga three y arma el canvas. Se llama una vez al arrancar la salida (en segundo plano) y, por las
  // dudas, al entrar a la 6.
  iniciar() {
    if (!this._iniciando) this._iniciando = this._iniciar();
    return this._iniciando;
  }

  async _iniciar() {
    this.estadoLienzo = 'cargando';
    try {
      const { Lienzo } = await import('../peces/render/Lienzo.js');
      this.lienzo = await Lienzo.crear(this.contenedor);
      this.lienzo.setBrillo(this.brillo);
      this.lienzo.alCambiarAspecto = A => { this.mundo.setAspecto(A); this.pantalla(); };
      this.mundo.setAspecto(this.lienzo.aspecto);
      // Un cuadro invisible ya: three compila sus pipelines (fondo, luz, bloom) acá, al arrancar, y no
      // en el primer cuadro de la escena 6 (eso traba la entrada casi un segundo).
      const lote = this.lienzo.lote;
      lote.empezar();
      this.mundo.dibujar(lote, 0);
      lote.terminar();
      this.lienzo.render(0);
      await new Promise(r => requestAnimationFrame(() => r()));
      this.estadoLienzo = 'ok';
      this.error = null;
      this.pantalla();
    } catch (e) {
      this.estadoLienzo = 'error';
      this.error = `el dibujo no pudo arrancar: ${e?.message ?? e}`;
      console.warn('[peces]', this.error);
    }
  }

  setConfig(cfg) {
    const b = Number(cfg?.peces?.brillo);
    this.brillo = Number.isFinite(b) ? Math.min(1.5, Math.max(0, b)) : 1;
    try { this.lienzo?.setBrillo(this.brillo); } catch { /* nada */ }
  }

  // El iPad arma su cuadro de dibujo con el aspecto de esta pantalla: lo dibujado sale en el mismo lugar.
  pantalla() { this._aIpad({ t: 'pantalla', aspecto: this._aspecto() }); }

  // La salida (re)conectó con la sala: los iPads necesitan el aspecto y la cantidad de bichos.
  conectado() { this._ultimoN = -1; this.pantalla(); }

  mostrar(on) {
    this.visible = !!on;
    if (this.visible && this.estadoLienzo === 'sin-iniciar') this.iniciar();
  }

  // Un mensaje de un iPad (con `de`, la sesión, que le pone la sala).
  mensaje(m) {
    try {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'demo') this.demo.lanzar(m.especie, { para: m.de });
      else this.mundo.mensaje(m);
      // Un iPad que llega (o vuelve): el aspecto de esta pantalla y cuántos bichos hay. (Con servidor la
      // sala ya se los guarda; sin servidor nadie más se los da.)
      if (m.t === 'hola') { this.pantalla(); this._ultimoN = -1; }
    } catch (e) { console.warn('[peces] mensaje', m?.t, e); }
  }

  // Botonera: un bicho de prueba (especie o al azar), soltar lo que se está dibujando, disolver todos.
  lanzar(especie) { try { this.demo.lanzar(typeof especie === 'string' && especie ? especie : undefined); } catch (e) { console.warn('[peces] demo', e); } }
  soltar() { try { this.mundo.soltarTodos(); } catch (e) { console.warn('[peces] soltar', e); } }
  // LIMPIAR EL MAR: todos los bichos se van (en la 6 con su fundido; fuera de la 6, donde el mar está
  // quieto, ya) y lo que esté a medio dibujar se borra acá y en cada iPad.
  limpiar() {
    try {
      const m = this.mundo;
      for (const [de, d] of m.dibujos) {
        const ids = d.trazos.map(x => x.id);
        if (ids.length) this._aIpad({ t: 'aviso', de, texto: 'Se limpió el mar', color: '#9be7ff', borrar: ids });
      }
      m.dibujos.clear();
      m.soltadosSolos?.clear();
      m.limpiar();
      if (!this.visible) m.organismos = [];
      this._ultimoN = -1;
      if (this._aIpad({ t: 'estado', organismos: m.cantidad })) this._ultimoN = m.cantidad;
    } catch (e) { console.warn('[peces] limpiar', e); }
  }

  // Cada cuadro de la salida. Fuera de la escena 6 (ya apagado) no hace nada.
  cuadro(dt) {
    const objetivo = this.visible ? 1 : 0;
    if (this.opacidad !== objetivo) {
      const paso = dt / FUNDIDO_SEG;
      this.opacidad = objetivo > this.opacidad ? Math.min(1, this.opacidad + paso) : Math.max(0, this.opacidad - paso);
    }
    this._aplicarOpacidad(this.opacidad);
    if (this.opacidad <= 0) return;
    try {
      this.t += dt;
      this.demo.update(dt);
      this.mundo.update(dt, this.t);
      if (this.lienzo) {
        const lote = this.lienzo.lote;
        lote.empezar();
        this.mundo.dibujar(lote, this.t);
        lote.terminar();
        this.lienzo.render(this.t);
      }
      const n = this.mundo.cantidad;
      if (n !== this._ultimoN && this._aIpad({ t: 'estado', organismos: n })) this._ultimoN = n;
    } catch (e) {
      if (performance.now() - (this._ultimoAviso ?? -1e9) > 5000) { this._ultimoAviso = performance.now(); console.warn('[peces] cuadro', e); }
    }
  }

  // Lo que necesita la música (audio.peces, MusicaPeces.js): la opacidad de la escena y, por bicho,
  // dónde está, cómo se mueve y qué le pasa; y la punta de cada trazo que se está dibujando.
  paraMusica() {
    const l = (this._lectura ??= { nivel: 0, aspecto: 16 / 9, bichos: [], lapices: [] });
    l.nivel = this.opacidad;
    l.aspecto = this.mundo.aspecto;
    l.bichos = [];
    l.lapices = [];
    if (this.opacidad <= 0) return l;
    try {
      for (const o of this.mundo.organismos) {
        o.idSonido ??= ++Peces._ids;
        l.bichos.push({
          id: o.idSonido, tipo: o.tipo, x: o.cx, y: o.cy, vx: o.vcx, vy: o.vcy, tam: o.tam, pulso: o.kappa,
          destello: o.destello, edad: o.edad, vida: o.vida * (1 - o.muerte), libre: o.libre, comido: !!o.tragadoPor, muriendo: o.muriendo,
        });
      }
      for (const [de, d] of this.mundo.dibujos) {
        const tr = d.trazos[d.trazos.length - 1];
        const n = tr?.pts?.length ?? 0;
        if (!tr || n < 3 || tr.fin) continue;
        l.lapices.push({ id: `${de}:${tr.id}`, n, u: tr.pts[n - 3], v: tr.pts[n - 2], p: tr.pts[n - 1] });
      }
    } catch (e) { console.warn('[peces] música', e); }
    return l;
  }

  get estado() {
    let dibujando = 0;
    try { for (const d of this.mundo.dibujos.values()) if (d.trazos.length) dibujando++; } catch { /* nada */ }
    return {
      lienzo: this.estadoLienzo, backend: this.lienzo?.backend ?? null, error: this.error,
      organismos: this.mundo.cantidad, ipads: this.ipads, dibujando, visible: this.visible,
    };
  }

  _aIpad(m) { return this.enviar({ t: 'peces', m }); }

  _aspecto() {
    if (this.lienzo) return this.lienzo.aspecto;
    const w = this.contenedor?.clientWidth || innerWidth, h = this.contenedor?.clientHeight || innerHeight;
    return w > 0 && h > 0 ? w / h : 16 / 9;
  }

  _aplicarOpacidad(o) {
    if (o === this._opacidadPuesta || !this.contenedor) return;
    this._opacidadPuesta = o;
    this.contenedor.style.opacity = String(o);
    this.contenedor.style.visibility = o > 0 ? 'visible' : 'hidden';
  }
}
