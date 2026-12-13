// LA VISIÓN DEL ESCENARIO: cámara + YOLO11-pose (ONNX Runtime Web, WebGPU) + tracker + saltos.
//
//   import { Escenario } from './vision/Escenario.js';
//   const esc = new Escenario({ alSalto: ev => {} });
//   await esc.iniciar(cfg);        // nunca lanza: los errores quedan en esc.estado
//   esc.setConfig(cfg);            // en vivo
//   esc.personas                   // Persona[] (ver SPEC.md), se renueva tras cada inferencia
//   esc.estado                     // { camara, camaraError, modelo, modeloError, backend, ms, fps, ancho, alto,
//                                  //   exposicion: 'auto'|'fija'|'no-soportada', zonasIgnoradas: [{x0,y0,x1,y1}], descartadas }
//   esc.setZonasIgnoradas(rects)   // rects en norm de PANTALLA (la ventana de la llamada): ver Zonas.js
//                                  //   (no se aplican con camara.ignorarLlamada = false)
//   esc.video                      // HTMLVideoElement de la cámara (fuera del DOM)
//   esc.miniatura(320)             // dataURL JPEG espejado si camara.espejo | null
//   await esc.camaras()            // [{ id, nombre }]
//   esc.detener()
//
// Extras (fuera del contrato, para el HUD y las pruebas): opción `alActualizar(personas, info)` tras
// cada inferencia, opción `backend: 'auto'|'webgpu'|'wasm'`, `esc.modeloActivo` (el modelo que está
// corriendo), `esc.metricas` (ms de cada etapa, cuadros salteados, GPU), `esc.ultimoCuadro` y
// `esc._guardarDets = true` (info.dets: las detecciones que entraron al tracker; info.todas: todas,
// también las que sacó la zona ignorada; para reproducirlas en Node: tools/escenario-cruce.mjs).
//
// Es para un show en vivo, así que:
//   · el bucle no depende de requestVideoFrameCallback: lo usa cuando anda (trae la hora de captura
//     de cada cuadro), pero un reloj aparte (un Worker, que Chrome no frena con la página oculta) mira
//     cada ~8 ms si llegó un cuadro nuevo y lo procesa él si rVFC no lo tomó; así sigue a la tasa de
//     la cámara aunque rVFC se atasque o la página esté oculta. NUNCA encola inferencias: si hay una
//     en curso, el cuadro espera y al terminar se procesa sólo el último que llegó;
//   · nada lanza hacia afuera: la cámara que falla, se desenchufa o se traba se reintenta sola cada
//     3 s; un modelo que falla al correr se recarga (y si WebGPU sigue fallando, pasa a wasm, con el
//     modelo liviano y en un Worker para no trabar la página); una inferencia colgada se abandona; si
//     no hay inferencias frescas, `personas` queda vacía (nada de fantasmas);
//   · el cambio de modelo en vivo carga el nuevo mientras sigue corriendo el viejo y los cambia entre
//     dos cuadros (las llamadas a ORT van de a una por una cola: ver yolo.js);
//   · el seguimiento trabaja en coordenadas de cámara SIN espejo; espejo y calibración se aplican al
//     armar la salida, así cambiarlos en vivo no corta a nadie;
//   · la pantalla de atrás cambia mucho de brillo (flashes, negros, la mezcla a pantalla completa) y una
//     cámara en automático lo compensa subiendo y bajando la exposición de TODO el cuadro: con
//     camara.exposicion = 'fija' se traba (si la cámara lo permite; si no, estado.exposicion =
//     'no-soportada'), y se vuelve a trabar sola cada vez que se reabre la cámara.

import { CONFIG_DEFECTO } from '../comun/config.js';
import { crearModelo, Preproceso, decodificar, apariencia, infoGPU, mensaje } from './yolo.js';
import { Tracker } from './Tracker.js';
import { DetectorSalto, observacion, ladoDe } from './Saltos.js';
import { limpiarRects, zonasEnCamara, zonasParaVer, filtrarZonas } from './Zonas.js';

const REINTENTO_CAMARA = 3000;     // ms
const REINTENTO_MODELO = 10000;    // ms
const CAMARA_TRABADA = 2500;       // ms sin cuadros nuevos (página visible) → se reabre
const CAMARA_TRABADA_OCULTA = 8000; // ídem con la página oculta (más paciencia: nadie la está mirando)
const INFERENCIA_COLGADA = 5000;   // ms corriendo sin volver
const SIN_TURNO = 75000;           // ms esperando turno en la cola de ORT (la carga de un modelo puede tardar)
const SIN_INFERENCIAS = 1500;      // ms sin inferencias → personas = []
const RVFC_VIVO = 120;             // ms: sin la cuenta de cuadros del navegador, rVFC que no llamó en este tiempo está parado
const ESPERA_RVFC = 25;            // ms que el reloj le deja a rVFC (si viene al día) para tomar un cuadro recién llegado
const TIC = 8;                     // ms entre dos miradas del reloj
const MODELO_LIVIANO = 'yolo11n-pose'; // el que se usa si no queda otra que wasm
const ASENTAR_EXPOSICION = 1000;   // ms que se deja trabajar a la exposición automática antes de trabarla

export class Escenario {
  constructor({ alSalto, alActualizar, backend = 'auto' } = {}) {
    this.alSalto = typeof alSalto === 'function' ? alSalto : null;
    this.alActualizar = typeof alActualizar === 'function' ? alActualizar : null;
    this.backendPreferido = backend === 'wasm' || backend === 'webgpu' ? backend : 'auto';
    this.estado = {
      camara: 'iniciando', camaraError: null, modelo: 'cargando', modeloError: null, backend: null, ms: 0, fps: 0, ancho: 0, alto: 0,
      exposicion: 'auto', zonasIgnoradas: [], descartadas: 0,
    };
    this.personas = [];
    this.modeloActivo = null;
    this.metricas = { msPre: 0, msModelo: 0, msPost: 0, inferencias: 0, salteados: 0, errores: 0, recargas: 0, gpu: null };
    this.ultimoCuadro = null;      // { t (s), presentedFrames, mediaTime } del cuadro de la última inferencia
    this.cfg = leerConfig(null);

    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    v.disablePictureInPicture = true;
    this.video = v;

    this._tracker = new Tracker();
    this._rectsIgnorados = [];     // los de setZonasIgnoradas, limpios (norm de pantalla)
    this._zonas = [];              // los mismos en norm de cámara sin espejo, agrandados (ver Zonas.js)
    this._genExposicion = 0;
    this._guardarDets = false;
    // Lo de la exposición se guarda en localStorage (ver _aplicarExposicion): sobrevive a recargar la
    // salida, que es justo cuando la pantalla está en negro.
    const expo = leerExposicion();
    this._exposicionTrabada = expo.trabada; // { deviceId, exposureTime, colorTemperature } de la última vez que se trabó
    this._exposicionTocada = new Set(expo.tocadas); // deviceIds a los que este módulo les puso exposición manual
    this._pre = null;
    this._modelo = null;           // el que corre
    this._modeloNuevo = null;      // cargado, esperando entrar entre dos cuadros
    this._modeloPedido = null;     // el nombre que pide la configuración
    this._cargandoModelo = null;
    this._forzarWasm = false;
    this._recargasWebgpu = [];
    this._stream = null;
    this._genCamara = 0;
    this._genModelo = 0;
    this._genInferencia = 0;
    this._abriendo = false;
    this._ocupado = false;
    this._enUso = null;
    this._tOcupado = 0;
    this._erroresSeguidos = 0;
    this._proximoReintento = 0;
    this._proximoReintentoModelo = 0;
    this._tUltimoCuadro = 0;
    this._tUltimaInferencia = 0;
    this._tiempos = [];            // performance.now() de las últimas inferencias (para fps)
    this._msProm = NaN;
    this._tAnterior = -Infinity;
    // El cuadro actual del video (ver _observar): su número (totalVideoFrames), cuándo se lo vio por
    // primera vez, los metadatos de rVFC si los hubo, y cuál fue el último que se procesó.
    this._n = null;
    this._tN = 0;
    this._metaN = null;
    this._nRvfc = null;            // el último cuadro que vio rVFC (con metadatos frescos)
    this._rvfcAlDia = 0;           // cuántos cuadros seguidos vio rVFC
    this._nProcesado = null;
    this._nSint = 0;               // contador propio si el navegador no da totalVideoFrames
    this._retraso = NaN;           // ms entre la captura de un cuadro y que se lo ve acá (EMA)
    this._rvfc = 0;
    this._tRvfc = -Infinity;       // última llamada de rVFC
    this._tPedidoRvfc = 0;
    this._reloj = null;
    this._tTic = 0;
    this._relojMudo = 0;
    this._vigilancia = 0;
    this._iniciado = false;
    this._detenido = false;
  }

  // ── API ─────────────────────────────────────────────────────────────────────────────────────────

  // cfg es opcional si antes se llamó a setConfig (que, sin iniciar, sólo guarda la configuración).
  async iniciar(cfg) {
    try {
      if (this._iniciado && !this._detenido) { if (cfg != null) this.setConfig(cfg); return; }
      this._iniciado = true;
      this._detenido = false;
      if (cfg != null) this.cfg = leerConfig(cfg);
      this._calcularZonas();          // si se pusieron antes de tener la calibración
      this._modeloPedido = this.cfg.camara.modelo;
      clearInterval(this._vigilancia);
      this._vigilancia = setInterval(() => this._vigilar(), 500);
      infoGPU().then(g => { this.metricas.gpu = g; }, () => {});
      this._arrancarReloj();
      await Promise.all([this._abrirCamara(), this._cargarModelo(this._modeloPedido)]);
    } catch (e) {
      // No debería llegar acá (todo se atrapa adentro), pero iniciar no lanza nunca.
      this.estado.camaraError = this.estado.camaraError ?? mensaje(e);
    }
  }

  setConfig(cfg) {
    try {
      const antes = this.cfg;
      this.cfg = leerConfig(cfg);
      this._calcularZonas();          // dependen de la calibración y del espejo
      if (!this._iniciado || this._detenido) return;
      const a = antes.camara, b = this.cfg.camara;
      const reabre = a.deviceId !== b.deviceId || a.ancho !== b.ancho || a.alto !== b.alto || a.fps !== b.fps;
      if (reabre) this._abrirCamara();
      else if (a.exposicion !== b.exposicion && this.estado.camara === 'ok') {
        // Pasar a 'fija' traba la exposición que la cámara tiene AHORA (la de la pantalla en este momento).
        this._exposicionTrabada = null;
        guardarExposicion(null, this._exposicionTocada);
        this._aplicarExposicion({ asentar: false });
      }
      if (b.modelo !== this._modeloPedido) {
        this._modeloPedido = b.modelo;
        this._cargarModelo(b.modelo);
      }
    } catch (e) {
      console.warn('[escenario] setConfig:', e);
    }
  }

  // rects: [{ x0, y0, x1, y1 }] en norm de PANTALLA (y abajo): la ventana de la llamada. [] = ninguna.
  // Se puede llamar cada cuadro: si no cambió, no hace nada.
  setZonasIgnoradas(rects) {
    try {
      const limpios = limpiarRects(rects);
      const igual = limpios.length === this._rectsIgnorados.length
        && limpios.every((r, i) => ['x0', 'y0', 'x1', 'y1'].every(k => Math.abs(r[k] - this._rectsIgnorados[i][k]) < 1e-4));
      if (igual) return;
      this._rectsIgnorados = limpios;
      this._calcularZonas();
    } catch (e) {
      console.warn('[escenario] setZonasIgnoradas:', e);
    }
  }

  // Con camara.ignorarLlamada = false no se ignora nada aunque Show siga pasando la ventana: el
  // interruptor de la botonera manda.
  _calcularZonas() {
    const rects = this.cfg.camara.ignorarLlamada === false ? [] : this._rectsIgnorados;
    this._zonas = zonasEnCamara(rects, this.cfg.camara);
    this.estado.zonasIgnoradas = zonasParaVer(rects, this.cfg.camara);
    if (!this._zonas.length) this.estado.descartadas = 0;
  }

  miniatura(ancho = 320) {
    try {
      const v = this.video;
      if (this.estado.camara !== 'ok' || v.readyState < 2 || !(v.videoWidth > 0)) return null;
      const w = Math.max(16, Math.min(1920, Math.round(Number(ancho)) || 320));
      const h = Math.max(9, Math.round(w * v.videoHeight / v.videoWidth));
      if (!this._mini) {
        const c = document.createElement('canvas');
        this._mini = { c, ctx: c.getContext('2d', { alpha: false }) };
      }
      const { c, ctx } = this._mini;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const espejo = this.cfg.camara.espejo;
      ctx.setTransform(espejo ? -1 : 1, 0, 0, 1, espejo ? w : 0, 0);
      ctx.drawImage(v, 0, 0, w, h);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return c.toDataURL('image/jpeg', 0.6);
    } catch {
      return null;
    }
  }

  async camaras() {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices();
      return ds.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, nombre: d.label || `Cámara ${i + 1}` }));
    } catch {
      return [];
    }
  }

  detener() {
    this._detenido = true;
    this._genCamara++; this._genModelo++; this._genInferencia++;
    clearInterval(this._vigilancia);
    this._pararReloj();
    this._cancelarRvfc();
    this._cerrarStream();
    try { this.video.srcObject = null; } catch { /* nada */ }
    this._soltar(this._modelo);
    this._soltar(this._modeloNuevo);
    this._modelo = this._modeloNuevo = null;
    this.modeloActivo = null;
    this._ocupado = false;
    this._tracker.reiniciar();
    this.personas = [];
    Object.assign(this.estado, { camara: 'error', camaraError: 'detenida', modelo: 'error', modeloError: 'detenido', backend: null, ms: 0, fps: 0, ancho: 0, alto: 0 });
  }

  // ── Cámara ──────────────────────────────────────────────────────────────────────────────────────

  async _abrirCamara({ reintento = false } = {}) {
    const gen = ++this._genCamara;
    const c = this.cfg.camara;
    this._abriendo = true;
    this._cerrarStream();
    this._tracker.reiniciar();
    this.personas = [];
    // En los reintentos el estado se queda en 'error' (que la botonera no parpadee) hasta que ande.
    if (!reintento) Object.assign(this.estado, { camara: 'iniciando', camaraError: null });
    // Con "la cámara por defecto" (deviceId ''), si la del escenario se desenchufa un instante, los
    // reintentos insisten con ESA misma cámara durante un minuto (y no se quedan para siempre con la
    // de la MacBook, que el sistema da como defecto mientras la USB no está).
    if (!reintento) { this._deviceIdReal = null; this._caidaDesde = null; } else this._caidaDesde ??= performance.now();
    const insistir = !c.deviceId && this._deviceIdReal && reintento && performance.now() - (this._caidaDesde ?? 0) < 60000;
    const idPedido = c.deviceId || (insistir ? this._deviceIdReal : '');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error('este navegador no da acceso a cámaras (la página tiene que abrirse desde localhost o https)'), { name: 'SinSoporte' });
      }
      const video = {
        width: { ideal: c.ancho }, height: { ideal: c.alto }, frameRate: { ideal: c.fps },
        ...(idPedido ? { deviceId: { exact: idPedido } } : {}),
      };
      const stream = await pedirCamara({ video, audio: false }, 15000);
      if (gen !== this._genCamara || this._detenido) { pararStream(stream); return; }
      this._stream = stream;
      const pista = stream.getVideoTracks()[0];
      if (!pista) throw new Error('la cámara no trae video');
      if (!c.deviceId) { this._deviceIdReal = pista.getSettings?.().deviceId || this._deviceIdReal; this._caidaDesde = null; }
      pista.addEventListener('ended', () => { if (gen === this._genCamara) this._camaraCaida('la cámara se desconectó'); });
      this.video.srcObject = stream;
      try { await this.video.play(); } catch (e) { if (e?.name !== 'AbortError') throw e; }
      await esperarImagen(this.video, 6000);
      if (gen !== this._genCamara || this._detenido) return;
      Object.assign(this.estado, { camara: 'ok', camaraError: null, ancho: this.video.videoWidth, alto: this.video.videoHeight });
      this._aplicarExposicion({ asentar: true });
      // Cámara nueva: la cuenta de cuadros y el retraso de captura empiezan de cero.
      this._tUltimoCuadro = performance.now();
      this._n = this._nProcesado = this._nRvfc = this._metaN = null;
      this._rvfcAlDia = 0;
      this._retraso = NaN;
      this._pedirRvfc(performance.now());
    } catch (e) {
      if (gen !== this._genCamara || this._detenido) return;
      this._cerrarStream();
      const texto = mensajeCamara(e, c.deviceId);
      if (texto !== this.estado.camaraError) console.warn('[escenario] cámara:', texto);
      Object.assign(this.estado, { camara: 'error', camaraError: texto, ancho: 0, alto: 0 });
      this._proximoReintento = performance.now() + REINTENTO_CAMARA;
    } finally {
      if (gen === this._genCamara) this._abriendo = false;
    }
  }

  _camaraCaida(motivo) {
    if (this._detenido) return;
    this._caidaDesde ??= performance.now();
    this._genCamara++;               // cualquier apertura en curso queda vieja
    this._abriendo = false;
    this._cerrarStream();
    this._tracker.reiniciar();
    this.personas = [];
    const texto = `${motivo}: reintento cada ${REINTENTO_CAMARA / 1000} s`;
    if (texto !== this.estado.camaraError) console.warn('[escenario]', texto);
    Object.assign(this.estado, { camara: 'error', camaraError: texto, ancho: 0, alto: 0 });
    this._proximoReintento = performance.now() + REINTENTO_CAMARA;
  }

  _cerrarStream() {
    if (this._stream) pararStream(this._stream);
    this._stream = null;
    try { if (this.video.srcObject) this.video.srcObject = null; } catch { /* nada */ }
  }

  // Exposición (camara.exposicion). 'fija': exposición manual con el tiempo de exposición que la
  // cámara tiene en ese momento (y balance de blancos manual si se puede), así los cambios de brillo
  // de la pantalla no suben y bajan todo el cuadro. Al reabrir la MISMA cámara se vuelven a poner los
  // valores que se trabaron (no los que elija la automática en ese momento, que dependen de lo que
  // muestre la pantalla); con una cámara nueva se deja asentar la automática un segundo y se traba.
  // 'auto': si la trabó este módulo (aunque haya sido antes de reabrir la cámara: una cámara UVC
  // guarda el modo), vuelve a continua; si no, no se toca (como siempre). Nunca lanza.
  // Lo trabado y a qué cámaras se les tocó se guarda en localStorage: al RECARGAR la salida la pantalla
  // está en negro, y volver a "dejar asentar la automática y trabar" trabaría la exposición de una
  // pantalla negra (todo sobreexpuesto cuando vuelva el contenido) si la cámara se reinició en
  // automática; y una cámara que quedó trabada de antes de recargar no volvería a automática con 'auto'
  // (el módulo se olvidaba de que la había trabado él).
  async _aplicarExposicion({ asentar = false } = {}) {
    const gen = ++this._genExposicion;
    const genCamara = this._genCamara;
    const vigente = () => gen === this._genExposicion && genCamara === this._genCamara && !this._detenido;
    try {
      const pista = this._stream?.getVideoTracks?.()[0];
      if (!pista) return;
      const quiere = this.cfg.camara.exposicion === 'fija' ? 'fija' : 'auto';
      const caps = capacidades(pista);
      const modos = Array.isArray(caps.exposureMode) ? caps.exposureMode : [];
      const modosBlanco = Array.isArray(caps.whiteBalanceMode) ? caps.whiteBalanceMode : [];
      const s = ajustes(pista);
      const deviceId = s.deviceId ?? '';

      if (quiere === 'auto') {
        this._exposicionTrabada = null;
        if (this._exposicionTocada.has(deviceId)) {
          const c = {};
          if (s.exposureMode === 'manual' && modos.includes('continuous')) c.exposureMode = 'continuous';
          if (s.whiteBalanceMode === 'manual' && modosBlanco.includes('continuous')) c.whiteBalanceMode = 'continuous';
          if (Object.keys(c).length) await pista.applyConstraints({ advanced: [c] });
          if (!vigente()) return;
          if (ajustes(pista).exposureMode !== 'manual') this._exposicionTocada.delete(deviceId);
        }
        guardarExposicion(this._exposicionTrabada, this._exposicionTocada);
        if (vigente()) this.estado.exposicion = 'auto';
        return;
      }

      if (!modos.includes('manual')) {
        if (vigente()) this.estado.exposicion = 'no-soportada';
        return;
      }
      const guardada = this._exposicionTrabada?.deviceId === deviceId ? this._exposicionTrabada : null;
      if (asentar && !guardada) {
        await new Promise(r => setTimeout(r, ASENTAR_EXPOSICION));
        if (!vigente()) return;
      }
      const ahora = ajustes(pista);
      const c = { exposureMode: 'manual' };
      const tiempo = guardada?.exposureTime ?? ahora.exposureTime;
      if (caps.exposureTime && Number.isFinite(tiempo)) c.exposureTime = dentroDe(tiempo, caps.exposureTime);
      if (modosBlanco.includes('manual')) {
        c.whiteBalanceMode = 'manual';
        const temp = guardada?.colorTemperature ?? ahora.colorTemperature;
        if (caps.colorTemperature && Number.isFinite(temp)) c.colorTemperature = dentroDe(temp, caps.colorTemperature);
      }
      await pista.applyConstraints({ advanced: [c] });
      if (!vigente()) return;
      // Las restricciones "advanced" que no se pueden cumplir se ignoran sin avisar: se mira cómo quedó.
      const despues = ajustes(pista);
      const trabada = despues.exposureMode === 'manual';
      this.estado.exposicion = trabada ? 'fija' : 'no-soportada';
      if (trabada) {
        this._exposicionTocada.add(deviceId);
        this._exposicionTrabada = {
          deviceId,
          exposureTime: Number.isFinite(despues.exposureTime) ? despues.exposureTime : c.exposureTime,
          colorTemperature: Number.isFinite(despues.colorTemperature) ? despues.colorTemperature : c.colorTemperature,
        };
        guardarExposicion(this._exposicionTrabada, this._exposicionTocada);
      }
    } catch (e) {
      if (!vigente()) return;
      console.warn('[escenario] exposición:', mensaje(e));
      // Si no se pudo trabar, queda en automática (como abrió la cámara).
      this.estado.exposicion = this.cfg.camara.exposicion === 'fija' ? 'no-soportada' : 'auto';
    }
  }

  // ── Modelo ──────────────────────────────────────────────────────────────────────────────────────

  async _cargarModelo(nombre) {
    const gen = ++this._genModelo;
    this._cargandoModelo = nombre;
    Object.assign(this.estado, { modelo: 'cargando', modeloError: null });
    try {
      // Si se termina en wasm (no hay WebGPU, o se rompió dos veces), va el modelo liviano: la s en
      // wasm da ~3 inferencias por segundo y con eso no se detecta ni un salto. Salvo que wasm se haya
      // pedido a propósito (pruebas).
      const m = await crearModelo(nombre, {
        backend: this._forzarWasm ? 'wasm' : this.backendPreferido,
        wasmLiviano: this.backendPreferido === 'wasm' ? null : MODELO_LIVIANO,
      });
      if (gen !== this._genModelo || this._detenido) { m.liberar(); return; }
      this._soltar(this._modeloNuevo);
      this._modeloNuevo = m;
      if (!this._ocupado) this._cambiarModelo();
      const aviso = m.nombre !== nombre ? `sin WebGPU: uso ${m.nombre} en lugar de ${nombre} (en wasm no alcanza)` : null;
      if (aviso) console.warn('[escenario]', aviso);
      Object.assign(this.estado, { modelo: 'ok', modeloError: aviso, backend: m.backend });
    } catch (e) {
      if (gen !== this._genModelo || this._detenido) return;
      const vigente = this._modeloNuevo ?? this._modelo;
      console.warn('[escenario] modelo:', mensaje(e));
      if (vigente) {
        // El pedido no cargó pero el anterior sigue andando: la detección no se corta.
        Object.assign(this.estado, { modelo: 'ok', modeloError: `${mensaje(e)} — sigo con ${vigente.nombre}`, backend: vigente.backend });
      } else {
        Object.assign(this.estado, { modelo: 'error', modeloError: mensaje(e), backend: null });
        this._proximoReintentoModelo = performance.now() + REINTENTO_MODELO;
      }
    } finally {
      if (gen === this._genModelo) this._cargandoModelo = null;
    }
  }

  // Sólo se llama sin inferencia en curso.
  _cambiarModelo() {
    const nuevo = this._modeloNuevo;
    if (!nuevo) return;
    this._modeloNuevo = null;
    const viejo = this._modelo;
    this._modelo = nuevo;
    this.modeloActivo = nuevo.nombre;
    this.estado.backend = nuevo.backend;
    if (!this._pre || this._pre.ancho !== nuevo.ancho || this._pre.alto !== nuevo.alto) this._pre = new Preproceso(nuevo.ancho, nuevo.alto);
    this._msProm = NaN;
    this._erroresSeguidos = 0;
    if (viejo && viejo !== nuevo) this._soltar(viejo);
  }

  // Libera una sesión; si justo está corriendo, al terminar esa corrida.
  _soltar(m) {
    if (!m) return;
    if (this._ocupado && this._enUso === m) m.soltarAlTerminar = true;
    else m.liberar();
  }

  // El modelo vigente falla al correr: se tira y se carga de nuevo. Si WebGPU se rompió dos veces
  // seguidas (GPU perdida), desde ahí se usa wasm: más lento pero no se cae.
  _recargarModelo(motivo) {
    const roto = this._modelo;
    this._modelo = null;
    this.modeloActivo = null;
    this._soltar(roto);
    this.metricas.recargas++;
    if (roto?.backend === 'webgpu') {
      const ahora = performance.now();
      this._recargasWebgpu = this._recargasWebgpu.filter(t => ahora - t < 60000);
      this._recargasWebgpu.push(ahora);
      if (this._recargasWebgpu.length >= 2) this._forzarWasm = true;
    }
    console.warn('[escenario] recargo el modelo:', motivo);
    this._cargarModelo(this._modeloPedido ?? this.cfg.camara.modelo);
  }

  // ── Bucle ───────────────────────────────────────────────────────────────────────────────────────
  //
  // Dos cosas miran si llegó un cuadro nuevo de la cámara, y el primero que puede lo procesa:
  //   · requestVideoFrameCallback, cuando anda: llama una vez por cuadro presentado y trae la hora de
  //     captura. Pero depende de que Chrome componga la página: con la página oculta no llama nunca,
  //     y a un <video> fuera del DOM a veces lo deja de llamar o lo llama a pocos Hz.
  //   · el reloj (_tic, cada ~8 ms, desde un Worker): cuenta los cuadros con
  //     getVideoPlaybackQuality().totalVideoFrames, que avanza con cada cuadro que llega al <video>
  //     esté o no la página a la vista (medido: 30/s con la página oculta, con rVFC y rAF en 0). Si
  //     rVFC viene al día (vio los cuadros anteriores) le deja ~25 ms para tomar el nuevo (por la
  //     hora de captura); si no, lo procesa él enseguida.
  // Un cuadro se procesa una sola vez (por su número), y nunca dos inferencias a la vez: si llegan
  // cuadros durante una, al terminar se procesa sólo el último (los otros quedan salteados).

  _arrancarReloj(forzarIntervalo = false) {
    this._pararReloj();
    this._tTic = performance.now();
    this._reloj = crearReloj(TIC, () => this._tic(), forzarIntervalo);
  }

  _pararReloj() {
    try { this._reloj?.parar(); } catch { /* nada */ }
    this._reloj = null;
  }

  _pedirRvfc(ahora) {
    const v = this.video;
    if (this._rvfc || this._detenido || !v.srcObject || typeof v.requestVideoFrameCallback !== 'function') return;
    this._tPedidoRvfc = ahora;
    try {
      this._rvfc = v.requestVideoFrameCallback((_, meta) => this._alRvfc(meta));
    } catch { this._rvfc = 0; }
  }

  _cancelarRvfc() {
    if (this._rvfc) {
      try { this.video.cancelVideoFrameCallback(this._rvfc); } catch { /* nada */ }
      this._rvfc = 0;
    }
  }

  _alRvfc(meta) {
    this._rvfc = 0;
    if (this._detenido) return;
    const ahora = performance.now();
    try {
      this._tRvfc = ahora;
      this._observar(meta ?? {}, ahora);
      this._quizasProcesar(true, ahora);
    } catch (e) { this._errorBucle(e); }
    this._pedirRvfc(ahora);
  }

  _tic() {
    if (this._detenido) return;
    const ahora = performance.now();
    this._tTic = ahora;
    try {
      if (!this.video.srcObject) return;
      // Un pedido de rVFC sin respuesta hace más de 1 s (página oculta, o quedó colgado al cambiar de
      // cámara) se vuelve a hacer: si rVFC revive, se lo vuelve a usar.
      if (this._rvfc && ahora - this._tPedidoRvfc > 1000) this._cancelarRvfc();
      this._pedirRvfc(ahora);
      this._observar(null, ahora);
      this._quizasProcesar(false, ahora);
    } catch (e) { this._errorBucle(e); }
  }

  // ¿Hay un cuadro nuevo en el video? meta: los metadatos de rVFC (si llama rVFC) o null (el reloj).
  _observar(meta, ahora) {
    let n = cuadrosDe(this.video);
    if (!Number.isFinite(n)) {
      // Otro navegador, sin la cuenta de cuadros: cada llamada de rVFC es un cuadro; sin rVFC, el
      // reloj supone uno por período de la cámara.
      if (meta) n = ++this._nSint;
      else if (ahora - this._tRvfc > RVFC_VIVO && ahora - this._tN >= 1000 / Math.max(5, this.cfg.camara.fps)) n = ++this._nSint;
      else n = this._n;
    }
    if (n !== this._n) {
      // El anterior se reemplaza sin haberse procesado: salteado (si había con qué procesarlo).
      if (this._n !== null && this._n !== this._nProcesado && this._modelo && this.estado.camara === 'ok') this.metricas.salteados++;
      // ¿rVFC viene al día? (vio el cuadro anterior): cuántos seguidos.
      this._rvfcAlDia = this._n !== null && this._nRvfc === this._n ? Math.min(10, this._rvfcAlDia + 1) : 0;
      this._n = n;
      this._tN = ahora;
      this._metaN = null;
      this._tUltimoCuadro = ahora;
    }
    if (meta) {
      // Los metadatos son del último cuadro PRESENTADO, que puede no ser el que está ahora en el video
      // si rVFC llama tarde: sólo valen si se presentó después de que llegó el actual (medido con rVFC
      // al día: 0–9 ms entre que el reloj ve el cuadro y su presentationTime; uno viejo está ≥ 1
      // período antes).
      const pt = meta.presentationTime;
      const fresca = !(Number.isFinite(pt) && pt > 0) || pt >= this._tN - Math.min(16, 600 / Math.max(5, this.cfg.camara.fps));
      if (fresca) {
        this._metaN = meta;
        this._nRvfc = n;
        // Retraso captura → "lo vimos": con él, los cuadros que toma el reloj (sin hora de captura)
        // quedan en la misma escala de tiempo que los de rVFC (si no, las velocidades saltan).
        const tc = horaCaptura(meta, ahora);
        if (Number.isFinite(tc)) {
          const d = this._tN - tc;
          this._retraso = Number.isFinite(this._retraso) ? this._retraso + 0.05 * (d - this._retraso) : d;
        }
      }
    }
  }

  _quizasProcesar(desdeRvfc, ahora) {
    if (this._n === null || this._n === this._nProcesado || this._ocupado) return;
    if (!desdeRvfc && this._nRvfc !== this._n) {
      // rVFC viene tomando los cuadros (vio los dos anteriores) y la página está visible: se le da
      // un momento para tomar éste (trae su hora de captura). Si no, el reloj lo procesa ya.
      if (this._rvfcAlDia >= 2 && document.visibilityState === 'visible' && ahora - this._tN < ESPERA_RVFC) return;
    }
    this._procesar(ahora);
  }

  _errorBucle(e) {
    this.metricas.errores++;
    if (this.metricas.errores < 5 || this.metricas.errores % 100 === 0) console.warn('[escenario] bucle:', e);
  }

  _procesar(ahora) {
    if (this._detenido || this._ocupado) return;
    const v = this.video;
    if (this.estado.camara !== 'ok' || v.readyState < 2 || !(v.videoWidth > 0)) return;
    if (this._modeloNuevo) this._cambiarModelo();
    if (!this._modelo || !this._pre) return;

    const meta = this._metaN;
    const tc = horaCaptura(meta, ahora);
    const tMs = Number.isFinite(tc) ? tc : this._tN - (Number.isFinite(this._retraso) ? this._retraso : 0);
    this._nProcesado = this._n;
    const gen = this._genInferencia;
    const m = this._modelo;
    this._ocupado = true;
    this._enUso = m;
    this._tOcupado = ahora;
    this._inferir(m, tMs, meta, gen)
      .catch(e => this._errorInferencia(e, gen))
      .finally(() => {
        if (m.soltarAlTerminar) m.liberar();
        if (gen !== this._genInferencia) return;
        this._ocupado = false;
        this._enUso = null;
        // Si un modelo nuevo quedó esperando, entra ya (no al próximo cuadro).
        if (this._modeloNuevo) this._cambiarModelo();
        // Si llegó un cuadro durante la inferencia, va ya (no espera al próximo).
        if (!this._detenido) {
          try { this._quizasProcesar(false, performance.now()); } catch (e) { this._errorBucle(e); }
        }
      });
  }

  async _inferir(m, tMs, meta, gen) {
    const t0 = performance.now();
    const lb = this._pre.preparar(this.video, m.entrada);
    const t1 = performance.now();
    const { datos, dims } = await m.correr();
    if (gen !== this._genInferencia || this._detenido || m !== this._modelo || this.estado.camara !== 'ok') return;
    const t2 = performance.now();

    const c = this.cfg.camara, s = this.cfg.saltos;
    let t = tMs / 1000;
    if (!(t > this._tAnterior)) t = this._tAnterior + 1e-3;
    this._tAnterior = t;

    const todas = decodificar(datos, dims, lb, c.confianza * 0.6);
    // La persona que se ve EN la pantalla (la llamada) no existe para el tracker: ver Zonas.js.
    const { quedan: dets, descartadas } = filtrarZonas(todas, this._zonas, this._tracker.pistas, t);
    this.estado.descartadas = descartadas;
    const pre = this._pre;
    for (const d of dets) d.apariencia = apariencia(pre.rgba, pre.ancho, pre.alto, d.entrada);

    const vistas = this._tracker.actualizar(dets, t, {
      confianza: c.confianza, alturaMin: c.alturaMin, pisoMin: c.pisoMin,
      exigirPiernas: c.exigirPiernas, aspecto: lb.vw / lb.vh,
    });

    // Saltos: cada pista (también las tentativas, así cuando se confirma ya tiene su piso) se alimenta
    // con la detección cruda del cuadro.
    const vistasSet = new Set();
    const disparos = [];
    for (const { pista, det, disputada } of vistas) {
      vistasSet.add(pista);
      if (!pista.salto) pista.salto = new DetectorSalto();
      const ev = pista.salto.actualizar(t, observacion(det, lb.vw / lb.vh, disputada), s);
      if (ev && pista.confirmada) disparos.push([pista.id, ev]);
    }
    for (const p of this._tracker.pistas) if (!vistasSet.has(p)) p.salto?.perder(t);

    this.personas = this._armarPersonas(t);
    const t3 = performance.now();

    // Métricas.
    const total = t3 - t0;
    this._msProm = Number.isFinite(this._msProm) ? this._msProm + 0.1 * (total - this._msProm) : total;
    this.estado.ms = redondear(this._msProm, 1);
    const met = this.metricas;
    met.msPre = redondear(ema(met.msPre, t1 - t0), 2);
    met.msModelo = redondear(ema(met.msModelo, t2 - t1), 2);
    met.msPost = redondear(ema(met.msPost, t3 - t2), 2);
    met.inferencias++;
    this._tUltimaInferencia = t3;
    this._tiempos.push(t3);
    this._actualizarFps(t3);
    this._erroresSeguidos = 0;
    if (this.estado.modeloError?.startsWith('falló la inferencia')) this.estado.modeloError = null;
    this.ultimoCuadro = { t, presentedFrames: meta?.presentedFrames ?? null, mediaTime: meta?.mediaTime ?? null };

    // Disparos (sólo de personas que están en la salida: las filtradas no suenan).
    for (const [id, ev] of disparos) {
      const per = this.personas.find(p => p.id === id);
      if (!per) continue;
      const salto = {
        id, xPantalla: per.xPantalla, lado: ladoDe(per.xPantalla, s), fuerza: redondear(ev.fuerza, 3),
        t: performance.now() / 1000, tCuadro: t, tipo: ev.tipo,
      };
      try { this.alSalto?.(salto); } catch (e) { console.warn('[escenario] alSalto lanzó:', e); }
    }
    if (this.alActualizar) {
      try { this.alActualizar(this.personas, { t, presentedFrames: meta?.presentedFrames ?? null, detecciones: todas.length, descartadas, ms: total, dets: this._guardarDets ? dets : undefined, todas: this._guardarDets ? todas : undefined }); } catch (e) { console.warn('[escenario] alActualizar lanzó:', e); }
    }
  }

  _errorInferencia(e, gen) {
    if (gen !== this._genInferencia || this._detenido) return;
    this.metricas.errores++;
    this._erroresSeguidos++;
    this.estado.modeloError = `falló la inferencia: ${mensaje(e)}`;
    if (this._erroresSeguidos <= 3) console.warn('[escenario] inferencia:', e);
    if (this._erroresSeguidos >= 3 && !this._cargandoModelo) {
      this._erroresSeguidos = 0;
      this._recargarModelo(mensaje(e));
    }
  }

  _actualizarFps(ahora) {
    while (this._tiempos.length && ahora - this._tiempos[0] > 1000) this._tiempos.shift();
    const n = this._tiempos.length;
    this.estado.fps = n >= 2 ? redondear((n - 1) * 1000 / Math.max(1, this._tiempos[n - 1] - this._tiempos[0]), 1) : 0;
  }

  // Cada medio segundo: reintentos, cámara trabada, inferencia colgada, personas viejas.
  _vigilar() {
    if (this._detenido) return;
    try {
      const ahora = performance.now();
      if (this._tiempos.length) {
        while (this._tiempos.length && ahora - this._tiempos[0] > 1000) this._tiempos.shift();
        if (!this._tiempos.length) this.estado.fps = 0;
      }
      if (ahora - this._tUltimaInferencia > SIN_INFERENCIAS && this.personas.length) this.personas = [];

      // El reloj no late (un Worker que no pudo arrancar, por ejemplo): se lo cambia por un
      // setInterval del hilo principal. Dos vigilancias seguidas, para no confundirlo con un hilo
      // principal que estuvo trabado un rato (los latidos quedan en la cola detrás).
      this._relojMudo = ahora - this._tTic > 1500 ? (this._relojMudo ?? 0) + 1 : 0;
      if (this._relojMudo >= 2) {
        console.warn('[escenario] el reloj del bucle no late: lo reemplazo por un temporizador común');
        this._relojMudo = 0;
        this._arrancarReloj(true);
      }

      // Cámara: reintento, o se trabó sin avisar (no llegan cuadros). Un video pausado (no debería
      // pasar) se vuelve a poner en marcha antes de darlo por trabado.
      const v = this.video;
      if (this.estado.camara === 'ok' && v.srcObject && v.paused) v.play().catch(() => {});
      const trabada = document.visibilityState === 'visible' ? CAMARA_TRABADA : CAMARA_TRABADA_OCULTA;
      if (this.estado.camara === 'error' && !this._abriendo && ahora >= this._proximoReintento) {
        this._abrirCamara({ reintento: true });
      } else if (this.estado.camara === 'ok' && ahora - this._tUltimoCuadro > trabada) {
        this._camaraCaida('la cámara dejó de mandar imagen');
      }

      // Inferencia colgada (GPU que no vuelve): se abandona y el modelo se recarga. Se cuenta desde
      // que la corrida arrancó de verdad (puede haber esperado turno detrás de la carga de otro
      // modelo: ver la cola de yolo.js), con un tope largo por si ni siquiera arranca.
      const tCorrida = this._enUso?.tCorrida || 0;
      if (this._ocupado && ((tCorrida && ahora - tCorrida > INFERENCIA_COLGADA) || ahora - this._tOcupado > SIN_TURNO)) {
        this._genInferencia++;
        this._ocupado = false;
        this._enUso = null;
        this.estado.modeloError = 'la inferencia se colgó: recargo el modelo';
        if (!this._cargandoModelo) this._recargarModelo('inferencia colgada');
      }

      // Modelo que no cargó (y no hay otro andando): reintento cada 10 s.
      if (this.estado.modelo === 'error' && !this._modelo && !this._modeloNuevo && !this._cargandoModelo && ahora >= this._proximoReintentoModelo) {
        this._cargarModelo(this._modeloPedido ?? this.cfg.camara.modelo);
      }
    } catch (e) {
      console.warn('[escenario] vigilancia:', e);
    }
  }

  // ── Salida: pistas confirmadas → Persona (espejo + calibración) ────────────────────────────────

  _armarPersonas(t) {
    const c = this.cfg.camara;
    const espejo = !!c.espejo;
    let den = c.xDer - c.xIzq;
    if (Math.abs(den) < 1e-3) den = den < 0 ? -1e-3 : 1e-3;
    const fx = espejo ? x => 1 - x : x => x;
    const out = [];
    for (const p of this._tracker.pistas) {
      if (!p.confirmada) continue;
      const s = p.salto;
      const altoCuerpo = s && Number.isFinite(s.alto) ? s.alto : p.caja.h;
      const piso = s && Number.isFinite(s.piso) ? s.piso : p.caja.cy + p.caja.h / 2;
      // Los filtros de alto y piso, sobre valores "de parado" (no cambian durante un salto) y con un
      // poco de histéresis respecto de los que se piden para crear una persona.
      if (altoCuerpo < c.alturaMin * 0.85 || piso < c.pisoMin - 0.02) continue;
      const pred = p.vista ? null : p.prediccion(t);
      const ox = pred ? pred.dx : 0, oy = pred ? pred.dy : 0;
      const cx = p.caja.cx + ox, cy = p.caja.cy + oy, w = p.caja.w, h = p.caja.h;
      const a = fx(cx - w / 2), b = fx(cx + w / 2);
      const kp = [];
      for (let k = 0; k < 17; k++) kp.push([r4(fx(p.kp[3 * k] + ox)), r4(p.kp[3 * k + 1] + oy), r4(p.kp[3 * k + 2])]);
      const x = fx(p.x + ox);
      const xPantalla = (x - c.xIzq) / den;
      const amort = pred ? Math.exp(-(t - p.tVisto) / 0.5) : 1;
      const vx = (espejo ? -p.vel.x : p.vel.x) * amort / den;
      out.push({
        id: p.id,
        caja: { x0: r4(Math.min(a, b)), y0: r4(cy - h / 2), x1: r4(Math.max(a, b)), y1: r4(cy + h / 2) },
        kp,
        x: r4(x),
        xPantalla: r4(xPantalla),
        vx: r4(vx),
        alto: r4(altoCuerpo),
        pies: r4(s && Number.isFinite(s.pies) ? s.pies : cy + h / 2),
        elevacion: r4(Math.max(0, s?.elevacion ?? 0)),
        enAire: !!s?.enAire,
        edad: r4(Math.max(0, t - p.tConfirmada)),
        perdida: p.vista ? 0 : r4(Math.max(0, t - p.tVisto)),
      });
    }
    out.sort((x, y) => x.id - y.id);
    return out;
  }
}

// ── Ayudas ────────────────────────────────────────────────────────────────────────────────────────

// La configuración que usa este módulo (camara y saltos), con los valores por defecto para lo que
// falte o venga con tipo equivocado: una config rota nunca rompe la visión.
function leerConfig(cfg) {
  const sano = (def, val) => {
    const out = {};
    for (const [k, d] of Object.entries(def)) {
      const v = val?.[k];
      out[k] = typeof d === 'number' ? (Number.isFinite(v) ? v : d)
        : typeof d === 'boolean' ? (typeof v === 'boolean' ? v : d)
          : typeof d === 'string' ? (typeof v === 'string' ? v : d) : (v ?? d);
    }
    return out;
  };
  const camara = sano(CONFIG_DEFECTO.camara, cfg?.camara);
  // Opcional (todavía no está en config.js): exigir piernas a la vista para crear una persona.
  camara.exigirPiernas = cfg?.camara?.exigirPiernas !== false;
  camara.confianza = Math.min(0.95, Math.max(0.05, camara.confianza));
  return { camara, saltos: sano(CONFIG_DEFECTO.saltos, cfg?.saltos) };
}

// getUserMedia con tiempo límite. Si el stream llega tarde (después de rendirse), se apaga: si no,
// la cámara quedaría prendida y tomada.
function pedirCamara(restricciones, ms) {
  return new Promise((resolver, rechazar) => {
    let vencido = false;
    const to = setTimeout(() => {
      vencido = true;
      rechazar(Object.assign(new Error(`la cámara no respondió en ${ms / 1000} s (¿hay un cartel de permiso esperando en Chrome?)`), { name: 'Tiempo' }));
    }, ms);
    navigator.mediaDevices.getUserMedia(restricciones).then(
      s => { if (vencido) pararStream(s); else { clearTimeout(to); resolver(s); } },
      e => { if (!vencido) { clearTimeout(to); rechazar(e); } },
    );
  });
}

function esperarImagen(video, ms) {
  if (video.videoWidth > 0 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolver, rechazar) => {
    const listo = () => { if (video.videoWidth > 0 && video.readyState >= 2) { fin(); resolver(); } };
    const fin = () => { clearTimeout(to); clearInterval(iv); video.removeEventListener('loadeddata', listo); video.removeEventListener('resize', listo); };
    const to = setTimeout(() => { fin(); rechazar(Object.assign(new Error(`la cámara abrió pero no manda imagen (${ms / 1000} s)`), { name: 'SinImagen' })); }, ms);
    const iv = setInterval(listo, 100);
    video.addEventListener('loadeddata', listo);
    video.addEventListener('resize', listo);
  });
}

// Cuadros que el video recibió hasta ahora (NaN si el navegador no lo dice).
function cuadrosDe(v) {
  try {
    const q = v.getVideoPlaybackQuality?.();
    if (q && Number.isFinite(q.totalVideoFrames)) return q.totalVideoFrames;
  } catch { /* nada */ }
  return Number.isFinite(v.webkitDecodedFrameCount) ? v.webkitDecodedFrameCount : NaN;
}

function pararStream(s) {
  try { for (const t of s.getTracks()) t.stop(); } catch { /* nada */ }
}

const CLAVE_EXPOSICION = 'itba.escenario.exposicion';
function leerExposicion() {
  try {
    const o = JSON.parse(globalThis.localStorage?.getItem(CLAVE_EXPOSICION) ?? 'null');
    const t = o?.trabada;
    const trabada = t && typeof t.deviceId === 'string'
      ? { deviceId: t.deviceId, exposureTime: Number.isFinite(t.exposureTime) ? t.exposureTime : undefined, colorTemperature: Number.isFinite(t.colorTemperature) ? t.colorTemperature : undefined }
      : null;
    const tocadas = Array.isArray(o?.tocadas) ? o.tocadas.filter(x => typeof x === 'string').slice(0, 16) : [];
    return { trabada, tocadas };
  } catch {
    return { trabada: null, tocadas: [] };
  }
}
function guardarExposicion(trabada, tocadas) {
  try { globalThis.localStorage?.setItem(CLAVE_EXPOSICION, JSON.stringify({ trabada, tocadas: [...tocadas] })); } catch { /* sin localStorage: queda en memoria */ }
}
const capacidades = pista => { try { return pista.getCapabilities?.() ?? {}; } catch { return {}; } };
const ajustes = pista => { try { return pista.getSettings?.() ?? {}; } catch { return {}; } };
// Un valor dentro del rango { min, max } de una capacidad (si lo trae).
function dentroDe(v, rango) {
  const min = Number.isFinite(rango?.min) ? rango.min : -Infinity, max = Number.isFinite(rango?.max) ? rango.max : Infinity;
  return Math.min(max, Math.max(min, v));
}

function mensajeCamara(e, deviceId) {
  const n = e?.name ?? '';
  const id = deviceId ? ` (${deviceId.slice(0, 10)}…)` : '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Chrome no tiene permiso para usar la cámara: habilitalo en el candado de la barra de direcciones y recargá';
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') {
    return deviceId ? `no encuentro la cámara elegida${id}: ¿está enchufada? Elegí otra en la botonera` : 'no hay ninguna cámara conectada';
  }
  if (n === 'NotReadableError' || n === 'TrackStartError') return 'la cámara está ocupada por otra aplicación (Zoom, Meet, OBS, Photo Booth…) o se trabó: cerrala o desenchufala y volvé a enchufarla';
  if (n === 'Tiempo' || n === 'SinImagen' || n === 'SinSoporte') return e.message;
  return `no pude abrir la cámara${id} (${n || 'error'}: ${e?.message ?? e})`;
}

// Hora de captura de un cuadro en ms (línea de tiempo de performance.now) si rVFC la da y es creíble;
// si no, NaN (y se usa la hora en que se lo vio menos el retraso típico: ver _observar).
function horaCaptura(meta, ahora) {
  const v = meta?.captureTime;
  return Number.isFinite(v) && v > 0 && Math.abs(ahora - v) < 1000 ? v : NaN;
}

// El reloj del bucle: llama a `fn` cada `ms`. Con un Worker, porque Chrome frena a ~1 Hz los
// temporizadores de una página oculta (sin las banderas del lanzador) pero no los mensajes de un
// Worker; si no se puede crear, un setInterval común.
const CODIGO_RELOJ = 'let i = 0; onmessage = e => { clearInterval(i); if (e.data > 0) i = setInterval(() => postMessage(0), e.data); };';
let urlReloj = null;
function crearReloj(ms, fn, forzarIntervalo = false) {
  if (!forzarIntervalo && typeof Worker === 'function') {
    try {
      urlReloj ??= URL.createObjectURL(new Blob([CODIGO_RELOJ], { type: 'text/javascript' }));
      const w = new Worker(urlReloj);
      w.onmessage = () => fn();
      w.onerror = ev => { ev?.preventDefault?.(); };   // la vigilancia lo nota (no late) y pasa a setInterval
      w.postMessage(ms);
      return { tipo: 'worker', parar: () => w.terminate() };
    } catch { /* sigue con setInterval */ }
  }
  const i = setInterval(fn, ms);
  return { tipo: 'intervalo', parar: () => clearInterval(i) };
}

const ema = (prev, v) => (prev > 0 ? prev + 0.1 * (v - prev) : v);
const redondear = (v, d) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : 0);
const r4 = v => redondear(v, 4);
