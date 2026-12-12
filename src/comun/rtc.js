// WebRTC LOCAL para la llamada: la botonera (control.html, en la misma Mac que la salida) captura la
// ventana de la videollamada (Meet, Zoom, FaceTime, VDO.Ninja…) con getDisplayMedia y la manda a la
// salida por una conexión WebRTC directa entre las dos pestañas. No pasa por internet: iceServers
// vacíos, alcanzan los candidatos de host de la Mac.
//
// La señalización viaja por la sala (server/sala.mjs) como
//   { t:'rtc', tipo:'pedir'|'oferta'|'respuesta'|'candidato'|'cortar', para?, sdp?, candidato?, sesion?, receptor? }
// y la sala le pone `de` (el id de quien lo mandó). La sala reparte lo de la botonera a TODAS las
// salidas, y lo de la salida a la botonera `para` (o a todas las botoneras si no hay `para`).
//   · sdp: el texto SDP (el tipo lo dice `tipo`: oferta = offer, respuesta = answer).
//   · candidato: RTCIceCandidateInit (candidate.toJSON()).
//   · sesion: id único de cada oferta. Respuesta y candidatos la repiten; lo que trae otra sesión se
//     ignora. Así una oferta vieja, duplicada o de otra botonera no rompe la conexión vigente.
//   · receptor: id al azar de cada ReceptorRTC (lo manda en 'pedir', la botonera lo devuelve en lo
//     suyo). Con dos salidas abiertas, cada una sabe qué oferta es para ella aunque no sepa su id.
//
// Reglas para que aguante un show:
//   · la SALIDA nunca ofrece: sólo pide y responde. No puede haber "glare" (dos ofertas cruzadas).
//   · la salida pide al nacer, cuando aparece una botonera y, mientras no tenga video, cada 3 s.
//     Si la salida se recarga, pide sola y la botonera le vuelve a ofrecer sin tocar nada.
//   · la botonera avisa 'cortar' al soltar el stream y al cerrarse la pestaña (pagehide); si igual
//     desaparece sin avisar, la salida lo nota por ICE ('disconnected' sostenido) en ~5 s.
//   · cambiar de ventana capturada con una conexión andando usa replaceTrack: la salida no parpadea.

const SIN_ICE = { iceServers: [] };
const BITRATE = 8_000_000;        // ~8 Mbps: en la misma máquina sobra ancho de banda
const FPS_MAX = 30;
const LADO_MAX = 1920;            // si la ventana capturada es más grande (Retina), se escala al mandar
const PEDIR_CADA = 3000;          // ms entre pedidos mientras la salida no tiene video
const NEGOCIACION_MAX = 6000;     // ms para pasar de la oferta a 'connected' (en la misma Mac tarda < 1 s)
const DESCONECTADA_MAX = 2000;    // ms de ICE 'disconnected' sostenido antes de darla por muerta

const ahora = () => performance.now();
const azar = () => Math.random().toString(36).slice(2, 10);
const textoSdp = sdp => (typeof sdp === 'string' ? sdp : typeof sdp?.sdp === 'string' ? sdp.sdp : '');
const esRtc = m => m !== null && typeof m === 'object' && m.t === 'rtc' && typeof m.tipo === 'string';

function mandar(enviar, m) {
  try { return enviar?.(m) !== false; } catch { return false; }
}

// ── Salida ──────────────────────────────────────────────────────────────────────────────────────

// La punta que RECIBE (la salida). Ver el encabezado.
//   new ReceptorRTC({ enviar, alStream(stream | null), alEstado?(estado), id? })
//   .pedir()  .mensaje(m)  .cerrar()
//   .estado: 'esperando' | 'negociando' | 'conectada' | 'cerrada'   .de: id de la botonera   .stream
//   .id: id propio en la sala (opcional; también se toma del mensaje 'hola' si se lo pasan a mensaje)
export class ReceptorRTC {
  constructor({ enviar, alStream, alEstado, id = null } = {}) {
    this._enviar = enviar;
    this._alStream = alStream;
    this._alEstado = alEstado;
    this.id = typeof id === 'string' ? id : null;
    this.token = 'r' + azar();
    this.stream = null;
    this.estado = 'esperando';
    this.de = null;
    this.controles = null;          // botoneras conectadas según la sala (null = todavía no sé)
    this.error = null;
    this._pc = null;
    this._sesion = null;
    this._remotaLista = false;
    this._pendientes = [];
    this._tNegociacion = 0;
    this._tDesconectada = 0;
    this._tPedido = -1e9;
    this._fallas = 0;
    this._vistas = [];              // sesiones ya atendidas: una oferta repetida o vieja se ignora
    this._cerrado = false;
    this._reloj = setInterval(() => this._vigilar(), 500);
    this.pedir();
  }

  // Pide a las botoneras que ofrezcan. Llamarlo a mano fuerza una reconexión.
  pedir() {
    if (this._cerrado) return;
    // Sólo cuenta si salió: el primero suele ir antes de que el enlace conecte, y el 'controles'
    // que llega al conectar tiene que poder pedir enseguida.
    if (mandar(this._enviar, { t: 'rtc', tipo: 'pedir', receptor: this.token })) this._tPedido = ahora();
  }

  mensaje(m) {
    if (this._cerrado || !m || typeof m !== 'object') return;
    try {
      if (m.t === 'hola' && typeof m.id === 'string') { this.id = m.id; return; }
      if (m.t === 'controles') {
        const n = Number(m.n);
        const antes = this.controles;
        this.controles = Number.isFinite(n) ? n : null;
        if (this.estado === 'negociando') {
          // Negociando con una botonera que ya no está (se cerró justo después de ofrecer): nadie va
          // a terminar esa negociación. Y si llega otra botonera mientras una negociación viene
          // trabada, se empieza de nuevo con la que haya.
          if (this.controles === 0) { this._caer('la botonera se fue', { esFalla: false }); return; }
          if (antes !== null && this.controles > antes && ahora() - this._tNegociacion > 2000) { this._caer('negociación trabada', { pedirYa: true, esFalla: false }); return; }
        }
        // Apareció una botonera y no hay video: que ofrezca ya (no esperar al próximo pedido).
        // (Con 0 botoneras NO se corta una conexión andando: si se reinicia el servidor, el video
        // sigue llegando directo de la botonera; la sala no hace falta para eso.)
        if (this.controles > 0 && !this.stream && this.estado !== 'negociando' && ahora() - this._tPedido > 300) this.pedir();
        return;
      }
      if (!esRtc(m)) return;
      // ¿Es para mí? El token del receptor lo dice sin dudas (y sobrevive a que la sala reinicie y
      // me dé otro id); sin token, el id de la sala si lo sé.
      if (m.receptor ? m.receptor !== this.token : (m.para && this.id && m.para !== this.id)) return;
      if (m.tipo === 'oferta') this._oferta(m);
      else if (m.tipo === 'candidato') this._candidato(m);
      else if (m.tipo === 'cortar') {
        const mia = m.sesion ? m.sesion === this._sesion : (m.de && m.de === this.de);
        if (mia && this._pc) this._caer('la botonera cortó', { pedirYa: true, esFalla: false });
      }
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
  }

  cerrar() {
    if (this._cerrado) return;
    this._soltarPc();
    this._cerrado = true;
    clearInterval(this._reloj);
    this._ponerStream(null);
    this._ponerEstado('cerrada');
  }

  // ── adentro ──

  async _oferta(m) {
    const sdp = textoSdp(m.sdp);
    if (!sdp) return;
    const sesion = typeof m.sesion === 'string' && m.sesion ? m.sesion : `${m.de ?? '?'}:${azar()}`;
    if (this._vistas.includes(sesion)) return;                          // duplicada o vieja: ya la atendí
    this._vistas.push(sesion);
    if (this._vistas.length > 32) this._vistas.shift();
    // Una oferta nueva reemplaza a la anterior (la botonera re-ofreció, o se recargó). El stream
    // viejo queda hasta que llegue el nuevo (ontrack llega enseguida): así no hay negro de por medio.
    this._soltarPc();
    const pc = new RTCPeerConnection(SIN_ICE);
    this._pc = pc;
    this._sesion = sesion;
    this.de = typeof m.de === 'string' ? m.de : null;
    this._remotaLista = false;
    this._pendientes = [];
    this._tNegociacion = ahora();
    this._tDesconectada = 0;
    this._ponerEstado('negociando');
    const para = this.de;
    pc.ontrack = e => {
      if (this._pc !== pc || e.track.kind !== 'video') return;
      try { e.receiver.jitterBufferTarget = 0; } catch { /* no todos los navegadores */ }
      this._ponerStream(e.streams?.[0] ?? new MediaStream([e.track]));
    };
    pc.onicecandidate = e => {
      if (this._pc !== pc || !e.candidate) return;
      mandar(this._enviar, { t: 'rtc', tipo: 'candidato', para, sesion, receptor: this.token, candidato: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (this._pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') { this._tDesconectada = 0; this._fallas = 0; this.error = null; this._ponerEstado('conectada'); }
      else if (s === 'disconnected') { if (!this._tDesconectada) this._tDesconectada = ahora(); }
      else if (s === 'failed' || s === 'closed') this._caer(`conexión ${s}`);
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      if (this._pc !== pc) return;
      this._remotaLista = true;
      for (const c of this._pendientes.splice(0)) pc.addIceCandidate(c).catch(() => {});
      const respuesta = await pc.createAnswer();
      if (this._pc !== pc) return;
      await pc.setLocalDescription(respuesta);
      if (this._pc !== pc) return;
      mandar(this._enviar, { t: 'rtc', tipo: 'respuesta', para, sesion, receptor: this.token, sdp: pc.localDescription.sdp });
    } catch (e) {
      if (this._pc === pc) this._caer(`oferta inválida: ${e?.message ?? e}`);
    }
  }

  _candidato(m) {
    if (!this._pc || !m.candidato || typeof m.candidato !== 'object') return;
    const mia = m.sesion ? m.sesion === this._sesion : (m.de && m.de === this.de);
    if (!mia) return;                                                   // de una negociación vieja
    if (!this._remotaLista) { if (this._pendientes.length < 64) this._pendientes.push(m.candidato); return; }
    this._pc.addIceCandidate(m.candidato).catch(() => {});
  }

  _vigilar() {
    if (this._cerrado) return;
    try {
      const t = ahora();
      const pc = this._pc;
      if (pc && this.estado === 'negociando' && t - this._tNegociacion > NEGOCIACION_MAX) {
        this._caer('la negociación no terminó');
        return;
      }
      if (pc && this._tDesconectada && pc.connectionState === 'disconnected' && t - this._tDesconectada > DESCONECTADA_MAX) {
        this._caer('se perdió la conexión');
        return;
      }
      // Sin video: pedir de vuelta cada tanto (un pedido se pudo perder, o la botonera recién
      // ahora tiene ventana). Si la sala dice que no hay botoneras, no tiene sentido.
      if (!pc && this.controles !== 0) {
        const espera = Math.min(PEDIR_CADA * 2, PEDIR_CADA * (1 + Math.min(this._fallas, 3) * 0.34));
        if (t - this._tPedido > espera) this.pedir();
      }
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
  }

  _caer(motivo, { pedirYa = false, esFalla = true } = {}) {
    this.error = motivo;
    this._soltarPc();
    this._ponerStream(null);
    this._ponerEstado('esperando');
    if (esFalla) this._fallas++;
    // Volver a pedir: enseguida si nos cortaron; si falló, después de un respiro (que una conexión
    // que falla al toque no quede en un bucle apretado de ofertas).
    if (pedirYa) this.pedir();
    else this._tPedido = ahora() - PEDIR_CADA + 600;
  }

  _soltarPc() {
    const pc = this._pc;
    this._pc = null;
    this._sesion = null;
    this._remotaLista = false;
    this._pendientes = [];
    this._tDesconectada = 0;
    if (!pc) return;
    pc.ontrack = pc.onicecandidate = pc.onconnectionstatechange = null;
    try { pc.close(); } catch { /* ya estaba cerrada */ }
  }

  _ponerStream(s) {
    if (s === this.stream) return;
    this.stream = s;
    try { this._alStream?.(s); } catch (e) { this.error = String(e?.message ?? e); }
  }

  _ponerEstado(e) {
    if (e === this.estado) return;
    this.estado = e;
    try { this._alEstado?.(e); } catch { /* el que escucha no rompe la conexión */ }
  }
}

// ── Botonera ────────────────────────────────────────────────────────────────────────────────────

// La punta que MANDA (la botonera que capturó la ventana de la llamada). Ver el encabezado.
//   const emisor = new EmisorRTC({ enviar: m => enlace.enviar(m), alEstado?(estado) });
//   emisor.id = 'c3';            // su id en la sala: sacarlo del mensaje 'hola' (enlace.id)
//   emisor.setStream(stream);    // el de getDisplayMedia (o null para cortar)
//   emisor.mensaje(m);           // pasarle los { t:'rtc' } (y el 'hola': toma el id solo)
//   emisor.cerrar();
//   emisor.estado → { stream: bool, ancho, alto, conexiones: [{ salida, estado }] }
// El stream es de quien lo creó: el emisor no lo detiene. Si la pista termina (el usuario apretó
// "Dejar de compartir" de Chrome), el emisor corta solo y avisa por alEstado.
export class EmisorRTC {
  constructor({ enviar, alEstado } = {}) {
    this._enviar = enviar;
    this._alEstado = alEstado;
    this.id = null;
    this.stream = null;
    this.error = null;
    this._pista = null;
    this._con = new Map();        // salida → { pc, sender, sesion, receptor, remotaLista, pendientes, t0, tDesc, escala }
    this._salidas = new Map();    // salida → { receptor, visto }: las que pidieron hace poco
    this._n = 0;
    this._base = azar().slice(0, 5);
    this._cerrado = false;
    this._firma = '';
    this._alTerminar = () => { if (this._pista && this._pista.readyState === 'ended') this.setStream(null); };
    // Al cerrarse la pestaña: avisar 'cortar' y NO contestar más pedidos (si no, la salida, que pide
    // apenas le cortan, recibe una oferta de una página que se está muriendo y se queda esperando).
    this._saliendo = false;
    this._alSalir = () => { this._saliendo = true; this._cortarTodas(); };
    this._alVolver = e => { if (e.persisted) this._saliendo = false; };
    addEventListener('pagehide', this._alSalir);
    addEventListener('pageshow', this._alVolver);
    this._reloj = setInterval(() => this._vigilar(), 1000);
  }

  get estado() {
    const s = this._pista?.getSettings?.() ?? {};
    return {
      stream: !!this.stream,
      ancho: s.width ?? 0, alto: s.height ?? 0,
      conexiones: [...this._con.entries()].map(([salida, c]) => ({ salida, estado: c.pc.connectionState })),
    };
  }

  setStream(stream) {
    if (this._cerrado) return;
    try {
      const pista = stream?.getVideoTracks?.()[0] ?? null;
      if (stream && pista === this._pista && pista?.readyState === 'live') return;
      this._pista?.removeEventListener('ended', this._alTerminar);
      if (!pista || pista.readyState !== 'live') {
        this.stream = null;
        this._pista = null;
        this._cortarTodas();
        this._avisar();
        return;
      }
      this.stream = stream;
      this._pista = pista;
      pista.addEventListener('ended', this._alTerminar);
      try { pista.contentHint = 'motion'; } catch { /* no todos */ }
      // A las conexiones andando les cambio la pista sin renegociar (la salida no parpadea); a las
      // demás, y a las salidas que pidieron hace poco, una oferta nueva.
      const ofrecer = new Set(this._salidas.keys());
      for (const [salida, c] of this._con) {
        if (c.pc.connectionState === 'connected' && c.sender) {
          ofrecer.delete(salida);
          c.sender.replaceTrack(pista)
            .then(() => this._parametros(c))
            .catch(() => { if (this._pista === pista) this._ofrecer(salida, c.receptor); });
        } else ofrecer.add(salida);
      }
      for (const salida of ofrecer) this._ofrecer(salida, this._salidas.get(salida)?.receptor ?? this._con.get(salida)?.receptor ?? null);
      this._avisar();
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
  }

  mensaje(m) {
    if (this._cerrado || !m || typeof m !== 'object') return;
    try {
      if (m.t === 'hola' && typeof m.id === 'string') { this.id = m.id; return; }
      if (!esRtc(m) || typeof m.de !== 'string') return;
      if (m.para && this.id && m.para !== this.id) return;              // para otra botonera
      const salida = m.de;
      if (m.tipo === 'pedir') {
        const receptor = typeof m.receptor === 'string' ? m.receptor : null;
        this._salidas.set(salida, { receptor, visto: ahora() });
        if (!this._pista || this._saliendo) return;
        const c = this._con.get(salida);
        // Pedido repetido mientras ya estoy negociando con ese mismo receptor: lo dejo terminar.
        if (c && c.receptor === receptor && c.pc.connectionState !== 'failed' && !c.conectada && ahora() - c.t0 < 2500) return;
        this._ofrecer(salida, receptor);
        return;
      }
      const c = this._con.get(salida);
      if (!c || (m.sesion && m.sesion !== c.sesion)) return;            // de otra negociación
      if (m.tipo === 'respuesta') this._respuesta(c, m);
      else if (m.tipo === 'candidato' && m.candidato && typeof m.candidato === 'object') {
        if (!c.remotaLista) { if (c.pendientes.length < 64) c.pendientes.push(m.candidato); }
        else c.pc.addIceCandidate(m.candidato).catch(() => {});
      }
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
  }

  cerrar() {
    if (this._cerrado) return;
    this._cortarTodas();
    this._cerrado = true;
    clearInterval(this._reloj);
    removeEventListener('pagehide', this._alSalir);
    removeEventListener('pageshow', this._alVolver);
    this._pista?.removeEventListener('ended', this._alTerminar);
    this._pista = null;
    this.stream = null;
    this._avisar();
  }

  // ── adentro ──

  async _ofrecer(salida, receptor) {
    this._soltar(salida);
    const pista = this._pista;
    if (!pista || this._cerrado) return;
    const sesion = `${this._base}-${++this._n}`;
    const pc = new RTCPeerConnection(SIN_ICE);
    const c = { pc, sender: null, sesion, receptor, remotaLista: false, pendientes: [], t0: ahora(), tDesc: 0, conectada: false, escala: 1 };
    this._con.set(salida, c);
    const vigente = () => this._con.get(salida) === c;
    try {
      const tr = pc.addTransceiver(pista, {
        direction: 'sendonly', streams: [this.stream],
        sendEncodings: [{ maxBitrate: BITRATE, maxFramerate: FPS_MAX, scaleResolutionDownBy: this._escala() }],
      });
      c.sender = tr.sender;
      pc.onicecandidate = e => {
        if (!vigente() || !e.candidate) return;
        mandar(this._enviar, { t: 'rtc', tipo: 'candidato', para: salida, sesion, receptor, candidato: e.candidate.toJSON() });
      };
      pc.onconnectionstatechange = () => {
        if (!vigente()) return;
        const s = pc.connectionState;
        if (s === 'connected') { c.conectada = true; c.tDesc = 0; this._parametros(c); }
        else if (s === 'disconnected') { if (!c.tDesc) c.tDesc = ahora(); }
        else if (s === 'failed' || s === 'closed') this._soltar(salida);
        this._avisar();
      };
      const oferta = await pc.createOffer();
      if (!vigente()) return;
      await pc.setLocalDescription(oferta);
      if (!vigente()) return;
      mandar(this._enviar, { t: 'rtc', tipo: 'oferta', para: salida, sesion, receptor, sdp: pc.localDescription.sdp });
      this._avisar();
    } catch (e) {
      this.error = `no pude ofrecer: ${e?.message ?? e}`;
      if (vigente()) this._soltar(salida);
    }
  }

  async _respuesta(c, m) {
    const sdp = textoSdp(m.sdp);
    if (!sdp || c.remotaLista || c.pc.signalingState !== 'have-local-offer') return;   // duplicada o fuera de lugar
    try {
      await c.pc.setRemoteDescription({ type: 'answer', sdp });
      c.remotaLista = true;
      for (const cand of c.pendientes.splice(0)) c.pc.addIceCandidate(cand).catch(() => {});
      this._parametros(c);
    } catch (e) {
      this.error = `respuesta inválida: ${e?.message ?? e}`;
    }
  }

  // Alta calidad: ~8 Mbps, mantener la resolución (que baje cuadros antes que nitidez), y si la
  // ventana capturada es enorme (Retina) se escala a ≤ 1920 de lado antes de codificar.
  async _parametros(c) {
    const sender = c.sender;
    if (!sender) return;
    const escala = this._escala();
    try {
      const p = sender.getParameters();
      if (!p.encodings?.length) return;                                 // todavía no negoció
      for (const e of p.encodings) { e.maxBitrate = BITRATE; e.maxFramerate = FPS_MAX; e.scaleResolutionDownBy = escala; }
      p.degradationPreference = 'maintain-resolution';
      try { await sender.setParameters(p); }
      catch {
        // Hay navegadores que no aceptan degradationPreference: sin eso, lo demás.
        const q = sender.getParameters();
        for (const e of q.encodings ?? []) { e.maxBitrate = BITRATE; e.maxFramerate = FPS_MAX; e.scaleResolutionDownBy = escala; }
        await sender.setParameters(q);
      }
      c.escala = escala;
    } catch { /* se reintenta en el próximo vistazo */ }
  }

  _escala() {
    const s = this._pista?.getSettings?.() ?? {};
    const lado = Math.max(s.width || 0, s.height || 0);
    return lado > LADO_MAX ? lado / LADO_MAX : 1;
  }

  _vigilar() {
    if (this._cerrado) return;
    try {
      const t = ahora();
      for (const [salida, c] of this._con) {
        const s = c.pc.connectionState;
        if (!c.conectada && t - c.t0 > NEGOCIACION_MAX + 2000) this._soltar(salida);         // nadie respondió
        else if (s === 'disconnected' && c.tDesc && t - c.tDesc > DESCONECTADA_MAX + 1000) this._soltar(salida);
        else if (c.conectada && Math.abs(this._escala() - c.escala) > 0.01) this._parametros(c); // cambió el tamaño de la ventana
      }
      for (const [salida, s] of this._salidas) if (t - s.visto > 20000 && !this._con.has(salida)) this._salidas.delete(salida);
      this._avisar();
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
  }

  _cortarTodas() {
    for (const [salida, c] of this._con) {
      mandar(this._enviar, { t: 'rtc', tipo: 'cortar', para: salida, sesion: c.sesion, receptor: c.receptor });
      this._soltar(salida);
    }
  }

  _soltar(salida) {
    const c = this._con.get(salida);
    if (!c) return;
    this._con.delete(salida);
    c.pc.onicecandidate = c.pc.onconnectionstatechange = null;
    try { c.pc.close(); } catch { /* ya estaba cerrada */ }
  }

  _avisar() {
    if (!this._alEstado) return;
    const e = this.estado;
    const firma = JSON.stringify(e);
    if (firma === this._firma) return;
    this._firma = firma;
    try { this._alEstado(e); } catch { /* el que escucha no rompe nada */ }
  }
}
