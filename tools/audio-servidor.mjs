// Servidor estático mínimo para las pruebas de audio (puerto propio, 5213 por defecto): sirve la
// carpeta del proyecto tal cual, sin Vite (sin recarga en caliente que corte una prueba larga cuando
// otro guarda un archivo) y sin la sala (no toca config.local.json). El motor de audio y sus
// pruebas son módulos ES con rutas relativas: no necesitan nada más.
//
//   const srv = await levantarServidorAudio(5213);   // → { base: 'http://127.0.0.1:5213', bajar() }
//   node tools/audio-servidor.mjs [puerto]           // a mano, para abrir pruebas/audio.html
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.png': 'image/png',
};

export function levantarServidorAudio(puerto = 5213) {
  const srv = createServer((req, res) => {
    try {
      const ruta = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const archivo = normalize(join(RAIZ, ruta));
      if (!archivo.startsWith(RAIZ + sep)) { res.writeHead(403).end(); return; }
      let st = null;
      try { st = statSync(archivo); } catch { /* no existe */ }
      if (!st?.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('no existe'); return; }
      res.writeHead(200, { 'content-type': TIPOS[extname(archivo).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store', 'content-length': st.size });
      createReadStream(archivo).pipe(res);
    } catch { try { res.writeHead(500).end(); } catch { /* nada */ } }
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
  const puerto = Number(process.argv[2]) || 5213;
  const { base } = await levantarServidorAudio(puerto);
  console.log(`pruebas de audio en ${base}/pruebas/audio.html (Ctrl-C para cerrar)`);
}
