// Servidor estático para las pruebas del render (sin Vite): el render no tiene imports "pelados", así
// que anda servido tal cual, y así la prueba no se corta cuando otro módulo edita archivos y Vite
// recarga las páginas. Da 404 de verdad (Vite devuelve 200 con el index.html) y entiende Range (los
// videos lo piden).
//
//   const srv = await servidorRender(5212);   // → { base: 'http://127.0.0.1:5212', cerrar() }
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.css': 'text/css', '.wasm': 'application/wasm', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml' };

export function servidorRender(puerto = 5212, raiz = RAIZ) {
  return new Promise((ok, mal) => {
    const srv = createServer((req, res) => {
      let camino;
      try { camino = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
      const archivo = normalize(join(raiz, camino));
      if (!archivo.startsWith(raiz) || !existsSync(archivo) || statSync(archivo).isDirectory()) { res.writeHead(404); res.end(); return; }
      const tam = statSync(archivo).size;
      const tipo = TIPOS[extname(archivo).toLowerCase()] ?? 'application/octet-stream';
      const rango = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
      if (rango) {
        const a = rango[1] ? Number(rango[1]) : 0, b = rango[2] ? Math.min(Number(rango[2]), tam - 1) : tam - 1;
        res.writeHead(206, { 'Content-Type': tipo, 'Content-Range': `bytes ${a}-${b}/${tam}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
        if (req.method === 'HEAD') res.end(); else createReadStream(archivo, { start: a, end: b }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': tam, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') res.end(); else createReadStream(archivo).pipe(res);
    });
    srv.once('error', mal);
    srv.listen(puerto, '127.0.0.1', () => ok({
      base: `http://127.0.0.1:${srv.address().port}`,
      cerrar: () => new Promise(r => srv.close(() => r())),
    }));
  });
}
