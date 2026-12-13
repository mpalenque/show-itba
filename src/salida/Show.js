import { ESCENAS, IDS_ESCENA } from '../comun/config.js';
import { Territorios } from './Territorios.js';
import { esLocal, urlDeLocal } from '../comun/archivosLocales.js';
import { SIN_SERVIDOR } from '../comun/modo.js';

// LA MÁQUINA DE ESCENAS. Es la única que sabe del show: recibe los comandos de la botonera (y del
// controlador MIDI), mira lo que ven las cámaras y decide qué se ve (arma `ev` para Render cada
// cuadro) y qué suena. La escaleta (ver DISENO / README):
//
//   0 Negro    fundido a negro y silencio. Del apagón se vuelve acá (todo normal, pero en negro).
//   1 Línea    se despliega una línea blanca desde el centro con un pad grave; el fader (MIDI o el
//              de la botonera) la sube y la baja y cambia el TONO del pad (y su filtro).
//   2 Entrada  la línea se va; quien entra primero trae el agua desde su lado, el segundo el fuego
//              desde el suyo (Territorios.js); al cruzarse se mezclan y queda el silencio.
//   3 Saltos   fondo = la mezcla (quieta); al caer de un salto: izquierda bombo, derecha snare, cada
//              uno con un flash de su color.
//   4 Llamada  suena el teléfono y se abre la llamada en el medio; la mano de quien llama = maracas.
//   5 Final    la imagen se quiebra y crece una interferencia hasta el apagón total.
//
// Reglas de cambio de escena:
//   · Volver a apretar la escena en la que se está no hace nada (salvo 0, y 4 después de COLGAR, que
//     reabre la llamada): un doble toque sin querer en vivo no reinicia nada.
//   · Lo programado por una escena (el negro corto de ir a 1, el ring antes de abrir la llamada) se
//     cancela al entrar a otra.
//   · 3, 4 y 5 sin mezcla previa la arman (los territorios que faltan entran barriendo): nunca hay un
//     fondo vacío en los saltos.

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const suave = x => x * x * (3 - 2 * x);
const NOMBRE = Object.fromEntries(ESCENAS.map(e => [e.id, e.nombre]));
const MEDIDOR = ['fuego', 'agua', 'tierra', 'aire'];
const BLANCO = [1, 1, 1];

// Un número que va hacia un objetivo en un tiempo dado, con curva suave.
class Valor {
  constructor(v = 0) { this.v = v; this.desde = v; this.hacia = v; this.dur = 0; this.t = 0; }
  a(hacia, seg = 0) {
    if (!Number.isFinite(hacia)) return;
    if (!(seg > 0)) { this.v = this.desde = this.hacia = hacia; this.dur = 0; return; }
    if (hacia === this.hacia && (this.dur > 0 || this.v === hacia)) return;   // ya va (o ya está) ahí
    this.desde = this.v; this.hacia = hacia; this.dur = seg; this.t = 0;
  }
  get quieto() { return this.dur === 0; }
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
  constructor({ render, audio, esc, llamada, manos, enlace, config, midi = null, peces = null }) {
    this.render = render; this.audio = audio; this.esc = esc;
    this.llamada = llamada; this.manos = manos; this.enlace = enlace; this.midi = midi;
    this.peces = peces;            // escena 6: los dibujos del iPad (Peces.js), su propio canvas encima
    // Con más de una salida abierta (la del show y un monitor) la sala elige una PRINCIPAL: la que suena,
    // ve la cámara, busca las manos y le habla a la botonera. Los monitores muestran lo mismo con lo que
    // ve la principal (main.js les cambia esc por un EscenarioRemoto). duenoMidi: esta salida es la que
    // lee el controlador MIDI (la principal si tiene MIDI; si no —p. ej. Safari—, otra que sí).
    this.principal = true;
    this.duenoMidi = true;
    this.monitores = 0;            // cuántas otras salidas hay (la principal les manda lo que ve)
    this.cfg = config;
    this.t = 0;
    this.escena = '0';
    this.escenaT0 = 0;
    this.base = 'negro';
    this.terr = new Territorios(config);
    this.verTerritorios = false;   // en 1 no se ven (es la línea sola)
    this.lineaEspera = false;      // escena 2 con lineaSeVa 'entrada': la línea se va cuando entra alguien
    this.programados = [];
    this.fundido = new Valor(1);
    this.despliegue = new Valor(0);
    this.ambiente = new Valor(0);  // ganancia de los sonidos de los territorios según la escena
    this.abre = new Valor(0);
    this.llamadaAbierta = false;
    this.ringOn = false;
    this.ringVis = 0;              // la línea del ring que se ve (se sostiene/apaga al abrirse: ver update)
    this.destelloLlamada = 0;
    this.golpes = [];
    this.energia = [0, 0, 0, 0];
    this.flashHasta = -1;
    this.flashColor = BLANCO;
    this.colores = { bombo: BLANCO, snare: BLANCO };
    this.altura = cfgNum(config?.horizontal?.altura, 0.5);
    this.alturaManual = this.altura;
    this.alturaForzada = false;    // un movimiento del fader de altura mientras la config dice 'auto'
    this.finalT0 = null;
    this.previaFinal = null;       // de qué escena se vino al final (para los saltos)
    this.apagado = false;
    this.quiebre = 0;
    this.interf = 0;
    this.zonasClave = '';
    this.controles = 0;
    this.videoActual = null;
    this.marcas = { estado: 0, vision: 0, mini: 0, miniLl: 0, shaker: 0 };
    this.lienzoLl = null;
    this.elementosCargados = [];
    this.medidores = {};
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
    this.terr.setConfig(cfg);
    this.colores = { bombo: colorDe(cfg.saltos.colorBombo), snare: colorDe(cfg.saltos.colorSnare) };
    try { this.render.setEscala?.(cfg.render.escala); } catch (e) { console.warn('[show] escala', e); }
    cfg.elementos.forEach((el, i) => {
      const clave = `${el.nombre}|${el.archivo}`;
      if (this.elementosCargados[i] === clave) return;
      this.elementosCargados[i] = clave;
      // Un archivo cargado en el navegador (modo sin servidor) se pasa como blob:.
      const archivo = esLocal(el.archivo) ? urlDeLocal(el.archivo).then(u => u ?? el.archivo) : Promise.resolve(el.archivo);
      archivo
        .then(a => { if (this.elementosCargados[i] === clave) return this.render.cargarElemento?.(i, { nombre: el.nombre, archivo: a }); })
        .catch(e => console.warn('[show] elemento', i, e));
    });
    for (const m of [this.audio, this.esc, this.llamada, this.manos, this.peces]) {
      try { m?.setConfig?.(cfg); } catch (e) { console.warn('[show] setConfig', e); }
    }
  }

  // ── Comandos de la botonera ────────────────────────────────────────────────────────────────
  comando(m) {
    if (m?.t === 'escena') { this.entrar(String(m.id)); return; }
    if (m?.t !== 'accion') return;
    switch (m.a) {
      case 'paso':
      case 'barrido':     // el nombre de v2: una botonera vieja lo sigue mandando
        this._enEntrada('PASO AUTO', () => this.terr.paso());
        break;
      case 'mezclar': this._enEntrada('MEZCLAR', () => this.terr.mezclar()); break;
      case 'reiniciar': this._enEntrada('REINICIAR', () => this.terr.reiniciar()); break;
      case 'seguir': this._enEntrada('SEGUIR PERSONAS', () => this.terr.seguir()); break;
      case 'territorio':
        if (!Number.isFinite(m.x)) break;
        this._enEntrada('El deslizador', () => this.terr.manual(m.cual === 'B' ? 'B' : 'A', m.x));
        break;
      case 'golpe':
        if (m.s === 'bombo' || m.s === 'snare') this.golpe(m.s, this._xManual(m.s), 0.9, true);
        else if (m.s === 'shaker') this.golpeShaker(0.85, true);
        break;
      case 'ring': this.ring(!!m.on); break;
      case 'atender':
        // En el final la llamada es parte del caos: se abre ahí mismo (pasar a la 4 cancelaría el
        // quiebre); después del apagón no hace nada (sólo una escena lo levanta, ver DISENO).
        if (this.escena === '5') {
          if (this.apagado) this.evento('aviso', 'Apagón: apretá una escena para volver');
          else this.abrirLlamada();
          break;
        }
        // Abre ya, sin esperar el ring (desde otra escena, pasa a la 4 y abre sin que suene).
        if (this.escena !== '4') { this._sinRing = true; this.entrar('4'); this._sinRing = false; }
        if (this.escena === '4' && !this.apagado) this.abrirLlamada();
        break;
      case 'colgar':
        this.cerrarLlamada();
        this.ring(false);
        break;
      case 'altura':
        if (m.auto) { this.alturaForzada = false; break; }
        if (!Number.isFinite(m.v)) break;
        this.alturaManual = clamp(m.v);
        if (this.cfg.horizontal.modo !== 'manual') this.alturaForzada = true;
        break;
      case 'audio': this.audio.reanudar?.(); break;
      case 'recargar': this._recargar(); break;
      // Escena 6: bicho de prueba (especie o al azar), soltar lo que se está dibujando, disolver todos.
      case 'peces':
        if (!this.peces) break;
        if (m.op === 'demo') this.peces.lanzar(m.especie);
        else if (m.op === 'soltar') this.peces.soltar();
        else if (m.op === 'limpiar') this.peces.limpiar();
        if (this.escena !== '6' && (m.op === 'demo' || m.op === 'soltar')) this.evento('aviso', `Los peces se ven en la escena 6 · ${NOMBRE['6']}`);
        break;
      case 'completar':
      case 'costura':
        this.evento('aviso', `«${m.a}» ya no existe: usá MEZCLAR o los deslizadores A/B (recargá la botonera)`);
        break;
      default: break;
    }
  }

  // Las acciones de los territorios sólo tienen sentido en la escena 2.
  _enEntrada(que, fn) {
    if (this.escena !== '2') { this.evento('aviso', `${que}: sólo en la escena 2 · ${NOMBRE['2']}`); return; }
    const txt = fn();
    if (typeof txt === 'string' && txt) this.evento('aviso', txt);
  }

  // ── Escenas ────────────────────────────────────────────────────────────────────────────────
  entrar(id) {
    if (!IDS_ESCENA.includes(id)) return;
    this.tocado = true;
    // Después de COLGAR, el botón 4 vuelve a abrir la llamada.
    if (id === '4' && this.escena === '4' && !this.llamadaAbierta && !this._ringProgramado()) { this.abrirLlamada(); return; }
    if (id === this.escena && id !== '0') { this.evento('aviso', `Ya está en ${id} · ${NOMBRE[id]}`); return; }
    const previa = this.escena;
    this.programados.length = 0;
    this.escena = id;
    this.escenaT0 = this.t;
    this.evento('escena', `Escena ${id} · ${NOMBRE[id]}`);
    // Del apagón se vuelve a la normalidad: el audio se des-apaga y el quiebre (tapado por el negro)
    // se va de una; de un final a medio camino, el quiebre y la interferencia se van rápido (update).
    if (this.apagado) {
      this.apagado = false;
      this.quiebre = 0;
      this.interf = 0;
      this.audio.apagar?.(false);
    }
    this.finalT0 = null;
    const cfg = this.cfg;
    const D = Math.max(0.05, cfgNum(cfg.horizontal.despliegueSeg, 1.6));
    const pad = clamp(cfgNum(cfg.escenas.grave[id], 0));
    // Los peces sólo se ven en la 6 (al salir se apagan con un fundido; los bichos quedan guardados).
    this.peces?.mostrar(id === '6');

    switch (id) {
      case '0':
        this.fundido.a(1, 1.5);
        this.audio.grave?.objetivo(pad, 1.5);
        this.ambiente.a(0, 1.5);
        this.lineaEspera = false;
        this.cerrarLlamada();
        this.ring(false);
        break;
      case '1': {
        const poner = () => {
          this.base = 'horizontal';
          this.terr.reiniciar();
          this.verTerritorios = false;
          this.despliegue.a(0, 0);
          this.despliegue.a(1, D);
          this.audio.grave?.objetivo(pad, D);
          this.fundido.a(0, 0.25);
        };
        this.ambiente.a(0, 0.4);
        this.lineaEspera = false;
        this.cerrarLlamada();
        this.ring(false);
        // Desde negro se despliega ya; desde otra escena, primero un negro corto.
        if (this.fundido.v > 0.97) poner(); else this._conFundido(poner);
        break;
      }
      case '2': {
        // Entrar a 2 siempre arranca los territorios limpios.
        this.terr.reiniciar();
        this.verTerritorios = true;
        const deNegro = this.fundido.v > 0.97;
        this.fundido.a(0, deNegro ? 1.0 : 0.6);
        this.ambiente.a(1, 0.5);
        this.cerrarLlamada();
        this.ring(false);
        // Viniendo de negro la línea no reaparece (ni para irse ni para quedarse esperando: el pad ya se
        // fue en el 0, así que con lineaSeVa 'entrada' quedaba una línea muda).
        if (deNegro) this.despliegue.a(0, 0);
        if (cfg.entrada.lineaSeVa === 'entrada' && this.despliegue.v > 0.001) {
          this.lineaEspera = true;     // el pad y la línea quedan hasta que entra alguien
        } else this._replegar(id);
        break;
      }
      case '3':
      case '4':
      case '5': {
        if (!this.terr.mezclado) this.terr.mezclar(cfgNum(cfg.entrada.mezclaSeg, 2.5) / 2);
        this.verTerritorios = true;
        this.fundido.a(0, 1.0);
        this.ambiente.a(0, 2);
        this._replegar(id);
        if (id === '3') { this.cerrarLlamada(); this.ring(false); }
        if (id === '4' && !this.llamadaAbierta) {
          const r = this._sinRing ? 0 : Math.max(0, cfgNum(cfg.llamada.ringSeg, 4));
          if (r > 0) { this.ring(true); this._programar(r, () => this.abrirLlamada(), 'abrir'); }
          else this.abrirLlamada();
        }
        if (id === '5') {
          // La llamada (si estaba abierta) sigue durante el quiebre: es parte del caos.
          this.ring(false);
          this.previaFinal = previa;
          this.finalT0 = this.t;
        }
        break;
      }
      case '6':
        // DIBUJO: el show queda en negro y en silencio debajo; arriba, el mar con lo que se dibuja en el iPad.
        this.fundido.a(1, 0.8);
        this.audio.grave?.objetivo(pad, 1.2);
        this.ambiente.a(0, 1.2);
        this.lineaEspera = false;
        this.cerrarLlamada();
        this.ring(false);
        break;
      default: break;
    }
  }

  // La línea se repliega hacia el centro y el pad baja al nivel de la escena, en el mismo tiempo.
  _replegar(id) {
    const D = Math.max(0.05, cfgNum(this.cfg.horizontal.despliegueSeg, 1.6));
    this.lineaEspera = false;
    this.despliegue.a(0, D);
    this.audio.grave?.objetivo(clamp(cfgNum(this.cfg.escenas.grave[id], 0)), D);
  }

  _conFundido(fn) {
    this.fundido.a(1, 0.35);
    this._programar(0.37, () => fn());
  }

  _programar(seg, fn, tipo = '') { this.programados.push({ en: this.t + seg, fn, tipo }); }
  _ringProgramado() { return this.programados.some(p => p.tipo === 'abrir'); }

  // ── Llamada ────────────────────────────────────────────────────────────────────────────────
  abrirLlamada() {
    this.programados = this.programados.filter(p => p.tipo !== 'abrir');
    this.ring(false);
    if (this.llamadaAbierta) return;
    this.llamadaAbierta = true;
    // Se abre de verdad cuando hay video (ver update): mientras tanto late una línea en el centro.
    if (this.llamada.video) this.abre.a(1, 1.4);
    this.evento('aviso', this.llamada.video ? 'Llamada abierta' : 'Llamada: esperando video…');
  }

  cerrarLlamada(seg = 0.8) {
    this.programados = this.programados.filter(p => p.tipo !== 'abrir');
    if (!this.llamadaAbierta && this.abre.v < 0.001) return;
    this.llamadaAbierta = false;
    this.abre.a(0, seg);
  }

  ring(on) {
    if (on === this.ringOn) return;
    this.ringOn = on;
    this.audio.ring?.(on);
    this.evento('aviso', on ? 'Llamada entrante (ring)' : 'Ring apagado');
  }

  // ── Golpes ─────────────────────────────────────────────────────────────────────────────────
  // Cuándo suenan los saltos (los golpes manuales suenan siempre, salvo en el apagón).
  _saltosSuenan() {
    const s = this.cfg.saltos;
    if (!s.activo || this.apagado) return false;
    switch (this.escena) {
      case '2': return !!s.trasMezcla && this.terr.mezclaCompleta;
      case '3': return true;
      case '4': return !!s.enLlamada;
      case '5': return !!s.enLlamada || this.previaFinal === '3';
      default: return false;
    }
  }

  salto(ev) {
    if (!this._saltosSuenan()) return;
    if (ev?.lado !== 'bombo' && ev?.lado !== 'snare') return;
    const x = clamp(cfgNum(ev.xPantalla, ev.lado === 'bombo' ? 0.25 : 0.75), 0.03, 0.97);
    this.golpe(ev.lado, x, clamp(cfgNum(ev.fuerza, 0.8), 0.35, 1), false, ev.id);
  }

  golpe(tipo, x, fuerza, manual = false, id = null) {
    if (this.apagado) { if (manual) this.evento('aviso', 'Apagón: apretá una escena para volver'); return; }
    this.audio.golpe?.(tipo, fuerza);
    // BANG: la pantalla se invierte un instante, teñida del color de ese golpe (un solo disparo).
    const flash = Math.max(0, cfgNum(this.cfg.saltos.flashMs, 90)) / 1000;
    if (flash > 0) { this.flashHasta = this.t + flash; this.flashColor = this.colores[tipo] ?? BLANCO; }
    // Opcional (saltos.ranura): además, una ranura con otro elemento.
    if (this.cfg.saltos.ranura) {
      const capaIdx = clamp(Math.round(cfgNum(this.cfg.escenas.ranura[tipo], tipo === 'bombo' ? 2 : 3)), 0, 3);
      this.golpes.push({ x, t0: this.t, fuerza, capa: `e${capaIdx}`, tipo });
      if (this.golpes.length > 6) this.golpes.shift();
    }
    this.evento(tipo, `${tipo === 'bombo' ? 'BOMBO' : 'SNARE'}${manual ? ' (manual)' : ` · persona ${id ?? '?'}`}`, { x, fuerza });
  }

  golpeMano({ fuerza = 0.7 } = {}) {
    if (!this._shakerVale()) return;
    this.golpeShaker(clamp(cfgNum(fuerza, 0.7), 0.2, 1), false);
  }

  golpeShaker(fuerza, manual) {
    if (this.apagado) { if (manual) this.evento('aviso', 'Apagón: apretá una escena para volver'); return; }
    this.audio.golpe?.('shaker', fuerza);
    this.destelloLlamada = Math.max(this.destelloLlamada, 0.25 + 0.6 * fuerza);
    // A la botonera, como mucho ~8 por segundo (unas maracas rápidas mandan muchos).
    if (manual || this.t - this.marcas.shaker > 0.12) {
      this.marcas.shaker = this.t;
      this.evento('shaker', manual ? 'MARACAS (manual)' : 'MARACAS · mano', { fuerza });
    }
  }

  // Las maracas suenan con la llamada abierta (en 4, y en 5 hasta el apagón: son parte del caos).
  _shakerVale() {
    return this.cfg.shaker.activo && !this.apagado && (this.escena === '4' || this.escena === '5')
      && this.llamadaAbierta && this.abre.v > 0.5;
  }

  // x de pantalla para un golpe manual: la persona de ese lado si hay una, si no el centro del lado.
  _xManual(tipo) {
    const div = this.cfg.saltos.division;
    const izq = (tipo === 'bombo') !== this.cfg.saltos.invertir;
    const lado = (this.esc.personas ?? []).filter(p => Number.isFinite(p?.xPantalla) && (izq ? p.xPantalla < div : p.xPantalla >= div));
    if (lado.length) return clamp(lado[0].xPantalla, 0.03, 0.97);
    return izq ? div / 2 : (1 + div) / 2;
  }

  // ── Final ──────────────────────────────────────────────────────────────────────────────────
  _apagon() {
    this.apagado = true;
    this.fundido.a(1, 0);
    this.audio.apagar?.(true);
    this.programados.length = 0;
    this.llamadaAbierta = false;
    this.abre.a(0, 0);
    this.ring(false);
    this.quiebre = 1;
    this.interf = 0;
    this.flashHasta = -1;
    this.golpes.length = 0;
    this.evento('aviso', 'APAGÓN');
  }

  // ── Restaurar (la salida se recargó en medio del show) ─────────────────────────────────────
  restaurar(p) {
    if (!p || !IDS_ESCENA.includes(p.escena)) return;
    const capa = v => (v === 'negro' || v === 'horizontal' || /^e[0-3]$/.test(v ?? '') ? v : null);
    const cfg = this.cfg;
    const id = p.escena;
    this.escena = id;
    this.escenaT0 = this.t;
    this.programados.length = 0;
    const desp = id === '0' ? 0 : clamp(cfgNum(Number(p.despliegue), 0));
    this.despliegue.a(desp, 0);
    this.base = capa(p.base) ?? (desp > 0 ? 'horizontal' : 'negro');
    this.terr.restaurar({ territorios: p.territorios, mezclado: p.mezclado === true });
    // Los saltos, la llamada y el final nunca quedan sin fondo.
    if (['3', '4', '5'].includes(id) && !this.terr.mezclado) this.terr.mezclaYa();
    this.verTerritorios = id !== '1' && id !== '0';
    this.lineaEspera = id === '2' && desp > 0 && cfg.entrada.lineaSeVa === 'entrada' && !this.terr.activo;
    this.fundido.a(id === '0' ? 1 : 0, 0);
    // En 1 la línea siempre se ve (una foto sacada en el negro corto antes de desplegarla traía 'negro');
    // en 2–5 una línea a medio replegar termina de irse (si no, quedaba a medias para siempre).
    if (id === '1') { this.base = 'horizontal'; this.despliegue.a(1, Math.max(0.05, cfgNum(cfg.horizontal.despliegueSeg, 1.6)) * (1 - desp)); }
    if (id !== '0' && id !== '1' && desp > 0 && !this.lineaEspera) this._replegar(id);
    const padId = this.lineaEspera ? '1' : id;
    this.audio.grave?.objetivo(clamp(cfgNum(cfg.escenas.grave[padId], 0)), 1.5);
    this.ambiente.a(id === '2' ? 1 : 0, 0.5);
    this.llamadaAbierta = !!p.llamadaAbierta && (id === '4' || id === '5');
    if (this.llamadaAbierta && this.llamada.video) this.abre.a(1, 0);
    if (id === '5') {
      this.previaFinal = IDS_ESCENA.includes(p.previaFinal) ? p.previaFinal : '4';
      if (p.apagado === true) this._apagon();
      else this.finalT0 = this.t - clamp(cfgNum(Number(p.finalSeg), 0), 0, Math.max(0.5, cfgNum(cfg.final.seg, 10)));
    }
    if (id === '6') { this.fundido.a(1, 0); this.peces?.mostrar(true); }
    this.evento('aviso', `Salida recargada: retomo la escena ${id}${this.apagado ? ' (apagada)' : ''}`);
  }

  // ── Cuadro ─────────────────────────────────────────────────────────────────────────────────
  update(dt) {
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    this.t += dt;
    const t = this.t;
    const cfg = this.cfg;

    if (this.programados.length) {
      const ya = this.programados.filter(x => x.en <= t);
      this.programados = this.programados.filter(x => x.en > t);
      for (const p of ya) { try { p.fn(); } catch (e) { console.error(e); } }
    }

    this.fundido.update(dt);
    this.despliegue.update(dt);
    this.ambiente.update(dt);

    // La línea: el fader (con un suavizado chico, configurable: tiene que seguirlo sin retraso
    // visible) o una deriva lenta (suma de dos senos). La altura mueve el tono y el filtro del pad.
    const manual = cfg.horizontal.modo === 'manual' || this.alturaForzada;
    const f = Math.max(0.001, cfgNum(cfg.horizontal.velocidad, 0.06));
    const auto = 0.5 + 0.33 * (0.62 * Math.sin(t * 2 * Math.PI * f * 0.5) + 0.38 * Math.sin(t * 2 * Math.PI * f * 1.13 + 1.3));
    const objAltura = manual ? this.alturaManual : auto;
    const tau = Math.max(0.001, cfgNum(cfg.horizontal.suavizado, 0.04));
    this.altura += (objAltura - this.altura) * (1 - Math.exp(-dt / tau));
    if (!Number.isFinite(this.altura)) this.altura = 0.5;
    this.audio.grave?.tono?.(this.altura);
    this.audio.grave?.corte?.(this.altura);

    // Escena 2: la línea que esperaba se va cuando entra alguien; replegada, el fondo queda negro.
    if (this.lineaEspera && this.escena === '2' && this.terr.activo) this._replegar('2');
    if (this.escena !== '0' && this.escena !== '1' && this.despliegue.quieto && this.despliegue.v <= 1e-4) this.base = 'negro';

    // Territorios (en 0 quedan congelados: no siguen a nadie a oscuras). Su reloj sigue igual: una
    // mezcla pedida después (3 directo desde 1) cuenta el vapor y el silencio desde ese momento.
    if (this.verTerritorios && this.escena !== '0') this.terr.update(dt, t, this.esc.personas ?? [], cfg);
    else this.terr.t = t;

    // Final: el quiebre acelera hasta el apagón; la interferencia crece con él (un poco adelante).
    if (this.escena === '5' && this.finalT0 != null && !this.apagado) {
      const k = clamp((t - this.finalT0) / Math.max(0.5, cfgNum(cfg.final.seg, 10)));
      this.quiebre = k * k;
      this.interf = Math.pow(k, 1.4);
      if (k >= 1) this._apagon();
    } else if (!this.apagado) {
      // Se salió del final antes del apagón: se van en 0.3 s (sin corte seco).
      this.quiebre = Math.max(0, this.quiebre - dt / 0.3);
      this.interf = Math.max(0, this.interf - dt / 0.3);
    }
    this.audio.interferencia?.(this.apagado ? 0 : this.interf);

    // Llamada: si se pidió abrir y llegó el video, se abre; si el video se cae, se cierra la ventana.
    const video = this.llamada.video;
    if (video !== this.videoActual) {
      this.videoActual = video;
      this.render.setVideoLlamada?.(video);
    }
    // Las manos se buscan sólo cuando sirven (4, el ring, la llamada abierta —también en 5—, o en negro
    // para probar antes de empezar): MediaPipe comparte la GPU con YOLO y el render.
    if (this.principal && video && (this.escena === '4' || this.escena === '0' || this.ringOn || this.llamadaAbierta)) {
      this.manos.procesar?.(video, performance.now());
    }
    if (this.llamadaAbierta && video) this.abre.a(1, 1.4);
    else if (!video && this.abre.hacia > 0) this.abre.a(0, 0.5);
    this.abre.update(dt);
    const pulso = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.1);
    const ringObj = this.ringOn ? 0.45 + 0.55 * pulso * pulso
      : (this.llamadaAbierta && !video ? 0.25 + 0.3 * pulso : 0);
    // Al terminar el ring y abrirse la llamada, la línea del ring se SOSTIENE hasta que la ventana
    // tiene su propia línea (abre ≥ 0.04 en el render) y recién después se apaga en 0.25 s; al colgar
    // se apaga en 0.25 s. (Antes caía a 0 de golpe: un cuadro con llamada null y la línea bajaba a ~0
    // y volvía a subir en ~0.12 s: un parpadeo justo al abrirse.)
    let ringVis = ringObj;
    if (ringObj < this.ringVis && !this.ringOn) {
      const sostener = this.llamadaAbierta && video && this.abre.v < 0.04;
      ringVis = sostener ? this.ringVis : Math.max(ringObj, this.ringVis - dt / 0.25);
    }
    this.ringVis = this.apagado ? 0 : ringVis;
    this.audio.sonajero?.(this._shakerVale() ? clamp(cfgNum(this.manos.sonajero, 0)) : 0);
    this._zonasIgnoradas();

    // Sonido de los territorios (cada cuadro): la región que se ve de cada uno y el vapor.
    const son = this.terr.sonido();
    const g = this.verTerritorios && !this.apagado ? clamp(this.ambiente.v) : 0;
    const capas = son.capas.map(c => ({ el: c.el, lo: c.lo, hi: c.hi, nivel: c.nivel * g }));
    const vapor = son.vapor * g;
    this.audio.ambiente?.({ capas, vapor });
    this._medir(capas, vapor);

    // Caídas.
    this.destelloLlamada = Math.max(0, this.destelloLlamada - dt * 3);
    for (let i = 0; i < 4; i++) this.energia[i] *= Math.exp(-dt * 3);
    if (this.golpes.length) this.golpes = this.golpes.filter(gp => t - gp.t0 < 1.0);

    const c = cfg.costura;
    const ev = {
      t,
      fundido: this.fundido.v,
      base: this.base,
      territorios: this.verTerritorios ? this.terr.visibles() : [],
      costura: { amplitud: c.amplitud, ancho: c.ancho, desplazamiento: c.desplazamiento, fusion: c.fusion, linea: c.linea, grosor: c.grosor },
      horizontal: {
        altura: this.altura, grosor: cfg.horizontal.grosor, estilo: cfg.horizontal.estilo,
        pulso: this.audio.grave?.nivelActual ?? 0, despliegue: this.despliegue.v,
      },
      golpes: this.golpes.map(gp => ({ x: gp.x, edad: t - gp.t0, fuerza: gp.fuerza, capa: gp.capa, tipo: gp.tipo })),
      llamada: (this.abre.v > 0.001 || this.ringVis > 0.001) ? {
        abre: this.abre.v, ring: this.ringVis, alto: cfg.llamada.alto, cy: cfg.llamada.cy,
        recorte: cfg.llamada.recorte, espejo: cfg.llamada.espejo, destello: this.destelloLlamada,
      } : null,
      flash: t < this.flashHasta ? { color: this.flashColor } : null,
      quiebre: this.quiebre,
      quiebreFuerza: clamp(cfgNum(cfg.final.intensidad, 1), 0.3, 1.5),
      grano: cfg.render.grano,
      energia: this.energia,
    };
    this.render.dibujar(ev);
    this.ultimoEv = ev;
    this.peces?.cuadro(dt);
    // La música de los peces sigue a la escena 6 (entra y sale con su imagen).
    this.audio.peces?.actualizar(this.peces?.paraMusica() ?? null, dt);
    this._publicar();
  }

  // La persona de la llamada que se ve EN la pantalla no tiene que contar como alguien del escenario.
  _zonasIgnoradas() {
    const r = this.render.rectLlamada;
    const usar = this.cfg.camara.ignorarLlamada && this.llamadaAbierta && this.abre.v > 0.3 && r
      && [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite);
    const clave = usar ? `${r.x0.toFixed(3)},${r.y0.toFixed(3)},${r.x1.toFixed(3)},${r.y1.toFixed(3)}` : '';
    if (clave === this.zonasClave) return;
    this.zonasClave = clave;
    try { this.esc.setZonasIgnoradas?.(usar ? [{ x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }] : []); }
    catch (e) { console.warn('[show] zonas ignoradas', e); }
  }

  // Para los medidores de la botonera: cuánto de cada sonido va a cada lado (aprox.: la parte de su
  // región en cada mitad; el motor de audio además pone un piso para las franjas angostas).
  _medir(capas, vapor) {
    const m = {};
    for (const k of capas) {
      const l = Math.max(0, Math.min(k.hi, 0.5) - k.lo) / 0.5, r = Math.max(0, k.hi - Math.max(k.lo, 0.5)) / 0.5;
      const n = MEDIDOR[k.el] ?? `e${k.el}`;
      const prev = m[n] ?? [0, 0];
      m[n] = [r3(Math.max(prev[0], l * k.nivel)), r3(Math.max(prev[1], r * k.nivel))];
    }
    m.vapor = [r3(vapor), r3(vapor)];
    if (this.escena === '5' || this.interf > 0) m.interferencia = [r3(this.interf), r3(this.interf)];
    this.medidores = m;
  }

  // ── Hacia la botonera ──────────────────────────────────────────────────────────────────────
  setControles(n) { this.controles = n; }

  evento(tipo, texto, extra = {}) {
    if (!this.principal && !(tipo === 'midi' && this.duenoMidi)) return;
    // El mismo aviso (p. ej. un deslizador fuera de la escena 2, ~10 por segundo) como mucho cada 2 s.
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
    const tp = this.terr.persistente();
    const p = {
      escena: this.escena, base: this.base, territorios: tp.territorios, mezclado: tp.mezclado,
      llamadaAbierta: this.llamadaAbierta, apagado: this.apagado, despliegue: r3(this.despliegue.v),
    };
    // Extras para retomar el final donde estaba (y si los saltos suenan en él).
    if (this.escena === '5') {
      p.previaFinal = this.previaFinal;
      p.finalSeg = this.finalT0 != null ? r3(this.t - this.finalT0) : 0;
    }
    return p;
  }

  _publicar() {
    // Un monitor no publica nada (la botonera escucha a la principal) y se ahorra las miniaturas.
    if (!this.principal) return;
    const t = this.t;
    const m = this.marcas;
    if (t - m.estado >= 0.1) { m.estado = t; this.enlace?.enviar(this.estado()); }
    // Lo que ve la cámara también les sirve a los monitores (la sala se lo reenvía).
    if ((this.controles > 0 || this.monitores > 0) && t - m.vision >= 1 / 30) { m.vision = t; this.enlace?.enviar(this.vision()); }
    if (this.controles <= 0) return;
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

  _modoLinea() { return (this.cfg.horizontal.modo === 'manual' || this.alturaForzada) ? 'manual' : 'auto'; }

  _tonoHz() {
    const lo = Math.max(1, cfgNum(this.cfg.horizontal.tonoMin, 41.2)), hi = Math.max(lo, cfgNum(this.cfg.horizontal.tonoMax, 164.8));
    return Math.round(lo * Math.pow(hi / lo, clamp(this.altura)) * 10) / 10;
  }

  estado() {
    const a = this.audio;
    const ll = this.llamada.estado ?? {};
    const te = this.terr.estado();
    const seg = Math.max(0.5, cfgNum(this.cfg.final.seg, 10));
    return {
      t: 'estado',
      escena: this.escena, escenaSeg: this.t - this.escenaT0,
      base: this.base,
      horizontal: { altura: this.altura, modo: this._modoLinea(), despliegue: this.despliegue.v, tonoHz: this._tonoHz() },
      entrada: { territorios: te.territorios, mezcla: te.mezcla, mezclado: te.mezclado, silencio: te.silencio, cruce: te.cruce },
      saltosActivos: this._saltosSuenan(),
      final: this.escena === '5'
        ? { progreso: this.apagado ? 1 : (this.finalT0 != null ? r3(clamp((this.t - this.finalT0) / seg)) : 0), apagado: this.apagado }
        : null,
      midi: this.midi?.estado ?? { permiso: '?', entradas: [], fader: null },
      peces: this.peces ? { ...this.peces.estado, musica: this.audio.peces?.estado ?? null } : null,
      sonido: this.medidores,
      grave: { nivel: clamp(cfgNum(a.grave?.nivel, 0) * this.cfg.audio.grave * this.cfg.audio.master), corte: this.altura },
      audio: { estado: a.estado, salidaId: a.salidaId ?? this.cfg.audio.salidaId, error: a.error ?? null },
      camara: { ...(this.esc.estado ?? {}) },
      personas: (this.esc.personas ?? []).filter(Boolean).length,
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
    const caja = b => ({ x0: r3(b.x0), y0: r3(b.y0), x1: r3(b.x1), y1: r3(b.y1) });
    const est = this.esc.estado ?? {};
    return {
      t: 'vision',
      w: est.ancho ?? 0, h: est.alto ?? 0,
      personas: (this.esc.personas ?? []).filter(p => p && p.id != null).map(p => ({
        // Sólo lo que hace falta: la caja y la x (sin esqueleto: más liviano).
        id: p.id, caja: caja(p.caja ?? { x0: 0, y0: 0, x1: 0, y1: 0 }), kp: null,
        xPantalla: r3(cfgNum(p.xPantalla, 0)), enAire: !!p.enAire, elevacion: r3(cfgNum(p.elevacion, 0)),
        territorio: this.terr.de(p.id),
        // Para los monitores (EscenarioRemoto): lo que usan los territorios.
        vx: r3(cfgNum(p.vx, 0)), edad: r3(cfgNum(p.edad, 99)), perdida: r3(cfgNum(p.perdida, 0)),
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
function r3(v) { return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0; }

// '#rrggbb' → [r, g, b] 0..1 (blanco si no tiene ese formato).
function colorDe(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(typeof hex === 'string' ? hex : '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : BLANCO;
}
