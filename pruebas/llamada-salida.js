// Salida de prueba: Llamada con fuente 'rtc' conectada a la sala real. Sólo maneja la señalización
// de la llamada (no manda 'estado' ni nada más a la sala: no molesta a la salida de verdad).
// Decodifica la marca de tiempo que dibuja la botonera de prueba para medir la latencia.
import { Enlace } from '../src/comun/Enlace.js';
import { Llamada } from '../src/vision/Llamada.js';

const p = {
  hayVideo: false, nulos: 0, cambiosStream: 0, cuadros: 0, contador: null, latencia: null,
  pedidos: 0, controles: null, ancho: 0, alto: 0, mediaDt: [], linea: [],
};
const t0 = performance.now();
const anotar = (que, m) => { if (p.linea.length < 300) p.linea.push(`${Math.round(performance.now() - t0)} ${que} ${m?.tipo ?? m?.t ?? ''}${m?.candidato ? ' ' + String(m.candidato.candidate).split(' ').slice(4, 8).join(' ') : ''}`); };
const enlace = new Enlace({
  rol: 'salida',
  alMensaje: m => {
    if (m.t === 'controles') { p.controles = m.n; anotar('←', { tipo: 'controles ' + m.n }); }
    if (m.t === 'rtc') anotar('←', m);
    ll.mensaje(m);
  },
});
const ll = new Llamada({
  enviar: m => { if (m.t === 'rtc' && m.tipo === 'pedir') p.pedidos++; if (m.t === 'rtc') anotar('→', m); return enlace.enviar(m); },
});
ll.setConfig({ llamada: { fuente: 'rtc' } });
enlace.conectar();

const vista = document.getElementById('vista'), cv = vista.getContext('2d');
const lector = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
const cl = lector.getContext('2d', { willReadFrequently: true });
let ultimo = null, tLeer = 0, mediaPrev = null;

function observar(v) {
  const cb = (_, meta) => {
    if (ll.video !== v) return;
    p.cuadros++;
    if (mediaPrev !== null && p.mediaDt.length < 400) p.mediaDt.push(+(meta.mediaTime - mediaPrev).toFixed(4));
    mediaPrev = meta.mediaTime;
    v.requestVideoFrameCallback(cb);
  };
  v.requestVideoFrameCallback(cb);
}

function cuadro(t) {
  requestAnimationFrame(cuadro);
  const v = ll.video;
  if (v !== ultimo) {
    if (v && !ultimo) { p.hayVideo = true; anotar('VIDEO', { tipo: `${v.videoWidth}x${v.videoHeight}` }); }
    if (!v && ultimo) { p.hayVideo = false; p.nulos++; }
    if (v) { p.cambiosStream++; mediaPrev = null; observar(v); }
    ultimo = v;
  }
  cv.fillStyle = '#000'; cv.fillRect(0, 0, vista.width, vista.height);
  if (v) {
    cv.drawImage(v, 0, 0, vista.width, vista.height);
    p.ancho = v.videoWidth; p.alto = v.videoHeight;
    if (t - tLeer > 150) { tLeer = t; leerMarca(v); }
  }
  document.getElementById('estado').textContent =
    `${JSON.stringify(ll.estado)}\ncuadros ${p.cuadros} · latencia ${p.latencia} ms · pedidos ${p.pedidos} · botoneras ${p.controles}`;
}
requestAnimationFrame(cuadro);

// Estados de la conexión (para ver cómo se entera la salida de que la botonera desapareció).
let firmaPc = '';
setInterval(() => {
  const r = ll._receptor, pc = r?._pc;
  const f = `${r?.estado} pc:${pc ? pc.connectionState + '/' + pc.iceConnectionState : '-'}`;
  if (f !== firmaPc) { firmaPc = f; anotar('ESTADO', { tipo: f }); }
}, 250);

function leerMarca(v) {
  cl.drawImage(v, 0, 0, lector.width, lector.height);
  const W = lector.width, H = lector.height;
  let marca = 0;
  for (let i = 0; i < 24; i++) {
    const d = cl.getImageData(Math.floor((i + 0.5) * W / 32), Math.floor(0.5 * H / 18), 1, 1).data;
    marca = (marca << 1) | ((d[0] + d[1] + d[2]) / 3 > 127 ? 1 : 0);
  }
  const lat = ((Date.now() & 0xffffff) - marca + 0x1000000) % 0x1000000;
  p.latencia = lat < 10000 ? lat : null;
  p.contador = marca;
}

p.medir = () => ({
  hayVideo: p.hayVideo, nulos: p.nulos, cambiosStream: p.cambiosStream, cuadros: p.cuadros,
  contador: p.contador, latencia: p.latencia, pedidos: p.pedidos, controles: p.controles,
  ancho: p.ancho, alto: p.alto, estado: ll.estado,
  mediaDt: p.mediaDt.slice(-10),
});
p.enlace = enlace;
p.ll = ll;
window.prueba = p;
