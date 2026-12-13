import { RE_MIDI } from '../comun/config.js';

// EL CONTROLADOR MIDI de la operadora, en la SALIDA: el fader que mueve la línea (escena 1) y, si se
// asignan, botones que disparan las escenas.
//
//   const midi = new MidiEntrada({ alAltura: v => {}, alEscena: id => {}, alMensaje: m => {} });
//   midi.setConfig(cfg)       usa cfg.midi (entrada, fader, invertirFader, escenas); reintenta abrir
//   midi.reintentar()         p. ej. al llegar la acción 'dispositivos' (la botonera dio el permiso)
//   midi.estado               { permiso, entradas: [{ id, nombre }], fader: 0..1 | null, error: texto | null }
//
// NUNCA pide permiso: en la salida aparecería el cartel de Chrome en la pantalla del show. Sólo abre
// si el permiso ya está dado (navigator.permissions → 'granted'); lo da la botonera con BUSCAR MIDI en
// la misma Mac y el mismo perfil, y después manda 'dispositivos'. También se entera sola si el permiso
// cambia (PermissionStatus.onchange) y reengancha los controladores que se conectan después.
//
// alMensaje recibe { tipo: 'cc'|'nota', canal: 1..16, num, valor: 0..127 } para el monitor de la
// botonera y para APRENDER: las notas siempre, los CC como mucho ~20 por segundo por control (y el
// último valor siempre llega). Nada de esto lanza: un controlador raro no puede romper la salida.

const RITMO_MS = 50;          // un CC cada 50 ms por control hacia la botonera (~20/s)
const ANTIRREBOTE_MS = 300;   // un botón de escena dispara como mucho una vez cada 300 ms

function asignacion(texto) {
  const m = typeof texto === 'string' ? RE_MIDI.exec(texto) : null;
  return m ? { tipo: m[1], canal: Number(m[2]), num: Number(m[3]) } : null;
}

export class MidiEntrada {
  constructor({ alAltura, alEscena, alMensaje, navegador = globalThis.navigator, ahora = () => performance.now() } = {}) {
    this.alAltura = alAltura;
    this.alEscena = alEscena;
    this.alMensaje = alMensaje;
    this.nav = navegador;
    this.ahora = ahora;
    this.permiso = '?';
    this.error = null;                  // por qué no se pudo abrir (con permiso dado), para la botonera
    this.acceso = null;
    this.fader = null;
    this.cfg = { entrada: '', fader: '', invertirFader: false, escenas: {} };
    this._enganchadas = new Map();      // id → MIDIInput con nuestro oyente
    this._abriendo = null;
    this._estadoPermiso = null;
    this._ccPrevio = new Map();         // 'canal:num' → último valor (flanco de subida de los botones CC)
    this._disparos = new Map();         // id de escena → último disparo (ms)
    this._ritmo = new Map();            // 'canal:num' → { t, pendiente, timer }
    this._alMidi = e => this._mensaje(e);
  }

  get estado() {
    return { permiso: this.permiso, entradas: this._listar(), fader: this.fader, error: this.error };
  }

  setConfig(cfg) {
    const m = cfg?.midi ?? {};
    const entradaAntes = this.cfg.entrada;
    this.cfg = {
      entrada: typeof m.entrada === 'string' ? m.entrada : '',
      fader: typeof m.fader === 'string' ? m.fader : '',
      invertirFader: m.invertirFader === true,
      escenas: m.escenas && typeof m.escenas === 'object' ? { ...m.escenas } : {},
    };
    this._fader = asignacion(this.cfg.fader);
    this._escenas = Object.entries(this.cfg.escenas).map(([id, a]) => [id, asignacion(a)]).filter(([, a]) => a);
    if (this.acceso) { if (entradaAntes !== this.cfg.entrada) this._enganchar(); return; }
    // La sala reparte la config entera ante cualquier ajuste (un deslizador manda ~10 por segundo):
    // sin permiso todavía, se vuelve a mirar si cambió lo de MIDI o cada tanto.
    const clave = JSON.stringify(this.cfg);
    const ahora = this.ahora();
    if (clave !== this._claveCfg || ahora - (this._ultimoIntento ?? -1e9) > 3000) {
      this._claveCfg = clave;
      this._ultimoIntento = ahora;
      this.reintentar();
    }
  }

  // Vuelve a mirar el permiso y, si está, abre (o reengancha las entradas).
  reintentar() {
    if (this.acceso) { this._enganchar(); return Promise.resolve(); }
    this._abriendo ??= this._abrir()
      .catch(e => {
        const txt = `${e?.name ?? 'Error'}: ${e?.message ?? e}`;
        if (txt !== this.error) console.warn('[midi] no pude abrir la entrada MIDI', e);   // una vez por error distinto
        this.error = txt;
      })
      .finally(() => { this._abriendo = null; });
    return this._abriendo;
  }

  async _abrir() {
    const nav = this.nav;
    if (!nav || typeof nav.requestMIDIAccess !== 'function') { this.permiso = 'sin-midi'; return; }
    let st = null;
    try { st = await nav.permissions?.query({ name: 'midi' }); } catch { /* el navegador no sabe del permiso */ }
    if (!st) { this.permiso = '?'; return; }      // sin poder saberlo, no se arriesga el cartel
    this.permiso = st.state;
    if (this._estadoPermiso !== st) {
      // Chrome devuelve un PermissionStatus NUEVO en cada query, y uno con oyente no se libera: sin
      // soltar el anterior se acumulaba uno por reintento (y todos disparaban al dar el permiso).
      try { if (this._estadoPermiso) this._estadoPermiso.onchange = null; } catch { /* nada */ }
      this._estadoPermiso = st;
      // La botonera dio (o sacó) el permiso: se reintenta sin esperar a 'dispositivos'.
      try { st.onchange = () => { this.permiso = st.state; if (st.state === 'granted') this.reintentar(); }; } catch { /* nada */ }
    }
    if (st.state !== 'granted' || this.acceso) return;
    const acceso = await nav.requestMIDIAccess({ sysex: false });
    this.acceso = acceso;
    this.error = null;
    acceso.onstatechange = () => this._enganchar();
    this._enganchar();
  }

  _entradas() {
    const out = [];
    try { for (const i of this.acceso?.inputs?.values?.() ?? []) out.push(i); } catch { /* nada */ }
    return out;
  }

  _listar() {
    return this._entradas().filter(i => i.state !== 'disconnected').map(i => ({ id: String(i.id), nombre: String(i.name ?? i.id) }));
  }

  // Escucha todas las entradas (o la elegida en midi.entrada, por id o por nombre), incluidas las que
  // se conectaron después; suelta las que ya no corresponden.
  _enganchar() {
    const quiero = this.cfg.entrada;
    const vivas = new Set();
    for (const i of this._entradas()) {
      if (i.state === 'disconnected') continue;
      if (quiero && i.id !== quiero && i.name !== quiero) continue;
      vivas.add(i.id);
      if (this._enganchadas.get(i.id) === i) continue;
      try { i.onmidimessage = this._alMidi; this._enganchadas.set(i.id, i); } catch (e) { console.warn('[midi] entrada', i.name, e); }
    }
    for (const [id, i] of this._enganchadas) {
      if (vivas.has(id)) continue;
      try { if (i.onmidimessage === this._alMidi) i.onmidimessage = null; } catch { /* nada */ }
      this._enganchadas.delete(id);
    }
  }

  _mensaje(e) {
    try {
      const d = e?.data;
      if (!d || d.length < 2) return;
      const status = d[0];
      if (status >= 0xF0) return;               // reloj, sysex, etc. (el reloj llega 24 veces por negra)
      const cmd = status & 0xF0, canal = (status & 0x0F) + 1, num = d[1] & 0x7F, v = (d[2] ?? 0) & 0x7F;
      let m;
      if (cmd === 0xB0) m = { tipo: 'cc', canal, num, valor: v };
      else if (cmd === 0x90) m = { tipo: 'nota', canal, num, valor: v };   // valor 0 = nota apagada
      else if (cmd === 0x80) m = { tipo: 'nota', canal, num, valor: 0 };
      else return;
      this._interpretar(m);
      this._avisar(m);
    } catch (err) { console.warn('[midi] mensaje', err); }
  }

  _interpretar(m) {
    const coincide = a => a && a.tipo === m.tipo && a.canal === m.canal && a.num === m.num;
    const clave = `${m.canal}:${m.num}`;
    let esBoton = false;
    for (const [id, a] of this._escenas) {
      if (!coincide(a)) continue;
      esBoton = true;
      // Nota: al apretar (velocidad > 0). CC: al cruzar 64 hacia arriba (un botón que manda 127/0).
      const dispara = m.tipo === 'nota' ? m.valor > 0 : m.valor >= 64 && (this._ccPrevio.get(clave) ?? 0) < 64;
      if (dispara) this._disparar(id);
    }
    if (m.tipo === 'cc') {
      this._ccPrevio.set(clave, m.valor);
      // El fader: el asignado, o sin asignar cualquier CC que no sea el botón de una escena.
      if (this._fader ? coincide(this._fader) : !esBoton) {
        let v = m.valor / 127;
        if (this.cfg.invertirFader) v = 1 - v;
        this.fader = v;
        try { this.alAltura?.(v); } catch (e) { console.warn('[midi] altura', e); }
      }
    }
  }

  _disparar(id) {
    const ahora = this.ahora();
    if (ahora - (this._disparos.get(id) ?? -1e9) < ANTIRREBOTE_MS) return;
    this._disparos.set(id, ahora);
    try { this.alEscena?.(id); } catch (e) { console.warn('[midi] escena', e); }
  }

  // Hacia la botonera, con ritmo: las notas siempre; cada CC como mucho uno cada RITMO_MS, y si en ese
  // tiempo llegaron más, el último sale al cumplirse (el monitor nunca queda con un valor viejo).
  _avisar(m) {
    if (!this.alMensaje) return;
    if (m.tipo === 'nota') { this._enviar(m); return; }
    const clave = `${m.canal}:${m.num}`;
    let r = this._ritmo.get(clave);
    if (!r) { r = { t: -1e9, pendiente: null, timer: 0 }; this._ritmo.set(clave, r); }
    const ahora = this.ahora();
    if (ahora - r.t >= RITMO_MS && !r.timer) { r.t = ahora; this._enviar(m); return; }
    r.pendiente = m;
    if (!r.timer) {
      r.timer = setTimeout(() => {
        r.timer = 0;
        if (!r.pendiente) return;
        const p = r.pendiente;
        r.pendiente = null;
        r.t = this.ahora();
        this._enviar(p);
      }, Math.max(1, RITMO_MS - (ahora - r.t)));
    }
  }

  _enviar(m) {
    try { this.alMensaje?.(m); } catch (e) { console.warn('[midi] aviso', e); }
  }

  cerrar() {
    for (const i of this._enganchadas.values()) { try { i.onmidimessage = null; } catch { /* nada */ } }
    this._enganchadas.clear();
    for (const r of this._ritmo.values()) clearTimeout(r.timer);
    if (this.acceso) this.acceso.onstatechange = null;
    this.acceso = null;
  }
}
