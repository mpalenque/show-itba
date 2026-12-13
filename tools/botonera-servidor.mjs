// Servidor AISLADO para las pruebas de la botonera: otro Vite con la sala, en otro puerto, en una
// carpeta temporal con enlaces a control.html, index.html, src/, public/ y node_modules/ y una COPIA
// de server/sala.mjs. La sala calcula su raíz ahí, así que guarda config.local.json en la carpeta
// temporal (no toca la del show) y su estado en memoria (último estado, persistente, dispositivos) no
// se mezcla con el del servidor de 5190. Al terminar se borra todo.
//
//   const srv = await levantarServidor(5196);   // → { base: 'http://127.0.0.1:5196', bajar() }
//   levantarServidor(5240, { enlaces: ['pruebas'] })   además sirve esas carpetas del proyecto (p. ej.
//   el video de la mano de pruebas/medios para la llamada 'archivo' de tools/probar.mjs)
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const dormir = ms => new Promise(r => setTimeout(r, ms));

export async function levantarServidor(puerto = 5196, { enlaces = [] } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'itba-botonera-'));
  for (const f of ['control.html', 'index.html', 'src', 'public', 'node_modules', ...enlaces]) symlinkSync(join(RAIZ, f), join(tmp, f));
  mkdirSync(join(tmp, 'server'));
  copyFileSync(join(RAIZ, 'server', 'sala.mjs'), join(tmp, 'server', 'sala.mjs'));
  writeFileSync(join(tmp, 'vite.config.mjs'), `import { salaPlugin } from './server/sala.mjs';
export default {
  root: ${JSON.stringify(tmp)},
  base: './',
  cacheDir: ${JSON.stringify(join(tmp, '.vite'))},
  logLevel: 'warn',
  plugins: [salaPlugin({ puerto: ${puerto} })],
  resolve: { preserveSymlinks: true },
  server: { port: ${puerto}, strictPort: true, host: '127.0.0.1', fs: { strict: false }, hmr: false },
  optimizeDeps: { exclude: ['onnxruntime-web', '@mediapipe/tasks-vision'] },
};
`);
  const vite = spawn(process.execPath, [join(RAIZ, 'node_modules', 'vite', 'bin', 'vite.js'), '--config', join(tmp, 'vite.config.mjs')],
    { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  let salida = '';
  vite.stdout.on('data', d => { salida += d; });
  vite.stderr.on('data', d => { salida += d; });
  const base = `http://127.0.0.1:${puerto}`;
  const bajar = async () => {
    vite.kill('SIGTERM');
    await dormir(400);
    rmSync(tmp, { recursive: true, force: true });
  };
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${base}/control.html`); if (r.ok) return { base, bajar, log: () => salida }; } catch { /* todavía no */ }
    await dormir(150);
  }
  await bajar();
  throw new Error(`el servidor aislado no arrancó:\n${salida}`);
}
