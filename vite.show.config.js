import base from './vite.config.js';

// MODO SHOW (`npm run show`, lo usa «ABRIR ITBA.command»): el mismo servidor que `npm run dev` pero
// SIN recarga automática. En desarrollo, guardar cualquier archivo del proyecto recarga todas las
// páginas abiertas, y si el servidor se cae y vuelve, el cliente de Vite recarga las páginas: en
// pleno show eso recargaría la salida. Acá el WebSocket de Vite está apagado (ws: false) y las páginas
// se sirven SIN el cliente de Vite: nada las recarga. (Si se cambia código, hay que reiniciar el
// servidor y recargar a mano.) Algunos módulos igual importan el cliente de Vite (para armar la ruta
// de sus workers): la sala cierra al instante cualquier intento de conexión que no sea el suyo
// (server/sala.mjs), así que ese cliente sólo deja un "[vite] failed to connect to websocket" en la
// consola, no recarga nada y no traba la conexión de la sala.
//
// El vigilante de archivos queda prendido a propósito: es el que hace que una imagen o un video
// agregado a public/elementos/ (o un audio a public/audio/) se sirva enseguida, sin reiniciar.
const sinClienteVite = {
  name: 'itba-sin-cliente-vite',
  apply: 'serve',
  transformIndexHtml: {
    order: 'post',
    handler: html => html.replace(/<script type="module" src="[^"]*@vite\/client"><\/script>\s*/g, ''),
  },
};

export default {
  ...base,
  plugins: [...(base.plugins ?? []), sinClienteVite],
  server: { ...base.server, hmr: false, ws: false },
};
