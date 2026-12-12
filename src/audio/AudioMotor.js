// EL MOTOR DE AUDIO del show: el grave filtrado (escena 1-3), los golpes (bombo/snare de los
// saltos, shaker de la mano de quien llama), la capa continua de sonajero y el ring de la llamada.
//
//   const audio = new AudioMotor();
//   await audio.iniciar();                 nunca lanza; los problemas quedan en audio.error
//   audio.setConfig(cfg)                   la configuración completa (usa cfg.audio y cfg.horizontal)
//   audio.grave.objetivo(1, 2) · audio.grave.corte(0.4) · audio.grave.nivelActual
//   audio.golpe('bombo', 0.8) · audio.sonajero(0.3) · audio.ring(true)
//
// Cadena:  grave ──────────┐
//          bombo ─ bus ────┤
//          snare ─ bus ────┼─ master (cfg.audio.master) ─ limitador (DynamicsCompressor) ─ seguro ─ salida
//          shaker ─ bus ───┤                                   (recorte suave > −0.9 dBFS) (setSinkId)
//          sonajero ─ bus ─┤
//          ring ─ bus ─────┘
//
// Reglas que sigue todo el archivo (es un show en vivo):
//  · Ningún método público lanza. Un error queda explicado en `audio.error` y el resto sigue sonando.
//  · Todo cambio de ganancia es una rampa (utiles.rampa / utiles.seguir): nada de clics.
//  · Con el contexto suspendido (Chrome sin gesto, la Mac que se durmió) todo se puede llamar igual:
//    corte, sonajero y objetivo del grave se guardan y se aplican apenas vuelve a correr (con el
//    tiempo parado, agendarlos apilaría eventos sin fin). Los GOLPES no se encolan: si no hay audio
//    corriendo se descartan, si no al reanudar saldrían todos juntos en un solo estallido.
//  · Cada voz de golpe se desconecta sola al terminar (onended): 1000 golpes no dejan 1000 nodos.
import { CONFIG_DEFECTO } from '../comun/config.js';
import { Grave } from './Grave.js';
import { sintetizarTodo } from './sintesis.js';
import { cerrarBucle, curvaSeguridad, escalarAPico, fundirFinal, limitar, num, qDb, rampa, seguir } from './utiles.js';

const TIPOS = ['bombo', 'snare', 'shaker'];
const EXTENSIONES = ['wav', 'mp3', 'ogg', 'm4a'];

// Calibración interna: cuánto sale cada cosa hacia el master por cada 1.0 de volumen de la botonera.
// Medido en pruebas/audio.html con la configuración por defecto (sonoridad K, ventana de 100 ms):
// bombo ≈ −7.5 LUFS (pico −4.5 dBFS), snare ≈ −10.5 (−4.5), shaker ≈ −17 ±1 según la toma (−4.5),
// sonajero a 1 −22 (−11), ring −16.4 (−10), grave −18.5 (−9.4) parejo en todo el barrido. Los golpes quedan justo por debajo
// del umbral del limitador (−4 dBFS): solo actúa cuando se suman cosas, y casi no bombea.
const CAL = { grave: 0.3, bombo: 0.6, snare: 0.7, shaker: 0.75, sonajero: 0.42, ring: 0.65 };

// Por golpe: cuántas voces simultáneas (las más viejas se apagan en 12 ms) y rango dinámico en dB
// entre fuerza 0 y fuerza 1.
const MAX_VOCES = { bombo: 2, snare: 6, shaker: 10 };
const RANGO_DB = { bombo: 15, snare: 18, shaker: 22 };
// Para que dos golpes seguidos no suenen a máquina: las muestras sintetizadas vienen en varias tomas
// (snare 4, shaker 8) y se alterna entre ellas; además cada golpe varía ±0.75 dB de volumen y (snare
// y shaker) un poco el brillo. Variación de TONO (playbackRate ±, fracción) sólo donde no ensucia: el
// remuestreo lineal de Chrome con un sonido lleno de agudos tira aliasing hasta 0 Hz (medido −60 dBFS
// en el shaker). El bombo es casi todo grave: ahí no se nota. Un archivo de Manuel es una sola toma:
// ahí sí se varía el tono, poco.
const VARIACION_SINTE = { bombo: 0.015, snare: 0, shaker: 0 };
const VARIACION_ARCHIVO = { bombo: 0.015, snare: 0.015, shaker: 0.03 };
const BUTTER = qDb(Math.SQRT1_2);

export class AudioMotor {
  constructor() {
    this.ctx = null;
    this._offline = false;
    this._a = { ...CONFIG_DEFECTO.audio, notas: { ...CONFIG_DEFECTO.audio.notas } };
    this._h = { ...CONFIG_DEFECTO.horizontal };
    this._errores = new Map();
    this._muestras = { bombo: [], snare: [], shaker: [], sonajero: null, ring: null };
    this._archivo = { bombo: null, snare: null, shaker: null };
    this._ultimaToma = { bombo: -1, snare: -1, shaker: -1 };
    this._origen = { bombo: 'sin-iniciar', snare: 'sin-iniciar', shaker: 'sin-iniciar', grave: 'sin-iniciar' };
    this._voces = new Set();
    this._activas = { bombo: [], snare: [], shaker: [] };
    this._son = null;
    this._sonNivel = 0;
    this._sonEnviado = -1;
    this._ringQuerido = false;
    this._ring = null;
    this._midi = { acceso: null, puerto: null, promesa: null };
    this._salidaQuerida = '';
    this._colaSalida = Promise.resolve();
    this._reanudando = null;
    this._iniciando = null;
    this._vigia = 0;
    this._despertar = () => this._intentarReanudar(true);
    this._alCambiarDispositivos = null;
    this.grave = new Grave();
  }

  // ── Estado ──

  get estado() {
    const s = this.ctx?.state;
    if (!s) return 'sin-iniciar';
    if (s === 'running' || s === 'closed') return s;
    return 'suspended';    // 'suspended' | 'interrupted' (macOS) | lo que invente Chrome mañana
  }

  get error() {
    if (!this._errores.size) return null;
    return [...this._errores.values()].join(' · ');
  }

  // Extras (no están en SPEC): de dónde sale cada muestra ('sintetizado' | 'audio/bombo.wav' | …),
  // la salida de audio en uso ('' = la del sistema) y cuántas voces de golpe hay sonando.
  get muestras() { return { ...this._origen, grave: this.ctx ? this.grave.origen : 'sin-iniciar' }; }
  get salidaId() { const s = this.ctx?.sinkId; return typeof s === 'string' ? s : ''; }
  get voces() { return this._voces.size; }

  // ── Arranque ──

  // opciones (para pruebas): { contexto: un (Offline)AudioContext ya creado, archivos: false = no
  // buscar public/audio/ }.
  iniciar(opciones = {}) {
    if (!this._iniciando) {
      this._iniciando = this._iniciar(opciones).catch(e => {
        this._ponerError('motor', `El audio no terminó de arrancar: ${mensaje(e)}`);
      });
    }
    return this._iniciando;
  }

  async _iniciar({ contexto = null, archivos = true } = {}) {
    try {
      this.ctx = contexto ?? new AudioContext({ latencyHint: 'interactive' });
    } catch (e) {
      this._ponerError('contexto', `No pude crear el AudioContext: ${mensaje(e)}`);
      return;
    }
    const ctx = this.ctx;
    this._offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;

    // Master: arranca en 0 y sube en 0.4 s (el primer cuadro no estalla). El limitador está para
    // atajar sumas ocasionales (bombo + snare + grave abierto), no para comprimir: umbral alto,
    // rodilla suave y release largo (un release corto modula los graves = distorsión y bombeo).
    //
    // El DynamicsCompressor de Chrome NO es un limitador de ladrillo: con todo sonando junto se le
    // escapan transitorios de +0.4 dB (medido). Detrás va un recorte suave de seguridad, idéntico a
    // la señal hasta 0.9 y que nunca llega a 1.0: el conversor no recorta duro jamás. Con el programa
    // normal no actúa nunca (el limitador ya deja todo por debajo de ~0.88).
    this._master = new GainNode(ctx, { gain: 0 });
    this._lim = new DynamicsCompressorNode(ctx, { threshold: -4, knee: 4, ratio: 20, attack: 0.002, release: 0.3 });
    this._preSeguro = new GainNode(ctx, { gain: 0.5 });
    this._seguro = new WaveShaperNode(ctx, { curve: curvaSeguridad(), oversample: 'none' });
    this._master.connect(this._lim).connect(this._preSeguro).connect(this._seguro).connect(ctx.destination);
    this._bus = {};
    for (const k of ['bombo', 'snare', 'shaker', 'sonajero', 'ring']) {
      this._bus[k] = new GainNode(ctx, { gain: 0 });
      this._bus[k].connect(this._master);
    }

    try { this.grave._construir(ctx, this._master, this._offline); }
    catch (e) { this._ponerError('grave', `El grave no arrancó: ${mensaje(e)}`); }
    this._aplicarConfig(true);
    rampa(this._master.gain, this._nivelMaster(), 0.4, ctx);

    if (!this._offline) {
      // Chrome sin --autoplay-policy deja el contexto suspendido hasta un gesto: cualquier clic o
      // tecla en la página lo despierta. Y un vigía cada 4 s lo reintenta (la Mac que durmió, el
      // dispositivo de salida que volvió).
      for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, this._despertar, { capture: true, passive: true });
      this._vigia = setInterval(() => this._intentarReanudar(false), 4000);
      // Lo que se mandó cada cuadro mientras el contexto no corría (corte, sonajero) se guardó sin
      // agendar: se aplica apenas vuelve a correr.
      ctx.addEventListener('statechange', () => {
        if (ctx.state !== 'running') return;
        this._quitarError('contexto');
        this.grave._reaplicar();
        this._sonEnviado = -1;
        this.sonajero(this._sonNivel);
      });
      // Interfaz de audio desenchufada / vuelta a enchufar: si la salida elegida desaparece se pasa a la
      // del sistema (mejor que silencio) con el error explicado; cuando vuelve, se vuelve a ella.
      this._alCambiarDispositivos = async () => {
        try {
          const quiero = this._salidaQuerida;
          if (!quiero) return;
          const esta = (await this.dispositivos()).some(d => d.id === quiero);
          if (esta && this.salidaId !== quiero) this._aplicarSalida();
          else if (!esta && this.salidaId === quiero) {
            this._aplicarSalida('', 'La salida de audio elegida desapareció (¿se desenchufó?): suena por la del sistema hasta que vuelva');
          }
        } catch { /* nada */ }
      };
      try { navigator.mediaDevices?.addEventListener?.('devicechange', this._alCambiarDispositivos); } catch { /* sin mediaDevices */ }
      this._intentarReanudar(false);
    }

    // Muestras sintetizadas (en paralelo, fuera del hilo principal). Si una falla, las demás quedan.
    try {
      const m = await sintetizarTodo(ctx.sampleRate);
      if (m.bombo) this._muestras.bombo = [m.bombo];
      if (m.snare) this._muestras.snare = m.snare;
      if (m.shaker) this._muestras.shaker = m.shaker;
      for (const t of TIPOS) if (!this._archivo[t]) this._origen[t] = this._muestras[t].length ? 'sintetizado' : 'sin-muestra';
      this._muestras.sonajero = m.sonajero;
      this._muestras.ring = m.ring;
      const fallas = Object.entries(m.errores);
      if (fallas.length) this._ponerError('sintesis', `No pude sintetizar ${fallas.map(([k, e]) => `${k} (${mensaje(e)})`).join(', ')}`);
    } catch (e) {
      this._ponerError('sintesis', `No pude sintetizar los sonidos: ${mensaje(e)}`);
    }
    this._armarSonajero();
    if (this._ringQuerido && !this._ring) this._arrancarRing();

    if (archivos) await this._cargarArchivos();
  }

  reanudar() {
    try {
      const ctx = this.ctx;
      if (!ctx || this._offline || ctx.state === 'closed') return Promise.resolve(this.estado);
      if (ctx.state === 'running') return Promise.resolve('running');
      // Se llama a resume() SIEMPRE (no se reutiliza una promesa pendiente): si esta llamada viene
      // de un gesto, es la que Chrome deja pasar.
      const p = ctx.resume();
      this._reanudando = p;
      return p.then(
        () => { this._quitarError('contexto'); return this.estado; },
        e => { this._ponerError('contexto', `No pude reanudar el audio: ${mensaje(e)}`); return this.estado; },
      ).finally(() => { if (this._reanudando === p) this._reanudando = null; });
    } catch (e) {
      this._ponerError('contexto', `No pude reanudar el audio: ${mensaje(e)}`);
      return Promise.resolve(this.estado);
    }
  }

  _intentarReanudar(conGesto) {
    const ctx = this.ctx;
    if (!ctx || this._offline || ctx.state === 'running' || ctx.state === 'closed') return;
    if (!conGesto && this._reanudando) return;   // el vigía no apila promesas pendientes
    this.reanudar();
  }

  // Para las pruebas (no se usa en el show).
  async cerrar() {
    clearInterval(this._vigia);
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.removeEventListener(ev, this._despertar, { capture: true });
    try { navigator.mediaDevices?.removeEventListener?.('devicechange', this._alCambiarDispositivos); } catch { /* nada */ }
    try { if (!this._offline) await this.ctx?.close(); } catch { /* nada */ }
  }

  // ── Configuración ──

  setConfig(cfg) {
    try {
      const a = cfg?.audio ?? {};
      const h = cfg?.horizontal ?? {};
      const d = CONFIG_DEFECTO.audio;
      const dh = CONFIG_DEFECTO.horizontal;
      this._a = {
        salidaId: typeof a.salidaId === 'string' ? a.salidaId : d.salidaId,
        master: limitar(num(a.master, d.master), 0, 1.5),
        grave: limitar(num(a.grave, d.grave), 0, 1.5),
        bombo: limitar(num(a.bombo, d.bombo), 0, 1.5),
        snare: limitar(num(a.snare, d.snare), 0, 1.5),
        shaker: limitar(num(a.shaker, d.shaker), 0, 1.5),
        ring: limitar(num(a.ring, d.ring), 0, 1.5),
        midiSalida: typeof a.midiSalida === 'string' ? a.midiSalida : d.midiSalida,
        midiCanal: limitar(Math.round(num(a.midiCanal, d.midiCanal)), 1, 16),
        notas: {
          bombo: limitar(Math.round(num(a.notas?.bombo, d.notas.bombo)), 0, 127),
          snare: limitar(Math.round(num(a.notas?.snare, d.notas.snare)), 0, 127),
          shaker: limitar(Math.round(num(a.notas?.shaker, d.notas.shaker)), 0, 127),
        },
      };
      this._h = {
        corteMin: num(h.corteMin, dh.corteMin),
        corteMax: num(h.corteMax, dh.corteMax),
        resonancia: num(h.resonancia, dh.resonancia),
      };
      if (this.ctx) this._aplicarConfig(false);
    } catch (e) {
      this._ponerError('config', `Configuración de audio inválida: ${mensaje(e)}`);
    }
  }

  _nivelMaster() { return this._a.master; }

  _aplicarConfig(inicial) {
    const ctx = this.ctx;
    const seg = inicial ? 0.01 : 0.08;
    const a = this._a;
    if (!inicial) rampa(this._master.gain, this._nivelMaster(), seg, ctx);
    rampa(this._bus.bombo.gain, a.bombo * CAL.bombo, seg, ctx);
    rampa(this._bus.snare.gain, a.snare * CAL.snare, seg, ctx);
    rampa(this._bus.shaker.gain, a.shaker * CAL.shaker, seg, ctx);
    rampa(this._bus.sonajero.gain, a.shaker * CAL.sonajero, seg, ctx);
    rampa(this._bus.ring.gain, a.ring * CAL.ring, seg, ctx);
    this.grave._setVolumen(a.grave * CAL.grave, seg);
    this.grave._setFiltro(this._h, seg);
    if (a.salidaId !== this._salidaQuerida) { this._salidaQuerida = a.salidaId; this._aplicarSalida(); }
    if (a.midiSalida) this._pedirMidi().then(() => this._elegirMidi()).catch(() => {});
    else { this._midi.puerto = null; this._quitarError('midi'); }
  }

  // ── Salida de audio (setSinkId) ──

  async dispositivos() {
    try {
      const lista = await navigator.mediaDevices.enumerateDevices();
      // 'default' y 'communications' son alias de otro dispositivo de la lista: '' ya es "el del sistema".
      return lista
        .filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, i) => ({ id: d.deviceId, nombre: d.label || `Salida ${i + 1}` }));
    } catch { return []; }
  }

  // Los cambios de salida se encadenan (dos cambios rápidos desde la botonera no se pisan).
  // `id` = la configurada salvo que se fuerce otra (respaldo); `aviso` = error a dejar si sale bien.
  _aplicarSalida(id = null, aviso = null) {
    this._colaSalida = this._colaSalida.then(() => this._ponerSalida(id ?? this._salidaQuerida ?? '', aviso)).catch(() => {});
    return this._colaSalida;
  }

  async _ponerSalida(id, aviso) {
    const ctx = this.ctx;
    if (!ctx || this._offline || ctx.state === 'closed') return;
    if (typeof ctx.setSinkId !== 'function') {
      if (id) this._ponerError('salida', 'Este navegador no puede elegir la salida de audio desde la página (falta AudioContext.setSinkId): suena por la salida del sistema');
      else this._quitarError('salida');
      return;
    }
    const listo = () => (aviso ? this._ponerError('salida', aviso) : this._quitarError('salida'));
    if (this.salidaId === id) { listo(); return; }
    try {
      await ctx.setSinkId(id);
      listo();
    } catch (e) {
      this._ponerError('salida', `No pude usar la salida de audio elegida (${mensaje(e)}): sigue sonando por la salida del sistema`);
      try { if (this.salidaId !== '') await ctx.setSinkId(''); } catch { /* ya estaba en la del sistema */ }
    }
  }

  // ── MIDI (opcional) ──

  async midiSalidas() {
    try {
      // Si el permiso queda colgado (diálogo sin responder) no se traba quien pregunta.
      const acceso = await Promise.race([this._pedirMidi(), new Promise(r => setTimeout(() => r(null), 3000))]);
      if (!acceso) return [];
      return [...acceso.outputs.values()].map(o => ({ id: o.id, nombre: o.name || o.id }));
    } catch { return []; }
  }

  _pedirMidi() {
    if (this._midi.acceso) return Promise.resolve(this._midi.acceso);
    if (this._midi.promesa) return this._midi.promesa;
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      if (this._a.midiSalida) this._ponerError('midi', 'Este navegador no tiene Web MIDI: los golpes no salen por MIDI');
      return Promise.resolve(null);
    }
    this._midi.promesa = navigator.requestMIDIAccess({ sysex: false }).then(
      acceso => {
        this._midi.acceso = acceso;
        acceso.onstatechange = () => this._elegirMidi();
        this._elegirMidi();
        return acceso;
      },
      e => {
        if (this._a.midiSalida) this._ponerError('midi', `Sin acceso a MIDI (${mensaje(e)}): los golpes no salen por MIDI`);
        return null;
      },
    ).finally(() => { this._midi.promesa = null; });
    return this._midi.promesa;
  }

  _elegirMidi() {
    try {
      const quiero = this._a.midiSalida;
      const acceso = this._midi.acceso;
      if (!quiero) { this._midi.puerto = null; this._quitarError('midi'); return; }
      if (!acceso) return;
      const salidas = [...acceso.outputs.values()].filter(o => o.state !== 'disconnected');
      const q = quiero.toLowerCase();
      const p = salidas.find(o => o.id === quiero)
        ?? salidas.find(o => o.name === quiero)
        ?? salidas.find(o => (o.name ?? '').toLowerCase().includes(q));
      this._midi.puerto = p ?? null;
      if (p) this._quitarError('midi');
      else this._ponerError('midi', `No encuentro la salida MIDI "${quiero}"`);
    } catch { /* nada */ }
  }

  _golpeMidi(tipo, fuerza) {
    const p = this._midi.puerto;
    if (!p) return;
    try {
      const canal = this._a.midiCanal - 1;
      const nota = this._a.notas[tipo];
      const vel = limitar(Math.round(1 + 126 * fuerza), 1, 127);
      p.send([0x90 | canal, nota, vel]);
      p.send([0x80 | canal, nota, 0], performance.now() + 80);
    } catch (e) {
      this._ponerError('midi', `Falló el envío MIDI: ${mensaje(e)}`);
    }
  }

  // ── Golpes ──

  golpe(tipo, fuerza = 1) {
    try {
      if (!TIPOS.includes(tipo)) return;
      const f = limitar(num(fuerza, 1), 0, 1);
      this._golpeMidi(tipo, f);
      const ctx = this.ctx;
      if (!ctx || ctx.state === 'closed') return;
      if (!this._offline && ctx.state !== 'running') return;   // ver arriba: no se encolan
      const elegida = this._elegir(tipo);
      if (!elegida) return;
      const ahora = ctx.currentTime;

      // Bombo: el anterior se ahoga (un parche no suena dos veces a la vez, y dos colas de 50 Hz
      // superpuestas se cancelan o se suman sin control). Los demás: tope de voces.
      const activas = this._activas[tipo];
      if (tipo === 'bombo') while (activas.length) this._ahogar(activas.shift(), ahora);
      while (activas.length >= MAX_VOCES[tipo]) this._ahogar(activas.shift(), ahora);

      const humano = (Math.random() * 2 - 1) * 0.75;      // ±0.75 dB
      const vel = Math.pow(10, (-RANGO_DB[tipo] * (1 - f) + humano) / 20);
      const rate = 1 + (Math.random() * 2 - 1) * elegida.variacion;
      const src = new AudioBufferSourceNode(ctx, { buffer: elegida.buffer, playbackRate: rate });
      const g = new GainNode(ctx, { gain: vel });
      src.connect(g);
      let filtro = null;
      if (tipo === 'bombo') g.connect(this._bus.bombo);
      else {
        // Un golpe suave también es más opaco (como en un tambor de verdad).
        const base = tipo === 'snare' ? 2500 : 5000;
        const octavas = tipo === 'snare' ? 3 : 2;
        const fc = Math.min(base * Math.pow(2, octavas * f + (Math.random() - 0.5) * 0.3), ctx.sampleRate * 0.45);
        filtro = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: fc, Q: BUTTER });
        g.connect(filtro).connect(this._bus[tipo]);
      }
      const voz = { tipo, src, g, filtro };
      src.onended = () => this._liberar(voz);
      src.start(ahora);
      this._voces.add(voz);
      activas.push(voz);
    } catch (e) {
      this._ponerError('golpe', `Falló un golpe (${tipo}): ${mensaje(e)}`);
    }
  }

  // { buffer, variacion }: el archivo de Manuel si hay; si no, una toma sintetizada al azar, nunca la
  // misma dos veces seguidas (el oído detecta la repetición enseguida).
  _elegir(tipo) {
    if (this._archivo[tipo]) return { buffer: this._archivo[tipo], variacion: VARIACION_ARCHIVO[tipo] };
    const lista = this._muestras[tipo];
    if (!lista?.length) return null;
    let i = Math.floor(Math.random() * lista.length);
    if (i === this._ultimaToma[tipo] && lista.length > 1) i = (i + 1 + Math.floor(Math.random() * (lista.length - 1))) % lista.length;
    this._ultimaToma[tipo] = i;
    return { buffer: lista[i], variacion: VARIACION_SINTE[tipo] };
  }

  _ahogar(voz, ahora) {
    if (!voz) return;
    rampa(voz.g.gain, 0, 0.012, this.ctx);
    try { voz.src.stop(ahora + 0.025); } catch { /* ya parada */ }   // a los 25 ms ya es −90 dB
  }

  _liberar(voz) {
    try { voz.src.onended = null; voz.src.disconnect(); voz.g.disconnect(); voz.filtro?.disconnect(); } catch { /* nada */ }
    this._voces.delete(voz);
    const activas = this._activas[voz.tipo];
    const i = activas.indexOf(voz);
    if (i >= 0) activas.splice(i, 1);
  }

  // ── Sonajero (capa continua) ──

  _armarSonajero() {
    const s = this._muestras.sonajero;
    if (!s || this._son || !this.ctx) return;
    try {
      const ctx = this.ctx;
      const mk = buffer => {
        const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
        const g = new GainNode(ctx, { gain: 0 });
        src.connect(g).connect(this._bus.sonajero);
        src.start(ctx.currentTime);
        return { src, g };
      };
      this._son = { ralo: mk(s.ralo), denso: mk(s.denso) };
      this._sonEnviado = -1;
      this.sonajero(this._sonNivel);
    } catch (e) {
      this._ponerError('sonajero', `El sonajero no arrancó: ${mensaje(e)}`);
    }
  }

  // 0..1, se llama cada cuadro. Poco nivel = granos sueltos; mucho = nube densa (ver sintesis.js).
  sonajero(nivel) {
    try {
      const n = limitar(num(nivel, 0), 0, 1);
      this._sonNivel = n;
      if (!this._son) return;
      // Suspendido: se guarda y se aplica al reanudar (ver statechange en _iniciar y Grave.corte).
      if (!this._offline && this.ctx.state !== 'running') { this._sonEnviado = -1; return; }
      const antes = this._sonEnviado;
      if (Math.abs(n - antes) < 0.002 && !(n === 0 && antes > 0)) return;
      this._sonEnviado = n;
      // Sube rápido (la mano arranca y se oye ya), baja un poco más lento (sin cortes secos).
      const tau = n > antes ? 0.025 : 0.06;
      const ralo = Math.min(1, n * 3) * (1 - 0.45 * n);
      const denso = Math.pow(n, 1.5);
      seguir(this._son.ralo.g.gain, ralo, tau, this.ctx);
      seguir(this._son.denso.g.gain, denso, tau, this.ctx);
    } catch { /* nunca lanza */ }
  }

  // ── Ring ──

  ring(on) {
    try {
      this._ringQuerido = !!on;
      if (on) { if (!this._ring) this._arrancarRing(); }
      else if (this._ring) {
        const { src, g } = this._ring;
        this._ring = null;
        const t = this.ctx.currentTime;
        rampa(g.gain, 0, 0.25, this.ctx);
        try { src.stop(t + 0.5); } catch { /* nada */ }    // a los 0.5 s ya es −80 dB
      }
    } catch (e) {
      this._ponerError('ring', `Falló el ring: ${mensaje(e)}`);
    }
  }

  _arrancarRing() {
    const buffer = this._muestras.ring;
    if (!buffer || !this.ctx) return;    // arranca solo cuando esté sintetizado (ver _iniciar)
    const ctx = this.ctx;
    const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
    const g = new GainNode(ctx, { gain: 0 });
    src.connect(g).connect(this._bus.ring);
    src.onended = () => { try { src.disconnect(); g.disconnect(); } catch { /* nada */ } };
    src.start(ctx.currentTime);
    rampa(g.gain, 1, 0.02, ctx);
    this._ring = { src, g };
  }

  // ── Archivos de public/audio/ ──

  async _cargarArchivos() {
    if (typeof fetch !== 'function' || typeof document === 'undefined') return;
    // En el sitio compilado (GitHub Pages, npm start) hay una lista de public/audio/ (server/listas.mjs):
    // se piden sólo los que existen, sin una docena de 404 en la consola. En desarrollo no hay lista y
    // se prueba cada extensión como siempre.
    let lista = null;
    try {
      const r = await fetch(new URL('audio/lista.json', document.baseURI), { cache: 'no-cache' });
      if (r.ok && /json/i.test(r.headers.get('content-type') ?? '')) {
        const j = await r.json();
        if (Array.isArray(j)) lista = new Set(j);
      }
    } catch { /* sin lista */ }
    await Promise.all(['bombo', 'snare', 'shaker', 'grave'].map(async tipo => {
      for (const ext of EXTENSIONES) {
        if (lista && !lista.has(`${tipo}.${ext}`)) continue;
        const ruta = `audio/${tipo}.${ext}`;
        let r = null;
        const ctl = new AbortController();
        const to = setTimeout(() => ctl.abort(), 8000);
        try {
          r = await fetch(new URL(ruta, document.baseURI), { cache: 'no-cache', signal: ctl.signal });
        } catch { r = null; }
        finally { clearTimeout(to); }
        if (!r) continue;
        // Un 404 no es error. Y el servidor de Vite contesta 200 con index.html a lo que no existe.
        const mime = r.headers.get('content-type') ?? '';
        if (!r.ok || /text\/html/i.test(mime)) { try { r.body?.cancel(); } catch { /* nada */ } continue; }
        try {
          const datos = await r.arrayBuffer();
          const buffer = await this.ctx.decodeAudioData(datos);
          this._usarArchivo(tipo, buffer, ruta);
          this._quitarError('archivo-' + tipo);
          return;
        } catch (e) {
          this._ponerError('archivo-' + tipo, `${ruta} no se pudo decodificar (${mensaje(e)}): uso el sintetizado`);
        }
      }
    }));
  }

  _usarArchivo(tipo, buffer, ruta) {
    if (tipo === 'grave') {
      // Bucle sin costura aunque el archivo no "cierre": se funden los últimos 250 ms sobre el principio.
      const lazo = cerrarBucle(buffer, Math.min(0.25, buffer.duration / 4));
      this.grave._usarArchivo(lazo);
      this.grave.origen = ruta;
      return;
    }
    // Golpes: sin silencio al principio (sería latencia), pico normalizado, final fundido.
    const b = fundirFinal(escalarAPico(recortarInicio(buffer), 0.92), 0.005);
    this._archivo[tipo] = b;
    this._origen[tipo] = ruta;
  }

  // ── Errores ──

  _ponerError(clave, texto) {
    this._errores.set(clave, texto);
    try { console.warn('[audio]', texto); } catch { /* nada */ }
  }

  _quitarError(clave) { this._errores.delete(clave); }
}

function mensaje(e) {
  if (!e) return 'error desconocido';
  return e.name && e.message ? `${e.name}: ${e.message}` : String(e.message ?? e);
}

// Saca el silencio inicial de una muestra (deja 1 ms antes del primer sonido > −50 dB del pico).
function recortarInicio(buffer) {
  let pico = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > pico) pico = v; }
  }
  if (pico <= 0) return buffer;
  const umbral = pico * 0.00316;
  let primero = buffer.length;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length && i < primero; i++) if (Math.abs(d[i]) > umbral) { primero = i; break; }
  }
  const desde = Math.max(0, primero - Math.round(0.001 * buffer.sampleRate));
  if (desde < Math.round(0.002 * buffer.sampleRate)) return buffer;
  const out = new AudioBuffer({ length: buffer.length - desde, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).subarray(desde), c);
  return out;
}
