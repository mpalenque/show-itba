// Botonera de prueba: en vez de getDisplayMedia (no anda sin ventana) manda un lienzo animado con
// canvas.captureStream(30). Arriba dibuja Date.now() en binario (24 bloques blancos/negros) para que
// la salida mida la latencia de punta a punta.
//   ?auto=1  empieza a mandar solo
import { Enlace } from '../src/comun/Enlace.js';
import { EmisorRTC } from '../src/comun/rtc.js';

const q = new URLSearchParams(location.search);
const lienzo = document.getElementById('lienzo');
const otro = Object.assign(document.createElement('canvas'), { width: 1024, height: 576 });
let actual = lienzo;
let stream = null;
let mudo = false;              // simula una botonera que se colgó (no contesta ni avisa)
const enviados = [];

const enlace = new Enlace({
  rol: 'control',
  alMensaje: m => {
    if (m.t === 'hola') emisor.id = m.id;
    if (!mudo) emisor.mensaje(m);
  },
});
const emisor = new EmisorRTC({
  enviar: m => { if (m.t === 'rtc') enviados.push(m); return enlace.enviar(m); },
  alEstado: e => { document.getElementById('estado').textContent = JSON.stringify(e, null, 1); },
});
enlace.conectar();

function dibujar(c, t) {
  const g = c.getContext('2d');
  const W = c.width, H = c.height;
  g.fillStyle = `hsl(${(t / 20) % 360} 60% 35%)`;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(W / 2 + Math.cos(t / 400) * W * 0.3, H / 2 + Math.sin(t / 300) * H * 0.25, H * 0.12, 0, 7); g.fill();
  g.font = `bold ${Math.round(H * 0.12)}px Menlo, monospace`;
  g.fillText(`${(t / 1000).toFixed(2)} s · ${c === otro ? 'OTRA VENTANA' : 'llamada'}`, W * 0.05, H * 0.9);
  // marca de tiempo: 24 bits de Date.now(), bloques de W/32 × H/18
  const marca = Date.now() & 0xffffff;
  const bw = W / 32, bh = H / 18;
  for (let i = 0; i < 24; i++) {
    g.fillStyle = (marca >> (23 - i)) & 1 ? '#fff' : '#000';
    g.fillRect(i * bw, 0, bw, bh);
  }
}
function bucle(t) {
  requestAnimationFrame(bucle);
  dibujar(actual, t);
}
requestAnimationFrame(bucle);

window.prueba = {
  emisor, enlace, enviados,
  iniciar() {
    actual = lienzo;
    stream = lienzo.captureStream(30);
    emisor.setStream(stream);
    return true;
  },
  cortar() {
    emisor.setStream(null);
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    return true;
  },
  // "Compartir otra ventana" con la conexión andando: stream nuevo (otro tamaño).
  otraVentana() {
    const viejo = stream;
    actual = otro;
    stream = otro.captureStream(30);
    emisor.setStream(stream);
    viejo?.getTracks().forEach(t => t.stop());
    return true;
  },
  // Vuelve a mandar TODAS las ofertas y candidatos que ya mandó (repetidos y viejos).
  repetirOfertas() {
    const viejos = enviados.filter(m => m.tipo === 'oferta' || m.tipo === 'candidato');
    for (const m of viejos) enlace.enviar(m);
    return viejos.length;
  },
  // Botonera colgada: corta sus conexiones SIN avisar 'cortar' y deja de contestar pedidos.
  desaparecer() {
    mudo = true;
    for (const c of emisor._con.values()) { try { c.pc.close(); } catch { /* nada */ } }
    emisor._con.clear();
    return true;
  },
  volver() { mudo = false; return true; },
  parametros() {
    return [...emisor._con.values()].map(c => {
      const p = c.sender?.getParameters?.() ?? {};
      return {
        maxBitrate: p.encodings?.[0]?.maxBitrate ?? null,
        maxFramerate: p.encodings?.[0]?.maxFramerate ?? null,
        escala: p.encodings?.[0]?.scaleResolutionDownBy ?? null,
        degradationPreference: p.degradationPreference ?? null,
        contentHint: c.sender?.track?.contentHint ?? null,
        estado: c.pc.connectionState,
      };
    });
  },
};
if (q.get('auto') === '1') window.prueba.iniciar();
