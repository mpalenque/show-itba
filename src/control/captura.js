// La llamada capturada: la botonera de la Mac captura la VENTANA donde está la llamada (VDO.Ninja,
// Meet, Zoom, FaceTime…) con getDisplayMedia y la manda a la salida por WebRTC local
// (src/comun/rtc.js → EmisorRTC). Así la salida no tiene que capturar nada: queda a pantalla
// completa en el proyector y la ventana de la llamada vive en la pantalla de la Mac.
//
// rtc.js se carga con import.meta.glob y no con un import fijo: si falta (o no compila), la botonera
// igual anda entera y sólo este botón avisa. El glob funciona igual en desarrollo y en el build.
const modulos = import.meta.glob('../comun/rtc.js');
const RUTA = '../comun/rtc.js';

export class CapturaLlamada {
  constructor({ enviar, alCambiar } = {}) {
    this.enviar = enviar;
    this.alCambiar = alCambiar ?? (() => {});
    this.stream = null;
    this.emisor = null;
    this.Emisor = null;
    this.id = null;
    this.modulo = 'sin-cargar';     // 'sin-cargar' | 'cargando' | 'ok' | 'error'
    this.moduloError = null;
    this.error = null;              // el último problema (para mostrarlo en el panel)
    this.ocupada = false;           // pidiendo la ventana (el diálogo de Chrome está abierto)
    this.etiqueta = '';
  }

  // getDisplayMedia no existe en el iPad (ni en http desde otra máquina): ahí no se ofrece capturar.
  get disponible() {
    return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  }
  get capturando() { return !!this.stream; }

  async cargarModulo() {
    if (this.Emisor) return true;
    if (this.modulo === 'cargando') return this._carga;
    this.modulo = 'cargando';
    this._carga = (async () => {
      try {
        const cargar = modulos[RUTA];
        if (!cargar) throw new Error('falta src/comun/rtc.js');
        const mod = await cargar();
        if (typeof mod?.EmisorRTC !== 'function') throw new Error('src/comun/rtc.js no exporta EmisorRTC');
        this.Emisor = mod.EmisorRTC;
        this.modulo = 'ok';
        this.moduloError = null;
        this._crearEmisor();
        return true;
      } catch (e) {
        this.modulo = 'error';
        this.moduloError = e?.message ?? String(e);
        console.warn('[botonera] rtc.js:', this.moduloError);
        return false;
      } finally {
        this._avisar();
      }
    })();
    return this._carga;
  }

  // El id que la sala le dio a esta botonera (mensaje 'hola'): cambia al reconectarse.
  setId(id) {
    this.id = id;
    if (this.emisor) {
      try { this.emisor.id = id; } catch { /* nada */ }
    }
  }

  // Cada { t:'rtc' } que llega de la sala.
  mensaje(m) {
    if (!this.emisor) return;
    try { this.emisor.mensaje(m); } catch (e) { console.warn('[botonera] rtc mensaje', e); }
  }

  async capturar() {
    if (this.ocupada) return;
    this.error = null;
    if (!this.disponible) { this.error = 'Este navegador no puede capturar ventanas: la captura se hace desde la botonera de la Mac.'; this._avisar(); return; }
    this.ocupada = true;
    this._avisar();
    try {
      if (!(await this.cargarModulo()) || !this.emisor) throw new Error(`No se puede mandar el video a la salida: ${this.moduloError ?? 'sin emisor'}`);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        preferCurrentTab: false,
      });
      this.usarStream(stream);
    } catch (e) {
      // Cancelar el diálogo de Chrome es normal: se muestra, no se loguea como problema.
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') this.error = 'Captura cancelada.';
      else { this.error = e?.message ?? String(e); console.warn('[botonera] captura:', this.error); }
    } finally {
      this.ocupada = false;
      this._avisar();
    }
  }

  // Manda a la salida un stream de video (el de getDisplayMedia; las pruebas usan el de un canvas).
  usarStream(stream, etiqueta = '') {
    const pista = stream?.getVideoTracks?.()[0];
    if (!pista) { stream?.getTracks?.().forEach(t => t.stop()); throw new Error('la captura no trajo video'); }
    if (!this.emisor) throw new Error(`No se puede mandar el video a la salida: ${this.moduloError ?? 'sin emisor'}`);
    this._soltarStream();
    this.stream = stream;
    this.error = null;
    this.etiqueta = etiqueta || pista.label || 'ventana';
    // Si el usuario corta desde Chrome ("Dejar de compartir") o cierra la ventana capturada.
    pista.addEventListener('ended', () => { if (this.stream === stream) this.detener(); });
    this.emisor.setStream(stream);
    this._avisar();
  }

  detener() {
    this._soltarStream();
    try { this.emisor?.setStream(null); } catch (e) { console.warn('[botonera] rtc setStream(null)', e); }
    this._avisar();
  }

  // Lo que se muestra debajo del botón: resolución real de la captura.
  descripcion() {
    const p = this.stream?.getVideoTracks()[0];
    if (!p) return '';
    const s = p.getSettings?.() ?? {};
    const res = s.width && s.height ? ` · ${s.width}×${s.height}` : '';
    const fps = s.frameRate ? ` · ${Math.round(s.frameRate)} fps` : '';
    return `${this.etiqueta}${res}${fps}`;
  }

  // Cómo va el envío a la salida: 'conectada' si alguna conexión WebRTC está andando.
  envio() {
    let conexiones = [];
    try { conexiones = this.emisor?.estado?.conexiones ?? []; } catch { /* nada */ }
    if (!this.stream) return { nivel: 'apagado', texto: '' };
    if (conexiones.some(c => c.estado === 'connected')) return { nivel: 'ok', texto: 'la salida la está recibiendo' };
    if (conexiones.length) return { nivel: 'alerta', texto: `conectando con la salida (${conexiones.map(c => c.estado).join(', ')})…` };
    return { nivel: 'alerta', texto: 'esperando que la salida la pida…' };
  }

  // El emisor se crea apenas carga rtc.js (no al capturar): así ya escuchó los 'pedir' de la salida
  // y ofrece el video en cuanto hay captura, sin esperar el próximo pedido.
  _crearEmisor() {
    if (this.emisor || !this.Emisor || !this.disponible) return;
    try {
      this.emisor = new this.Emisor({ enviar: this.enviar, alEstado: () => this._avisar() });
      this.emisor.id = this.id;
    } catch (e) {
      this.emisor = null;
      this.modulo = 'error';
      this.moduloError = `no se pudo crear el emisor: ${e?.message ?? e}`;
    }
  }

  _soltarStream() {
    const s = this.stream;
    this.stream = null;
    this.etiqueta = '';
    if (s) for (const t of s.getTracks()) { try { t.stop(); } catch { /* nada */ } }
  }

  _avisar() { try { this.alCambiar(); } catch (e) { console.warn('[botonera] captura alCambiar', e); } }
}
