import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Al compilar (npm run build / build:pages) escribe elementos/lista.json y audio/lista.json con los
// archivos de public/elementos y public/audio. Sin servidor (GitHub Pages) no hay quién liste la
// carpeta: la botonera lee estas listas (ver src/comun/SalaLocal.js).
const EXT = {
  elementos: /\.(jpe?g|png|webp|gif|avif|mp4|webm|mov|m4v)$/i,
  audio: /\.(wav|mp3|ogg|m4a|aac|flac)$/i,
};

export function listasPlugin({ raiz }) {
  return {
    name: 'itba-listas',
    apply: 'build',
    generateBundle() {
      for (const [carpeta, ext] of Object.entries(EXT)) {
        const dir = join(raiz, 'public', carpeta);
        const archivos = existsSync(dir) ? readdirSync(dir).filter(f => ext.test(f) && !f.startsWith('.')).sort() : [];
        this.emitFile({ type: 'asset', fileName: `${carpeta}/lista.json`, source: JSON.stringify(archivos) });
      }
    },
  };
}
