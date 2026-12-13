// Piezas de la botonera: un ayudante para armar DOM y los controles (deslizadores, interruptores,
// segmentados, selects, pads, medidores, plegables, botones con confirmación).
//
// Todos los controles de configuración comparten la misma forma, así la botonera los liga a una ruta
// de la configuración sin saber de qué tipo son:
//   new Control({ etiqueta, ..., alCambiar(valor, final) })
//   control.el            el elemento para poner en la página
//   control.setValor(v)   lo que llegó de la sala; NO pisa al control mientras el usuario lo está usando
//   control.ocupado()     true mientras se arrastra / tiene el foco / acaba de soltarse
//   control.alLiberar     (lo pone quien liga) se llama cuando deja de estar ocupado, para resincronizar
import { RE_COLOR } from '../comun/config.js';

// ── DOM ──────────────────────────────────────────────────────────────────────────────────────────

export function h(tag, props = {}, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  agregar(el, hijos);
  return el;
}

function agregar(el, hijos) {
  for (const c of hijos.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
}

// Cambia el texto sólo si cambió (el estado llega 10 veces por segundo: no tocar el DOM al pedo).
export function poner(el, texto) {
  const t = String(texto ?? '');
  if (el && el.textContent !== t) el.textContent = t;
}
export function clase(el, nombre, si) {
  if (el && el.classList.contains(nombre) !== !!si) el.classList.toggle(nombre, !!si);
}

export const ahora = () => performance.now();
export const limitar = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const num = (v, def = 0) => (Number.isFinite(v) ? v : def);

// ── Formatos de los valores ───────────────────────────────────────────────────────────────────────

const fijo = d => v => (Number.isFinite(v) ? v.toFixed(d) : '—');
export const f1 = fijo(1);
export const f2 = fijo(2);
export const f3 = fijo(3);
export const hz = v => (Number.isFinite(v) ? (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${Math.round(v)} Hz`) : '—');
export const seg = v => (Number.isFinite(v) ? `${v.toFixed(2)} s` : '—');
export const seg1 = v => (Number.isFinite(v) ? `${v.toFixed(1)} s` : '—');
export const pct = v => (Number.isFinite(v) ? `${Math.round(v * 100)} %` : '—');
export const veces = v => (Number.isFinite(v) ? `${v.toFixed(2)}×` : '—');
export const db = v => (Number.isFinite(v) ? `${v.toFixed(1)} dB` : '—');

// Notas en castellano con la octava científica (Mi 1 = 41.2 Hz, Do 4 = el do central = nota MIDI 60).
const NOTAS = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
export const nombreNota = n => (Number.isInteger(n) && n >= 0 && n <= 127 ? `${NOTAS[n % 12]} ${Math.floor(n / 12) - 1}` : '—');
export function notaDeHz(f) {
  if (!Number.isFinite(f) || f <= 0) return '—';
  const n = 69 + 12 * Math.log2(f / 440);
  const r = Math.round(n);
  const cents = Math.round((n - r) * 100);
  return `${nombreNota(limitar(r, 0, 127))}${Math.abs(cents) >= 5 ? ` ${cents > 0 ? '+' : '−'}${Math.abs(cents)}¢` : ''}`;
}
export const hzNota = v => (Number.isFinite(v) ? `${v < 100 ? v.toFixed(1) : Math.round(v)} Hz · ${notaDeHz(v)}` : '—');
export const mmss = s => {
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const t = Math.floor(s);
  const m = Math.floor(t / 60);
  return `${m < 10 ? '0' : ''}${m}:${String(t % 60).padStart(2, '0')}`;
};

// ── Almacenamiento local (plegables abiertos, etc.) — Safari privado puede tirar al usarlo ──────────

export function leerLocal(clave) {
  try { return localStorage.getItem(`itba-botonera:${clave}`); } catch { return null; }
}
export function escribirLocal(clave, valor) {
  try { localStorage.setItem(`itba-botonera:${clave}`, valor); } catch { /* nada */ }
}

// ── Arrastre (mouse, dedo y lápiz) ────────────────────────────────────────────────────────────────
//
// Con mouse el valor salta adonde se hizo click (lo normal). Con el DEDO no: en el iPad la botonera
// se scrollea pasando por encima de los deslizadores, y un toque que sólo quería scrollear no puede
// mover el volumen ni la calibración. Con dedo, el arrastre empieza recién cuando el dedo se movió
// en la dirección del control; si se movió en la otra, es scroll (touch-action deja que el navegador
// lo haga y manda pointercancel) y no se tocó nada.
//
// El puntero se sigue desde la ventana (fase de captura), no desde el control: Chrome dispara un
// lostpointercapture espurio al pasar de la captura implícita del dedo a la explícita, y un mouse que
// se suelta afuera tiene que terminar el arrastre igual. Sólo pointerup / pointercancel lo terminan
// (o que la ventana pierda el foco con el botón apretado).
export function arrastrable(zona, { vertical = false, alMover, alSoltar }) {
  let id = null, x0 = 0, y0 = 0, pendiente = false, activo = false;
  const fraccion = e => {
    const r = zona.getBoundingClientRect();
    const f = vertical ? 1 - (e.clientY - r.top) / Math.max(1, r.height) : (e.clientX - r.left) / Math.max(1, r.width);
    return limitar(Number.isFinite(f) ? f : 0);
  };
  const empezar = e => {
    activo = true; pendiente = false;
    try { zona.setPointerCapture(e.pointerId); } catch { /* el puntero ya no existe */ }
    zona.classList.add('arrastrando');
    alMover(fraccion(e));
  };
  const soltarPuntero = () => {
    id = null; pendiente = false;
    removeEventListener('pointermove', mover, true);
    removeEventListener('pointerup', fin, true);
    removeEventListener('pointercancel', fin, true);
    removeEventListener('blur', fin);
  };
  const mover = e => {
    if (e.pointerId !== id) return;
    if (pendiente) {
      const dx = Math.abs(e.clientX - x0), dy = Math.abs(e.clientY - y0);
      if (Math.max(dx, dy) < 5) return;
      if (vertical ? dy >= dx : dx > dy) empezar(e);
      else soltarPuntero();                       // era scroll: el navegador se encarga
      return;
    }
    if (activo) alMover(fraccion(e));
  };
  const fin = e => {
    if (e.type !== 'blur' && e.pointerId !== id) return;
    soltarPuntero();
    if (!activo) return;
    activo = false;
    zona.classList.remove('arrastrando');
    alSoltar();
  };
  zona.addEventListener('pointerdown', e => {
    if (id !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY;
    addEventListener('pointermove', mover, true);
    addEventListener('pointerup', fin, true);
    addEventListener('pointercancel', fin, true);
    addEventListener('blur', fin);
    if (e.pointerType === 'mouse') { e.preventDefault(); zona.focus?.({ preventScroll: true }); empezar(e); }
    else pendiente = true;
  });
  return { get activo() { return activo; } };
}

// Después de soltar, el control no acepta valores de la sala por un rato: si no, el eco atrasado de
// un valor intermedio del arrastre lo haría saltar para atrás un instante.
const PROTECCION_MS = 700;

class Base {
  constructor(alCambiar) {
    this.alCambiar = alCambiar ?? (() => {});
    this.protegidoHasta = 0;
    this.alLiberar = null;
    this._timerLiberar = 0;
  }
  ocupado() { return ahora() < this.protegidoHasta; }
  _proteger() {
    this.protegidoHasta = ahora() + PROTECCION_MS;
    clearTimeout(this._timerLiberar);
    this._timerLiberar = setTimeout(() => { try { this.alLiberar?.(); } catch (e) { console.warn('[botonera] liberar', e); } }, PROTECCION_MS + 30);
  }
}

// ── Deslizador ──────────────────────────────────────────────────────────────────────────────────
// Etiqueta · pista · valor. `log` para frecuencias; `centro` pinta el relleno desde ese valor (para
// los que van de negativo a positivo); `apilado` pone la pista a todo el ancho debajo de la etiqueta;
// `valorAncho` deja más lugar al valor (p. ej. «82.4 Hz · Mi 2»).
export class Deslizador extends Base {
  constructor({ etiqueta, min = 0, max = 1, paso = 0.01, formato = f2, log = false, centro = null, ayuda = '', apilado = false, valorAncho = false, alCambiar } = {}) {
    super(alCambiar);
    Object.assign(this, { min, max, paso, formato, log: log && min > 0, centro });
    this.valor = min;
    this.relleno = h('div', { class: 'desl-relleno' });
    this.perilla = h('div', { class: 'desl-perilla' });
    this.zona = h('div', {
      class: 'desl', tabindex: 0, role: 'slider', 'aria-label': etiqueta,
      'aria-valuemin': min, 'aria-valuemax': max,
    }, h('div', { class: 'desl-pista' }, this.relleno), this.perilla);
    this.txt = h('output', { class: 'desl-valor' });
    this.etq = h('span', { class: 'etq' }, etiqueta);
    this.el = h('div', { class: `fila fila-desl${apilado ? ' apilado' : ''}${valorAncho ? ' valor-ancho' : ''}`, title: ayuda || null },
      this.etq, this.zona, this.txt);
    this.arr = arrastrable(this.zona, {
      alMover: f => this._poner(this._deFr(f), false),
      alSoltar: () => this._soltar(),
    });
    this.zona.addEventListener('keydown', e => this._tecla(e));
    // Una flecha sostenida repite: esos pasos van con ritmo y el valor final sale al soltar la tecla.
    this.zona.addEventListener('keyup', () => {
      if (!this._porTeclado) return;
      this._porTeclado = false;
      this._proteger();
      this.alCambiar(this.valor, true);
    });
    this._pintar();
  }

  ocupado() { return this.arr.activo || super.ocupado(); }

  // El texto visible (el aria-label queda fijo: es como lo encuentran las pruebas y los lectores).
  setEtiqueta(texto) { poner(this.etq, texto); }

  setValor(v, forzar = false) {
    if (!Number.isFinite(v)) return;
    if (!forzar && this.ocupado()) return;
    if (v === this.valor) return;
    this.valor = v;
    this._pintar();
  }

  _fr(v) {
    const f = this.log ? Math.log(v / this.min) / Math.log(this.max / this.min) : (v - this.min) / (this.max - this.min);
    return limitar(Number.isFinite(f) ? f : 0);
  }
  _deFr(f) {
    let v = this.log ? this.min * Math.pow(this.max / this.min, f) : this.min + f * (this.max - this.min);
    if (this.paso > 0) v = Math.round(v / this.paso) * this.paso;
    // Redondeo a los decimales del paso: 0.1 + 0.2 no tiene que viajar como 0.30000000000000004.
    const dec = Math.max(0, Math.min(6, Math.ceil(-Math.log10(this.paso || 1)) + 1));
    return Number(limitar(v, this.min, this.max).toFixed(dec));
  }
  _poner(v, final) {
    if (!Number.isFinite(v)) return;
    const cambio = v !== this.valor;
    this.valor = v;
    this._pintar();
    if (cambio || final) this.alCambiar(v, final);
  }
  _soltar() {
    this._proteger();
    this.alCambiar(this.valor, true);
  }
  _tecla(e) {
    const pasos = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (!pasos) return;
    e.preventDefault();
    const f = this._fr(this.valor) + (pasos * (e.shiftKey ? 10 : 1)) / (this.log ? 200 : Math.max(1, Math.round((this.max - this.min) / (this.paso || 0.01))));
    this._proteger();
    this._porTeclado = true;
    this._poner(this._deFr(limitar(f)), false);
  }
  _pintar() {
    const f = this._fr(this.valor);
    const c = this.centro == null ? 0 : this._fr(this.centro);
    this.relleno.style.left = `${Math.min(f, c) * 100}%`;
    this.relleno.style.width = `${Math.abs(f - c) * 100}%`;
    this.perilla.style.left = `${f * 100}%`;
    this.zona.setAttribute('aria-valuenow', String(this.valor));
    poner(this.txt, this.formato(this.valor));
  }
}

// ── Fader vertical con la vista previa de la horizontal (escena 1) ───────────────────────────────
// La pista es un rectángulo negro con la línea blanca donde está (o un horizonte): se arrastra la
// línea misma. Mientras nadie lo toca, muestra la altura real que manda la salida.
export class FaderAltura extends Base {
  constructor({ etiqueta = 'ALTURA', alCambiar } = {}) {
    super(alCambiar);
    this.valor = 0.5;
    this.cielo = h('div', { class: 'fv-cielo' });
    this.linea = h('div', { class: 'fv-linea' });
    this.zona = h('div', { class: 'fader-v', tabindex: 0, role: 'slider', 'aria-label': etiqueta, 'aria-orientation': 'vertical', 'aria-valuemin': 0, 'aria-valuemax': 1 },
      this.cielo, this.linea, h('div', { class: 'fv-marcas' }));
    this.txt = h('output', { class: 'fv-valor' });
    this.el = h('div', { class: 'fader-altura' }, this.zona, h('div', { class: 'fv-pie' }, h('span', { class: 'etq' }, etiqueta), this.txt));
    this.arr = arrastrable(this.zona, {
      vertical: true,
      alMover: f => { const v = Math.round(f * 1000) / 1000; const c = v !== this.valor; this.valor = v; this._pintar(); if (c) this.alCambiar(v, false); },
      alSoltar: () => { this._proteger(); this.alCambiar(this.valor, true); },
    });
    this.zona.addEventListener('keydown', e => {
      const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      this.valor = limitar(Math.round((this.valor + d * (e.shiftKey ? 0.1 : 0.01)) * 1000) / 1000);
      this._pintar(); this._proteger(); this.alCambiar(this.valor, true);
    });
    this._pintar();
  }
  ocupado() { return this.arr.activo || super.ocupado(); }
  setValor(v, forzar = false) {
    if (!Number.isFinite(v) || (!forzar && this.ocupado())) return;
    if (v === this.valor) return;
    this.valor = limitar(v); this._pintar();
  }
  setEstilo(estilo) { clase(this.zona, 'horizonte', estilo === 'horizonte'); }
  setManual(si) { clase(this.zona, 'manual', si); }
  _pintar() {
    const y = (1 - this.valor) * 100;
    this.linea.style.top = `${y}%`;
    this.cielo.style.height = `${y}%`;
    this.zona.setAttribute('aria-valuenow', String(this.valor));
    poner(this.txt, f2(this.valor));
  }
}

// ── Interruptor (sí / no) ─────────────────────────────────────────────────────────────────────────
export class Interruptor extends Base {
  constructor({ etiqueta, ayuda = '', si = 'SÍ', no = 'NO', alCambiar } = {}) {
    super(alCambiar);
    this.valor = false;
    this.textos = { si, no };
    this.txt = h('span', { class: 'int-txt' });
    this.boton = h('button', { type: 'button', class: 'interruptor', role: 'switch', 'aria-checked': 'false', 'aria-label': etiqueta },
      h('span', { class: 'int-perilla' }));
    this.boton.addEventListener('click', () => {
      const v = !this.valor;
      this.setValor(v, true);
      this._proteger();
      this.alCambiar(v, true);
    });
    this.el = h('div', { class: 'fila fila-int', title: ayuda || null }, h('span', { class: 'etq' }, etiqueta), h('div', { class: 'int-grupo' }, this.boton, this.txt));
    this._pintar();
  }
  setValor(v, forzar = false) {
    if (typeof v !== 'boolean' || (!forzar && this.ocupado())) return;
    this.valor = v; this._pintar();
  }
  _pintar() {
    this.boton.setAttribute('aria-checked', String(this.valor));
    clase(this.boton, 'si', this.valor);
    poner(this.txt, this.valor ? this.textos.si : this.textos.no);
  }
}

// ── Segmentado (una opción de varias) ────────────────────────────────────────────────────────────
export class Segmentado extends Base {
  constructor({ etiqueta = '', opciones = [], ayuda = '', alCambiar } = {}) {
    super(alCambiar);
    this.valor = undefined;
    this.opciones = opciones;
    this.botones = opciones.map(o => {
      const b = h('button', { type: 'button', class: 'seg-op', title: o.ayuda || null }, o.texto);
      b.addEventListener('click', () => {
        this.setValor(o.valor, true);
        this._proteger();
        this.alCambiar(o.valor, true);
      });
      return b;
    });
    const grupo = h('div', { class: 'seg', role: 'group', 'aria-label': etiqueta || null }, this.botones);
    this.el = etiqueta ? h('div', { class: 'fila fila-seg', title: ayuda || null }, h('span', { class: 'etq' }, etiqueta), grupo) : grupo;
  }
  setValor(v, forzar = false) {
    if (!forzar && this.ocupado()) return;
    this.valor = v;
    this.opciones.forEach((o, i) => {
      clase(this.botones[i], 'activo', o.valor === v);
      this.botones[i].setAttribute('aria-pressed', String(o.valor === v));
    });
  }
}

// ── Selector (select nativo: en el iPad abre la rueda del sistema, que es lo más cómodo) ──────────
export class Selector extends Base {
  constructor({ etiqueta = '', opciones = [], numero = false, ayuda = '', alCambiar } = {}) {
    super(alCambiar);
    this.numero = numero;
    this.opciones = opciones;
    this.valor = numero ? 0 : '';
    this._firma = '';
    this.sel = h('select', { class: 'sel', 'aria-label': etiqueta || null });
    this.sel.addEventListener('change', () => {
      const v = this.numero ? Number(this.sel.value) : this.sel.value;
      this.valor = v;
      this._proteger();
      this.alCambiar(v, true);
      // Sin foco: si no, las teclas de escena quedan muertas hasta que se haga click en otro lado.
      this.sel.blur();
    });
    this.el = etiqueta ? h('label', { class: 'fila fila-sel', title: ayuda || null }, h('span', { class: 'etq' }, etiqueta), this.sel) : this.sel;
    this._rehacer();
  }
  ocupado() { return document.activeElement === this.sel || super.ocupado(); }
  setOpciones(opciones) { this.opciones = Array.isArray(opciones) ? opciones : []; this._rehacer(); }
  setValor(v, forzar = false) {
    if (v == null || (!forzar && this.ocupado())) return;
    this.valor = v; this._rehacer();
  }
  _rehacer() {
    const ops = [...this.opciones];
    // Un valor guardado que ya no está en la lista (archivo borrado, cámara desenchufada) se muestra
    // igual, marcado: si no, el select mentiría mostrando otra opción.
    if (!ops.some(o => o.valor === this.valor) && this.valor !== '' && this.valor != null) {
      ops.push({ valor: this.valor, texto: `${this.valor} (no está)`, falta: true });
    }
    const firma = JSON.stringify([ops, this.valor]);
    if (firma === this._firma) return;
    this._firma = firma;
    this.sel.replaceChildren(...ops.map(o => h('option', { value: String(o.valor) }, o.texto)));
    this.sel.value = String(this.valor);
    clase(this.sel, 'falta', ops.some(o => o.falta && o.valor === this.valor));
  }
}

// ── Número (MIDI: canal y notas) ──────────────────────────────────────────────────────────────────
export class Numero extends Base {
  constructor({ etiqueta, min = 0, max = 127, paso = 1, alCambiar } = {}) {
    super(alCambiar);
    Object.assign(this, { min, max });
    this.valor = min;
    this.inp = h('input', { type: 'number', class: 'num', min, max, step: paso, inputmode: 'numeric', 'aria-label': etiqueta });
    this.inp.addEventListener('change', () => {
      let v = Math.round(Number(this.inp.value));
      if (!Number.isFinite(v)) v = this.valor;
      v = limitar(v, min, max);
      this.inp.value = String(v);
      this.valor = v;
      this._proteger();
      this.alCambiar(v, true);
    });
    this.inp.addEventListener('keydown', e => { if (e.key === 'Enter') this.inp.blur(); });
    this.el = h('label', { class: 'campo-num' }, h('span', { class: 'etq' }, etiqueta), this.inp);
  }
  ocupado() { return document.activeElement === this.inp || super.ocupado(); }
  setValor(v, forzar = false) {
    if (!Number.isFinite(v) || (!forzar && this.ocupado())) return;
    this.valor = v;
    if (this.inp.value !== String(v)) this.inp.value = String(v);
  }
}

// ── Texto (nombre de un elemento) ────────────────────────────────────────────────────────────────
export class Texto extends Base {
  constructor({ etiqueta = '', max = 40, alCambiar } = {}) {
    super(alCambiar);
    this.valor = '';
    this.inp = h('input', { type: 'text', class: 'txt', maxlength: max, spellcheck: 'false', autocomplete: 'off', 'aria-label': etiqueta || null });
    this.inp.addEventListener('change', () => {
      const v = this.inp.value.trim();
      if (!v) { this.inp.value = this.valor; return; }
      this.valor = v;
      this._proteger();
      this.alCambiar(v, true);
    });
    this.inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') this.inp.blur();
      if (e.key === 'Escape') { this.inp.value = this.valor; this.inp.blur(); }
    });
    this.el = this.inp;
  }
  ocupado() { return document.activeElement === this.inp || super.ocupado(); }
  setValor(v, forzar = false) {
    if (typeof v !== 'string' || (!forzar && this.ocupado())) return;
    this.valor = v;
    if (this.inp.value !== v) this.inp.value = v;
  }
}

// ── Color (flash de los golpes) ──────────────────────────────────────────────────────────────────
// <input type=color> nativo (en el iPad abre la rueda del sistema) + el código + muestras de un toque
// para cambiar en vivo sin abrir el selector. Mientras se arrastra en el selector manda con ritmo
// ('input'); al cerrarlo, el valor final ('change').
export class ColorEntrada extends Base {
  constructor({ etiqueta = '', ayuda = '', muestras = [], alCambiar } = {}) {
    super(alCambiar);
    this.valor = '#ffffff';
    this.inp = h('input', { type: 'color', class: 'color', 'aria-label': etiqueta || null });
    this.hex = h('output', { class: 'color-hex' });
    this.inp.addEventListener('input', () => this._desdeEntrada(false));
    this.inp.addEventListener('change', () => {
      this._desdeEntrada(true);
      // Sin foco: si no, las teclas de escena quedan muertas hasta que se haga click en otro lado.
      this.inp.blur();
    });
    this.muestras = muestras.map(m => {
      const b = h('button', { type: 'button', class: 'muestra', title: m.nombre, 'aria-label': `${etiqueta}: ${m.nombre}`, 'data-color': m.color, style: { background: m.color } });
      b.addEventListener('click', () => {
        this.setValor(m.color, true);
        this._proteger();
        this.alCambiar(this.valor, true);
      });
      return b;
    });
    this.el = h('div', { class: 'fila fila-color', title: ayuda || null },
      h('span', { class: 'etq' }, etiqueta),
      h('div', { class: 'color-grupo' }, this.inp, this.hex, h('div', { class: 'muestras' }, this.muestras)));
    this._pintar();
  }
  _desdeEntrada(final) {
    const v = String(this.inp.value).toLowerCase();
    if (!RE_COLOR.test(v)) return;
    const cambio = v !== this.valor;
    this.valor = v;
    this._pintar();
    this._proteger();
    if (cambio || final) this.alCambiar(v, final);
  }
  setValor(v, forzar = false) {
    if (typeof v !== 'string' || !RE_COLOR.test(v) || (!forzar && this.ocupado())) return;
    this.valor = v.toLowerCase();
    if (this.inp.value.toLowerCase() !== this.valor) this.inp.value = this.valor;
    this._pintar();
  }
  _pintar() {
    poner(this.hex, this.valor.toUpperCase());
    for (const b of this.muestras) clase(b, 'activo', b.dataset.color.toLowerCase() === this.valor);
  }
}

// ── Medidor (barra de nivel con marca opcional) ──────────────────────────────────────────────────
export class Medidor {
  constructor({ etiqueta = '', clase: c = '' } = {}) {
    this.relleno = h('div', { class: 'med-relleno' });
    this.marca = h('div', { class: 'med-marca', hidden: true });
    this.txt = h('span', { class: 'med-valor' });
    this.barra = h('div', { class: 'med' }, this.relleno, this.marca);
    this.el = h('div', { class: `fila fila-med ${c}` }, h('span', { class: 'etq' }, etiqueta), this.barra, this.txt);
    this._f = -1;
  }
  set(f, texto = '', marca = null) {
    const v = limitar(num(f));
    if (Math.abs(v - this._f) > 0.002) { this._f = v; this.relleno.style.width = `${v * 100}%`; }
    poner(this.txt, texto);
    if (marca == null || !Number.isFinite(marca)) this.marca.hidden = true;
    else { this.marca.hidden = false; this.marca.style.left = `${limitar(marca) * 100}%`; }
  }
}

// ── Pad (golpe manual) ───────────────────────────────────────────────────────────────────────────
// Dispara al APOYAR (pointerdown), no al soltar: es un instrumento y la latencia se nota.
export class Pad {
  constructor({ texto, tecla = '', clase: c = '', alTocar }) {
    this.flash = h('span', { class: 'pad-flash' });
    this.el = h('button', { type: 'button', class: `pad ${c}`, title: tecla ? `Tecla ${tecla}` : null },
      this.flash, h('span', { class: 'pad-txt' }, texto), tecla ? h('kbd', { class: 'pad-tecla' }, tecla) : null);
    let ultimo = 0;
    this.el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      ultimo = ahora();
      this.apretar();
      alTocar();
    });
    // Enter / espacio con el foco en el pad (el click que sigue al pointerdown se ignora).
    this.el.addEventListener('click', () => { if (ahora() - ultimo > 600) { this.apretar(); alTocar(); } });
  }
  apretar() {
    try { this.el.animate([{ transform: 'scale(0.97)' }, { transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' }); } catch { /* nada */ }
  }
  destellar(fuerza = 1) {
    try {
      this.flash.animate([{ opacity: 0.35 + 0.6 * limitar(num(fuerza, 1)) }, { opacity: 0 }], { duration: 450, easing: 'cubic-bezier(.2,.7,.3,1)' });
    } catch { /* nada */ }
  }
}

// Un botón común con un "apretón" visual cuando se lo dispara desde el teclado.
// texto puede ser un string o una lista (p. ej. [título, h('small', …)] para dos renglones).
export function boton(texto, alTocar, { clase: c = '', titulo = '', tecla = '' } = {}) {
  const b = h('button', { type: 'button', class: `boton ${c}`, title: titulo || (tecla ? `Tecla ${tecla}` : null) },
    h('span', { class: 'boton-txt' }, texto), tecla ? h('kbd', {}, tecla) : null);
  b.addEventListener('click', () => alTocar());
  return b;
}
export function apretar(el) {
  try { el?.animate([{ transform: 'scale(0.96)', filter: 'brightness(1.6)' }, { transform: 'scale(1)', filter: 'brightness(1)' }], { duration: 220, easing: 'ease-out' }); } catch { /* nada */ }
}

// Botón con confirmación en dos toques (sin confirm(): no bloquea la página ni pide un diálogo).
export function botonConfirmar(texto, accion, { clase: c = '', armado = '¿SEGURO? TOCÁ OTRA VEZ' } = {}) {
  const b = h('button', { type: 'button', class: `boton ${c}` });
  const txt = () => (typeof texto === 'function' ? texto() : texto);
  b.textContent = txt();
  let timer = 0;
  const desarmar = () => { clearTimeout(timer); timer = 0; b.classList.remove('armado'); b.textContent = txt(); };
  b.addEventListener('click', () => {
    if (timer) { desarmar(); accion(); return; }
    b.classList.add('armado');
    b.textContent = armado;
    timer = setTimeout(desarmar, 3500);
  });
  b.refrescar = () => { if (!timer) b.textContent = txt(); };
  return b;
}

// ── Plegable (recuerda si estaba abierto, por dispositivo) ───────────────────────────────────────
export function plegable(titulo, hijos, { clave, abierto = false } = {}) {
  const d = h('details', { class: 'plegable' }, h('summary', {}, titulo), h('div', { class: 'pleg-cuerpo' }, hijos));
  const g = clave ? leerLocal(`plegable:${clave}`) : null;
  d.open = g != null ? g === '1' : abierto;
  if (clave) d.addEventListener('toggle', () => escribirLocal(`plegable:${clave}`, d.open ? '1' : '0'));
  return d;
}

// ── Pastilla de estado (cabecera) ────────────────────────────────────────────────────────────────
export class Pastilla {
  constructor(etiqueta) {
    this.det = h('span', { class: 'pas-det' });
    this.el = h('div', { class: 'pastilla apagado' }, h('span', { class: 'pas-luz' }), h('b', {}, etiqueta), this.det);
    this._nivel = 'apagado';
  }
  set(nivel, detalle = '', titulo = '') {
    if (nivel !== this._nivel) {
      this.el.classList.remove(this._nivel);
      this.el.classList.add(nivel);
      this._nivel = nivel;
    }
    poner(this.det, detalle);
    if (this.el.title !== titulo) this.el.title = titulo;
  }
}

// ── Lienzo: canvas nítido (devicePixelRatio) que se redibuja sólo cuando algo cambió ───────────────
export class Lienzo {
  constructor(clase_, dibujar) {
    this.canvas = h('canvas', { class: clase_ });
    this.dibujar = dibujar;
    this.sucio = true;
    try { new ResizeObserver(() => { this.sucio = true; }).observe(this.canvas); } catch { /* sin RO: igual se marca sucio */ }
  }
  pintar() {
    if (!this.sucio) return;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    if (!W || !H) return;            // oculto: se dibuja cuando aparezca
    this.sucio = false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(W * dpr), hh = Math.round(H * dpr);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== hh) this.canvas.height = hh;
    const g = this.canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    this.dibujar(g, W, H);
  }
}
