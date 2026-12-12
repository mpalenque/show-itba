import { ReceptorRTC } from '../comun/rtc.js';

// LA LLAMADA: de dónde sale el video de la persona que "llama" en la escena 4b.
//
//   const ll = new Llamada({ enviar: m => enlace.enviar(m) });
//   ll.setConfig(cfg)      usa cfg.llamada.fuente (+ deviceId / archivo); en caliente
//   ll.mensaje(m)          pasarle los { t:'rtc' }, { t:'controles' } (y el { t:'hola' }) que llegan
//   ll.video               HTMLVideoElement con video andando (videoWidth > 0) | null
//   ll.estado              { fuente, conectada, ancho, alto, detalle }
//   ll.miniatura(320)      dataURL JPEG del cuadro actual | null   (para 'miniatura-llamada')
//   ll.detener()           suelta todo (setConfig la vuelve a abrir)
//
// Fuentes:
//   · 'rtc' (la de la función): la llamada real (Meet / Zoom / FaceTime / VDO.Ninja) corre en la Mac,
//     la botonera captura esa ventana y la manda por WebRTC local (src/comun/rtc.js).
//   · 'dispositivo': una entrada de video (placa de captura, cámara virtual de OBS…), sin audio.
//   · 'archivo': un video en bucle (ensayos / respaldo). Nombre suelto = public/elementos/<archivo>;
//     con '/' o ':' se toma tal cual, relativo a la página.
//
// ll.video puede cambiar de identidad (otra fuente, otro stream): pedirlo cada cuadro. Mientras un
// stream nuevo no tiene cuadros, se sigue entregando el anterior si todavía tiene imagen (sin negro).
// Nunca lanza: los problemas quedan en estado.detalle y se reintenta solo.

const FUENTES = ['rtc', 'dispositivo', 'archivo'];
const REINTENTO_MS = 3000;
const BACHE_MS = 1500;             // ms que se sigue entregando un video que ya andaba si baja un instante de readyState

export class Llamada {
  constructor({ enviar } = {}) {
    // enviar(m) → true si salió (como Enlace.enviar). Si devuelve undefined cuenta como que NO salió:
    // la salida crea la Llamada (y Show le da la configuración) antes de tener el enlace, con
    // `m => enlace?.enviar(m)`; si ese primer pedido contara como enviado, el 'controles' que llega
    // al conectar no volvería a pedir y el video tardaría ~3 s más en aparecer.
    this._enviar = m => {
      if (typeof enviar !== 'function') return false;
      const r = enviar(m);
      return r !== undefined && r !== false;
    };
    this.fuente = null;
    this._clave = '';              // fuente + su parámetro: si no cambia, setConfig no toca nada
    this._gen = 0;                 // cada activación tiene su número: lo asíncrono viejo se descarta
    this._video = null;            // el <video> que se entrega
    this._nuevo = null;            // uno que todavía no tiene cuadros (se entrega cuando los tenga)
    this._receptor = null;
    this._stream = null;           // de getUserMedia: es nuestro, hay que detenerlo
    this._detalle = 'sin fuente';
    this._reintento = 0;
    this._id = null;
    this._controles = null;
    this._tPlay = 0;
    this._tListo = -1e9;           // última vez que el video entregado tenía cuadros
    this._lienzo = null;
  }

  setConfig(cfg) {
    try {
      const l = cfg?.llamada ?? {};
      const fuente = FUENTES.includes(l.fuente) ? l.fuente : 'rtc';
      const param = fuente === 'dispositivo' ? String(l.deviceId ?? '') : fuente === 'archivo' ? String(l.archivo ?? '') : '';
      const clave = `${fuente}|${param}`;
      if (clave === this._clave) return;
      this._clave = clave;
      this._activar(fuente, param);
    } catch (e) {
      this._detalle = `error: ${e?.message ?? e}`;
    }
  }

  mensaje(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hola' && typeof m.id === 'string') this._id = m.id;
    if (m.t === 'controles') this._controles = m;
    this._receptor?.mensaje(m);
  }

  get video() {
    try {
      const ahora = performance.now();
      // El nuevo pasa a ser EL video recién cuando tiene cuadros.
      if (this._nuevo && listo(this._nuevo)) {
        if (this._video && this._video !== this._nuevo) desechar(this._video);
        this._video = this._nuevo;
        this._nuevo = null;
      }
      const v = this._video;
      // Un video que se pausó solo (pestaña oculta, fin de un stream que vuelve…) se relanza.
      for (const x of [v, this._nuevo]) {
        if (x && x.paused && ahora - this._tPlay > 1000) { this._tPlay = ahora; x.play().catch(() => {}); }
      }
      if (listo(v)) { this._tListo = ahora; return v; }
      // Bache: el video que ya andaba baja un instante de readyState (la vuelta del bucle de un
      // archivo, un cambio de resolución del stream). Se sigue entregando: si no, Show empieza a
      // cerrar la ventana y Render suelta la textura en cada vuelta. Una caída de verdad la avisa la
      // fuente (alStream(null), 'ended', 'error') y suelta el video; esto sólo cubre ≤ 1.5 s.
      if (v && v.videoWidth > 0 && !v.error && ahora - this._tListo < BACHE_MS) return v;
      return null;
    } catch {
      return null;
    }
  }

  get estado() {
    const v = this.video;
    return {
      fuente: this.fuente,
      conectada: !!v,
      ancho: v?.videoWidth ?? 0,
      alto: v?.videoHeight ?? 0,
      detalle: this._textoDetalle(v),
    };
  }

  miniatura(ancho = 320) {
    const v = this.video;
    if (!v) return null;
    try {
      const alto = Math.max(2, Math.round(ancho * v.videoHeight / v.videoWidth));
      this._lienzo ??= document.createElement('canvas');
      const c = this._lienzo;
      if (c.width !== ancho || c.height !== alto) { c.width = ancho; c.height = alto; }
      c.getContext('2d').drawImage(v, 0, 0, ancho, alto);
      return c.toDataURL('image/jpeg', 0.6);
    } catch {
      return null;
    }
  }

  detener() {
    this._gen++;
    clearTimeout(this._reintento);
    this._receptor?.cerrar();
    this._receptor = null;
    this._pararStream();
    if (this._nuevo) desechar(this._nuevo);
    if (this._video) desechar(this._video);
    this._nuevo = this._video = null;
    this._clave = '';
    this.fuente = null;
    this._detalle = 'sin fuente';
  }

  // ── adentro ──

  _activar(fuente, param) {
    const clave = this._clave;
    this.detener();
    this._clave = clave;
    this.fuente = fuente;
    const gen = this._gen;
    if (fuente === 'rtc') {
      this._detalle = '';
      this._receptor = new ReceptorRTC({
        enviar: this._enviar,
        id: this._id,
        alStream: s => this._alStream(s, gen),
      });
      if (this._controles) this._receptor.mensaje(this._controles);
    } else if (fuente === 'dispositivo') {
      this._abrirDispositivo(param, gen);
    } else {
      this._abrirArchivo(param, gen);
    }
  }

  _alStream(s, gen) {
    if (gen !== this._gen) return;
    if (!s) {
      if (this._nuevo) desechar(this._nuevo);
      if (this._video) desechar(this._video);
      this._nuevo = this._video = null;
      return;
    }
    if (this._video?.srcObject === s || this._nuevo?.srcObject === s) return;
    if (this._nuevo) desechar(this._nuevo);
    const v = crearVideo();
    v.srcObject = s;
    this._nuevo = v;
    v.play().catch(() => {});
  }

  async _abrirDispositivo(deviceId, gen) {
    this._detalle = deviceId ? 'abriendo el dispositivo…' : 'abriendo el dispositivo por defecto…';
    if (!navigator.mediaDevices?.getUserMedia) { this._detalle = 'error: este navegador no da acceso a cámaras'; return; }
    const video = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    // Con un deviceId pedido, ése o nada: no quiero que aparezca la cámara del escenario en la llamada.
    if (deviceId) video.deviceId = { exact: deviceId };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      if (gen !== this._gen) return;
      const nombre = e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError' ? 'no encuentro ese dispositivo' : (e?.message || e?.name || String(e));
      this._detalle = `error: ${nombre} (reintento)`;
      this._reintentar(gen, () => this._abrirDispositivo(deviceId, gen));
      return;
    }
    if (gen !== this._gen) { stream.getTracks().forEach(t => t.stop()); return; }
    this._pararStream();             // (por las dudas: nunca dos capturas abiertas a la vez)
    this._stream = stream;
    const pista = stream.getVideoTracks()[0];
    this._detalle = `dispositivo: ${pista?.label || 'sin nombre'}`;
    // Se desenchufó la placa: soltar y reintentar hasta que vuelva.
    pista?.addEventListener('ended', () => {
      if (gen !== this._gen || this._stream !== stream) return;
      this._pararStream();
      if (this._nuevo) desechar(this._nuevo);
      if (this._video) desechar(this._video);
      this._nuevo = this._video = null;
      this._detalle = 'error: el dispositivo se desconectó (reintento)';
      this._reintentar(gen, () => this._abrirDispositivo(deviceId, gen));
    }, { once: true });
    const v = crearVideo();
    v.srcObject = stream;
    if (this._nuevo) desechar(this._nuevo);
    this._nuevo = v;
    v.play().catch(() => {});
  }

  _abrirArchivo(archivo, gen) {
    if (!archivo) { this._detalle = 'archivo: falta elegir uno'; return; }
    let url;
    try {
      const ruta = /[/:]/.test(archivo) ? archivo : `elementos/${encodeURIComponent(archivo)}`;
      url = new URL(ruta, document.baseURI).href;
    } catch {
      this._detalle = `error: dirección inválida (${archivo})`;
      return;
    }
    const v = crearVideo();
    v.loop = true;
    v.crossOrigin = 'anonymous';   // si es de otro origen, que igual se pueda subir como textura
    v.preload = 'auto';
    this._detalle = `archivo: ${archivo}`;
    v.addEventListener('error', () => {
      if (gen !== this._gen) return;
      const codigo = v.error?.code;
      this._detalle = `error: no puedo reproducir ${archivo}${codigo === 4 ? ' (no existe o formato no soportado)' : ''} (reintento)`;
      if (this._nuevo === v) this._nuevo = null;
      if (this._video === v) this._video = null;
      desechar(v);
      this._reintentar(gen, () => this._abrirArchivo(archivo, gen), 5000);
    });
    v.src = url;
    if (this._nuevo) desechar(this._nuevo);
    this._nuevo = v;
    v.play().catch(() => {});
  }

  _reintentar(gen, f, ms = REINTENTO_MS) {
    clearTimeout(this._reintento);
    this._reintento = setTimeout(() => { if (gen === this._gen) f(); }, ms);
  }

  _pararStream() {
    for (const t of this._stream?.getTracks() ?? []) { try { t.stop(); } catch { /* nada */ } }
    this._stream = null;
  }

  _textoDetalle(v) {
    if (this.fuente !== 'rtc') {
      if (v || this._detalle.startsWith('error')) return this._detalle + (v ? ` · ${v.videoWidth}×${v.videoHeight}` : '');
      return this._detalle + ' · sin cuadros todavía';
    }
    const r = this._receptor;
    if (!r) return 'rtc: apagado';
    if (r.estado === 'conectada' || (r.stream && v)) return `rtc: recibiendo de ${r.de ?? '?'}${v ? ` · ${v.videoWidth}×${v.videoHeight}` : ' · sin cuadros todavía'}`;
    if (r.estado === 'negociando') return `rtc: conectando con ${r.de ?? '?'}…`;
    if (r.controles === 0) return 'rtc: no hay botonera abierta';
    const motivo = r.error ? ` (${r.error})` : '';
    return `rtc: esperando que la botonera comparta la ventana de la llamada${motivo}`;
  }
}

function listo(v) {
  return !!v && v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2;
}

// Un <video> fuera del documento: muted + playsInline + autoplay se reproduce sin gesto del usuario.
function crearVideo() {
  const v = document.createElement('video');
  v.muted = true;
  v.defaultMuted = true;
  v.playsInline = true;
  v.autoplay = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  v.disablePictureInPicture = true;
  try { v.disableRemotePlayback = true; } catch { /* no todos */ }
  return v;
}

// Suelta un <video> sin dejar decodificadores ni streams colgados.
function desechar(v) {
  try {
    v.pause();
    v.srcObject = null;
    v.removeAttribute('src');
    v.load();
  } catch { /* nada */ }
}
