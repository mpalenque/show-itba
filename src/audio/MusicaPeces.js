// LA MÚSICA DE LOS PECES (escena 6 · DIBUJO): cada bicho que se dibuja en el iPad suena, a su manera.
//
//   audio.peces.actualizar({ nivel, aspecto, bichos: [...], lapices: [...] }, dt)    cada cuadro (Show)
//   audio.peces.estado      { acorde, voces, continuas, notas, eventos, nivel } (estado / pruebas)
//
// Ambiental y suave, pero vivo. Lo que suena sale de lo que pasa en el agua:
//   · Cada ESPECIE tiene su timbre y su registro: el plancton, destellos agudos de vidrio · el pez,
//     una kalimba / marimba suave · el gusano, un soplo que se desliza · la ameba, burbujas · el
//     caracol, una campana grave · la medusa, un colchón que respira con su latido · el depredador,
//     un zumbido grave que se abre cuando embiste.
//   · Cada BICHO es un músico: tiene su nota (los grandes más graves), su ritmo (los rápidos tocan
//     más seguido) y su lugar en el estéreo (el que nada a la izquierda suena a la izquierda). Su
//     melodía camina de a un paso por las notas del acorde, así que lo que toca es una frase, no ruido.
//   · Lo que PASA suena: un bicho que nace (arpegio que sube), uno que se comen (notas que bajan y un
//     golpe grave), un susto (dos destellos), uno que se va. Y el lápiz: lo que se dibuja deja una
//     estela de destellos, más agudos arriba del iPad.
//   · Todo vive en una ARMONÍA que cambia sola cada 20–50 s (acordes de Re mayor / Si menor: cualquier
//     nota de cualquier bicho queda bien con todas las otras). Con depredadores en el agua se pone
//     más oscura. El tempo y el brillo derivan despacio. Debajo, un lecho: el grave del acorde y el
//     agua (ruido filtrado que respira), para que el mar vacío tampoco sea silencio.
//   · Una reverb larga y un eco oscuro hacen el espacio (el agua).
//
// Cadena:  voces (una por nota) ─ panorámico ─ bus del timbre ─┬─ seco ──────────────────┐
//                                                              ├─ eco (realimentado) ──┤
//          medusas · depredadores (voces continuas, a lo sumo   └─ reverb ──────────────┼─ salida → música
//          4 y 2) · lecho (grave + agua)                                                │  (volumen × nivel)
//
// Como el resto del motor: nada lanza, todo cambio de ganancia es una rampa, con el contexto
// suspendido no se agenda nada (no se apilan notas para cuando vuelva), cada nota se desconecta sola
// al terminar y hay tope de voces y de notas por segundo (un cardumen de 20 no hace 20 veces más
// ruido: cada especie se reparte el lugar). Fuera de la escena 6 (nivel 0 un rato) se apaga todo:
// no cuesta nada.
import { limitar, num, rampa, repartidor } from './utiles.js';

const mtof = m => 440 * 2 ** ((m - 69) / 12);
const azar = (a, b) => a + Math.random() * (b - a);
const pc = m => ((m % 12) + 12) % 12;

// Acordes (clases de altura; Do = 0). Todos de Re mayor: se pueden encadenar en cualquier orden.
const ACORDES = {
  'Re maj9': { bajo: 2, notas: [2, 6, 9, 1, 4] },
  'Sol maj7(#11)': { bajo: 7, notas: [7, 11, 2, 6, 9, 1] },
  'La 6/9': { bajo: 9, notas: [9, 1, 4, 6, 11] },
  'Si m11': { bajo: 11, notas: [11, 2, 6, 9, 4] },
  'Mi m9': { bajo: 4, notas: [4, 7, 11, 2, 6] },
  'Fa# m7': { bajo: 6, notas: [6, 9, 1, 4, 11] },
};
const CLAROS = ['Re maj9', 'Sol maj7(#11)', 'La 6/9', 'Si m11'];
const OSCUROS = ['Si m11', 'Mi m9', 'Fa# m7', 'Sol maj7(#11)'];
const ACORDE_SEG = [22, 48];

// Por especie: registro (MIDI), timbre, cada cuánto toca (s, con tempo 72) y volumen de cada nota.
// medusa y depredador además tienen voz continua (ver _continuas).
const ESPECIE = {
  plancton: { rango: [86, 100], timbre: 'destello', cada: [5, 12], vol: 0.05 },
  pez: { rango: [67, 86], timbre: 'kalimba', cada: [1.7, 5], vol: 0.15, grilla: true },
  gusano: { rango: [62, 79], timbre: 'soplo', cada: [5, 9], vol: 0.075 },
  ameba: { rango: [55, 72], timbre: 'burbuja', cada: [4.5, 10], vol: 0.13 },
  caracol: { rango: [47, 64], timbre: 'campana', cada: [9, 17], vol: 0.11 },
  medusa: { rango: [57, 76], timbre: 'destello', cada: [7, 14], vol: 0.035, continua: 'pad' },
  depredador: { rango: [33, 45], timbre: 'campana', cada: [14, 26], vol: 0.06, continua: 'zumbido', octava: 12 },
};
const TAM_REF = 0.22;                  // tamaño (Rg·esc, unidades del mundo) de un bicho "grande"
const VEL_REF = 0.35;                  // velocidad (u/s) de un bicho "rápido"
const MAX_VOCES = 28;                  // notas sonando a la vez (fuera de eventos)
const FICHAS = { ritmo: 5, max: 7 };   // notas por segundo (normales), con ráfagas de hasta 7
const MAX_PAD = 4, MAX_ZUMBIDO = 2;
const SUBIDA = 2.2, BAJADA = 1.4;      // s: el fundido del bus al entrar y salir de la escena
const DORMIR_SEG = 4;                  // s en silencio antes de apagar todo

// Envíos de cada timbre: [seco, eco, reverb].
const ENVIOS = {
  kalimba: [0.8, 0.32, 0.45], destello: [0.5, 0.55, 0.85], burbuja: [0.8, 0.2, 0.5], soplo: [0.75, 0.15, 0.55],
  campana: [0.7, 0.1, 0.7], pad: [0.75, 0, 0.6], zumbido: [0.9, 0, 0.25], lecho: [0.85, 0, 0.4], golpe: [0.9, 0, 0.35],
};

export class MusicaPeces {
  constructor() {
    this.ctx = null;
    this._offline = false;
    this._destino = null;
    this._vol = 0.7;
    this._nivel = 0;               // el nivel pedido (la opacidad de la escena)
    this._nivelBus = 0;            // lo que ya se le pidió a la ganancia de salida
    this._despierto = false;
    this._silencioDesde = 0;
    this._bichos = new Map();      // id → estado del músico
    this._lapices = new Map();
    this._pads = [];
    this._zumbidos = [];
    this._lecho = null;
    this._activas = 0;
    this._fichas = FICHAS.max;
    this._tFichas = 0;
    this._acorde = 'Re maj9';
    this._cambio = 0;
    this._bpm = 72;
    this._brillo = 1;
    this._notas = 0;
    this._eventos = { nacer: 0, comido: 0, susto: 0, seVa: 0, lapiz: 0 };
    this._tEvento = { susto: -1, seVa: [], nacer: [] };
    this._error = null;
    this._tError = -1e9;
  }

  get estado() {
    return {
      acorde: this._acorde, voces: this._activas,
      continuas: this._pads.filter(p => p.dueno != null).length + this._zumbidos.filter(z => z.dueno != null).length,
      notas: this._notas, eventos: { ...this._eventos }, nivel: +this._nivelBus.toFixed(3), despierto: this._despierto,
      bichos: this._bichos.size, error: this._error,
    };
  }

  // ── Grafo ──

  _construir(ctx, destino, offline) {
    this.ctx = ctx;
    this._offline = !!offline;
    this._destino = destino;
    this._salida = new GainNode(ctx, { gain: 0 });
    this._salida.connect(destino);
    // Un poco de corte en los graves extremos (nada de retumbe en el PA) y en los agudos de arriba.
    this._hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 50, Q: 0.6 });
    this._lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 11000, Q: 0.5 });
    this._hp.connect(this._lp).connect(this._salida);
    this._seco = new GainNode(ctx, { gain: 1 });
    this._seco.connect(this._hp);
    // Reverb: respuesta sintetizada (4.6 s, cola que se oscurece). Se arma aparte, en tramos que ceden
    // el hilo (ver _preparar): armarla de un saque al arrancar trababa un cuadro de la salida.
    this._rev = new ConvolverNode(ctx, { disableNormalization: false });
    this._revSal = new GainNode(ctx, { gain: 0.55 });
    this._rev.connect(this._revSal).connect(this._hp);
    // Eco oscuro realimentado (que también va a la reverb).
    this._eco = new DelayNode(ctx, { delayTime: 0.62, maxDelayTime: 2 });
    this._ecoLp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 2300, Q: 0.5 });
    this._ecoHp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 260, Q: 0.5 });
    this._ecoFb = new GainNode(ctx, { gain: 0.42 });
    this._ecoSal = new GainNode(ctx, { gain: 0.5 });
    this._eco.connect(this._ecoLp).connect(this._ecoHp).connect(this._ecoFb).connect(this._eco);
    this._ecoHp.connect(this._ecoSal);
    this._ecoSal.connect(this._seco);
    this._ecoSal.connect(this._rev);
    this._bus = {};
    for (const [k, [s, e, r]] of Object.entries(ENVIOS)) {
      const b = new GainNode(ctx, { gain: 1 });
      if (s) b.connect(new GainNode(ctx, { gain: s })).connect(this._seco);
      if (e) b.connect(new GainNode(ctx, { gain: e })).connect(this._eco);
      if (r) b.connect(new GainNode(ctx, { gain: r })).connect(this._rev);
      this._bus[k] = b;
    }
    this._ruido = null;
    this.listo = this._preparar().catch(e => { this._error = `música de los peces: ${e?.message ?? e}`; });
  }

  async _preparar() {
    const pausa = repartidor(4);
    this._ruido = await bufferRuido(this.ctx, 3, pausa);
    this._rev.buffer = await respuestaReverb(this.ctx, 4.6, pausa);
  }

  _setVolumen(v, seg) {
    this._vol = Math.max(0, num(v, 0.7));
    if (this.ctx && this._salida) rampa(this._salida.gain, this._vol * this._nivelBus * this._nivelBus, seg, this.ctx);
  }

  // ── Cada cuadro ──

  actualizar(lec, dt) {
    try {
      const ctx = this.ctx;
      if (!ctx || !this._salida) return;
      if (!this._offline && ctx.state !== 'running') return;
      const ahora = ctx.currentTime;
      const nivel = limitar(num(lec?.nivel, 0), 0, 1);
      this._seguirNivel(nivel, ahora, num(dt, 1 / 60));
      if (nivel <= 0) {
        if (this._despierto && this._nivelBus <= 0 && ahora - this._silencioDesde > DORMIR_SEG) this._dormir();
        return;
      }
      this._silencioDesde = ahora;
      if (!this._despierto) this._despertar(ahora);
      const bichos = Array.isArray(lec.bichos) ? lec.bichos : [];
      const aspecto = Math.max(0.2, num(lec.aspecto, 16 / 9));
      this._recargarFichas(ahora);
      this._armonia(ahora, bichos);
      this._musicos(bichos, aspecto, ahora);
      this._continuas(bichos, aspecto, ahora);
      this._lapicesSuenan(Array.isArray(lec.lapices) ? lec.lapices : [], ahora);
      this._lechoSigue(bichos, ahora);
    } catch (e) {
      this._error = `música de los peces: ${e?.message ?? e}`;
      const t = typeof performance !== 'undefined' ? performance.now() : 0;
      if (t - this._tError > 5000) { this._tError = t; console.warn('[audio] peces', e); }
    }
  }

  // El bus sigue a la escena con su propio fundido: entra despacio, se va con la imagen.
  _seguirNivel(nivel, ahora, dt) {
    this._nivel = nivel;
    const obj = nivel;
    let n = this._nivelBus;
    if (n < obj) n = Math.min(obj, n + dt / SUBIDA);
    else if (n > obj) n = Math.max(obj, n - dt / BAJADA);
    if (n !== this._nivelBus) {
      this._nivelBus = n;
      // Curva de potencia: el fundido se oye parejo.
      this._salida.gain.setTargetAtTime(this._vol * n * n, ahora, 0.05);
    }
  }

  _despertar(ahora) {
    this._despierto = true;
    this._cambio = ahora + azar(ACORDE_SEG[0], ACORDE_SEG[1]) * 0.6;
    this._tFichas = ahora;
    this._armarLecho(ahora);
  }

  // Fuera de la escena: se apagan las voces continuas y el lecho (los músicos quedan anotados, así al
  // volver los que ya estaban no "nacen" de nuevo).
  _dormir() {
    this._despierto = false;
    for (const v of [...this._pads, ...this._zumbidos]) pararContinua(v);
    this._pads = []; this._zumbidos = [];
    if (this._lecho) {
      for (const s of this._lecho.fuentes) { try { s.stop(); } catch { /* nada */ } }
      try { this._lecho.g.disconnect(); } catch { /* nada */ }
      this._lecho = null;
    }
  }

  _recargarFichas(ahora) {
    this._fichas = Math.min(FICHAS.max, this._fichas + (ahora - this._tFichas) * FICHAS.ritmo);
    this._tFichas = ahora;
  }

  // ── Armonía, tempo y brillo ──

  _armonia(ahora, bichos) {
    // Deriva lenta (minutos): el tempo entre ~66 y ~78, el brillo entre 0.75 y 1.1.
    this._bpm = 72 + 5 * Math.sin(ahora / 83) + 1.5 * Math.sin(ahora / 31);
    this._brillo = 0.92 + 0.12 * Math.sin(ahora / 57 + 1) + 0.06 * Math.sin(ahora / 19);
    if (ahora < this._cambio) return;
    let depred = 0;
    for (const b of bichos) if (b.libre && b.tipo === 'depredador') depred++;
    const oscuro = limitar(0.2 + depred * 0.4, 0, 0.9);
    const lista = (Math.random() < oscuro ? OSCUROS : CLAROS).filter(k => k !== this._acorde);
    this._acorde = lista[(Math.random() * lista.length) | 0];
    this._cambio = ahora + azar(ACORDE_SEG[0], ACORDE_SEG[1]);
    // Conducción de voces: cada músico se corre a la nota del acorde nuevo más cercana a la suya.
    for (const m of this._bichos.values()) {
      const E = ESPECIE[m.tipo];
      if (E) m.nota = this._cerca(m.nota, E.rango);
    }
    for (const p of this._pads) if (p.dueno != null) this._afinarPad(p, ahora, 2.5);
    for (const z of this._zumbidos) if (z.dueno != null) this._afinarZumbido(z, ahora, 3);
    if (this._lecho) this._afinarLecho(ahora, 4);
  }

  _notasEn([lo, hi]) {
    const set = ACORDES[this._acorde].notas;
    const out = [];
    for (let m = lo; m <= hi; m++) if (set.includes(pc(m))) out.push(m);
    return out;
  }
  _cerca(m, rango) {
    const t = this._notasEn(rango);
    let mejor = t[0], d = Infinity;
    for (const x of t) { const dd = Math.abs(x - m) + Math.random() * 0.1; if (dd < d) { d = dd; mejor = x; } }
    return mejor;
  }
  // Un paso de la melodía: quieto, uno arriba o uno abajo por las notas del acorde (rebota en los bordes).
  _paso(m, rango, salto = 1) {
    const t = this._notasEn(rango);
    let i = t.indexOf(this._cerca(m, rango));
    const r = Math.random();
    const d = r < 0.34 ? 0 : r < 0.67 ? salto : -salto;
    i += d;
    if (i < 0) i = Math.min(t.length - 1, 1);
    if (i >= t.length) i = Math.max(0, t.length - 2);
    return t[i];
  }
  _bajo(rango) {
    const b = ACORDES[this._acorde].bajo;
    for (let m = rango[0]; m <= rango[1]; m++) if (pc(m) === b) return m;
    return rango[0];
  }

  // ── Los músicos ──

  _musicos(bichos, A, ahora) {
    const cuenta = {};
    for (const b of bichos) if (b.libre) cuenta[b.tipo] = (cuenta[b.tipo] ?? 0) + 1;
    const vistos = new Set();
    for (const b of bichos) {
      const E = ESPECIE[b.tipo];
      if (!E || b.id == null) continue;
      vistos.add(b.id);
      const pan = limitar(num(b.x, 0) / A, -1, 1) * 0.8;
      const vel = limitar(Math.hypot(num(b.vx, 0), num(b.vy, 0)) / VEL_REF, 0, 1);
      const vida = limitar(num(b.vida, 1), 0, 1);
      let m = this._bichos.get(b.id);
      if (!m) {
        // Su nota: los grandes, más graves dentro del registro de su especie.
        const [lo, hi] = E.rango;
        const t = limitar(num(b.tam, 0.1) / TAM_REF, 0, 1);
        const centro = hi - (hi - lo) * (0.15 + 0.7 * t) + azar(-3, 3);
        m = {
          id: b.id, tipo: b.tipo, nota: this._cerca(centro, E.rango), notaPrev: null,
          proximo: ahora + azar(0.6, E.cada[0] + 1), destello: num(b.destello, 0), ang: null, tNota: -1,
          comido: !!b.comido, seVa: !!b.muriendo, pulso: num(b.pulso, 0),
        };
        this._bichos.set(b.id, m);
        // Recién nacido (no uno que ya estaba cuando arrancó la música o al volver a la escena).
        if (num(b.edad, 99) < 1.5 && b.libre) this._nacer(m, pan, ahora);
      }
      // Eventos.
      if (b.comido && !m.comido) { m.comido = true; this._comido(m, pan, ahora); }
      else if (b.muriendo && !m.seVa && !b.comido) { m.seVa = true; this._seVa(m, pan, ahora); }
      const dest = num(b.destello, 0);
      if (b.libre && dest >= 0.9 && m.destello < 0.5 && ['pez', 'gusano', 'ameba', 'plancton'].includes(b.tipo)) this._susto(m, pan, ahora);
      m.destello = dest;
      if (!b.libre) continue;

      // Un giro brusco (pez, gusano) también es una nota.
      let giro = false;
      if (vel > 0.15 && (b.tipo === 'pez' || b.tipo === 'gusano')) {
        const ang = Math.atan2(num(b.vy, 0), num(b.vx, 0));
        if (m.ang != null) {
          let d = ang - m.ang; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
          if (Math.abs(d) > 0.9 && ahora - m.tNota > 0.9) giro = true;
        }
        m.ang = ang;
      }
      // La medusa: un destello de vez en cuando justo en la contracción.
      const pulso = num(b.pulso, 0);
      const latido = b.tipo === 'medusa' && pulso > 0.9 && m.pulso <= 0.9 && Math.random() < 0.3;
      m.pulso = pulso;
      if (!(giro || latido || ahora >= m.proximo)) continue;

      // Muchos de la misma especie se reparten el lugar: tocan menos seguido y más bajo.
      const n = cuenta[b.tipo] ?? 1;
      const reparto = Math.sqrt(n);
      const escalaTempo = 72 / this._bpm;
      // Los rápidos tocan más seguido.
      const cada = azar(E.cada[0], E.cada[1]) * escalaTempo * reparto * (1.25 - 0.55 * vel);
      m.proximo = ahora + cada;
      let t = ahora + 0.02;
      if (E.grilla) {
        const g = 60 / this._bpm / 2;
        t = Math.ceil((ahora + 0.03) / g) * g + azar(-0.012, 0.012);
      }
      if (!this._hayLugar()) continue;
      m.notaPrev = m.nota;
      m.nota = this._paso(m.nota, E.rango, vel > 0.6 && Math.random() < 0.3 ? 2 : 1);
      if (latido) m.nota = this._paso(m.nota + 12, [E.rango[0] + 12, E.rango[1] + 12]) - 12;
      m.tNota = ahora;
      const vol = E.vol * vida * (0.65 + 0.35 * vel) * azar(0.82, 1) / Math.pow(n, 0.35);
      const tam = limitar(num(b.tam, 0.1) / TAM_REF, 0, 1);
      const alto = limitar((num(b.y, 0) + 1) / 2, 0, 1);       // más arriba en la pantalla, más brillante
      this._tocar(E.timbre, (latido ? m.nota + 12 : m.nota) + (E.octava ?? 0), t, {
        vol, pan, brillo: this._brillo * (0.8 + 0.3 * alto) * (0.85 + 0.3 * vel), largo: 0.8 + 0.6 * tam, desde: m.notaPrev,
      });
    }
    for (const id of this._bichos.keys()) if (!vistos.has(id)) this._bichos.delete(id);
  }

  _hayLugar() {
    if (this._activas >= MAX_VOCES || this._fichas < 1) return false;
    this._fichas -= 1;
    return true;
  }

  // ── Eventos ──

  _nacer(m, pan, ahora) {
    this._eventos.nacer++;
    // Un cardumen (o un mar que vuelve con 40 bichos) nace de golpe: arpegio sólo para los dos
    // primeros de cada segundo; los siguientes, un destello suelto (hasta 6 por segundo); el resto, nada.
    this._tEvento.nacer = this._tEvento.nacer.filter(t => ahora - t < 1);
    const recientes = this._tEvento.nacer.length;
    this._tEvento.nacer.push(ahora);
    if (recientes >= 6 || this._activas >= MAX_VOCES + 8) return;
    if (recientes >= 2) {
      this._tocar('destello', this._cerca(m.nota + 12, [76, 98]), ahora + azar(0.02, 0.25), { vol: 0.035, pan, brillo: 1, largo: 0.7, forzar: true });
      return;
    }
    const E = ESPECIE[m.tipo];
    // Arpegio que sube desde su nota (en el registro de su timbre; la medusa y el depredador, que
    // tienen voz continua, con destellos de vidrio una octava arriba de su registro).
    const timbre = m.tipo === 'pez' ? 'kalimba' : 'destello';
    const rango = timbre === 'destello' && m.tipo !== 'plancton' ? [74, 98] : E.rango;
    const t = this._notasEn(rango);
    let i = t.indexOf(this._cerca(m.tipo === 'plancton' || timbre === 'kalimba' ? m.nota : m.nota + 24, rango));
    if (i < 0) i = 0;
    i = Math.min(i, Math.max(0, t.length - 4));
    for (let k = 0; k < 4; k++) {
      this._tocar(timbre, t[Math.min(t.length - 1, i + k)], ahora + 0.05 + k * azar(0.1, 0.14), {
        vol: (timbre === 'kalimba' ? 0.12 : 0.06) * (0.75 + 0.1 * k), pan: limitar(pan + azar(-0.08, 0.08), -1, 1), brillo: this._brillo, largo: 1, forzar: true,
      });
    }
  }

  _comido(m, pan, ahora) {
    this._eventos.comido++;
    const t = this._notasEn([55, 86]);
    let i = t.indexOf(this._cerca(Math.max(60, m.nota), [55, 86]));
    if (i < 3) i = 3;
    for (let k = 0; k < 3; k++) {
      this._tocar('kalimba', t[i - k], ahora + 0.03 + k * 0.16, { vol: 0.1 - k * 0.02, pan, brillo: 0.7, largo: 0.5, forzar: true });
    }
    this._tocar('golpe', this._bajo([31, 42]), ahora + 0.05, { vol: 0.22, pan: pan * 0.5, forzar: true });
  }

  _susto(m, pan, ahora) {
    if (ahora - this._tEvento.susto < 0.6) return;
    this._tEvento.susto = ahora;
    this._eventos.susto++;
    const n = this._cerca(m.nota + 12, [80, 100]);
    this._tocar('destello', n, ahora + 0.02, { vol: 0.045, pan, brillo: 1, largo: 0.6, forzar: true });
    this._tocar('destello', this._paso(n, [80, 100]), ahora + 0.1, { vol: 0.035, pan, brillo: 1, largo: 0.6, forzar: true });
  }

  _seVa(m, pan, ahora) {
    // LIMPIAR se lleva a todos juntos: a lo sumo dos por segundo.
    this._tEvento.seVa = this._tEvento.seVa.filter(t => ahora - t < 1);
    if (this._tEvento.seVa.length >= 2) return;
    this._tEvento.seVa.push(ahora);
    this._eventos.seVa++;
    this._tocar('campana', this._cerca(m.nota - 12, [45, 62]), ahora + azar(0.02, 0.3), { vol: 0.05, pan, brillo: 0.6, largo: 1.4, forzar: true });
  }

  // El lápiz: lo que se dibuja deja una estela de destellos (más agudos arriba del iPad).
  _lapicesSuenan(lapices, ahora) {
    const vistos = new Set();
    for (const l of lapices) {
      if (l?.id == null || !Number.isFinite(l.u) || !Number.isFinite(l.v)) continue;
      vistos.add(l.id);
      const p = this._lapices.get(l.id);
      if (!p) { this._lapices.set(l.id, { u: l.u, v: l.v, n: l.n, acum: 0, t: -1 }); continue; }
      if (l.n === p.n) continue;
      p.acum += Math.hypot(l.u - p.u, l.v - p.v);
      p.u = l.u; p.v = l.v; p.n = l.n;
      if (p.acum < 0.045 || ahora - p.t < 0.08) continue;
      p.acum = 0;
      p.t = ahora;
      if (this._activas >= MAX_VOCES) continue;
      this._eventos.lapiz++;
      const nota = this._cerca(98 - limitar(l.v, 0, 1) * 26, [72, 98]);
      this._tocar('destello', nota, ahora + 0.01, {
        vol: 0.04 * (0.6 + 0.4 * limitar(num(l.p, 0.5), 0, 1)), pan: (limitar(l.u, 0, 1) * 2 - 1) * 0.8, brillo: 1, largo: 0.8, forzar: true,
      });
    }
    for (const id of this._lapices.keys()) if (!vistos.has(id)) this._lapices.delete(id);
  }

  // ── Las notas (una voz por nota, que se desconecta sola) ──

  _tocar(timbre, midi, t, { vol = 0.1, pan = 0, brillo = 1, largo = 1, desde = null, forzar = false } = {}) {
    const ctx = this.ctx;
    if (this._activas >= (forzar ? MAX_VOCES + 12 : MAX_VOCES)) return;
    const f = mtof(midi) * 2 ** (azar(-4, 4) / 1200);       // ±4 cents: nada suena a máquina
    const p = new StereoPannerNode(ctx, { pan: limitar(pan, -1, 1) });
    p.connect(this._bus[timbre] ?? this._bus.kalimba);
    const env = new GainNode(ctx, { gain: 0 });
    env.connect(p);
    const nodos = [p, env];
    const fuentes = [];
    let fin = t + 1;
    const osc = (tipo, frec) => { const o = new OscillatorNode(ctx, { type: tipo, frequency: frec }); nodos.push(o); fuentes.push(o); return o; };
    const gan = g => { const n = new GainNode(ctx, { gain: g }); nodos.push(n); return n; };
    const filtro = (tipo, frec, Q = 0.7) => { const n = new BiquadFilterNode(ctx, { type: tipo, frequency: frec, Q }); nodos.push(n); return n; };

    switch (timbre) {
      case 'kalimba': {
        // FM 1:4 con el índice que cae enseguida: el golpe de una marimba / kalimba, y después casi un seno.
        const dec = 1.2 * largo + 0.4;
        const c = osc('sine', f), mo = osc('sine', f * 4), idx = gan(0);
        idx.gain.setValueAtTime(f * 1.6 * limitar(brillo, 0.4, 1.4), t);
        idx.gain.setTargetAtTime(0, t, 0.035);
        mo.connect(idx).connect(c.frequency);
        const lp = filtro('lowpass', Math.min(9000, f * 7 * brillo));
        c.connect(lp).connect(env);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.004);
        env.gain.setTargetAtTime(0, t + 0.004, dec / 4.6);
        fin = t + dec + 0.1;
        break;
      }
      case 'destello': {
        // Vidrio: un seno muy agudo que cae apenas, con un parcial inarmónico que se va primero.
        const dec = 0.35 * largo + 0.15;
        const c = osc('sine', f), c2 = osc('sine', f * 2.76), g2 = gan(0.18 * limitar(brillo, 0, 1.3));
        c.frequency.setValueAtTime(f * 1.004, t);
        c.frequency.exponentialRampToValueAtTime(f * 0.996, t + dec);
        g2.gain.setTargetAtTime(0, t, 0.03);
        c.connect(env); c2.connect(g2).connect(env);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.002);
        env.gain.setTargetAtTime(0, t + 0.002, dec / 4.6);
        fin = t + dec + 0.05;
        break;
      }
      case 'burbuja': {
        // Una burbuja: el tono sube rápido y se queda, redondo.
        const dec = 0.5 * largo + 0.2;
        const c = osc('sine', f * 0.6);
        c.frequency.setValueAtTime(f * 0.6, t);
        c.frequency.exponentialRampToValueAtTime(f, t + 0.08);
        c.frequency.setTargetAtTime(f * 1.03, t + 0.08, 0.2);
        const lp = filtro('lowpass', 1800 * brillo);
        c.connect(lp).connect(env);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.012);
        env.gain.setTargetAtTime(0, t + 0.012, dec / 4.6);
        fin = t + dec + 0.05;
        break;
      }
      case 'soplo': {
        // Un soplo que se desliza desde la nota anterior, con vibrato y aire.
        const dur = 1.6 + 1.2 * largo;
        const f0 = desde != null ? mtof(desde) : f;
        const c = osc('triangle', f0);
        c.frequency.setValueAtTime(f0, t);
        c.frequency.exponentialRampToValueAtTime(f, t + 0.35);
        const vib = osc('sine', azar(4.2, 5.2)), vg = gan(f * 0.005);
        vib.connect(vg).connect(c.frequency);
        const lp = filtro('lowpass', 1500 * brillo, 0.5);
        c.connect(lp).connect(env);
        if (this._ruido) {
          const aire = new AudioBufferSourceNode(ctx, { buffer: this._ruido, loop: true, loopStart: azar(0, 2), loopEnd: 3 });
          nodos.push(aire); fuentes.push(aire);
          const bp = filtro('bandpass', f * 2, 2.5), ga = gan(0.25);
          aire.connect(bp).connect(ga).connect(env);
        }
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.5);
        env.gain.setValueAtTime(vol, t + dur * 0.55);
        env.gain.setTargetAtTime(0, t + dur * 0.55, dur * 0.12);
        fin = t + dur + 0.2;
        break;
      }
      case 'campana': {
        // Campana grave inarmónica (FM 1:1.41) con un parcial alto que se apaga primero.
        const dec = 4 * largo + 1.5;
        const c = osc('sine', f), mo = osc('sine', f * 1.41), idx = gan(f * 2 * limitar(brillo, 0.3, 1.2));
        idx.gain.setTargetAtTime(f * 0.08, t, 0.7);
        mo.connect(idx).connect(c.frequency);
        const c2 = osc('sine', f * 2.76), g2 = gan(0.25);
        g2.gain.setTargetAtTime(0, t, 0.4);
        c.connect(env); c2.connect(g2).connect(env);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.008);
        env.gain.setTargetAtTime(0, t + 0.008, dec / 4.6);
        fin = t + dec + 0.1;
        break;
      }
      case 'golpe': {
        // El trago: un grave redondo que cae (sin ataque seco: un "uuum").
        const c = osc('sine', f * 1.5);
        c.frequency.setValueAtTime(f * 1.5, t);
        c.frequency.exponentialRampToValueAtTime(f * 0.75, t + 0.9);
        c.connect(env);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(vol, t + 0.06);
        env.gain.setTargetAtTime(0, t + 0.06, 0.35);
        fin = t + 2;
        break;
      }
      default: return;
    }
    for (const s of fuentes) { s.start(t); s.stop(fin); }
    this._activas++;
    this._notas++;
    const ultima = fuentes[0];
    ultima.onended = () => {
      this._activas = Math.max(0, this._activas - 1);
      for (const n of nodos) { try { n.disconnect(); } catch { /* nada */ } }
    };
  }

  // ── Voces continuas: las medusas respiran, los depredadores zumban ──

  _continuas(bichos, A, ahora) {
    const medusas = [], depred = [];
    for (const b of bichos) {
      if (!b.libre || b.id == null) continue;
      if (b.tipo === 'medusa') medusas.push(b);
      else if (b.tipo === 'depredador') depred.push(b);
    }
    // Las más grandes tienen voz (a lo sumo 4 medusas y 2 depredadores).
    medusas.sort((a, b) => num(b.tam, 0) - num(a.tam, 0));
    depred.sort((a, b) => num(b.tam, 0) - num(a.tam, 0));
    this._asignar(this._pads, medusas.slice(0, MAX_PAD), () => this._crearPad(), (v, b) => this._afinarPad(v, ahora, 0.01, b), ahora);
    this._asignar(this._zumbidos, depred.slice(0, MAX_ZUMBIDO), () => this._crearZumbido(), (v, b) => this._afinarZumbido(v, ahora, 0.01, b), ahora);
    const porId = new Map(bichos.map(b => [b.id, b]));
    const nMed = Math.max(1, Math.min(MAX_PAD, medusas.length));
    for (const v of this._pads) {
      const b = porId.get(v.dueno);
      if (!b || !b.libre) continue;
      const pulso = limitar(num(b.pulso, 0), 0, 1);
      const vida = limitar(num(b.vida, 1), 0, 1);
      const tam = limitar(num(b.tam, 0.1) / TAM_REF, 0.3, 1.2);
      v.pan.pan.setTargetAtTime(limitar(num(b.x, 0) / A, -1, 1) * 0.75, ahora, 0.25);
      // Respira con su latido: se abre y sube al contraerse.
      v.lp.frequency.setTargetAtTime((240 + 1100 * pulso) * this._brillo, ahora, 0.09);
      v.g.gain.setTargetAtTime(0.05 * vida * tam * (0.5 + 0.5 * pulso) / Math.sqrt(nMed), ahora, 0.12);
    }
    for (const v of this._zumbidos) {
      const b = porId.get(v.dueno);
      if (!b || !b.libre) continue;
      const vel = limitar(Math.hypot(num(b.vx, 0), num(b.vy, 0)) / VEL_REF, 0, 1.5);
      const vida = limitar(num(b.vida, 1), 0, 1);
      v.pan.pan.setTargetAtTime(limitar(num(b.x, 0) / A, -1, 1) * 0.6, ahora, 0.3);
      // Se abre cuando acelera (la embestida) o cuando se ilumina.
      const abre = limitar(vel * 0.8 + num(b.destello, 0) * 0.35, 0, 1.4);
      v.lp.frequency.setTargetAtTime(110 + 520 * abre, ahora, 0.15);
      v.g.gain.setTargetAtTime(0.04 * vida * (0.6 + 0.4 * abre), ahora, 0.2);
    }
  }

  // Reparte las voces de un grupo entre los bichos elegidos: una voz suelta se apaga (y se libera),
  // un bicho sin voz toma una libre (o una nueva, hasta el tope).
  _asignar(voces, elegidos, crear, afinar, ahora) {
    const ids = new Set(elegidos.map(b => b.id));
    for (const v of voces) {
      if (v.dueno != null && !ids.has(v.dueno)) {
        v.dueno = null;
        v.g.gain.cancelScheduledValues(ahora);
        v.g.gain.setTargetAtTime(0, ahora, 0.6);
        v.libreDesde = ahora;
      }
    }
    for (const b of elegidos) {
      if (voces.some(v => v.dueno === b.id)) continue;
      let v = voces.find(x => x.dueno == null && ahora - x.libreDesde > 2.5);
      if (!v) { v = crear(); voces.push(v); }
      v.dueno = b.id;
      afinar(v, b);
    }
    // Las que quedaron libres mucho rato se paran (no gastan nada).
    for (let i = voces.length - 1; i >= 0; i--) {
      if (voces[i].dueno == null && ahora - voces[i].libreDesde > 8) { pararContinua(voces[i]); voces.splice(i, 1); }
    }
  }

  _crearPad() {
    const ctx = this.ctx, t = ctx.currentTime;
    const o1 = new OscillatorNode(ctx, { type: 'triangle', frequency: 220 });
    const o2 = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 220, detune: 7 });
    const o3 = new OscillatorNode(ctx, { type: 'sine', frequency: 110 });
    const g2 = new GainNode(ctx, { gain: 0.35 }), g3 = new GainNode(ctx, { gain: 0.5 });
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 400, Q: 0.8 });
    const g = new GainNode(ctx, { gain: 0 });
    const pan = new StereoPannerNode(ctx, { pan: 0 });
    o1.connect(lp); o2.connect(g2).connect(lp); o3.connect(g3).connect(lp);
    lp.connect(g).connect(pan).connect(this._bus.pad);
    for (const o of [o1, o2, o3]) o.start(t);
    return { tipo: 'pad', fuentes: [o1, o2, o3], nodos: [o1, o2, o3, g2, g3, lp, g, pan], lp, g, pan, dueno: null, libreDesde: -1e9, nota: 64 };
  }

  _afinarPad(v, ahora, tau, b = null) {
    const E = ESPECIE.medusa;
    if (b) {
      const tam = limitar(num(b.tam, 0.1) / TAM_REF, 0, 1);
      // Cada medusa en una nota distinta del acorde (no dos en la misma).
      const usadas = new Set(this._pads.filter(p => p !== v && p.dueno != null).map(p => pc(p.nota)));
      const cand = this._notasEn(E.rango).filter(m => !usadas.has(pc(m)));
      const centro = E.rango[1] - (E.rango[1] - E.rango[0]) * (0.2 + 0.6 * tam);
      v.nota = cand.length ? cand.reduce((a, m) => (Math.abs(m - centro) < Math.abs(a - centro) ? m : a), cand[0]) : this._cerca(centro, E.rango);
    } else v.nota = this._cerca(v.nota, E.rango);
    const f = mtof(v.nota);
    v.fuentes[0].frequency.setTargetAtTime(f, ahora, tau);
    v.fuentes[1].frequency.setTargetAtTime(f, ahora, tau);
    v.fuentes[2].frequency.setTargetAtTime(f / 2, ahora, tau);
  }

  _crearZumbido() {
    const ctx = this.ctx, t = ctx.currentTime;
    const o1 = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 55 });
    const o2 = new OscillatorNode(ctx, { type: 'sine', frequency: 55 });
    const lfo = new OscillatorNode(ctx, { type: 'sine', frequency: azar(0.07, 0.13) });
    const lfoG = new GainNode(ctx, { gain: 9 });     // ±9 cents, lento: el zumbido "nada"
    lfo.connect(lfoG).connect(o1.detune);
    const g2 = new GainNode(ctx, { gain: 0.6 });
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 150, Q: 2.2 });
    const g = new GainNode(ctx, { gain: 0 });
    const pan = new StereoPannerNode(ctx, { pan: 0 });
    o1.connect(lp); o2.connect(g2).connect(lp);
    lp.connect(g).connect(pan).connect(this._bus.zumbido);
    for (const o of [o1, o2, lfo]) o.start(t);
    return { tipo: 'zumbido', fuentes: [o1, o2, lfo], nodos: [o1, o2, lfo, lfoG, g2, lp, g, pan], lp, g, pan, dueno: null, libreDesde: -1e9, nota: 38 };
  }

  _afinarZumbido(v, ahora, tau, b = null) {
    const bajo = this._bajo(ESPECIE.depredador.rango);
    // El segundo depredador, una quinta arriba.
    const i = this._zumbidos.filter(z => z.dueno != null).indexOf(v);
    v.nota = i === 1 ? bajo + 7 : bajo;
    const f = mtof(v.nota);
    v.fuentes[0].frequency.setTargetAtTime(f, ahora, tau);
    v.fuentes[1].frequency.setTargetAtTime(f, ahora, tau);
  }

  // ── El lecho: el grave del acorde y el agua ──

  _armarLecho(ahora) {
    const ctx = this.ctx;
    const g = new GainNode(ctx, { gain: 0 });
    g.connect(this._bus.lecho);
    // Grave: fundamental y quinta, senos, con un filtro que respira muy lento.
    const raiz = new OscillatorNode(ctx, { type: 'sine', frequency: 73.4 });
    const quinta = new OscillatorNode(ctx, { type: 'sine', frequency: 110 });
    const octava = new OscillatorNode(ctx, { type: 'triangle', frequency: 146.8 });
    const gq = new GainNode(ctx, { gain: 0.45 }), go = new GainNode(ctx, { gain: 0.12 });
    const lpG = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 420, Q: 0.5 });
    const grave = new GainNode(ctx, { gain: 0.016 });
    raiz.connect(lpG); quinta.connect(gq).connect(lpG); octava.connect(go).connect(lpG);
    lpG.connect(grave).connect(g);
    // Agua: ruido estéreo filtrado cuya banda y nivel se mueven solos (dos LFO lentos). (Sin el ruido
    // todavía armado —la escena 6 en el primer segundo—, un buffer mudo: el grave suena igual.)
    const agua = new AudioBufferSourceNode(ctx, { buffer: this._ruido ?? ctx.createBuffer(2, ctx.sampleRate, ctx.sampleRate), loop: true });
    const hpA = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 260, Q: 0.6 });
    const bp = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 700, Q: 0.7 });
    const ga = new GainNode(ctx, { gain: 0.028 });
    const lfoF = new OscillatorNode(ctx, { type: 'sine', frequency: 0.031 }), lfoFG = new GainNode(ctx, { gain: 300 });
    const lfoA = new OscillatorNode(ctx, { type: 'sine', frequency: 0.053 }), lfoAG = new GainNode(ctx, { gain: 0.012 });
    lfoF.connect(lfoFG).connect(bp.frequency);
    lfoA.connect(lfoAG).connect(ga.gain);
    agua.connect(hpA).connect(bp).connect(ga).connect(g);
    const fuentes = [raiz, quinta, octava, agua, lfoF, lfoA];
    for (const s of fuentes) s.start(ahora);
    this._lecho = { g, raiz, quinta, octava, fuentes };
    this._afinarLecho(ahora, 0.01);
    g.gain.setTargetAtTime(1, ahora, 1.2);
  }

  _afinarLecho(ahora, tau) {
    const L = this._lecho;
    const m = this._bajo([38, 49]);
    L.raiz.frequency.setTargetAtTime(mtof(m), ahora, tau);
    L.quinta.frequency.setTargetAtTime(mtof(m + 7), ahora, tau);
    L.octava.frequency.setTargetAtTime(mtof(m + 12), ahora, tau);
  }

  // Con más bichos el lecho baja un poco (deja lugar); con el mar vacío queda presente.
  _lechoSigue(bichos, ahora) {
    if (!this._lecho) return;
    let n = 0;
    for (const b of bichos) if (b.libre && b.tipo !== 'plancton') n++;
    this._lecho.g.gain.setTargetAtTime(1 - 0.35 * limitar(n / 10, 0, 1), ahora, 2);
  }
}

function pararContinua(v) {
  const t = v.g.context.currentTime;
  try { v.g.gain.cancelScheduledValues(t); v.g.gain.setTargetAtTime(0, t, 0.05); } catch { /* nada */ }
  for (const s of v.fuentes) { try { s.stop(t + 0.4); } catch { /* nada */ } }
  v.fuentes[0].onended = () => { for (const n of v.nodos) { try { n.disconnect(); } catch { /* nada */ } } };
}

// Ruido estéreo "rosado-marrón" (un polo) para el agua y el aire del soplo. `pausa` cede el hilo.
async function bufferRuido(ctx, seg, pausa) {
  const n = Math.round(seg * ctx.sampleRate);
  const b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let y = 0, p = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 4095) === 0) await pausa();
      const w = Math.random() * 2 - 1;
      y = 0.97 * y + 0.03 * w * 6;
      p = 0.5 * p + 0.5 * w;
      d[i] = 0.75 * y + 0.25 * p;
    }
    // Bucle sin clic: los últimos 50 ms se funden con los primeros.
    const f = Math.round(0.05 * ctx.sampleRate);
    for (let i = 0; i < f; i++) { const a = i / f; d[n - f + i] = d[n - f + i] * (1 - a) + d[i] * a; }
    let pico = 0;
    for (let i = 0; i < n; i++) pico = Math.max(pico, Math.abs(d[i]));
    if (pico > 0) for (let i = 0; i < n; i++) d[i] *= 0.9 / pico;
  }
  return b;
}

// Respuesta de la reverb: ruido estéreo que decae (T60 ≈ seg·0.85) y se oscurece con el tiempo.
async function respuestaReverb(ctx, seg, pausa) {
  const sr = ctx.sampleRate, n = Math.round(seg * sr);
  const b = ctx.createBuffer(2, n, sr);
  const t60 = seg * 0.85;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let y = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 4095) === 0) await pausa();
      const t = i / sr;
      const env = Math.exp((-6.9 * t) / t60) * Math.min(1, t / 0.012);
      // El filtro de un polo se cierra con el tiempo: la cola es más oscura que el principio.
      const k = 0.15 + 0.8 * Math.min(1, t / seg);
      y = k * y + (1 - k) * (Math.random() * 2 - 1);
      d[i] = y * env;
    }
  }
  return b;
}
