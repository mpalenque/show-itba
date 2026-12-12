import base from './vite.config.js';

// MODO SHOW (`npm run show`, lo usa «ABRIR ITBA.command»): el mismo servidor que `npm run dev` pero
// SIN recarga automática. En desarrollo, guardar cualquier archivo del proyecto recarga todas las
// páginas abiertas, y si el servidor se cae y vuelve, el cliente de Vite recarga las páginas: en
// pleno show eso recargaría la salida. Acá el WebSocket de Vite está apagado (ws: false): nada
// recarga las páginas. (Si se cambia código, hay que reiniciar el servidor y recargar a mano.)
//
// El vigilante de archivos queda prendido a propósito: es el que hace que una imagen o un video
// agregado a public/elementos/ (o un audio a public/audio/) se sirva enseguida, sin reiniciar.
export default {
  ...base,
  server: { ...base.server, hmr: false, ws: false },
};
