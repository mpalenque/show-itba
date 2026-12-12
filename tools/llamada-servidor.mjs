// Servidor AISLADO para las pruebas de la llamada: otro Vite con su propia sala, en otro puerto (5198),
// en una carpeta temporal con enlaces a index.html, control.html, src/, public/, pruebas/ y
// node_modules/ y una COPIA de server/sala.mjs (así config.local.json y el estado de la sala quedan en
// la carpeta temporal). Sin HMR: si otro agente guarda un archivo, las páginas de prueba NO se recargan
// en medio de una medición (en el 5190 sí). Y las botoneras/salidas de prueba no se cruzan con las del
// show de verdad. Al terminar se borra todo.
//
//   const srv = await levantarServidor(5198);   // → { base: 'http://127.0.0.1:5198', bajar(), log() }
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const dormir = ms => new Promise(r => setTimeout(r, ms));

export async function levantarServidor(puerto = 5198) {
  const tmp = mkdtempSync(join(tmpdir(), 'itba-llamada-'));
  for (const f of ['index.html', 'control.html', 'src', 'public', 'pruebas', 'node_modules']) symlinkSync(join(RAIZ, f), join(tmp, f));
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
  server: { port: ${puerto}, strictPort: true, host: '127.0.0.1', fs: { strict: false }, hmr: false, watch: { ignored: ['**/*'] } },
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
    try { const r = await fetch(`${base}/pruebas/llamada.html`); if (r.ok) return { base, bajar, log: () => salida }; } catch { /* todavía no */ }
    await dormir(150);
  }
  await bajar();
  throw new Error(`el servidor aislado no arrancó:\n${salida}`);
}
