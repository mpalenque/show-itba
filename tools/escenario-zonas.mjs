// Prueba en Node (sin navegador) de las zonas ignoradas de la visión (src/vision/Zonas.js): paso de
// pantalla a cámara con la calibración y el espejo, y qué detecciones se descartan.
//
//   node tools/escenario-zonas.mjs
import { limpiarRects, zonasEnCamara, zonasParaVer, zonaDe, filtrarZonas } from '../src/vision/Zonas.js';

let fallas = 0, pasos = 0;
const cerca = (a, b, e = 1e-6) => Math.abs(a - b) < e;
function ver(nombre, ok, detalle = '') {
  pasos++;
  if (!ok) fallas++;
  console.log(`${ok ? 'ok   ' : 'FALLA'} ${nombre}${detalle ? ` · ${detalle}` : ''}`);
}
const caja = (x0, y0, x1, y1, extra = {}) => ({ x0, y0, x1, y1, conf: 0.9, kp: new Float32Array(51), ...extra });

// 1. Calibración sin espejo.
{
  const cam = { xIzq: 0.2, xDer: 0.8, yArriba: 0.1, yAbajo: 0.7, espejo: false };
  const [z] = zonasEnCamara([{ x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 }], cam);
  ver('pantalla → cámara (sin espejo, agrandada 0.02)', cerca(z.x0, 0.26 - 0.02) && cerca(z.x1, 0.74 + 0.02) && cerca(z.y0, 0.22 - 0.02) && cerca(z.y1, 0.58 + 0.02), JSON.stringify(z));
  const [v] = zonasParaVer([{ x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 }], cam);
  ver('para ver: sin agrandar', cerca(v.x0, 0.26, 1e-4) && cerca(v.y1, 0.58, 1e-4), JSON.stringify(v));
}
// 2. Con espejo y calibración asimétrica: la calibración está en coordenadas espejadas; el tracker no.
{
  const cam = { xIzq: 0.1, xDer: 0.6, yArriba: 0, yAbajo: 1, espejo: true };
  const [z] = zonasEnCamara([{ x0: 0, y0: 0, x1: 0.5, y1: 1 }], cam);
  // Espejada: x 0.1..0.35 → sin espejo: 0.65..0.9 (± 0.02).
  ver('con espejo: se des-espeja para el tracker', cerca(z.x0, 0.63) && cerca(z.x1, 0.92), JSON.stringify(z));
  const [v] = zonasParaVer([{ x0: 0, y0: 0, x1: 0.5, y1: 1 }], cam);
  ver('con espejo: para ver queda espejada (como la miniatura)', cerca(v.x0, 0.1, 1e-4) && cerca(v.x1, 0.35, 1e-4), JSON.stringify(v));
}
// 3. Calibración invertida (xIzq > xDer) y basura.
{
  const [z] = zonasEnCamara([[0.2, 0.2, 0.4, 0.4]], { xIzq: 0.9, xDer: 0.1, yArriba: 0, yAbajo: 1 });
  ver('calibración invertida: igual da un rectángulo válido', z.x0 < z.x1 && cerca(z.x0, 0.9 - 0.4 * 0.8 - 0.02) && cerca(z.x1, 0.9 - 0.2 * 0.8 + 0.02), JSON.stringify(z));
  const basura = limpiarRects([null, 3, 'x', { x0: NaN, y0: 0, x1: 1, y1: 1 }, { x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.9 }, [0, 0, 1], {}]);
  ver('basura → ninguna zona', basura.length === 0, JSON.stringify(basura));
  ver('no es un array → ninguna', limpiarRects(undefined).length === 0 && limpiarRects({ x0: 0 }).length === 0);
  const vuelta = limpiarRects([{ x0: 0.8, y0: 0.9, x1: 0.2, y1: 0.1 }]);
  ver('esquinas al revés se ordenan', vuelta[0].x0 === 0.2 && vuelta[0].y1 === 0.9);
  const cfgRota = zonasEnCamara([[0, 0, 1, 1]], { xIzq: 'a', xDer: null });
  ver('calibración rota → la de fábrica (0..1)', cerca(cfgRota[0].x0, -0.02) && cerca(cfgRota[0].x1, 1.02));
}
// 4. Las reglas: ≥ 80 % adentro y los pies adentro.
{
  const zonas = zonasEnCamara([{ x0: 0.05, y0: 0.06, x1: 0.95, y1: 0.84 }], { xIzq: 0.15, xDer: 0.85, yArriba: 0.05, yAbajo: 0.88 });
  const z = zonas[0];   // cámara: x 0.165..0.815, y 0.0998..0.7472, agrandada
  ver('la de la llamada (cuerpo entero, dentro de la ventana) se descarta', !!zonaDe(caja(0.45, 0.3, 0.55, 0.7), zonas));
  ver('la de la llamada cortada por el borde de abajo (+5 px) se descarta', !!zonaDe(caja(0.35, 0.2, 0.6, z.y1 - 0.02 + 0.009), zonas));
  ver('un performer parado delante (pies en el piso, más abajo) NO', !zonaDe(caja(0.7, 0.23, 0.85, 0.93), zonas));
  ver('límite de los pies: ventana + 12 % del alto de la pantalla (calibrada)', Math.abs(z.piesHasta - (0.7472 + 0.12 * 0.83)) < 1e-3, `piesHasta ${z.piesHasta.toFixed(3)}`);
  ver('la de la llamada estirada sobre las piernas de alguien delante (y1 0.838) se descarta', !!zonaDe(caja(0.445, 0.108, 0.532, 0.838), zonas));
  ver('un performer en pleno salto SIN pista (pies a 0.80) se descartaría: lo salva la regla 3', !!zonaDe(caja(0.7, 0.12, 0.85, 0.80), zonas));
  const sinCalibrar = zonasEnCamara([{ x0: 0.05, y0: 0.06, x1: 0.95, y1: 0.84 }], {});
  ver('sin calibrar (yAbajo 1): el límite es el de la zona (0.86)', Math.abs(sinCalibrar[0].piesHasta - 0.86) < 1e-6);
  ver('sin calibrar: un performer parado (pies 0.93) NO', !zonaDe(caja(0.4, 0.23, 0.55, 0.93), sinCalibrar));
  // Sin calibrar en y, la ventana se lleva a la cámara como si la pantalla ocupara toda la imagen: con
  // la cámara encuadrada con algo de piso, los pies de los performers (0.82) quedan DENTRO de la zona.
  const conPiernas = pies => { const kp = new Float32Array(51); for (const k of [13, 14, 15, 16]) { kp[3 * k + 1] = pies - (k > 14 ? 0.01 : 0.15); kp[3 * k + 2] = 0.9; } return { kp }; };
  const sinCalX = zonasEnCamara([{ x0: 0.0376, y0: 0.06, x1: 0.9624, y1: 0.84 }], { xIzq: 0.15, xDer: 0.85 });
  ver('sin calibrar: un performer con las piernas a la vista y los pies DENTRO de la zona (0.82) NO', !zonaDe(caja(0.45, 0.24, 0.54, 0.82, conPiernas(0.82)), sinCalX));
  ver('sin calibrar: la de la llamada de medio cuerpo (sin piernas) se descarta', !!zonaDe(caja(0.42, 0.15, 0.58, 0.75), sinCalX));
  ver('calibrada: la de la llamada de cuerpo entero (con piernas) se sigue descartando', !!zonaDe(caja(0.45, 0.3, 0.55, 0.7, conPiernas(0.7)), zonas));
  const pantallaChica = zonasEnCamara([{ x0: 0.05, y0: 0.06, x1: 0.95, y1: 0.84 }], { yArriba: 0.2, yAbajo: 0.7 });
  ver('pantalla chica: el límite no pasa el borde de la pantalla − 0.01', pantallaChica[0].piesHasta <= 0.69 + 1e-9, `piesHasta ${pantallaChica[0].piesHasta.toFixed(3)}`);
  ver('una caja 75 % adentro (pies adentro) NO', !zonaDe(caja(0.70, 0.2, 0.90, 0.6), zonas), `x1 de la zona ${z.x1.toFixed(3)}`);
  ver('una caja sin área NO', !zonaDe(caja(0.5, 0.5, 0.5, 0.6), zonas));
  // Regla 3: alguien que salta tan alto que los pies entran a la zona, pero su pista tiene el piso abajo.
  const det = caja(0.7, 0.05, 0.8, 0.74);
  ver('salto con los pies dentro de la zona: sin pista se descartaría', !!zonaDe(det, zonas));
  const pista = { confirmada: true, tVisto: 9.97, salto: { baseSuelo: 0.93 }, caja: { cx: 0.75, cy: 0.5, w: 0.1, h: 0.7 }, prediccion() { return { cx: 0.75, cy: 0.395, w: 0.1, h: 0.69 }; } };
  const r1 = filtrarZonas([det], zonas, [pista], 10);
  ver('…con la pista de esa persona (piso abajo de la zona) se conserva', r1.quedan.length === 1 && r1.descartadas === 0);
  const vieja = { ...pista, tVisto: 9.7 };
  ver('…con una pista vista hace 0.3 s no', filtrarZonas([det], zonas, [vieja], 10).descartadas === 1);
  const llamante = { ...pista, salto: { baseSuelo: 0.7 }, caja: { cx: 0.75, cy: 0.4, w: 0.1, h: 0.6 } };
  ver('…una pista con el piso DENTRO de la zona (la de la llamada) no rescata', filtrarZonas([det], zonas, [llamante], 10).descartadas === 1);
  const lejos = { ...pista, prediccion() { return { cx: 0.3, cy: 0.45, w: 0.1, h: 0.7 }; } };
  ver('…una pista real en otro lado no rescata', filtrarZonas([det], zonas, [lejos], 10).descartadas === 1);
  // Un performer parado delante de la persona de la llamada (cuerpo entero, más chica y más arriba):
  // su caja se superpone con la de ella pero no es "casi la misma": no la rescata.
  const performer = { confirmada: true, tVisto: 9.97, salto: { baseSuelo: 0.93 }, caja: { cx: 0.545, cy: 0.58, w: 0.15, h: 0.70 }, prediccion() { return { cx: 0.545, cy: 0.58, w: 0.15, h: 0.70 }; } };
  const llamanteChica = caja(0.50, 0.30, 0.61, 0.72);
  ver('un performer delante NO rescata a la de la llamada (más chica)', filtrarZonas([llamanteChica], zonas, [performer], 10).descartadas === 1);
  const llamanteGrande = caja(0.30, 0.10, 0.70, 0.745);
  ver('…ni a la de la llamada de cerca (más ancha)', filtrarZonas([llamanteGrande], zonas, [performer], 10).descartadas === 1);
  // El peor caso: la de la llamada del MISMO tamaño que el performer, alineada con él, cortada por el
  // borde de abajo de la ventana (sus pies 0.18 más arriba que los del performer): IoU ≈ 0.59.
  const llamanteIgual = caja(0.47, 0.047, 0.62, 0.747);
  ver('…ni a una del mismo tamaño alineada con él (IoU ≈ 0.59)', filtrarZonas([llamanteIgual], zonas, [performer], 10).descartadas === 1);
  // Y sí al performer mismo en pleno salto (caja corrida 0.03 hacia arriba de la predicha).
  const enElAire = { ...performer, prediccion() { return { cx: 0.545, cy: 0.37, w: 0.15, h: 0.70 }; } };
  ver('…pero sí a él mismo en pleno salto con los pies dentro de la zona', filtrarZonas([caja(0.47, 0.01, 0.62, 0.70)], zonas, [enElAire], 10).descartadas === 0);
  const r2 = filtrarZonas([caja(0.45, 0.3, 0.55, 0.7), caja(0.7, 0.23, 0.85, 0.93)], zonas, [], 10);
  ver('filtrar: queda el performer, se va la de la llamada', r2.quedan.length === 1 && r2.descartadas === 1 && r2.quedan[0].x0 === 0.7);
  const r3 = filtrarZonas([caja(0.45, 0.3, 0.55, 0.7)], [], [], 10);
  ver('sin zonas no se descarta nada', r3.quedan.length === 1 && r3.descartadas === 0);
}

console.log(`\n${pasos - fallas}/${pasos} bien`);
process.exit(fallas ? 1 : 0);
