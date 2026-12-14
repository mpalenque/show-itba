import { CONFIG_DEFECTO, IDS_ESCENA, esObjeto, mezclar, normalizar } from './config.js';
import { listarLocales } from './archivosLocales.js';
import { ALCANCE } from './modo.js';

// LA SALA SIN SERVIDOR (GitHub Pages): hace dentro del navegador lo mismo que server/sala.mjs, para
// que la salida y la botonera se hablen sin ningún programa corriendo en la compu.
//
// Cada página (salida o botonera) abre un SocketLocal: se usa igual que un WebSocket (Enlace no nota
// la diferencia). Por debajo, todas las páginas del mismo sitio en el mismo navegador comparten un
// BroadcastChannel; la configuración y la foto para retomar la escena quedan en localStorage.
//
//   botonera → salidas   : escena, accion, rtc
//   iPad que dibuja ↔ salida: { t:'ipad', m } → salida; lo que la salida manda como { t:'peces', m }
//                          (pantalla, estado, aviso) → a los iPads (public/ipad.html, SocketCanal)
//   salida → botoneras   : estado, vision, miniatura, miniatura-llamada, evento, dispositivos, rtc
//   a todos              : config (la botonera la mezcla, la guarda y la reparte)
//   a cada página        : hola, config, controles {n} / salida {viva}, restaurar, archivos, red
//
// Presencia: cada página avisa "estoy" una vez por segundo (y cualquier mensaje suyo cuenta igual);
// tres segundos sin noticias = se fue. Una página oculta (pestaña de fondo, ventana minimizada: Chrome
// le frena los relojes a uno por minuto) avisa que está oculta y se la espera hasta 70 s.
//
// La foto para retomar la escena va en sessionStorage: sobrevive a recargar la pestaña de la salida,
// pero no a cerrarla (una salida abierta de nuevo, horas después, arranca en negro).

const CANAL = `itba-sala:${ALCANCE}`;
const CLAVE_CONFIG = `itba.config:${ALCANCE}`;
const CLAVE_PERSISTENTE = `itba.persistente:${ALCANCE}`;
let yaRestaure = false;   // 'restaurar' sólo en la primera conexión de cada carga de página
const DESDE_SALIDA = new Set(['estado', 'vision', 'miniatura', 'miniatura-llamada', 'evento', 'dispositivos']);

function leerConfig() {
  try { return normalizar(JSON.parse(localStorage.getItem(CLAVE_CONFIG) ?? '{}')); }
  catch { return normalizar({}); }
}
function guardarConfig(c) {
  try { localStorage.setItem(CLAVE_CONFIG, JSON.stringify(c)); } catch (e) { console.warn('[sala local] no pude guardar la configuración', e); }
}

// Los archivos que vinieron con el sitio (lista generada al compilar) + los cargados en el navegador.
async function listarArchivos() {
  const lista = async carpeta => {
    try {
      const r = await fetch(new URL(`${carpeta}/lista.json`, document.baseURI), { cache: 'no-cache' });
      const j = r.ok ? await r.json() : [];
      return Array.isArray(j) ? j.filter(x => typeof x === 'string') : [];
    } catch { return []; }
  };
  const [elementos, audio, locales] = await Promise.all([lista('elementos'), lista('audio'), listarLocales()]);
  return { t: 'archivos', elementos: [...elementos, ...locales], audio };
}

export class SocketLocal {
  constructor(rol) {
    this.rol = rol === 'salida' ? 'salida' : 'control';
    this.id = `${this.rol === 'salida' ? 's' : 'c'}-${Math.random().toString(36).slice(2, 8)}`;
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.pares = new Map();          // id → { rol, t }
    this.ultimoN = -1;
    this.ultimaFoto = 0;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this.canal = new BroadcastChannel(CANAL);
    this.canal.onmessage = e => this._delCanal(e.data);
    this._alIrse = () => this.close();
    addEventListener('pagehide', this._alIrse);
    this._alCambiarVisibilidad = () => this._avisarQueEstoy();
    document.addEventListener('visibilitychange', this._alCambiarVisibilidad);
    setTimeout(() => this._abrir(), 0);
  }

  _abrir() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.onopen?.();
    this._entregar({ t: 'hola', id: this.id, rol: this.rol });
    this._entregar({ t: 'config', config: leerConfig() });
    if (this.rol === 'salida') {
      if (!yaRestaure) {
        yaRestaure = true;
        try {
          const p = JSON.parse(sessionStorage.getItem(CLAVE_PERSISTENTE) ?? 'null');
          if (p?.estado && p.estado.escena !== '0' && Date.now() - p.hora < 5 * 60 * 1000) this._entregar({ t: 'restaurar', estado: p.estado });
        } catch { /* sin foto */ }
      }
    } else {
      this._entregar({ t: 'red', urls: [] });
      listarArchivos().then(a => this._entregar(a));
    }
    this._publicarPresencia(true);
    this._avisarQueEstoy();
    this.latido = setInterval(() => { this._avisarQueEstoy(); this._podar(); }, 1000);
  }

  _avisarQueEstoy() { this._postear({ k: 'estoy', id: this.id, rol: this.rol, oculta: document.hidden }); }

  _podar() {
    const ahora = Date.now();
    for (const [id, p] of this.pares) if (ahora - p.t > (p.oculta ? 70000 : 3200)) this.pares.delete(id);
    this._publicarPresencia();
  }

  _vista(id, rol, oculta) {
    if (!id || id === this.id) return false;
    const nueva = !this.pares.has(id);
    const antes = this.pares.get(id);
    this.pares.set(id, { rol: rol === 'salida' ? 'salida' : 'control', t: Date.now(), oculta: oculta ?? antes?.oculta ?? false });
    return nueva;
  }

  _cuantos(rol) { let n = 0; for (const p of this.pares.values()) if (p.rol === rol) n++; return n; }

  _publicarPresencia(forzar = false) {
    const n = this._cuantos(this.rol === 'salida' ? 'control' : 'salida');
    if (!forzar && n === this.ultimoN) return;
    this.ultimoN = n;
    if (this.rol === 'salida') this._entregar({ t: 'controles', n });
    else this._entregar({ t: 'salida', viva: n > 0, n });
  }

  _delCanal(d) {
    if (this.readyState !== 1 || !esObjeto(d)) return;
    if (d.k === 'estoy' || d.k === 'chau') {
      if (d.id === this.id) return;
      if (d.k === 'chau') this.pares.delete(d.id);
      else if (this._vista(d.id, d.rol, !!d.oculta)) this._avisarQueEstoy();   // que la otra página también me vea enseguida
      this._publicarPresencia();
      return;
    }
    if (d.k !== 'msg' || !esObjeto(d.m)) return;
    // Cualquier mensaje de otra página también dice que está viva.
    if (d.desde && this._vista(d.desde, d.rolDesde)) { this._avisarQueEstoy(); this._publicarPresencia(); }
    if (d.para && d.para !== this.rol) return;
    if (d.m.t === 'rtc' && d.m.para && d.m.para !== this.id) return;
    this._entregar(d.m);
  }

  send(texto) {
    if (this.readyState !== 1) return;
    let m;
    try { m = typeof texto === 'string' ? JSON.parse(texto) : texto; } catch { return; }
    if (!esObjeto(m) || typeof m.t !== 'string') return;
    if (m.t === 'ping') { this._entregar({ t: 'pong' }); return; }

    if (m.t === 'rtc') { this._difundir(this.rol === 'control' ? 'salida' : 'control', { ...m, de: this.id }); return; }

    if (this.rol === 'control') {
      if (m.t === 'config' && esObjeto(m.cambios)) {
        const c = normalizar(mezclar(leerConfig(), m.cambios));
        guardarConfig(c);
        this._aTodos({ t: 'config', config: c });
        return;
      }
      if (m.t === 'config-reset') {
        const seccion = typeof m.seccion === 'string' ? m.seccion : '';
        let c = leerConfig();
        if (seccion && seccion in CONFIG_DEFECTO) c = normalizar({ ...c, [seccion]: CONFIG_DEFECTO[seccion] });
        else if (!seccion) c = normalizar({});
        guardarConfig(c);
        this._aTodos({ t: 'config', config: c });
        return;
      }
      if (m.t === 'archivos') {
        // También a las otras botoneras (una cargó un archivo nuevo) y a la salida, que recarga los
        // elementos guardados en el navegador por si se reemplazó uno con el mismo nombre.
        listarArchivos().then(a => this._aTodos(a, 'control'));
        this._difundir('salida', { t: 'archivos-locales' });
        return;
      }
      if (m.t === 'escena' && !IDS_ESCENA.includes(m.id)) return;
      if (m.t === 'escena' || m.t === 'accion') this._difundir('salida', { ...m, de: this.id });
      return;
    }

    // Desde la salida.
    if (m.t === 'peces') { if (esObjeto(m.m)) this._postear({ k: 'msg', para: 'ipad', m: m.m }); return; }
    if (!DESDE_SALIDA.has(m.t)) return;
    if (m.t === 'estado' && esObjeto(m.persistente)) {
      // Al instante si cambió la escena, el fondo, la mezcla, la llamada, el apagón o el modo/lado de
      // un territorio; si sólo se movió un borde, una vez por segundo.
      const p = m.persistente;
      const terr = Array.isArray(p.territorios) ? p.territorios.map(t => `${t?.lado}${t?.modo}`).join(',') : '';
      const firma = `${p.escena}|${p.base}|${p.mezclado}|${p.llamadaAbierta}|${p.apagado}|${terr}`;
      if (firma !== this.firmaFoto || Date.now() - this.ultimaFoto > 1000) {
        this.firmaFoto = firma;
        this.ultimaFoto = Date.now();
        try { sessionStorage.setItem(CLAVE_PERSISTENTE, JSON.stringify({ estado: p, hora: Date.now() })); } catch { /* lleno */ }
      }
    }
    this._difundir('control', m);
  }

  _postear(d) { try { this.canal.postMessage(d); } catch (e) { console.warn('[sala local]', e); } }
  _difundir(rol, m) { this._postear({ k: 'msg', para: rol, m, desde: this.id, rolDesde: this.rol }); }
  // A todas las páginas (de un rol, o de todos) Y a esta misma: BroadcastChannel no se entrega a sí mismo.
  _aTodos(m, rol = null) {
    this._postear({ k: 'msg', para: rol, m, desde: this.id, rolDesde: this.rol });
    if (!rol || rol === this.rol) this._entregar(m);
  }
  _entregar(m) {
    const texto = JSON.stringify(m);
    queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data: texto }); });
  }

  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    clearInterval(this.latido);
    removeEventListener('pagehide', this._alIrse);
    document.removeEventListener('visibilitychange', this._alCambiarVisibilidad);
    this._postear({ k: 'chau', id: this.id });
    try { this.canal.close(); } catch { /* ya */ }
    this.onclose?.();
  }
}
