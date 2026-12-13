import { SIN_SERVIDOR } from './modo.js';
import { SocketLocal } from './SalaLocal.js';

// Conexión de una página (salida o botonera) con la sala del servidor (server/sala.mjs), por
// WebSocket en el mismo puerto de la página (`/ws?rol=...`). Se reconecta sola: si el servidor se
// reinicia, la salida sigue mostrando y sonando, y todo vuelve a enlazarse cuando la sala vuelve.
// Sin servidor (GitHub Pages, ver modo.js) la sala corre en el navegador (SalaLocal.js): mismo trato.
//
//   const enlace = new Enlace({ rol: 'salida' | 'control', alMensaje: m => {}, alConectar: () => {} });
//   new Enlace({ rol: 'salida', params: { monitor: '1' } })   parámetros extra para la sala (una salida monitor)
//   enlace.conectar();  enlace.enviar({ t: '...' }) → true si salió;  enlace.conectado;  enlace.id
export class Enlace {
  constructor({ rol, alMensaje, alConectar, alCaer, params = null } = {}) {
    this.rol = rol;
    this.params = params && typeof params === 'object' ? params : {};
    this.alMensaje = alMensaje;
    this.alConectar = alConectar;
    this.alCaer = alCaer;
    this.conectado = false;
    this.id = null;          // lo asigna el servidor (mensaje `hola`)
    this.espera = 500;
    this.ultimo = 0;
    this.ws = null;
    this.reintento = 0;
    // Un socket "abierto" sin respuesta por 6 s se da por caído (Wi-Fi que se cortó, Mac que durmió).
    setInterval(() => {
      // (Sin servidor no hay red que se pueda caer: y en una pestaña de fondo los relojes se frenan.)
      if (!SIN_SERVIDOR && this.ws && this.conectado && performance.now() - this.ultimo > 6000) this._caer(this.ws);
      else this.enviar({ t: 'ping' });
    }, 2000);
  }

  conectar() {
    clearTimeout(this.reintento);
    if (this.ws && this.ws.readyState < 2) return;
    let ws;
    if (SIN_SERVIDOR) ws = new SocketLocal(this.rol);
    else {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const extra = Object.entries(this.params).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('');
      ws = new WebSocket(`${proto}://${location.host}/ws?rol=${encodeURIComponent(this.rol)}${extra}`);
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.conectado = true; this.espera = 500; this.ultimo = performance.now();
      this.alConectar?.();
    };
    ws.onmessage = e => {
      if (this.ws !== ws) return;
      this.ultimo = performance.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m?.t === 'pong') return;
      if (m?.t === 'hola') this.id = m.id;
      this.alMensaje?.(m);
    };
    ws.onclose = ws.onerror = () => this._caer(ws);
  }

  _caer(ws) {
    if (this.ws !== ws) return;
    const estaba = this.conectado;
    this.ws = null; this.conectado = false;
    ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
    try { ws.close(); } catch { /* ya estaba cerrado */ }
    if (estaba) this.alCaer?.();
    this.reintento = setTimeout(() => this.conectar(), this.espera);
    this.espera = Math.min(this.espera * 2, 3000);
  }

  enviar(m) {
    if (this.ws?.readyState !== 1) return false;
    // Un enlace atascado (bufferedAmount alto) no acumula miniaturas: se descartan.
    if (m?.t === 'miniatura' && this.ws.bufferedAmount > 256 * 1024) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }
}
