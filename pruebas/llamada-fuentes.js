// Fuentes de la Llamada (archivo / dispositivo / rtc) cambiadas en caliente, liberación de recursos,
// entradas basura, y robustez de Manos (recorte, cambio de modo, dejar de llamar a procesar).
import { Llamada } from '../src/vision/Llamada.js';
import { Manos } from '../src/vision/Manos.js';

const res = { pasos: [], errores: [] };
addEventListener('error', e => res.errores.push(String(e.message)));
addEventListener('unhandledrejection', e => res.errores.push(String(e.reason?.message ?? e.reason)));
const log = (nombre, ok, detalle = '') => {
  res.pasos.push({ nombre, ok: !!ok, detalle });
  document.getElementById('log').textContent += `${ok ? 'ok ' : 'MAL'} ${nombre} ${detalle}\n`;
};
const dormir = ms => new Promise(r => setTimeout(r, ms));
async function esperar(f, ms = 8000) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { try { if (f()) return true; } catch { /* todavía */ } await dormir(50); }
  return false;
}
const cfg = llamada => ({ llamada: { recorte: { l: 0, r: 0, t: 0, b: 0 }, ...llamada }, shaker: { modo: 'mano', sensibilidad: 1 } });

// Dibujo continuo (para la captura) y Manos procesando lo que haya.
const ll = new Llamada({ enviar: () => false });
let golpes = 0;
const manos = new Manos({ alGolpe: () => { golpes++; } });
let procesando = true;
const vista = document.getElementById('vista').getContext('2d');
(function cuadro() {
  requestAnimationFrame(cuadro);
  const v = ll.video;
  if (procesando) manos.procesar(v, performance.now());
  vista.fillStyle = '#000'; vista.fillRect(0, 0, 640, 360);
  if (v) vista.drawImage(v, 0, 0, 640, 360);
  vista.fillStyle = '#ff0';
  for (const m of manos.manos) { vista.beginPath(); vista.arc(m.x * 640, m.y * 360, Math.max(4, m.tam * 360), 0, 7); vista.stroke(); }
  vista.fillText(ll.estado.detalle, 8, 16);
})();

try {
  // ── archivo ──
  ll.setConfig(cfg({ fuente: 'archivo', archivo: 'pruebas/medios/llamada-mano.mp4' }));
  log('archivo: hay video', await esperar(() => ll.video), JSON.stringify(ll.estado));
  const v1 = ll.video;
  log('archivo: 1280×720', ll.estado.ancho === 1280 && ll.estado.alto === 720);
  const mini = ll.miniatura(320);
  log('miniatura', typeof mini === 'string' && mini.startsWith('data:image/jpeg') && mini.length > 2000, `${mini?.length ?? 0} bytes`);
  ll.setConfig({ ...cfg({ fuente: 'archivo', archivo: 'pruebas/medios/llamada-mano.mp4', alto: 0.5, espejo: true }), audio: { master: 0.3 } });
  await dormir(300);
  log('setConfig con lo mismo no reabre', ll.video === v1);

  // ── Manos ANTES de iniciar (Show le da la configuración en el constructor, antes de iniciar()) ──
  // procesar() ya se viene llamando cada cuadro desde el principio (bucle de arriba), con el video
  // sacudiendo: tiene que ser un no-op hasta que el modelo cargue.
  manos.setConfig(cfg({}));
  ll.video.currentTime = 2.2;   // sacudiendo
  await dormir(800);
  log('antes de iniciar: setConfig no rompe, procesar es un no-op',
    manos.estado.modelo === 'cargando' && manos.estado.error === null && golpes === 0 && manos.manos.length === 0 && manos.sonajero === 0 && !manos._w && !manos._lm,
    JSON.stringify(manos.estado));

  // ── Manos sobre el archivo: recorte que incluye la mano y recorte que la deja afuera ──
  ll.video.currentTime = 0;     // mano quieta (0–2 s): las posiciones con y sin recorte se comparan quietas
  const tIniciar = performance.now();
  await manos.iniciar();
  log(`iniciar() en ${Math.round(performance.now() - tIniciar)} ms`, true);
  log('manos cargó', manos.estado.modelo === 'ok', JSON.stringify(manos.estado));
  manos.setConfig(cfg({}));
  log('manos ve la mano (sin recorte)', await esperar(() => manos.manos.length > 0, 8000), JSON.stringify(manos.manos[0] ?? null));
  const xSin = manos.manos[0]?.x;
  manos.setConfig(cfg({ recorte: { l: 0.35, r: 0.0, t: 0.05, b: 0.05 } }));
  await dormir(200);
  const conRecorte = await esperar(() => manos.manos.length > 0, 8000);
  const xCon = manos.manos[0]?.x;
  log('recorte con la mano adentro: coordenadas del video completo', conRecorte && Math.abs(xCon - xSin) < 0.08, `x sin recorte ${xSin?.toFixed(3)} · con recorte ${xCon?.toFixed(3)}`);
  manos.setConfig(cfg({ recorte: { l: 0, r: 0.45, t: 0, b: 0 } }));
  await dormir(1500);
  let vistas = 0;
  for (let i = 0; i < 20; i++) { vistas += manos.manos.length; await dormir(50); }
  log('recorte que deja la mano afuera: no ve manos', vistas === 0, `${vistas}`);
  manos.setConfig(cfg({}));
  // cambio de modo en caliente
  manos.setConfig({ ...cfg({}), shaker: { modo: 'movimiento', sensibilidad: 1 } });
  await dormir(1500);
  log('modo movimiento en caliente', manos.estado.modo === 'movimiento' && manos.estado.ms > 0, JSON.stringify(manos.estado));
  manos.setConfig({ ...cfg({}), shaker: { modo: 'mano', sensibilidad: 2 } });
  await dormir(1500);
  log('vuelta a modo mano', manos.estado.modo === 'mano' && manos.estado.modelo === 'ok', JSON.stringify(manos.estado));
  // dejar de llamar a procesar: el sonajero no queda colgado
  ll.video.currentTime = 2.2;   // sacudiendo
  await dormir(700);
  const sonando = manos.sonajero;
  procesando = false;
  await dormir(400);
  log('sin procesar: sonajero → 0 y manos → []', manos.sonajero === 0 && manos.manos.length === 0, `antes ${sonando.toFixed(2)}`);
  procesando = true;
  manos.procesar(null, performance.now());
  manos.procesar(undefined, NaN);
  manos.procesar({ videoWidth: 0 }, 5);
  log('procesar con basura no lanza', true);

  // ── archivo que no existe ──
  ll.setConfig(cfg({ fuente: 'archivo', archivo: 'no-existe.mp4' }));
  const error = await esperar(() => ll.estado.detalle.startsWith('error'), 6000);
  log('archivo inexistente: error explicado y sin video', error && !ll.video, ll.estado.detalle);
  // (currentSrc queda con la dirección vieja; lo que importa es que soltó el decodificador)
  log('el video anterior quedó suelto', v1.paused && v1.readyState === 0 && v1.networkState === 0 && !v1.getAttribute('src'), `readyState ${v1.readyState} · networkState ${v1.networkState}`);

  // ── dispositivo (la cámara falsa de Chrome) ──
  ll.setConfig(cfg({ fuente: 'dispositivo', deviceId: '' }));
  log('dispositivo por defecto: hay video', await esperar(() => ll.video, 8000), JSON.stringify(ll.estado));
  const pista = ll._stream?.getVideoTracks()[0];
  ll.setConfig(cfg({ fuente: 'dispositivo', deviceId: 'no-existe' }));
  const err2 = await esperar(() => ll.estado.detalle.startsWith('error'), 6000);
  log('dispositivo inexistente: error y sin video', err2 && !ll.video, ll.estado.detalle);
  log('la cámara anterior se apagó', pista?.readyState === 'ended', pista?.readyState);

  // ── rtc sin botonera ──
  ll.setConfig(cfg({ fuente: 'rtc' }));
  await dormir(300);
  log('rtc sin botonera: sin video, detalle claro', !ll.video && ll.estado.detalle.startsWith('rtc:'), ll.estado.detalle);
  ll.mensaje({ t: 'controles', n: 0 });
  await dormir(50);
  log('rtc con 0 botoneras', ll.estado.detalle.includes('no hay botonera'), ll.estado.detalle);

  // ── basura ──
  for (const x of [null, undefined, 3, 'x', {}, { t: 'rtc' }, { t: 'rtc', tipo: 'oferta', sdp: 'basura', de: 'c9' }, { t: 'rtc', tipo: 'candidato', candidato: 'x' }, { t: 'controles', n: 'muchos' }]) ll.mensaje(x);
  for (const x of [null, undefined, {}, { llamada: null }, { llamada: { fuente: 'cualquiera' } }]) ll.setConfig(x);
  manos.setConfig(null); manos.setConfig({ shaker: { sensibilidad: 'mucha' }, llamada: { recorte: { l: NaN, r: -3, t: 9 } } });
  await dormir(500);
  log('entradas basura no lanzan', true, JSON.stringify(ll.estado));
  ll.detener();
  log('detener: sin video', !ll.video && ll.estado.fuente === null);
  manos.detener();
  log('manos.detener: sin modelo ni worker, procesar vuelve a ser no-op', !manos._w && !manos._lm && manos.estado.modelo === 'cargando' && manos.manos.length === 0);

  // ── detener() en plena carga: lo que termine de cargar después se descarta (no quedan workers) ──
  const m2 = new Manos({});
  m2.iniciar();
  await dormir(30);
  m2.detener();
  await dormir(4000);
  log('detener durante la carga: no revive', !m2._w && !m2._lm && m2.estado.modelo === 'cargando', JSON.stringify(m2.estado));
  // y se puede volver a iniciar
  await m2.iniciar();
  log('iniciar de nuevo después de detener', m2.estado.modelo === 'ok' && !!m2._w, JSON.stringify(m2.estado));
  m2.detener();

  // ── Llamada creada antes que el enlace (como en main.js: enviar devuelve undefined) ──
  // El primer pedido no salió: el 'controles' que llega al conectar tiene que pedir enseguida.
  const enviados = [];
  let enlaceListo = false;
  const l2 = new Llamada({ enviar: m => { if (!enlaceListo) return undefined; enviados.push(m); return true; } });
  l2.setConfig(cfg({ fuente: 'rtc' }));
  await dormir(20);
  enlaceListo = true;
  l2.mensaje({ t: 'controles', n: 1 });
  log('rtc: el pedido que no salió no cuenta, el de "controles" sale enseguida', enviados.filter(m => m.tipo === 'pedir').length === 1, JSON.stringify(enviados));
  l2.detener();
} catch (e) {
  res.errores.push(`prueba: ${e.stack ?? e}`);
}
res.terminado = true;
window.fuentes = res;
