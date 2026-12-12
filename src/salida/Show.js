import { ESCENAS, IDS_ESCENA } from '../comun/config.js';
import { Caminante } from './Caminante.js';
import { esLocal, urlDeLocal } from '../comun/archivosLocales.js';
import { SIN_SERVIDOR } from '../comun/modo.js';

// LA MÁQUINA DE ESCENAS. Es la única que sabe del show: recibe los comandos de la botonera, mira lo
// que ven las cámaras y decide qué se ve (arma `ev` para Render cada cuadro) y qué suena.
//
//   0 Negro       fundido a negro, grave a 0, llamada cerrada.
//   1 Horizontal  capa 'horizontal' (blanco y negro). La altura de la línea mueve el filtro del grave.
//   2 Persona 1   capa nueva = elemento de la escena 2 a la izquierda de la COSTURA, que sigue a quien
//                 camina (Caminante). El filtro del grave se abre a medida que avanza.
//   3 Persona 2   igual con el elemento de la escena 3, encima del de la 2.
//   4a Saltos     fondo = último elemento; salto a la izquierda = bombo, a la derecha = snare; cada
//                 golpe abre una ranura donde asoma otro elemento.
//   4b Llamada    se abre la ventana de la llamada; la mano de quien llama suena como shaker. Los
//                 saltos siguen (config saltos.en4b).
//
// Reglas de cambio de escena:
//   · Si se pide una escena mientras una costura está a medio camino (2 o 3 sin terminar), la
//     costura primero termina de cruzar rápido (0.6 s) y recién ahí se entra a la nueva.
//   · Volver a apretar la escena en la que ya se está no hace nada (salvo 0): un doble toque sin
//     querer en vivo no reinicia una persona a mitad de camino.
//   · Ir a 1 desde cualquier escena que no sea 0 pasa por un negro corto.

const FUERA_IZQ = -0.08;
const FUERA_DER = 1.08;
// La línea con lado: +1 = la persona entró por la izquierda (lo nuevo a su izquierda, cruza hacia la
// derecha); −1 = entró por la derecha. 0 = todavía no hay nadie (la línea espera afuera).
const inicioDe = lado => (lado < 0 ? FUERA_DER : FUERA_IZQ);
const finDe = lado => (lado < 0 ? FUERA_IZQ : FUERA_DER);
const progresoDe = (x, lado) => (lado < 0 ? 1 - x : x);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const suave = x => x * x * (3 - 2 * x);
const NOMBRE = Object.fromEntries(ESCENAS.map(e => [e.id, e.nombre]));

// Un número que va hacia un objetivo en un tiempo dado, con curva suave.
class Valor {
  constructor(v = 0) { this.v = v; this.desde = v; this.hacia = v; this.dur = 0; this.t = 0; }
  a(hacia, seg = 0) {
    if (!(seg > 0)) { this.v = this.desde = this.hacia = hacia; this.dur = 0; return; }
    if (hacia === this.hacia && (this.dur > 0 || this.v === hacia)) return;   // ya va (o ya está) ahí
    this.desde = this.v; this.hacia = hacia; this.dur = seg; this.t = 0;
  }
  update(dt) {
    if (this.dur > 0) {
      this.t += dt;
      const k = clamp(this.t / this.dur);
      this.v = this.desde + (this.hacia - this.desde) * suave(k);
      if (k >= 1) this.dur = 0;
    }
    return this.v;
  }
}

export class Show {
  constructor({ render, audio, esc, llamada, manos, enlace, config }) {
    this.render = render; this.audio = audio; this.esc = esc;
    this.llamada = llamada; this.manos = manos; this.enlace = enlace;
    this.cfg = config;
    this.t = 0;
    this.escena = '0';
    this.escenaT0 = 0;
    this.base = 'negro';
    this.nuevo = null;
    this.costura = this._costuraQuieta();
    this.caminante = new Caminante();
    this.caminanteId = null;
    this.pendiente = null;
    this.programados = [];
    this.fundido = new Valor(1);
    this.abre = new Valor(0);
    this.llamadaAbierta = false;
    this.ringOn = false;
    this.destello = 0;
    this.destelloLlamada = 0;
    this.golpes = [];
    this.energia = [0, 0, 0, 0];
    this.altura = cfgNum(config?.horizontal?.altura, 0.5);
    this.alturaManual = this.altura;
    this.alturaForzada = false;     // un movimiento del fader de altura mientras la config dice 'auto'
    this.corte = 0.3;
    this.controles = 0;
    this.videoActual = null;
    this.marcas = { estado: 0, vision: 0, mini: 0, miniLl: 0, shaker: 0 };
    this.lienzoLl = null;
    this.elementosCargados = [];
    if (config) this.setConfig(config);
  }

  // ── Configuración ──────────────────────────────────────────────────────────────────────────
  setConfig(cfg) {
    // La sala reparte la config completa ante CUALQUIER ajuste: la altura manual (fader movido con la
    // config en 'auto') sólo se suelta cuando el modo cambia de verdad.
    const modoAntes = this._modoAltura;
    this._modoAltura = cfg.horizontal.modo;
    if (modoAntes !== undefined && modoAntes !== cfg.horizontal.modo) {
      this.alturaForzada = false;
      if (cfg.horizontal.modo === 'manual') this.alturaManual = this.altura;   // sin salto
    }
    this.cfg = cfg;
    try { this.render.setEscala(cfg.render.escala); } catch (e) { console.warn('[show] escala', e); }
    cfg.elementos.forEach((el, i) => {
      const clave = `${el.nombre}|${el.archivo}`;
      if (this.elementosCargados[i] === clave) return;
      this.elementosCargados[i] = clave;
      // Un archivo cargado en el navegador (modo sin servidor) se pasa como blob:.
      const archivo = esLocal(el.archivo) ? urlDeLocal(el.archivo).then(u => u ?? el.archivo) : Promise.resolve(el.archivo);
      archivo
        .then(a => { if (this.elementosCargados[i] === clave) return this.render.cargarElemento(i, { nombre: el.nombre, archivo: a }); })
        .catch(e => console.warn('[show] elemento', i, e));
    });
    for (const m of [this.audio, this.esc, this.llamada, this.manos]) {
      try { m?.setConfig?.(cfg); } catch (e) { console.warn('[show] setConfig', e); }
    }
  }

  // ── Comandos de la botonera ────────────────────────────────────────────────────────────────
  comando(m) {
    if (m.t === 'escena') { this.entrar(String(m.id)); return; }
    if (m.t !== 'accion') return;
    const c = this.costura;
    const enCurso = this.nuevo && !c.completa;
    switch (m.a) {
      case 'barrido':
        if (!enCurso) { this.evento('aviso', 'No hay una línea cruzando'); break; }
        if (!c.lado) { c.lado = 1; c.x = inicioDe(1); }
        c.modo = 'barrido'; c.bDesde = c.x; c.bT = 0;
        c.bDur = Math.max(0.6, this.cfg.costura.barridoSeg * Math.abs(finDe(c.lado) - c.bDesde) / (FUERA_DER - FUERA_IZQ));
        this.evento('aviso', 'Barrido automático');
        break;
      case 'completar':
        if (!enCurso) { this.evento('aviso', 'No hay una línea cruzando'); break; }
        this.completar(1.0);
        break;
      case 'costura':
        if (!enCurso) { this.evento('aviso', 'No hay una línea cruzando'); break; }
        if (!Number.isFinite(m.x) || c.modo === 'completando') break;   // completando dura < 1 s
        // El fader va de izquierda a derecha de la pantalla: sin persona todavía, lo nuevo entra por la izquierda.
        if (!c.lado) { c.lado = 1; c.x = inicioDe(1); }
        c.modo = 'manual'; c.manualX = clamp(m.x, FUERA_IZQ, FUERA_DER);
        break;
      case 'seguir':
        if (enCurso && c.modo !== 'persona' && c.modo !== 'completando') { c.modo = 'persona'; this.caminante.reiniciar(); }
        break;
      case 'golpe':
        if (m.s === 'bombo' || m.s === 'snare') this.golpe(m.s, this._xManual(m.s), 0.9, true);
        else if (m.s === 'shaker') this.golpeShaker(0.85, null, true);
        break;
      case 'ring': this.ring(!!m.on); break;
      case 'atender':
        if (this.escena === '4b') this.abrirLlamada(); else this.entrar('4b');
        break;
      case 'colgar': this.cerrarLlamada(); break;
      case 'altura':
        if (m.auto) { this.alturaForzada = false; break; }
        if (!Number.isFinite(m.v)) break;
        this.alturaManual = clamp(m.v);
        if (this.cfg.horizontal.modo !== 'manual') this.alturaForzada = true;
        break;
      case 'audio': this.audio.reanudar?.(); break;
      case 'recargar': this._recargar(); break;
      default: break;
    }
  }

  // ── Escenas ────────────────────────────────────────────────────────────────────────────────
  entrar(id) {
    if (!IDS_ESCENA.includes(id)) return;
    this.tocado = true;
    // Después de COLGAR, el botón 4B vuelve a abrir la llamada.
    if (id === '4b' && this.escena === '4b' && !this.pendiente && !this.llamadaAbierta) { this.abrirLlamada(); return; }
    if (id === this.escena && id !== '0' && !this.pendiente) { this.evento('aviso', `Ya está en ${id} · ${NOMBRE[id]}`); return; }
    // Lo programado por la escena anterior (el negro corto de ir a 1) no puede pisar a esta.
    this.programados.length = 0;
    // Desde NEGRO, una costura que quedó a medio camino se descarta (no se completa a ciegas): la
    // escena que se pide arranca limpia sobre el fondo que había.
    if (this.escena === '0' && this.nuevo && !this.costura.completa) {
      this.nuevo = null;
      this.costura = this._costuraQuieta();
      this.caminanteId = null;
    }
    // Una costura a medio camino termina de cruzar antes de pasar a otra escena que la necesita terminada.
    if (this.nuevo && !this.costura.completa && ['2', '3', '4a', '4b'].includes(id)) {
      this.pendiente = id;
      this.completar(0.6);
      return;
    }
    this.pendiente = null;
    this.escena = id;
    this.escenaT0 = this.t;
    this.evento('escena', `Escena ${id} · ${NOMBRE[id]}`);
    const nivelGrave = cfgNum(this.cfg.escenas.grave[id], 0);

    switch (id) {
      case '0':
        this.fundido.a(1, 1.5);
        this.audio.grave?.objetivo(0, 2);
        this.cerrarLlamada();
        this.ring(false);
        break;
      case '1': {
        const poner = () => { this.base = 'horizontal'; this.nuevo = null; this.costura = this._costuraQuieta(); };
        if (this.fundido.v > 0.97) { poner(); this.fundido.a(0, 2.5); }
        else this._conFundido(poner);
        this.audio.grave?.objetivo(nivelGrave, 4);
        this.cerrarLlamada();
        break;
      }
      case '2':
      case '3': {
        const el = id === '2' ? this.cfg.escenas.e2.elemento : this.cfg.escenas.e3.elemento;
        this.nuevo = `e${clamp(Math.round(cfgNum(el, 0)), 0, 3)}`;
        // Repetir una escena (2 → 0 → 2, 3 → 4a → 3) no puede desplegar el elemento sobre sí mismo:
        // se despliega sobre lo que había antes de esa escena.
        if (this.base === this.nuevo) {
          const previa = id === '3' ? `e${clamp(Math.round(cfgNum(this.cfg.escenas.e2.elemento, 0)), 0, 3)}` : 'horizontal';
          this.base = previa !== this.nuevo ? previa : 'horizontal';
        }
        this.costura = { x: FUERA_IZQ, lado: 0, modo: 'persona', completa: false, manualX: FUERA_IZQ, perdidoT: 0 };
        this.caminante.reiniciar();
        this.caminanteId = null;
        this.fundido.a(0, 1.2);
        this.audio.grave?.objetivo(nivelGrave, 3);
        this.cerrarLlamada();
        break;
      }
      case '4a':
        this.fundido.a(0, 1.0);
        this.audio.grave?.objetivo(nivelGrave, 3);
        this.cerrarLlamada();
        break;
      case '4b':
        this.fundido.a(0, 1.0);
        this.audio.grave?.objetivo(nivelGrave, 3);
        this.abrirLlamada();
        break;
      default: break;
    }
  }

  completar(seg) {
    const c = this.costura;
    if (!this.nuevo || c.completa) return;
    if (c.modo === 'completando' && c.cDur <= seg) return;
    if (!c.lado) { c.lado = 1; c.x = inicioDe(1); }
    c.modo = 'completando';
    c.cDesde = c.x;
    c.cT = 0;
    c.cDur = Math.max(0.2, seg * Math.abs(finDe(c.lado) - c.cDesde) / (FUERA_DER - 0.5));
  }

  _terminarCostura() {
    // La capa nueva pasa a ser el fondo: el estado queda simple (una sola capa, sin costura).
    this.base = this.nuevo ?? this.base;
    this.nuevo = null;
    this.costura = this._costuraQuieta();
    this.caminanteId = null;
    if (this.pendiente) { const p = this.pendiente; this.pendiente = null; this.entrar(p); }
  }

  _costuraQuieta() { return { x: FUERA_DER, lado: 1, modo: 'quieta', completa: true, manualX: FUERA_DER, perdidoT: 0 }; }

  _conFundido(fn) {
    this.fundido.a(1, 0.35);
    this._programar(0.37, () => { fn(); this.fundido.a(0, 0.9); });
  }

  _programar(seg, fn) { this.programados.push({ en: this.t + seg, fn }); }

  // ── Llamada ────────────────────────────────────────────────────────────────────────────────
  abrirLlamada() {
    this.llamadaAbierta = true;
    this.ring(false);
    // Se abre de verdad cuando hay video (ver update): mientras tanto late una línea en el centro.
    if (this.llamada.video) this.abre.a(1, 1.4);
    this.evento('aviso', this.llamada.video ? 'Llamada abierta' : 'Llamada: esperando video…');
  }

  cerrarLlamada() {
    if (!this.llamadaAbierta && this.abre.v < 0.001) return;
    this.llamadaAbierta = false;
    this.abre.a(0, 0.8);
  }

  ring(on) {
    if (on === this.ringOn) return;
    this.ringOn = on;
    this.audio.ring?.(on);
    this.evento('aviso', on ? 'Llamada entrante (ring)' : 'Ring apagado');
  }

  // ── Golpes ─────────────────────────────────────────────────────────────────────────────────
  salto(ev) {
    const cfg = this.cfg.saltos;
    const vale = cfg.activo && (this.escena === '4a' || (this.escena === '4b' && cfg.en4b));
    if (!vale) return;
    if (ev.lado !== 'bombo' && ev.lado !== 'snare') return;
    this.golpe(ev.lado, clamp(cfgNum(ev.xPantalla, ev.lado === 'bombo' ? 0.25 : 0.75), 0.03, 0.97), clamp(cfgNum(ev.fuerza, 0.8), 0.35, 1), false, ev.id);
  }

  golpe(tipo, x, fuerza, manual = false, id = null) {
    this.audio.golpe?.(tipo, fuerza);
    // BANG: la pantalla se invierte un instante (un solo disparo de estrobo).
    const flash = Math.max(0, cfgNum(this.cfg.saltos.flashMs, 90)) / 1000;
    if (flash > 0) this.invertirHasta = this.t + flash;
    // Opcional (saltos.ranura): además, la ranura con otro elemento (el efecto anterior).
    if (this.cfg.saltos.ranura) {
      const capaIdx = clamp(Math.round(cfgNum(this.cfg.escenas.e4a[tipo], tipo === 'bombo' ? 2 : 3)), 0, 3);
      this.golpes.push({ x, t0: this.t, fuerza, capa: `e${capaIdx}`, tipo });
      if (this.golpes.length > 6) this.golpes.shift();
    }
    this.evento(tipo, `${tipo === 'bombo' ? 'BOMBO' : 'SNARE'}${manual ? ' (manual)' : ` · persona ${id ?? '?'}`}`, { x, fuerza });
  }

  golpeMano({ fuerza = 0.7, x, y } = {}) {
    if (!this._shakerVale()) return;
    this.golpeShaker(clamp(fuerza, 0.2, 1), Number.isFinite(x) ? { x, y } : null, false);
  }

  golpeShaker(fuerza, mano, manual) {
    this.audio.golpe?.('shaker', fuerza);
    this.destelloLlamada = Math.max(this.destelloLlamada, 0.25 + 0.6 * fuerza);
    const p = mano ? this._manoAPantalla(mano.x, mano.y) : this._centroLlamada();
    void p;   // (sin chispas: nada de brillos; el borde de la ventana marca el golpe)
    // A la botonera, como mucho ~8 por segundo (un shaker rápido manda muchos).
    if (manual || this.t - this.marcas.shaker > 0.12) {
      this.marcas.shaker = this.t;
      this.evento('shaker', manual ? 'SHAKER (manual)' : 'SHAKER · mano', { fuerza });
    }
  }

  _shakerVale() {
    return this.cfg.shaker.activo && this.escena === '4b' && this.llamadaAbierta && this.abre.v > 0.5;
  }

  // x de pantalla para un golpe manual: la persona de ese lado si hay una, si no el centro del lado.
  _xManual(tipo) {
    const div = this.cfg.saltos.division;
    const izq = (tipo === 'bombo') !== this.cfg.saltos.invertir;
    const lado = (this.esc.personas ?? []).filter(p => Number.isFinite(p.xPantalla) && (izq ? p.xPantalla < div : p.xPantalla >= div));
    if (lado.length) return clamp(lado[0].xPantalla, 0.03, 0.97);
    return izq ? div / 2 : (1 + div) / 2;
  }

  _manoAPantalla(x, y) {
    const r = this.render.rectLlamada;
    if (!r) return null;
    const { l, r: rr, t, b } = this.cfg.llamada.recorte;
    let u = (x - l) / Math.max(0.05, 1 - l - rr);
    const v = (y - t) / Math.max(0.05, 1 - t - b);
    if (this.cfg.llamada.espejo) u = 1 - u;
    if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) return null;
    return { x: r.x0 + clamp(u) * (r.x1 - r.x0), y: r.y0 + clamp(v) * (r.y1 - r.y0) };
  }

  _centroLlamada() {
    const r = this.render.rectLlamada;
    return r ? { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 } : { x: 0.5, y: 0.5 };
  }

  // ── Restaurar (la salida se recargó en medio del show) ─────────────────────────────────────
  restaurar(p) {
    if (!p || !IDS_ESCENA.includes(p.escena)) return;
    const capa = v => (v === 'negro' || v === 'horizontal' || /^e[0-3]$/.test(v ?? '') ? v : null);
    this.escena = p.escena;
    this.escenaT0 = this.t;
    this.base = capa(p.base) ?? 'negro';
    this.nuevo = capa(p.nuevo);
    if (this.nuevo && !p.completa) {
      const x = clamp(cfgNum(p.costuraX, FUERA_IZQ), FUERA_IZQ, FUERA_DER);
      const lado = p.lado === -1 || p.lado === 1 ? p.lado : 0;
      this.costura = { x: lado ? x : FUERA_IZQ, lado, modo: 'persona', completa: false, manualX: x, perdidoT: 0 };
      // Si estaba terminando sola (barrido, completar, o yendo a otra escena), que termine.
      if (IDS_ESCENA.includes(p.pendiente)) this.pendiente = p.pendiente;
      if (this.pendiente || p.modo === 'barrido' || p.modo === 'completando') this.completar(0.8);
    } else {
      if (this.nuevo) this.base = this.nuevo;
      this.nuevo = null;
      this.costura = this._costuraQuieta();
    }
    this.fundido.a(p.escena === '0' ? 1 : 0, 0);
    this.audio.grave?.objetivo(cfgNum(this.cfg.escenas.grave[p.escena], 0), 1.5);
    this.llamadaAbierta = !!p.llamadaAbierta && p.escena === '4b';
    if (this.llamadaAbierta && this.llamada.video) this.abre.a(1, 0);
    this.evento('aviso', `Salida recargada: retomo la escena ${p.escena}`);
  }

  // ── Cuadro ─────────────────────────────────────────────────────────────────────────────────
  update(dt) {
    this.t += dt;
    const t = this.t;
    const cfg = this.cfg;

    for (const p of this.programados.filter(x => x.en <= t)) { try { p.fn(); } catch (e) { console.error(e); } }
    this.programados = this.programados.filter(x => x.en > t);

    this.fundido.update(dt);
    this._actualizarCostura(dt);

    // Horizontal: deriva lenta (suma de dos senos) o el fader.
    const manual = cfg.horizontal.modo === 'manual' || this.alturaForzada;
    const f = Math.max(0.001, cfg.horizontal.velocidad);
    const auto = 0.5 + 0.33 * (0.62 * Math.sin(t * 2 * Math.PI * f * 0.5) + 0.38 * Math.sin(t * 2 * Math.PI * f * 1.13 + 1.3));
    const objAltura = manual ? this.alturaManual : auto;
    this.altura += (objAltura - this.altura) * (1 - Math.exp(-dt / 0.3));

    // Grave: el filtro sigue a la horizontal; en 2 y 3 se abre a medida que la persona avanza.
    let objCorte = this.altura;
    const avance = this.nuevo ? (this.costura.lado ? clamp(progresoDe(this.costura.x, this.costura.lado)) : 0) : 1;
    if (this.escena === '2') objCorte = this.altura + (1 - this.altura) * avance;
    else if (this.escena === '3') objCorte = 0.55 + 0.45 * avance;
    else if (this.escena === '4a' || this.escena === '4b') objCorte = 1;
    this.corte += (objCorte - this.corte) * (1 - Math.exp(-dt / 0.6));
    this.audio.grave?.corte(this.corte);

    // Llamada: si se pidió abrir y llegó el video, se abre; si el video se cae, se cierra la ventana.
    const video = this.llamada.video;
    if (video !== this.videoActual) {
      this.videoActual = video;
      this.render.setVideoLlamada(video);
    }
    // Las manos se buscan sólo cuando sirven (4b, el ring, o en negro para probar antes de empezar):
    // MediaPipe comparte la GPU con YOLO y el render, y en 2/3/4a la detección de personas es lo que importa.
    if (video && (this.escena === '4b' || this.escena === '0' || this.ringOn || this.llamadaAbierta)) {
      this.manos.procesar?.(video, performance.now());
    }
    if (this.llamadaAbierta && video) this.abre.a(1, 1.4);
    else if (!video && this.abre.hacia > 0) this.abre.a(0, 0.5);
    this.abre.update(dt);
    const pulso = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.1);
    const ringVis = this.ringOn ? 0.45 + 0.55 * pulso * pulso
      : (this.llamadaAbierta && !video ? 0.25 + 0.3 * pulso : 0);
    this.audio.sonajero?.(this._shakerVale() ? (this.manos.sonajero ?? 0) : 0);

    // Caídas.
    this.destello = Math.max(0, this.destello - dt * 4);
    this.destelloLlamada = Math.max(0, this.destelloLlamada - dt * 3);
    for (let i = 0; i < 4; i++) this.energia[i] *= Math.exp(-dt * 3);
    this.golpes = this.golpes.filter(g => t - g.t0 < 1.0);

    const c = this.costura;
    const ev = {
      t,
      fundido: this.fundido.v,
      base: this.base,
      nuevo: this.nuevo,
      costura: {
        x: c.x, lado: c.lado || 1, alfa: this.nuevo ? 1 : 0,
        amplitud: cfg.costura.amplitud, ancho: cfg.costura.ancho, desplazamiento: cfg.costura.desplazamiento,
        fusion: cfg.costura.fusion, linea: cfg.costura.linea, grosor: cfg.costura.grosor,
      },
      horizontal: { altura: this.altura, grosor: cfg.horizontal.grosor, estilo: cfg.horizontal.estilo, pulso: this.audio.grave?.nivelActual ?? 0 },
      golpes: this.golpes.map(g => ({ x: g.x, edad: t - g.t0, fuerza: g.fuerza, capa: g.capa, tipo: g.tipo })),
      llamada: (this.abre.v > 0.001 || ringVis > 0.001) ? {
        abre: this.abre.v, ring: ringVis, alto: cfg.llamada.alto, cy: cfg.llamada.cy,
        recorte: cfg.llamada.recorte, espejo: cfg.llamada.espejo, destello: this.destelloLlamada,
      } : null,
      destello: this.destello,
      invertir: this.t < (this.invertirHasta ?? -1) ? 1 : 0,
      grano: cfg.render.grano,
      energia: this.energia,
    };
    this.render.dibujar(ev);
    this._publicar();
  }

  _actualizarCostura(dt) {
    const c = this.costura;
    const cfg = this.cfg.costura;
    if (!this.nuevo || c.completa) return;
    // En NEGRO la línea no sigue a nadie ni se completa sola (salvo que se haya pedido otra escena).
    if (this.escena === '0' && !this.pendiente) return;
    switch (c.modo) {
      case 'persona': {
        const p = this.caminante.elegir(this.esc.personas, c, this.t);
        const traspaso = p != null && this.caminanteId != null && p.id !== this.caminanteId;
        this.caminanteId = p?.id ?? null;
        if (p) {
          c.perdidoT = 0;
          // La primera persona define el lado: entró por la izquierda → lo nuevo se despliega a su
          // izquierda; por la derecha → a su derecha.
          if (!c.lado) { c.lado = p.xPantalla < 0.5 ? 1 : -1; c.x = inicioDe(c.lado); }
          // La línea va donde está la persona (y vuelve si ella vuelve). desfase > 0 = adelante de
          // ella en el sentido en que entró.
          let obj = p.xPantalla + cfg.desfase * c.lado;
          if (cfg.soloAvanza) obj = c.lado > 0 ? Math.max(obj, c.x) : Math.min(obj, c.x);
          obj = clamp(obj, FUERA_IZQ, FUERA_DER);
          const k = 1 - Math.exp(-dt / Math.max(0.01, cfg.suavizado));
          const tope = Math.max(0.05, cfg.velocidadMax) * dt;
          c.x += clamp((obj - c.x) * k, -tope, tope);
          // Llegó al otro borde de la pantalla: la línea termina de cruzar.
          if (!traspaso && progresoDe(p.xPantalla, c.lado) >= 1.0) this.completar(0.5);
        } else if (c.lado) {
          c.perdidoT += dt;
          const prog = progresoDe(c.x, c.lado);
          // Se perdió a quien caminaba cerca del otro lado: salió de cuadro, terminó de cruzar.
          if (prog >= cfg.completarDesde && c.perdidoT > 0.7) this.completar(0.6);
          // Volvió a salir por donde entró: la línea vuelve afuera y espera a quien entre (por cualquier lado).
          else if (prog <= 0.12 && c.perdidoT > 1.0) { c.x = FUERA_IZQ; c.lado = 0; this.caminante.reiniciar(); }
        }
        break;
      }
      case 'manual': {
        c.x += (c.manualX - c.x) * (1 - Math.exp(-dt / 0.08));
        if (progresoDe(c.manualX, c.lado || 1) >= 1.0 && progresoDe(c.x, c.lado || 1) > 0.98) this.completar(0.4);
        break;
      }
      case 'barrido': {
        c.bT += dt;
        const k = clamp(c.bT / c.bDur);
        c.x = c.bDesde + (finDe(c.lado) - c.bDesde) * suave(k);
        if (k >= 1) this._terminarCostura();
        break;
      }
      case 'completando': {
        c.cT += dt;
        const k = clamp(c.cT / c.cDur);
        c.x = c.cDesde + (finDe(c.lado) - c.cDesde) * (1 - (1 - k) * (1 - k));
        if (k >= 1) this._terminarCostura();
        break;
      }
      default: break;
    }
  }

  // ── Hacia la botonera ──────────────────────────────────────────────────────────────────────
  setControles(n) { this.controles = n; }

  evento(tipo, texto, extra = {}) {
    // El mismo aviso (p. ej. el fader MANUAL sin línea cruzando, ~10 por segundo) como mucho cada 2 s.
    // Los golpes no se limitan: hacen destellar los pads.
    if (tipo === 'aviso') {
      this._avisos ??= new Map();
      if (this.t - (this._avisos.get(texto) ?? -9) < 2) return;
      this._avisos.set(texto, this.t);
    }
    this.enlace?.enviar({ t: 'evento', tipo, texto, ...extra });
  }

  // RECARGAR desde la botonera. Sin servidor (GitHub Pages) sólo si hay internet: si no, la página no
  // volvería a bajar y quedaría el cartel de "sin conexión" de Chrome en la pantalla.
  _recargar() {
    if (!SIN_SERVIDOR) { setTimeout(() => location.reload(), 150); return; }
    fetch(new URL('./', document.baseURI), { method: 'HEAD', cache: 'no-store' })
      .then(r => { if (r.ok) location.reload(); else throw new Error(`HTTP ${r.status}`); })
      .catch(() => this.evento('aviso', 'Sin internet: en modo sin servidor la salida no se puede recargar (no se volvería a bajar)'));
  }

  persistente() {
    return {
      escena: this.escena, base: this.base, nuevo: this.nuevo,
      costuraX: this.costura.x, completa: this.costura.completa, llamadaAbierta: this.llamadaAbierta,
      modo: this.costura.modo, pendiente: this.pendiente, lado: this.costura.lado,
    };
  }

  _publicar() {
    const t = this.t;
    const m = this.marcas;
    if (t - m.estado >= 0.1) { m.estado = t; this.enlace?.enviar(this.estado()); }
    if (this.controles <= 0) return;
    if (t - m.vision >= 1 / 30) { m.vision = t; this.enlace?.enviar(this.vision()); }
    if (t - m.mini >= 1 / 15) {
      m.mini = t;
      const img = this.esc.miniatura?.(320);
      if (img) this.enlace?.enviar({ t: 'miniatura', img });
    }
    if (t - m.miniLl >= 0.5 && this.llamada.video) {
      m.miniLl = t;
      const img = this._miniaturaLlamada();
      if (img) this.enlace?.enviar({ t: 'miniatura-llamada', img });
    }
  }

  estado() {
    const c = this.costura;
    const a = this.audio;
    const ll = this.llamada.estado ?? {};
    return {
      t: 'estado',
      escena: this.escena, escenaSeg: this.t - this.escenaT0,
      pendiente: this.pendiente,
      costura: { x: c.x, lado: c.lado ?? 0, modo: c.modo, caminante: this.caminanteId, completa: c.completa },
      base: this.base, nuevo: this.nuevo,
      horizontal: { altura: this.altura, modo: (this.cfg.horizontal.modo === 'manual' || this.alturaForzada) ? 'manual' : 'auto' },
      grave: { nivel: clamp((a.grave?.nivel ?? 0) * this.cfg.audio.grave * this.cfg.audio.master), corte: this.corte },
      audio: { estado: a.estado, salidaId: a.salidaId ?? this.cfg.audio.salidaId, error: a.error ?? null },
      camara: { ...(this.esc.estado ?? {}) },
      personas: (this.esc.personas ?? []).length,
      llamada: { ...ll, abierta: this.llamadaAbierta, ring: this.ringOn },
      manos: { ...(this.manos.estado ?? {}), n: (this.manos.manos ?? []).length, sonajero: this.manos.sonajero ?? 0 },
      render: {
        fps: this.fps ?? 0, ms: this.render.ms ?? 0, ancho: this.render.ancho, alto: this.render.alto,
        elementos: this.render.estadoElementos ?? [],
        perdido: !!this.render.perdido, error: this.render.error ?? null, errores: this.render.errores ?? 0,
      },
      persistente: this.persistente(),
    };
  }

  vision() {
    const r3 = v => Math.round(v * 1000) / 1000;
    const caja = b => ({ x0: r3(b.x0), y0: r3(b.y0), x1: r3(b.x1), y1: r3(b.y1) });
    const est = this.esc.estado ?? {};
    return {
      t: 'vision',
      w: est.ancho ?? 0, h: est.alto ?? 0,
      personas: (this.esc.personas ?? []).map(p => ({
        // Sólo lo que hace falta: la caja y la x (sin esqueleto: más liviano).
        id: p.id, caja: caja(p.caja), kp: null,
        xPantalla: r3(p.xPantalla), enAire: !!p.enAire, elevacion: r3(p.elevacion ?? 0),
        caminante: p.id === this.caminanteId,
      })),
      manos: (this.manos.manos ?? []).map(h => ({ x: r3(h.x), y: r3(h.y) })),
    };
  }

  _miniaturaLlamada() {
    const v = this.llamada.video;
    if (!v || !v.videoWidth) return null;
    if (!this.lienzoLl) this.lienzoLl = document.createElement('canvas');
    const w = 240, h = Math.max(1, Math.round(w * v.videoHeight / v.videoWidth));
    const cv = this.lienzoLl;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    try {
      cv.getContext('2d').drawImage(v, 0, 0, w, h);
      return cv.toDataURL('image/jpeg', 0.6);
    } catch { return null; }
  }
}

function cfgNum(v, def) { return Number.isFinite(v) ? v : def; }
