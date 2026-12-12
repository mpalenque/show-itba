import { DetectorShaker, medirMano } from './manos-shaker.js';
import { MedidorMovimiento, PicosMovimiento } from './manos-movimiento.js';

// LAS MANOS DE QUIEN LLAMA → SHAKER. MediaPipe HandLandmarker sobre el video de la llamada (escena 4b).
//
//   const manos = new Manos({ alGolpe: ({ fuerza, x, y }) => {} });   // x, y norm del video de la llamada
//   await manos.iniciar();        // carga MediaPipe (GPU; si no, CPU). Nunca lanza.
//   manos.setConfig(cfg);         // cfg.shaker.modo ('mano' | 'movimiento'), cfg.shaker.sensibilidad
//                                 //   y cfg.llamada.recorte (ver abajo)
//   manos.procesar(video, ms);    // cada cuadro; adentro ≤ 30 Hz y sólo con cuadros nuevos
//   manos.manos                   // [{ x, y, tam, velocidad }]: x, y norm del video; tam en ALTOS del
//                                 //   video (muñeca → nudillo medio); velocidad en tam/s
//   manos.sonajero                // 0..1 continuo, para audio.sonajero()
//   manos.estado                  // { modelo, error, aviso, ms, modo, n, delegado, hilo, calentar }
//                                 //   error: algo anda mal AHORA (se borra solo cuando vuelve a
//                                 //   detectar bien; con modelo 'error' queda). aviso: anda, pero
//                                 //   degradado (GPU no disponible → CPU; sin worker → hilo principal).
//   manos.landmarks               // (extra) los 21 puntos {x, y, z} de cada mano (norm del video)
//   manos.detener()               // (extra) suelta el modelo y el hilo
//   new Manos({ alGolpe, alDeteccion })  // (extra, para pruebas) alDeteccion({ t, dt, tVideo, medidas, ms })
//   new Manos({ alGolpe, numManos: 1 })   // (extra) seguir 1 mano en vez de 2: el doble de rápido, ver abajo
//
// HILO: MediaPipe corre en un worker (manos-trabajador.js). En el hilo principal, con 2 manos tarda
// ~20 ms por cuadro y ~1 de cada 6 cuadros del render salía tarde (medido con pruebas/llamada-banco3);
// en el worker el render no se entera. El precio: en el worker detecta a 15–30 cuadros por segundo
// según la carga de la máquina. Con numManos: 1 el detector de palmas no corre en cada cuadro y va
// el doble de rápido, pero si quien llama muestra las dos manos puede quedarse con la quieta.
// Si el worker no arranca, corre en el hilo principal con un ritmo que se adapta a lo que tarda
// (nunca más de la mitad del tiempo). estado.hilo dice dónde corre.
//
// RECORTE: se detecta sólo en la parte del video que se ve en pantalla (cfg.llamada.recorte). Así la
// interfaz de Meet/Zoom y, sobre todo, la vista propia (el recuadro con la cámara de la Mac, donde
// puede haber manos del escenario) no disparan el shaker; y recortando cerca de la persona la mano
// queda más grande para el detector. Las coordenadas que salen son igual del video COMPLETO.
//
// Robustez: nada de esto lanza. Si el modelo no carga, o falla seguido, el modo 'mano' pasa solo a
// 'movimiento' (estado.modo lo dice). Si dejan de llamar a procesar, o el video se congela, el
// sonajero cae a 0 en ~0.3 s: nunca queda un sonajero "colgado" sonando. Los tiempos internos son
// de performance.now() (el `ms` que le pasen no importa en qué unidad esté).
// alGolpe recibe además tVideo (s del video del cuadro) y pico (tam/s), por si sirven.

const INTERVALO = 1000 / 30 - 4;     // ms entre detecciones (≤ 30 Hz con margen para el rAF a 60 Hz)
const VIGENCIA = 300;                // ms: sin procesar hace más que esto, sonajero y manos = nada
const FALLOS_MAX = 8;                // detecciones fallidas seguidas antes de recrear el modelo
const LADO_MAX = 1280;               // el cuadro se achica a esto antes de detectar (más no le sirve)
const COLGADO_MS = 2500;             // un pedido al worker sin respuesta en este tiempo: worker colgado

export class Manos {
  constructor({ alGolpe, alDeteccion, numManos = 2 } = {}) {
    this.alGolpe = alGolpe;
    this.alDeteccion = alDeteccion;
    this._numManos = numManos === 1 ? 1 : 2;
    this.energia = 0;                // modo movimiento: energía del último cuadro
    this.estado = { modelo: 'cargando', error: null, aviso: null, ms: 0, modo: 'mano', n: 0, delegado: null, hilo: null, calentar: null };
    this.landmarks = [];
    this._vida = 0;                  // sube con detener(): lo asíncrono de antes (cargas, recreaciones) se descarta
    this._modoCfg = 'mano';
    this._sens = 1;
    this._recorte = { l: 0, r: 0, t: 0, b: 0 };
    this._modelo = null;             // bytes del .task (para recrear sin volver a bajarlo)
    this._iniciando = null;
    this._recreando = false;
    this._fallos = 0;
    this._w = null;                  // el worker
    this._enVuelo = null;            // el pedido al worker que todavía no volvió
    this._idPedido = 0;
    this._lm = null;                 // HandLandmarker en el hilo principal (respaldo)
    this._mp = null;
    this._archivos = null;
    this._detecciones = 0;
    this._shaker = new DetectorShaker();
    this._medidor = new MedidorMovimiento();
    this._picos = new PicosMovimiento();
    this._lienzo = null;
    this._manos = [];
    this._sonajero = 0;
    this._objetivo = 0;
    this._tLlamada = -1e9;           // último procesar()
    this._tDeteccion = -1e9;         // última detección terminada
    this._tProc = -1e9;
    this._tSuave = null;
    this._ts = 0;                    // último timestamp dado a detectForVideo (tiene que crecer siempre)
    this._reloj = 0;                 // s acumulados del video (base de tiempo de los detectores)
    this._video = null;
    this._meta = null;
    this._ultimoN = -1;
    this._ultimoCt = -1;
    this._tMediaPrev = null;
    this._tRelojPrev = null;
  }

  get manos() {
    return performance.now() - this._tLlamada > VIGENCIA ? [] : this._manos;
  }

  get sonajero() {
    return performance.now() - this._tLlamada > VIGENCIA ? 0 : this._sonajero;
  }

  iniciar() {
    this._iniciando ??= this._cargar();
    return this._iniciando;
  }

  setConfig(cfg) {
    try {
      const s = cfg?.shaker ?? {};
      const modo = s.modo === 'movimiento' ? 'movimiento' : 'mano';
      if (modo !== this._modoCfg) { this._modoCfg = modo; this._reiniciarDetectores(); }
      const sens = Number(s.sensibilidad);
      this._sens = Number.isFinite(sens) ? Math.min(5, Math.max(0.1, sens)) : 1;
      this._shaker.setSensibilidad(this._sens);
      this._picos.setSensibilidad(this._sens);
      const r = cfg?.llamada?.recorte ?? {};
      const borde = k => { const n = Number(r[k]); return Number.isFinite(n) ? Math.min(0.45, Math.max(0, n)) : 0; };
      const nuevo = { l: borde('l'), r: borde('r'), t: borde('t'), b: borde('b') };
      if (['l', 'r', 't', 'b'].some(k => Math.abs(nuevo[k] - this._recorte[k]) > 1e-4)) {
        this._recorte = nuevo;
        this._reiniciarDetectores();   // cambió lo que se mira: las posiciones viejas no sirven
      }
      this.estado.modo = this._modoEfectivo();
    } catch (e) {
      this.estado.error = `config: ${e?.message ?? e}`;
    }
  }

  procesar(video, ahoraMs) {
    const ahora = performance.now();
    try { this._paso(video, ahora); }
    catch (e) { this.estado.error = `procesar: ${e?.message ?? e}`; }
    this._suavizar(ahora);
  }

  detener() {
    this._vida++;
    this._soltarTrabajador();
    try { this._lm?.close(); } catch { /* nada */ }
    this._lm = null;
    this._recreando = false;
    this._video = null;
    this._reiniciarDetectores();
    this._sonajero = this._objetivo = 0;
    this.estado.modelo = 'cargando';
    this.estado.n = 0;
    this._iniciando = null;
  }

  // ── carga ──

  async _cargar() {
    const vida = this._vida;
    this.estado.modelo = 'cargando';
    try {
      // El modelo lo bajo yo: si falta, el servidor de desarrollo devuelve index.html con 200 y
      // MediaPipe tira un error incomprensible.
      const r = await fetch(new URL('modelos/hand_landmarker.task', document.baseURI));
      if (!r.ok) throw new Error(`modelos/hand_landmarker.task: HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length < 100_000 || bytes[0] === 0x3c /* '<' */) throw new Error('modelos/hand_landmarker.task no es un modelo (¿falta el archivo?)');
      if (vida !== this._vida) return;
      this._modelo = bytes;
      let motivo = null;
      try { await this._arrancarTrabajador(vida); }
      catch (e) { motivo = e?.message ?? String(e); }
      if (vida !== this._vida) return;
      if (!this._w) {
        await this._crearAqui('GPU', vida);
        if (vida !== this._vida) return;
        if (motivo) this.estado.aviso = [`worker: ${motivo} — MediaPipe corre en el hilo principal`, this.estado.aviso].filter(Boolean).join(' · ');
      }
    } catch (e) {
      if (vida !== this._vida) return;
      this._soltarTrabajador();
      this._lm = null;
      this.estado.modelo = 'error';
      this.estado.error = `MediaPipe: ${e?.message ?? e} — uso el modo movimiento`;
      console.warn('[manos]', this.estado.error);
    }
    this.estado.modo = this._modoEfectivo();
  }

  _arrancarTrabajador(vida = this._vida) {
    return new Promise((resolver, rechazar) => {
      let w;
      try { w = new Worker(new URL('./manos-trabajador.js', import.meta.url), { type: 'module' }); }
      catch (e) { rechazar(e); return; }
      const plazo = setTimeout(() => { w.terminate(); rechazar(new Error('no respondió en 30 s')); }, 30000);
      w.onerror = e => {
        e.preventDefault?.();
        clearTimeout(plazo);
        if (this._w === w) { this._caeTrabajador(`worker: ${e.message || 'error'}`); return; }
        w.terminate();
        rechazar(new Error(e.message || 'no arrancó'));
      };
      w.onmessage = e => {
        const m = e.data ?? {};
        if (m.tipo === 'resultado') { this._resultado(w, m); return; }
        clearTimeout(plazo);
        if (m.tipo === 'listo') {
          // Llegó tarde: mientras cargaba lo detuvieron.
          if (vida !== this._vida) { w.terminate(); rechazar(new Error('detenido')); return; }
          this._w = w;
          this._enVuelo = null;
          this._fallos = 0;
          this.estado.modelo = 'ok';
          this.estado.delegado = m.delegado;
          this.estado.hilo = 'worker';
          this.estado.calentar = m.calentar ?? null;   // ms de la primera detección (al cargar)
          this.estado.aviso = m.aviso ?? null;
          resolver();
        } else if (m.tipo === 'error') {
          w.terminate();
          rechazar(new Error(m.error));
        }
      };
      const copia = this._modelo.slice().buffer;
      w.postMessage({ tipo: 'iniciar', base: document.baseURI, modelo: copia, numHands: this._numManos }, [copia]);
    });
  }

  _soltarTrabajador() {
    const w = this._w;
    this._w = null;
    this._enVuelo = null;
    if (!w) return;
    try { w.postMessage({ tipo: 'cerrar' }); } catch { /* nada */ }
    setTimeout(() => { try { w.terminate(); } catch { /* nada */ } }, 500);
  }

  // El worker murió o se colgó: uno nuevo; si tampoco, MediaPipe en el hilo principal.
  async _caeTrabajador(motivo) {
    if (this._recreando) return;
    const vida = this._vida;
    this._recreando = true;
    this._soltarTrabajador();
    this.estado.error = motivo;
    try {
      await this._arrancarTrabajador(vida);
    } catch {
      if (vida !== this._vida) return;
      try {
        await this._crearAqui('CPU', vida);
        if (vida === this._vida) this.estado.aviso = `el worker de MediaPipe falló (${motivo}): corre en el hilo principal, en CPU`;
      } catch (e) {
        if (vida !== this._vida) return;
        this.estado.modelo = 'error';
        this.estado.error = `MediaPipe dejó de funcionar (${e?.message ?? e}): uso el modo movimiento`;
      }
    }
    if (vida !== this._vida) return;
    this.estado.modo = this._modoEfectivo();
    this._recreando = false;
  }

  // Respaldo: el HandLandmarker en el hilo principal (GPU; si falla, CPU).
  async _crearAqui(delegado, vida = this._vida) {
    const base = document.baseURI;
    this._mp ??= await import(/* @vite-ignore */ new URL('vendor/mediapipe/vision_bundle.mjs', base).href);
    this._archivos ??= await this._mp.FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', base).href);
    const opciones = d => ({
      baseOptions: { modelAssetBuffer: this._modelo.slice(), delegate: d },
      runningMode: 'VIDEO',
      numHands: this._numManos,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    let lm = null, usado = delegado, errGpu = null;
    if (delegado === 'GPU') {
      try { lm = await sinInfo(() => this._mp.HandLandmarker.createFromOptions(this._archivos, opciones('GPU'))); }
      catch (e) { errGpu = e; }
    }
    if (!lm) {
      usado = 'CPU';
      lm = await sinInfo(() => this._mp.HandLandmarker.createFromOptions(this._archivos, opciones('CPU')));
    }
    // Calentar (la primera detección compila shaders): ahora, no en el primer cuadro de la llamada.
    try {
      const c = document.createElement('canvas');
      c.width = 1280; c.height = 720;
      const g = c.getContext('2d');
      g.fillStyle = '#777';
      g.fillRect(0, 0, 1280, 720);
      this._ts = Math.max(this._ts + 1, Math.round(performance.now()));
      sinInfoSync(() => lm.detectForVideo(c, this._ts));
    } catch { /* si falla calentando, fallará (y se reporta) al detectar */ }
    if (vida !== this._vida) { try { lm.close(); } catch { /* nada */ } return; }   // lo detuvieron mientras tanto
    try { this._lm?.close(); } catch { /* nada */ }
    this._lm = lm;
    this._fallos = 0;
    this._detecciones = 0;
    this.estado.modelo = 'ok';
    this.estado.delegado = usado;
    this.estado.hilo = 'principal';
    this.estado.aviso = errGpu ? `GPU no disponible (${errGpu?.message ?? errGpu}): uso CPU` : null;
  }

  _modoEfectivo() {
    if (this._modoCfg === 'movimiento') return 'movimiento';
    return this.estado.modelo === 'error' ? 'movimiento' : 'mano';
  }

  _reiniciarDetectores() {
    this._shaker.reiniciar();
    this._medidor.reiniciar();
    this._picos.reiniciar();
    this._manos = [];
    this.landmarks = [];
    this._objetivo = 0;
    this._enVuelo = null;   // lo que vuelva de un pedido viejo se descarta (id distinto)
  }

  // ── cada cuadro ──

  _paso(video, ahora) {
    this._tLlamada = ahora;
    const ok = video && video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2;
    if (!ok) { this._nada(); return; }
    if (video !== this._video) this._observar(video);
    const modo = this._modoEfectivo();
    this.estado.modo = modo;
    if (modo === 'mano') {
      if (!this._w && !this._lm) return;                         // todavía cargando (o recreando)
      if (this._w && this._enVuelo) {                           // el worker está con un cuadro
        if (ahora - this._enVuelo.enviado > COLGADO_MS) this._caeTrabajador('el worker no responde');
        return;
      }
    }
    // En el hilo principal, MediaPipe nunca más de la mitad del tiempo.
    const intervalo = modo === 'mano' && !this._w ? Math.max(INTERVALO, 2 * this.estado.ms) : INTERVALO;
    if (ahora - this._tProc < intervalo) return;
    const tMedia = this._cuadroNuevo(video);
    if (tMedia === null) {
      if (ahora - this._tDeteccion > VIGENCIA) this._nada();   // video congelado
      return;
    }
    this._tProc = ahora;

    // dt real entre cuadros: del reloj del video (exacto para archivos y WebRTC); si no sirve, del reloj.
    // Si el video SALTÓ (dio la vuelta el bucle, alguien lo adelantó) la imagen también saltó: los
    // detectores empiezan de cero (si no, el salto parece un movimiento enorme y suena un golpe).
    const dtMedia = this._tMediaPrev !== null ? tMedia - this._tMediaPrev : NaN;
    const salto = dtMedia < -0.001 || dtMedia > 0.5;
    let dt = dtMedia;
    if (!(dt > 0.004 && dt < 0.5) && this._tRelojPrev !== null) dt = (ahora - this._tRelojPrev) / 1000;
    this._tMediaPrev = tMedia;
    this._tRelojPrev = ahora;
    if (salto || !(dt > 0.004 && dt < 0.5)) { this._reiniciarDetectores(); dt = 1 / 30; }
    this._reloj += dt;
    const cuadro = { t: this._reloj, dt, tMedia, ahora, vista: this._vista(video) };

    if (modo === 'movimiento') { this._detectarMovimiento(video, cuadro); this._tDeteccion = ahora; }
    else if (this._w) this._pedir(video, cuadro);
    else { this._detectarAqui(video, cuadro); this._tDeteccion = ahora; }
  }

  // Qué parte del video se mira (el recorte) y a qué tamaño se le pasa al detector.
  _vista(video) {
    const vw = video.videoWidth, vh = video.videoHeight;
    let { l, r, t, b } = this._recorte;
    if (1 - l - r < 0.1 || 1 - t - b < 0.1) l = r = t = b = 0;
    const fw = 1 - l - r, fh = 1 - t - b;
    const sw = fw * vw, sh = fh * vh;
    const k = Math.min(1, LADO_MAX / Math.max(sw, sh));
    return {
      l, t, fw, fh, vw, vh, recorta: l + r + t + b > 0.005,
      sx: Math.round(l * vw), sy: Math.round(t * vh), sw: Math.max(2, Math.round(sw)), sh: Math.max(2, Math.round(sh)),
      w: Math.max(16, Math.round(sw * k)), h: Math.max(16, Math.round(sh * k)),
    };
  }

  // Worker: copia el cuadro (recortado y achicado) a un ImageBitmap y se lo pasa.
  _pedir(video, cuadro) {
    const id = ++this._idPedido;
    const v = cuadro.vista;
    const ts = Math.max(Math.round(cuadro.ahora), this._ts + 1);
    this._ts = ts;
    this._enVuelo = { id, enviado: cuadro.ahora, cuadro };
    const w = this._w;
    const opciones = { resizeWidth: v.w, resizeHeight: v.h, resizeQuality: 'medium' };
    createImageBitmap(video, v.sx, v.sy, v.sw, v.sh, opciones).then(bmp => {
      if (this._w !== w || this._enVuelo?.id !== id) { bmp.close(); return; }
      w.postMessage({ tipo: 'detectar', id, cuadro: bmp, ts }, [bmp]);
    }).catch(e => {
      if (this._enVuelo?.id === id) this._enVuelo = null;
      this.estado.error = `copiar el cuadro: ${e?.message ?? e}`;
    });
  }

  _resultado(w, m) {
    if (w !== this._w) return;
    const pedido = this._enVuelo;
    if (!pedido || pedido.id !== m.id) return;                  // de antes de un reinicio: se descarta
    this._enVuelo = null;
    this._tDeteccion = performance.now();
    if (m.error) {
      this.estado.error = `detección: ${m.error}`;
      if (++this._fallos >= FALLOS_MAX) this._caeTrabajador(`detección: ${m.error}`);
      return;
    }
    this._fallos = 0;
    this.estado.error = null;                                   // vuelve a andar: lo transitorio se borra
    try { this._usarLandmarks(m.landmarks, pedido.cuadro, m.ms); }
    catch (e) { this.estado.error = `resultado: ${e?.message ?? e}`; }
  }

  // Respaldo en el hilo principal.
  _detectarAqui(video, cuadro) {
    const v = cuadro.vista;
    let img = video;
    if (v.recorta || v.w !== v.vw) {
      this._lienzo ??= document.createElement('canvas');
      const c = this._lienzo;
      if (c.width !== v.w || c.height !== v.h) { c.width = v.w; c.height = v.h; }
      c.getContext('2d').drawImage(video, v.sx, v.sy, v.sw, v.sh, 0, 0, v.w, v.h);
      img = c;
    }
    const ts = Math.max(Math.round(cuadro.ahora), this._ts + 1);
    this._ts = ts;
    let r;
    const t0 = performance.now();
    try {
      // Las primeras detecciones crean los delegados de TFLite, que se anuncian por console.error.
      r = this._detecciones++ < 5 ? sinInfoSync(() => this._lm.detectForVideo(img, ts)) : this._lm.detectForVideo(img, ts);
    } catch (e) {
      this.estado.error = `detección: ${e?.message ?? e}`;
      if (++this._fallos >= FALLOS_MAX) this._recrearAqui();
      return;
    }
    this._fallos = 0;
    this.estado.error = null;
    this._usarLandmarks(r?.landmarks ?? [], cuadro, performance.now() - t0);
  }

  async _recrearAqui() {
    if (this._recreando) return;
    const vida = this._vida;
    this._recreando = true;
    const antes = this.estado.delegado;
    try { this._lm?.close(); } catch { /* nada */ }
    this._lm = null;
    try {
      if (antes === 'CPU') throw new Error('falla también en CPU');
      await this._crearAqui('CPU', vida);
      if (vida === this._vida) this.estado.aviso = 'MediaPipe falló en GPU: uso CPU';
    } catch (e) {
      if (vida !== this._vida) return;
      this.estado.modelo = 'error';
      this.estado.error = `MediaPipe dejó de funcionar (${e?.message ?? e}): uso el modo movimiento`;
    }
    if (vida !== this._vida) return;
    this.estado.modo = this._modoEfectivo();
    this._recreando = false;
  }

  // Landmarks (norm del cuadro que vio el detector) → manos, golpes y sonajero.
  _usarLandmarks(lista, cuadro, ms) {
    const { vista: v, t, dt, tMedia } = cuadro;
    if (Number.isFinite(ms)) this.estado.ms = this.estado.ms > 0 ? this.estado.ms * 0.9 + ms * 0.1 : ms;
    const asp = v.vw / v.vh;
    const medidas = [], puntos = [];
    for (const lm of Array.isArray(lista) ? lista : []) {
      if (!Array.isArray(lm)) continue;
      // del recorte al video completo
      const p = v.recorta ? lm.map(q => ({ x: v.l + q.x * v.fw, y: v.t + q.y * v.fh, z: q.z * v.fw })) : lm;
      const m = medirMano(p, asp);
      if (m) { medidas.push(m); puntos.push(p); }
    }
    this.landmarks = puntos;
    this.estado.n = medidas.length;
    if (this.alDeteccion) { try { this.alDeteccion({ t, dt, tVideo: tMedia, medidas, ms }); } catch { /* sólo pruebas */ } }
    const golpes = this._shaker.actualizar(medidas, t, dt);
    this._objetivo = this._shaker.objetivoSonajero;
    this._manos = this._shaker.visibles(t).map(p => ({ x: p.fx / asp, y: p.fy, tam: p.tam, velocidad: p.vel }));
    for (const g of golpes) this._golpe({ fuerza: g.fuerza, x: g.cx / asp, y: g.cy, tVideo: tMedia, pico: g.pico });
  }

  _detectarMovimiento(video, cuadro) {
    const { vista: v, t, dt, tMedia } = cuadro;
    const t0 = performance.now();
    const m = this._medidor.medir(video, dt, v);
    const ms = performance.now() - t0;
    this.estado.ms = this.estado.ms > 0 ? this.estado.ms * 0.9 + ms * 0.1 : ms;
    if (this.estado.modelo !== 'error') this.estado.error = null;   // (con el modelo caído, eso sigue siendo un error)
    this.landmarks = [];
    if (!m) { this._manos = []; this.estado.n = 0; return; }
    const x = v.l + m.x * v.fw, y = v.t + m.y * v.fh;
    if (this.alDeteccion) { try { this.alDeteccion({ t, dt, tVideo: tMedia, energia: m.energia, ms }); } catch { /* sólo pruebas */ } }
    const g = this._picos.actualizar(m.energia, t);
    this._objetivo = this._picos.objetivoSonajero;
    const hay = m.energia >= this._picos.P.sonajeroBajo / this._sens;
    this._manos = hay ? [{ x, y, tam: m.extension * v.fh, velocidad: m.energia }] : [];
    this.estado.n = this._manos.length;
    this.energia = m.energia;
    if (g) this._golpe({ fuerza: g.fuerza, x, y, tVideo: tMedia, pico: g.pico });
  }

  _golpe(g) {
    if (!(Number.isFinite(g.fuerza) && Number.isFinite(g.x) && Number.isFinite(g.y))) return;
    try { this.alGolpe?.(g); } catch (e) { console.warn('[manos] alGolpe:', e); }
  }

  _nada() {
    this._manos = [];
    this.landmarks = [];
    this._objetivo = 0;
    this.estado.n = 0;
  }

  // Se engancha a requestVideoFrameCallback del video: dice exactamente cuándo hay un cuadro nuevo y
  // de qué momento del video es (currentTime corre parejo, no por cuadros).
  _observar(video) {
    this._video = video;
    this._meta = null;
    this._ultimoN = -1;
    this._ultimoCt = -1;
    this._tMediaPrev = null;
    this._tRelojPrev = null;
    this._reiniciarDetectores();
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    const cb = (_, meta) => {
      if (this._video !== video) return;                   // cambió el video: este bucle termina
      this._meta = { n: meta.presentedFrames, t: meta.mediaTime, reloj: performance.now() };
      try { video.requestVideoFrameCallback(cb); } catch { /* nada */ }
    };
    try { video.requestVideoFrameCallback(cb); } catch { /* nada */ }
  }

  // tMedia (s) del cuadro nuevo, o null si no hay cuadro nuevo desde la última detección.
  _cuadroNuevo(video) {
    const m = this._meta;
    if (m && performance.now() - m.reloj < 1000) {
      if (m.n === this._ultimoN) return null;
      this._ultimoN = m.n;
      return Number.isFinite(m.t) ? m.t : video.currentTime;
    }
    // Sin requestVideoFrameCallback (o un stream que no manda cuadros hace rato): currentTime.
    const ct = video.currentTime;
    if (ct === this._ultimoCt) return null;
    this._ultimoCt = ct;
    return ct;
  }

  _suavizar(ahora) {
    const dt = Math.min(0.1, Math.max(0, (ahora - (this._tSuave ?? ahora)) / 1000));
    this._tSuave = ahora;
    const objetivo = ahora - this._tDeteccion > VIGENCIA ? 0 : this._objetivo;
    const tau = objetivo > this._sonajero ? 0.03 : 0.07;   // sube rápido, cae en ~0.2 s
    this._sonajero += (objetivo - this._sonajero) * (1 - Math.exp(-dt / tau));
    if (!(this._sonajero > 1e-4)) this._sonajero = 0;      // también atrapa NaN
    if (this._sonajero > 1) this._sonajero = 1;
  }
}

// TFLite (adentro del WASM de MediaPipe) anuncia por console.error cosas como "INFO: Created
// TensorFlow Lite XNNPACK delegate for CPU.": no son errores. Mientras se crea el modelo y en sus
// primeras detecciones, esas líneas (y sólo ésas) no pasan.
const esInfo = a => typeof a[0] === 'string' && a[0].startsWith('INFO: ');

async function sinInfo(f) {
  const original = console.error;
  console.error = (...a) => { if (!esInfo(a)) original.apply(console, a); };
  try { return await f(); } finally { console.error = original; }
}

function sinInfoSync(f) {
  const original = console.error;
  console.error = (...a) => { if (!esInfo(a)) original.apply(console, a); };
  try { return f(); } finally { console.error = original; }
}
