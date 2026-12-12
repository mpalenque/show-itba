// Servidor estático AISLADO para las pruebas de la visión del escenario: sirve la carpeta del
// proyecto (y public/ en la raíz, como Vite) en otro puerto, SIN Vite y sin HMR. Así una prueba de
// varios minutos no se corta cuando otro agente guarda un archivo y el Vite del 5190 recarga las
// páginas. Los módulos de src/vision/ no tienen importaciones "desnudas": el navegador los carga tal
// cual.
//
//   const srv = await levantarServidor(5197);   // → { base: 'http://127.0.0.1:5197', bajar() }
//   node tools/escenario-servidor.mjs [puerto]   // a mano, para mirar las páginas de prueba
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLICO = join(RAIZ, 'public');
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.onnx': 'application/octet-stream', '.task': 'application/octet-stream',
};

// Ruta pedida → archivo: primero public/ (como sirve Vite), después la raíz del proyecto. Nunca
// fuera de esas dos carpetas.
function archivoDe(ruta) {
  let rel;
  try { rel = normalize(decodeURIComponent(ruta.split('?')[0])).replace(/^([/\\])+/, ''); } catch { return null; }
  if (rel.split(sep).includes('..')) return null;
  for (const base of [PUBLICO, RAIZ]) {
    const f = join(base, rel);
    if (!f.startsWith(base)) continue;
    try { if (statSync(f).isFile()) return f; } catch { /* sigue */ }
  }
  return null;
}

export function levantarServidor(puerto = 5197) {
  const srv = createServer((req, res) => {
    // Página vacía del mismo origen (la prueba da permisos con ella antes de abrir la de verdad).
    if (req.url === '/pruebas/vacia') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>vacía</title>'); return; }
    const f = archivoDe(req.url ?? '/');
    if (!f) { res.writeHead(404); res.end('no está'); return; }
    res.writeHead(200, { 'content-type': TIPOS[extname(f).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(f).pipe(res);
  });
  return new Promise((resolver, rechazar) => {
    srv.once('error', rechazar);
    srv.listen(puerto, '127.0.0.1', () => resolver({
      base: `http://127.0.0.1:${puerto}`,
      bajar: () => new Promise(r => { srv.closeAllConnections?.(); srv.close(() => r()); }),
    }));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const puerto = Number(process.argv[2]) || 5197;
  const { base } = await levantarServidor(puerto);
  console.log(`[escenario] servidor de pruebas en ${base}/pruebas/escenario.html`);
}
