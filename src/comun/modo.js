// ¿Hay servidor (la sala de server/sala.mjs) o no?
//
//   · Con servidor (npm run show / dev / start, «ABRIR ITBA.command»): salida y botoneras se hablan
//     por WebSocket con la sala. La botonera puede estar en otro equipo de la red.
//   · Sin servidor (GitHub Pages, o `?sinservidor` en la dirección para probarlo en local): la sala
//     corre DENTRO del navegador (src/comun/SalaLocal.js) y salida y botonera se hablan por
//     BroadcastChannel. Tienen que estar en el mismo navegador de la misma compu.
//
// El build para GitHub Pages pone VITE_SIN_SERVIDOR=1 (npm run build:pages).
const porBuild = import.meta.env?.VITE_SIN_SERVIDOR === '1';
const porDireccion = typeof location !== 'undefined' && new URLSearchParams(location.search).has('sinservidor');

export const SIN_SERVIDOR = porBuild || porDireccion;

// En GitHub Pages todos los repos de una cuenta comparten el origen (usuario.github.io): el canal,
// la configuración y los archivos guardados en el navegador llevan la ruta del sitio para no
// mezclarse con los de otro proyecto.
export const ALCANCE = typeof document !== 'undefined' ? new URL('./', document.baseURI).pathname : '/';
