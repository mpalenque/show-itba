// Copia los runtimes de visión (ONNX Runtime Web y MediaPipe) a public/vendor/, para que se sirvan
// tal cual, sin pasar por el empaquetador de Vite y sin internet. Corre solo después de `npm install`.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const destino = join(raiz, 'public', 'vendor');

function copiar(origen, dest, filtro = () => true) {
  if (!existsSync(origen)) { console.warn(`[vendor] falta ${origen}`); return 0; }
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const f of readdirSync(origen)) {
    if (!filtro(f)) continue;
    cpSync(join(origen, f), join(dest, f), { recursive: true });
    n++;
  }
  return n;
}

const ort = copiar(join(raiz, 'node_modules', 'onnxruntime-web', 'dist'), join(destino, 'ort'),
  // WebGPU (principal): ort.webgpu.bundle + el wasm "asyncify". Respaldo sin GPU: ort.wasm.bundle + el wasm simple.
  f => /^ort\.(webgpu|wasm)\.bundle\.min\.mjs$|^ort-wasm-simd-threaded(\.asyncify)?\.(wasm|mjs)$/.test(f));
const mp = copiar(join(raiz, 'node_modules', '@mediapipe', 'tasks-vision'), join(destino, 'mediapipe'),
  f => f === 'vision_bundle.mjs' || f === 'wasm' || f === 'vision_bundle.mjs.map');
console.log(`[vendor] onnxruntime-web: ${ort} archivos · mediapipe: ${mp} archivos → public/vendor/`);
