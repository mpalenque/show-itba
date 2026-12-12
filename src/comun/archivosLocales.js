// Archivos (imágenes / videos de los elementos) cargados desde la botonera en el modo SIN servidor
// (GitHub Pages): no hay carpeta public/elementos donde copiarlos, así que quedan guardados en el
// navegador (IndexedDB), que comparten la salida y la botonera del mismo navegador. Sobreviven a
// recargar y a cerrar el navegador.
//
// En la configuración se nombran con el prefijo 'local:' (p. ej. 'local:fuego.mp4').

import { ALCANCE } from './modo.js';

export const PREFIJO = 'local:';
const BASE = `itba-archivos:${ALCANCE}`;
const TIENDA = 'archivos';

let abierta = null;
function abrir() {
  abierta ??= new Promise((ok, mal) => {
    const r = indexedDB.open(BASE, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(TIENDA);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { abierta = null; mal(r.error); };
  });
  return abierta;
}

function pedido(modo, fn) {
  return abrir().then(db => new Promise((ok, mal) => {
    const tx = db.transaction(TIENDA, modo);
    const r = fn(tx.objectStore(TIENDA));
    tx.oncomplete = () => ok(r?.result);
    tx.onerror = tx.onabort = () => mal(tx.error);
  }));
}

export const esLocal = archivo => typeof archivo === 'string' && archivo.startsWith(PREFIJO);

export async function guardarArchivo(nombre, blob) {
  await pedido('readwrite', s => s.put(blob, nombre));
  return PREFIJO + nombre;
}

export async function leerArchivo(nombre) {
  const n = esLocal(nombre) ? nombre.slice(PREFIJO.length) : nombre;
  try { return (await pedido('readonly', s => s.get(n))) ?? null; } catch { return null; }
}

export async function borrarArchivo(nombre) {
  const n = esLocal(nombre) ? nombre.slice(PREFIJO.length) : nombre;
  await pedido('readwrite', s => s.delete(n));
}

export async function listarLocales() {
  try { return ((await pedido('readonly', s => s.getAllKeys())) ?? []).map(k => PREFIJO + String(k)).sort(); }
  catch { return []; }
}

// URL utilizable por la salida para un archivo local: blob: con el nombre en el fragmento (el render
// saca el tipo — imagen o video — de ese nombre). Se cachean y se liberan al reemplazarse.
const urls = new Map();
export async function urlDeLocal(archivo) {
  if (urls.has(archivo)) return urls.get(archivo);
  const blob = await leerArchivo(archivo);
  if (!blob) return null;
  const url = `${URL.createObjectURL(blob)}#${encodeURIComponent(archivo.slice(PREFIJO.length))}`;
  urls.set(archivo, url);
  return url;
}
// Una botonera reemplazó archivos: se olvidan las URL (sin revocarlas: un <video> todavía puede
// estar leyendo la vieja; el blob vive en disco) para que la próxima carga lea el contenido nuevo.
export function olvidarUrls() { urls.clear(); }

export function soltarUrl(archivo) {
  const u = urls.get(archivo);
  if (u) { URL.revokeObjectURL(u.split('#')[0]); urls.delete(archivo); }
}
