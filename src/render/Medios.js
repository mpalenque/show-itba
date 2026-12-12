// Carga de las imágenes y videos de los elementos, con errores que se entienden desde la botonera.
//
// Ojo con el servidor de Vite: un archivo que NO existe no da 404 sino 200 con el index.html (es el
// "fallback" de las aplicaciones de una página). Por eso además del código HTTP se mira el
// Content-Type: si viene text/html, el archivo no está.

const EXT_IMAGEN = /\.(jpe?g|png|webp|gif|avif)$/i;
const EXT_VIDEO = /\.(mp4|webm|mov|m4v)$/i;
export const FORMATOS = 'jpg, png, webp, gif, avif, mp4, webm, mov o m4v';

// 'agua.mp4' → elementos/agua.mp4. Si tiene '/' o ':' (una ruta o una URL) se usa tal cual,
// relativa a la página. Devuelve { url, ruta, tipo: 'imagen'|'video'|null, mismoOrigen }.
export function resolverArchivo(archivo) {
  const a = String(archivo ?? '').trim();
  const ruta = a.includes('/') || a.includes(':') ? a : `elementos/${a}`;
  const url = new URL(ruta, document.baseURI);
  let tipo = null;
  if (url.protocol === 'data:') tipo = /^data:image\//i.test(a) ? 'imagen' : /^data:video\//i.test(a) ? 'video' : null;
  else {
    // Un archivo cargado desde la botonera (modo sin servidor) llega como blob: con el nombre en
    // el fragmento (blob:…#fuego.mp4): el tipo sale de ese nombre.
    let camino = url.protocol === 'blob:' ? url.hash.slice(1) : url.pathname;
    try { camino = decodeURIComponent(camino); } catch { /* queda como vino */ }
    if (EXT_IMAGEN.test(camino)) tipo = 'imagen';
    else if (EXT_VIDEO.test(camino)) tipo = 'video';
  }
  return { url: url.href, ruta, tipo, mismoOrigen: url.origin === location.origin };
}

// Imagen → ImageBitmap (decodificada fuera del hilo principal). Las enormes se achican a maxLado
// (una foto de 8000 px no aporta nada en una pantalla y ocupa cientos de MB de textura con mipmaps).
export async function cargarImagen(url, { maxLado = 4096 } = {}) {
  let res;
  try { res = await fetch(url, { cache: 'no-cache' }); }
  catch (e) { throw new Error(`no se pudo pedir el archivo (${e?.message ?? e})`); }
  if (!res.ok) throw new Error(`no existe (HTTP ${res.status})`);
  const ct = res.headers.get('content-type') ?? '';
  if (/text\/html/i.test(ct)) throw new Error('no existe (el servidor no tiene ese archivo)');
  const blob = await res.blob();
  if (!blob.size) throw new Error('el archivo está vacío');
  let bmp;
  try { bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none' }); }
  catch { throw new Error(`no se pudo decodificar la imagen (${ct || 'tipo desconocido'}, ${Math.round(blob.size / 1024)} KB)`); }
  if (bmp.width > maxLado || bmp.height > maxLado) {
    const k = maxLado / Math.max(bmp.width, bmp.height);
    try {
      const chico = await createImageBitmap(bmp, {
        resizeWidth: Math.max(1, Math.round(bmp.width * k)),
        resizeHeight: Math.max(1, Math.round(bmp.height * k)),
        resizeQuality: 'high',
      });
      bmp.close();
      bmp = chico;
    } catch { /* si no se puede achicar, va grande */ }
  }
  return bmp;
}

// Video → <video> silencioso en bucle, ya con el primer cuadro decodificado. No se agrega al DOM.
export async function cargarVideo(url, { mismoOrigen = true, espera = 20000 } = {}) {
  if (mismoOrigen) await verificarExiste(url);
  const v = document.createElement('video');
  v.muted = true;
  v.defaultMuted = true;
  v.loop = true;
  v.playsInline = true;
  v.autoplay = true;
  v.preload = 'auto';
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  if (!mismoOrigen) v.crossOrigin = 'anonymous';   // si no, WebGL no puede leerlo
  try {
    await new Promise((ok, mal) => {
      const fin = (f, x) => {
        clearTimeout(reloj);
        v.removeEventListener('loadeddata', alCargar);
        v.removeEventListener('error', alError);
        f(x);
      };
      const alCargar = () => fin(ok);
      const alError = () => fin(mal, new Error(explicarErrorVideo(v.error)));
      const reloj = setTimeout(() => fin(mal, new Error(`el video no cargó en ${Math.round(espera / 1000)} s`)), espera);
      v.addEventListener('loadeddata', alCargar);
      v.addEventListener('error', alError);
      v.src = url;
    });
  } catch (e) {
    liberarVideo(v);
    throw e;
  }
  v.play().catch(() => { /* se reintenta al dibujar */ });
  return v;
}

export function liberarVideo(v) {
  if (!v) return;
  try {
    v.pause();
    v.removeAttribute('src');
    v.load();   // suelta el decodificador y el buffer
  } catch { /* nada */ }
}

async function verificarExiste(url) {
  if (url.startsWith('blob:')) return;   // un blob local existe mientras su URL viva (y no acepta HEAD)
  let res;
  try { res = await fetch(url, { method: 'HEAD', cache: 'no-cache' }); }
  catch (e) { throw new Error(`no se pudo pedir el archivo (${e?.message ?? e})`); }
  if (res.status === 405 || res.status === 501) return;   // el servidor no sabe de HEAD: que lo diga el video
  if (!res.ok) throw new Error(`no existe (HTTP ${res.status})`);
  if (/text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error('no existe (el servidor no tiene ese archivo)');
}

function explicarErrorVideo(err) {
  const detalle = err?.message ? ` — ${err.message}` : '';
  switch (err?.code) {
    case 1: return `carga cancelada${detalle}`;
    case 2: return `error de red al bajar el video${detalle}`;
    case 3: return `no se pudo decodificar (archivo dañado o códec raro)${detalle}`;
    case 4: return `Chrome no puede reproducir este video (usar mp4 H.264 o webm VP9)${detalle}`;
    default: return `el video falló${detalle}`;
  }
}
