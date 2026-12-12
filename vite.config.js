import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { salaPlugin } from './server/sala.mjs';
import { listasPlugin } from './server/listas.mjs';

// SHOW ITBA: servidor propio en el 5190. El show usa 5173/8081 y la muestra 5180: los tres pueden
// correr a la vez en la misma Mac sin pisarse. strictPort: si el 5190 está ocupado falla en vez de
// mudarse callado a otro puerto (la botonera y el lanzador tienen la dirección fija).
const aqui = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  base: './',
  plugins: [salaPlugin({ puerto: 5190 }), listasPlugin({ raiz: aqui })],
  server: { port: 5190, strictPort: true, host: true },
  preview: { port: 5190, strictPort: true, host: true },
  // Los runtimes de visión se sirven desde public/vendor tal cual (ver scripts/vendor.mjs).
  optimizeDeps: { exclude: ['onnxruntime-web', '@mediapipe/tasks-vision'] },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        salida: resolve(aqui, 'index.html'),
        control: resolve(aqui, 'control.html'),
      },
    },
  },
});
