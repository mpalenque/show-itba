// Prueba del render v3 (la escaleta), Chrome sin ventana con la GPU real:
//   node tools/render-v3.mjs            (servidor estático propio en el 5212; PUERTO=… para otro)
//
// Saca las capturas obligatorias a capturas/render-v3/, verifica por píxeles el contacto de los dos
// territorios (sin franja negra ni mezclada), la continuidad al separarse y superponerse, que la
// mezcla fluye, mide ms por cuadro a 1920×1080 en los casos pesados, prueba basura en ev, un ev v2 y
// la pérdida del contexto. Escribe capturas/render-v3/informe.json.
import { abrirChrome, sleep } from './cdp.mjs';
import { servidorRender } from './render-servidor.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const DIR = 'capturas/render-v3';
const MEDIOS = 'pruebas/medios';
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
mkdirSync(DIR, { recursive: true });

function asegurarMedios() {
  const gen = (archivo, args) => {
    if (existsSync(`${MEDIOS}/${archivo}`)) return;
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args, `${MEDIOS}/${archivo}`]);
  };
  gen('render-llamada.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
  // Colores lisos para verificar el contacto sin que el contenido confunda (el fuego tiene negros).
  gen('render-azul.png', ['-f', 'lavfi', '-i', 'color=c=0x0000ff:s=64x64', '-frames:v', '1']);
  gen('render-rojo.png', ['-f', 'lavfi', '-i', 'color=c=0xff0000:s=64x64', '-frames:v', '1']);
}
asegurarMedios();

const T = 12.3;
const informe = { capturas: [], verificaciones: {}, rendimiento: {}, robustez: {}, errores: [] };
const srv = await servidorRender(Number(process.env.PUERTO || 5212));
const chrome = await abrirChrome({ ancho: 1920, alto: 1080 });
let p;
try {
  p = await chrome.pagina(`${srv.base}/pruebas/render.html?p=negro`);
  await p.esperar('window.prueba?.listo === true || window.prueba?.error', 30000);
  const err = await p.ev('window.prueba.error');
  if (err) throw new Error(err);
  informe.info = await p.ev('prueba.render.info');
  console.log('GL:', JSON.stringify(informe.info));

  const capturar = async (nombre, estado, { t = T, cuadros = 6 } = {}) => {
    await p.ev(`prueba.poner(${JSON.stringify(estado)}, { t: ${t} })`);
    await p.ev(`prueba.esperarCuadros(${cuadros})`);
    const ruta = await p.captura(`${DIR}/${nombre}.png`);
    informe.capturas.push(ruta);
    console.log('captura', ruta);
  };

  // ── Capturas obligatorias ──
  await capturar('01-A-sola-izq-x03', 'a_izq03');
  await capturar('02-B-sola-der-x06', 'b_der06');
  await capturar('03-separados-hueco', 'separados');
  await capturar('04-contacto-misma-x', 'contacto');
  await capturar('05-superpuestos-035-065', 'superpuestos');
  await capturar('06-mezcla-completa-t12.3', 'mezcla');
  // 2 s después, recorridos cuadro a cuadro (el tiempo propio de cada elemento avanza con dt, que
  // se acota a 0.1 s por cuadro: un salto de 2 s no los movería).
  await p.ev(`(() => { prueba.poner('mezcla', { t: ${T} }); for (let i = 1; i <= 120; i++) prueba.render.dibujar(prueba.armar(${T} + i / 60)); prueba.tFijo = ${T} + 2; })()`);
  await capturar('07-mezcla-completa-t14.3', 'mezcla', { t: T + 2 });
  await capturar('08-mezcla-flash-blanco', 'mezcla_flash_blanco');
  await capturar('09-mezcla-flash-rojo', 'mezcla_flash_rojo');
  await capturar('10-quiebre-02', 'quiebre02');
  await capturar('11-quiebre-06', 'quiebre06');
  await capturar('12-quiebre-095', 'quiebre095');
  await capturar('13-linea-despliegue-03-altura-01', 'despliegue03');
  await capturar('14-linea-despliegue-1-altura-08', 'despliegue1');
  informe.videoLlamada = await p.ev(`prueba.ponerVideo("${MEDIOS}/render-llamada.mp4")`);
  await capturar('15-llamada-abierta-sobre-mezcla', 'llamada_mezcla');
  informe.rectLlamada = await p.ev('prueba.render.rectLlamada');
  // Extras: los cuatro elementos solos, mismo lado, uno lleno con el otro entrando, casi contacto, ev v2.
  await capturar('16-fuego', 'fuego');
  await capturar('17-agua', 'agua');
  await capturar('18-tierra', 'tierra');
  await capturar('19-aire', 'aire');
  await capturar('20-mismo-lado-B-encima', 'mismoLado');
  await capturar('21-A-llena-B-entrando', 'a_lleno_b_borde');
  await capturar('22-casi-contacto-049-051', 'casiContacto');
  await capturar('23-ev-v2-nuevo-costura', 'v2');
  await capturar('24-ring-sobre-mezcla', 'ring');
  await capturar('25-quiebre-09', 'quiebre09');
  await capturar('25b-quiebre-09-con-llamada', 'quiebre_llamada');

  // ── Verificación por píxeles del contacto ──
  // a) Pesos (la composición en modo depurar saca pA, pB, pM en rgb): en el contacto no tiene que
  //    haber base (negro) ni mezcla en ningún píxel.
  const FILAS = [40, 160, 300, 420, 540, 660, 780, 900, 1040];
  const pesos = async (ajuste, t = T) => {
    await p.ev(`prueba.ajuste = ${ajuste}; prueba.render.depurar = 1`);
    let maxBase = 0, maxMezcla = 0, sumBase = 0, sumMezcla = 0, n = 0;
    for (const y of FILAS) {
      const r = await p.ev(`prueba.leer('negro', ${t}, 0, ${y}, 1920, 1)`);
      for (let i = 0; i < r.w; i++) {
        const pA = r.datos[i * 4] / 255, pB = r.datos[i * 4 + 1] / 255, pM = r.datos[i * 4 + 2] / 255;
        const p0 = Math.max(0, 1 - pA - pB - pM);
        maxBase = Math.max(maxBase, p0); maxMezcla = Math.max(maxMezcla, pM);
        sumBase += p0; sumMezcla += pM; n++;
      }
    }
    await p.ev('prueba.ajuste = null; prueba.render.depurar = 0');
    return { maxBase: +maxBase.toFixed(4), maxMezcla: +maxMezcla.toFixed(4), mediaBase: +(sumBase / n).toFixed(5), mediaMezcla: +(sumMezcla / n).toFixed(5) };
  };
  const territorios = (xa, xb) => `ev => { ev.territorios = [{ capa: 'e1', lado: 1, x: ${xa}, alfa: 1 }, { capa: 'e0', lado: -1, x: ${xb}, alfa: 1 }]; }`;
  informe.verificaciones.contactoPesos = await pesos(territorios(0.5, 0.5));
  informe.verificaciones.contactoPesosOtroT = await pesos(territorios(0.5, 0.5), 3.7);
  informe.verificaciones.contactoPesosX03 = await pesos(territorios(0.3, 0.3));
  informe.verificaciones.separadosPesos = await pesos(territorios(0.3, 0.7));
  informe.verificaciones.superpuestosPesos = await pesos(territorios(0.65, 0.35));
  console.log('pesos', JSON.stringify(informe.verificaciones, null, 0));

  // b) Colores lisos (A azul, B rojo): fuera de la línea blanca cada píxel tiene que ser una mezcla
  //    directa de los dos (r + b ≈ 255). Una franja negra daría r + b ≪ 255.
  await p.ev(`prueba.render.cargarElemento(1, { archivo: '${MEDIOS}/render-azul.png' })`);
  await p.ev(`prueba.render.cargarElemento(0, { archivo: '${MEDIOS}/render-rojo.png' })`);
  const lisos = async (ajuste) => {
    await p.ev(`prueba.ajuste = ${ajuste}`);
    let minRB = 999, oscuros = 0, linea = 0, n = 0;
    const cortes = [];
    for (const y of FILAS) {
      const r = await p.ev(`prueba.leer('negro', ${T}, 0, ${y}, 1920, 1)`);
      for (let i = 0; i < r.w; i++) {
        const R = r.datos[i * 4], G = r.datos[i * 4 + 1], B = r.datos[i * 4 + 2];
        if (G > 40) { linea++; continue; }               // la línea blanca (o su borde)
        n++;
        const rb = R + B;
        if (rb < minRB) minRB = rb;
        if (rb < 215) { oscuros++; if (cortes.length < 6) cortes.push({ x: i, y, R, G, B }); }
      }
    }
    await p.ev('prueba.ajuste = null');
    return { pixeles: n, pixelesDeLinea: linea, minRmasB: minRB, oscuros, ejemplos: cortes };
  };
  informe.verificaciones.contactoColoresLisos = await lisos(territorios(0.5, 0.5));
  informe.verificaciones.separadosColoresLisos = await lisos(territorios(0.3, 0.7));
  // Ancho de la línea en el contacto (px de la fila del medio con G > 40: tiene que ser UNA línea fina).
  {
    await p.ev(`prueba.ajuste = ${territorios(0.5, 0.5)}`);
    const anchos = [];
    for (const y of FILAS) {
      const r = await p.ev(`prueba.leer('negro', ${T}, 0, ${y}, 1920, 1)`);
      const xs = [];
      for (let i = 0; i < r.w; i++) if (r.datos[i * 4 + 1] > 40) xs.push(i);
      // tramos contiguos
      const tramos = [];
      for (const x of xs) { const u = tramos[tramos.length - 1]; if (u && x - u[1] <= 1) u[1] = x; else tramos.push([x, x]); }
      anchos.push({ y, tramos: tramos.map(([a, b]) => `${a}-${b}`) });
    }
    await p.ev('prueba.ajuste = null');
    informe.verificaciones.contactoLinea = anchos;
  }
  for (let i = 0; i < 2; i++) await p.ev(`prueba.render.cargarElemento(${i}, { archivo: '' })`);
  console.log('lisos', JSON.stringify(informe.verificaciones.contactoColoresLisos), JSON.stringify(informe.verificaciones.contactoLinea.slice(0, 3)));

  // c) Continuidad: los dos bordes se separan y se superponen de a poco (hueco −0.12 … +0.12).
  {
    const curva = [];
    for (let g = -0.12; g <= 0.1201; g += 0.008) {
      const xa = 0.5 - g / 2, xb = 0.5 + g / 2;
      const w = await pesos(territorios(xa.toFixed(4), xb.toFixed(4)));
      curva.push({ hueco: +g.toFixed(3), mediaBase: w.mediaBase, mediaMezcla: w.mediaMezcla });
    }
    let saltoMax = 0;
    for (let i = 1; i < curva.length; i++) {
      saltoMax = Math.max(saltoMax, Math.abs(curva[i].mediaBase - curva[i - 1].mediaBase), Math.abs(curva[i].mediaMezcla - curva[i - 1].mediaMezcla));
    }
    informe.verificaciones.continuidad = { saltoMaxEntrePasos: +saltoMax.toFixed(5), curva };
    console.log('continuidad salto máx', saltoMax.toFixed(5));
  }

  // d) La mezcla fluye: diferencia media entre t y t + 2 s (cuadro a cuadro), y entre dos cuadros
  //    seguidos (tiene que ser chica: nada salta).
  informe.verificaciones.mezclaFluye = await p.ev(`(() => {
    const r = prueba.render, gl = r.gl;
    const yo = { ...prueba, estado: 'mezcla', ajuste: null, extra: null };
    const dib = t => r.dibujar(prueba.armar.call(yo, t));
    const leer = () => { const px = new Uint8Array(r.ancho * r.alto * 4); gl.readPixels(0, 0, r.ancho, r.alto, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
    const dif = (a, b) => { let s = 0, n = 0; for (let i = 0; i < a.length; i += 16) { s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); n += 3; } return s / n; };
    for (let i = 0; i <= 30; i++) dib(${T} - 0.5 + i / 60);
    dib(${T}); const a = leer();
    dib(${T} + 1 / 60); const c = leer();
    for (let i = 2; i <= 120; i++) dib(${T} + i / 60);
    const b = leer();
    return { difMedia2s: +dif(a, b).toFixed(2), difMedia1cuadro: +dif(a, c).toFixed(2), nota: 'promedio de |Δ| por canal (0–255), muestreando 1 de cada 4 píxeles' };
  })()`);
  console.log('fluye', JSON.stringify(informe.verificaciones.mezclaFluye));

  // ── Rendimiento (1920×1080) ──
  // Bloqueante: n cuadros de dibujar + readPixels (obliga a la GPU a terminar). Incluye ~0.3–1 ms de
  // sincronización; es una cota superior del costo real por cuadro.
  const estadosPerf = ['negro', 'despliegue1', 'fuego', 'agua', 'a_izq03', 'separados', 'contacto', 'superpuestos', 'mezcla', 'llamada_mezcla', 'quiebre09', 'quiebre_llamada', 'pesado'];
  for (const e of estadosPerf) await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 5)`);   // calentar
  const bloq = {};
  for (let ronda = 0; ronda < 3; ronda++) {
    for (const e of estadosPerf) {
      const ms = await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 60)`);
      bloq[e] = Math.min(bloq[e] ?? Infinity, +ms.toFixed(2));
    }
  }
  informe.rendimiento.bloqueante1080 = bloq;
  console.log('ms bloqueante 1920x1080', JSON.stringify(bloq));
  // En vivo (rAF): fps e intervalos, y el tiempo de GPU por la extensión de timer (si está).
  for (const e of ['llamada_mezcla', 'quiebreVivo', 'escena2', 'pesado']) {
    await p.ev(`prueba.poner(${JSON.stringify(e)}); prueba.render.msGpu = null`);
    await sleep(800);
    informe.rendimiento[`vivo_${e}`] = await p.ev('prueba.medir(3)');
    console.log('vivo', e, JSON.stringify(informe.rendimiento[`vivo_${e}`]));
  }
  // 2688×1008 (la pantalla más ancha que tiene que aguantar).
  await p.send('Emulation.setDeviceMetricsOverride', { width: 2688, height: 1008, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const bloq2 = {};
  for (const e of ['mezcla', 'llamada_mezcla', 'quiebre09', 'quiebre_llamada', 'superpuestos']) {
    await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 5)`);
    bloq2[e] = +(await p.ev(`prueba.costoGPU(${JSON.stringify(e)}, 60)`)).toFixed(2);
  }
  informe.rendimiento.bloqueante2688x1008 = bloq2;
  console.log('ms bloqueante 2688x1008', JSON.stringify(bloq2));
  await capturar('26-mezcla-2688x1008', 'mezcla');
  // Aspecto 3:2 (la pantalla LED de 3 × 2 m).
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1620, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await capturar('27-mezcla-aspecto-3x2', 'mezcla');
  await capturar('28-contacto-aspecto-3x2', 'contacto');
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(300);

  // ── Robustez ──
  informe.robustez.basura = await p.ev(`(() => {
    const r = prueba.render;
    const antes = r.errores;
    const basura = [
      undefined, null, 42, 'hola', {}, [],
      { t: NaN, base: 'xx', territorios: 'no', costura: { amplitud: Infinity, fusion: NaN }, flash: 'rojo', quiebre: NaN, quiebreFuerza: -9 },
      { t: 1e9, base: 'e0', territorios: [null, 7, { capa: 'e9', lado: NaN, x: NaN }, { capa: 'e1', lado: 1, x: Infinity, alfa: 'x' }],
        flash: { color: [NaN, 'a', 9] }, quiebre: 99, horizontal: { despliegue: NaN, altura: Infinity } },
      { t: 5, territorios: [{ capa: 'e1', lado: 1, x: 0.5 }, { capa: 'e0', lado: -1, x: 0.5 }, { capa: 'e2', lado: 1, x: 0.2 }], flash: { color: '#00ff00' }, quiebre: 0.5, quiebreFuerza: 99 },
      { t: 6, territorios: [{ capa: 'e1', lado: 1, x: -0.3 }, { capa: 'e0', lado: -1, x: 1.3 }] },
      { t: 7, territorios: [{ capa: 'e1', lado: 0, x: 0.5 }], flash: true, llamada: { abre: NaN, ring: 'x' } },
      { t: -50, base: 'horizontal', horizontal: { altura: NaN, grosor: -1, estilo: 7, pulso: Infinity, despliegue: -3 } },
      // v2 tal cual
      { t: 8, base: 'e0', nuevo: 'e1', costura: { x: 0.4, lado: -1, alfa: 1 }, invertir: 1, destello: 0.5 },
      { t: 9, base: 'e0', nuevo: 'e1', costura: null },
    ];
    for (const ev of basura) r.dibujar(ev);
    return { errores: r.errores - antes, error: r.error };
  })()`);
  console.log('basura', JSON.stringify(informe.robustez.basura));
  // Píxel sin NaN en la mezcla con flash y quiebre a la vez.
  informe.robustez.pixelMezclaQuiebreFlash = await p.ev(`(() => {
    const r = prueba.render, gl = r.gl;
    r.dibujar({ t: 3, territorios: [{ capa: 'e1', lado: 1, x: 1.08 }, { capa: 'e0', lado: -1, x: -0.08 }], quiebre: 0.7, flash: { color: [1, 0.2, 0.2] } });
    const px = new Uint8Array(4); gl.readPixels(r.ancho >> 1, r.alto >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return Array.from(px);
  })()`);
  // Pérdida y recuperación del contexto con la mezcla y la llamada.
  informe.robustez.contexto = await p.ev(`(async () => {
    const r = prueba.render;
    prueba.poner('llamada_mezcla');
    await prueba.esperarCuadros(3);
    const ext = r.gl.getExtension('WEBGL_lose_context');
    ext.loseContext();
    await new Promise(x => setTimeout(x, 300));
    const durante = { perdido: r.perdido, listo: r.listo };
    ext.restoreContext();
    const t0 = performance.now();
    while (!r.listo && performance.now() - t0 < 10000) await new Promise(x => setTimeout(x, 30));
    await prueba.esperarCuadros(5);
    return { durante, listo: r.listo, msRecuperar: Math.round(performance.now() - t0), errores: r.errores, error: r.error };
  })()`);
  console.log('contexto', JSON.stringify(informe.robustez.contexto));
  await capturar('29-contexto-recuperado-llamada-mezcla', 'llamada_mezcla', { t: 9.1 });

  informe.errores = p.errores.slice();
  informe.logs = p.logs.filter(l => !l.includes('favicon'));
} catch (e) {
  informe.fallo = String(e?.stack ?? e);
  console.error(e);
} finally {
  if (p) informe.errores = p.errores.slice();
  writeFileSync(`${DIR}/informe.json`, JSON.stringify(informe, null, 2));
  await chrome.cerrar();
  await srv.cerrar();
}
console.log(JSON.stringify({ errores: informe.errores, logs: informe.logs, fallo: informe.fallo }, null, 2));
