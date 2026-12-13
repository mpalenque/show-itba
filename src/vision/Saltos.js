// VISIÓN DEL ESCENARIO, parte 3: detección de saltos de UNA persona (una instancia por pista).
//
//   const s = new DetectorSalto();
//   const ev = s.actualizar(t, { tobillo, base, alto, borde, disputada }, cfg.saltos);   // t en s (hora del cuadro)
//   ev → null | { tipo: 'despegue' | 'caida', fuerza: 0..1, subida, elevMax }   (ya pasó el enfriamiento)
//   s.elevacion, s.enAire, s.pies, s.piso, s.alto, s.listo, s.baseSuelo
//
// Todo en y normalizada de la imagen (0 arriba, 1 abajo). Se alimenta con la detección CRUDA del
// cuadro (no la suavizada del tracker): el suavizado agrega retardo y acá cada cuadro cuenta.
//
// Cómo decide:
//   · pies = la y más baja (la mayor) de los tobillos con confianza ≥ 0.3; si no hay tobillos, el borde
//     inferior de la caja corregido por la distancia caja→tobillo que se vio últimamente (así cambiar
//     de fuente no mueve los pies de golpe y no parece un salto).
//   · alto del cuerpo = alto de la caja suavizado (τ 0.5 s) mientras está en el piso.
//   · línea de piso = EMA lenta (τ 0.6 s) de los pies, sólo mientras NO está en el aire: se adapta si la
//     persona se acerca o se aleja de la cámara, y no se mueve durante el salto.
//   · elevación = (piso − pies) / alto.
//   · despega con elevación > umbral Y subida rápida (≥ 0.35 altos de cuerpo por segundo): caminar
//     no es saltar (un pie siempre toca el piso) y alejarse de la cámara sube los pies despacio.
//   · aterriza con elevación < umbral·0.4. Más de 1.2 s "en el aire" no es un salto: se cancela y el
//     piso se reacomoda donde están los pies.
//   · SIN PIES A LA VISTA (la cámara corta a la persona abajo, como una webcam de compu): se mide con
//     el tronco (las caderas, o los hombros) y el alto del cuerpo se estima del largo del torso. Así los
//     saltos andan igual con una cámara cerca.
//   · con la caja tocando un costado o el borde de abajo de la imagen (entrando o saliendo de cuadro)
//     o pisada con la de otra persona (un cruce) no se detecta nada; y cuando cambia de dónde salen
//     los pies (tobillo ↔ borde de la caja) o los pies se mueven más rápido de lo que puede un cuerpo
//     (> 4 altos/s: en un cruce la caja pasó a ser la de otro), el piso se vuelve a tomar: una
//     medición que pega un salto no es un salto.

const TAU_PISO = 0.6;
const TAU_ALTO = 0.5;
const SUBIDA_MIN = 0.35;        // altos de cuerpo por segundo
const AIRE_MAX = 1.2;           // s
const HUECO_MAX = 0.35;         // s sin verla: se corta el historial (no se derivan velocidades a través del hueco)
const CALENTAR = 0.3;           // s de piso visto antes de poder detectar saltos
const CONF_TOBILLO = 0.3;
const VEL_IMPOSIBLE = 4;        // altos de cuerpo por segundo: más que esto es la medición, no la persona

export class DetectorSalto {
  constructor() {
    this.tUltimoDisparo = -Infinity;
    this.reiniciar();
  }

  reiniciar() {
    this.piso = NaN;
    this.alto = NaN;
    this.pies = NaN;
    this.elevacion = 0;
    this.enAire = false;
    this.listo = false;
    this.tInicio = NaN;
    this.tUltimo = NaN;
    this.tDespegue = NaN;
    this.elevMax = 0;
    this.subida = 0;
    this.desfaseTobillo = NaN;   // base de la caja − tobillo, cuando se ven los dos
    this.baseSuelo = NaN;        // borde de abajo de la caja con los pies en el piso (EMA como piso; no se
                                 // mueve en el aire): lo usa Zonas.js para reconocer a un performer saltando
    this.fuente = '';            // de dónde salen los pies: 'tobillo' | 'caja' (sin desfase conocido) | 'caja+'
    this.enBorde = false;
    this.hist = [];              // [{ t, pies }] de los últimos 0.3 s
  }

  // Vuelve a tomar la línea de piso donde están los pies y reinicia el calentamiento: después de una
  // discontinuidad de la medición (cambió la fuente de los pies, la persona terminó de entrar al
  // cuadro) la diferencia con el piso viejo no es una elevación de verdad.
  _reasentar(t, pies, alto, base = NaN) {
    this.piso = pies;
    if (Number.isFinite(base)) this.baseSuelo = base;
    if (alto > 0) this.alto = alto;
    this.tInicio = t;
    this.hist.length = 0;
    this.enAire = false;
  }

  // Llamar cuando la pista no se vio en este cuadro.
  perder(t) {
    if (Number.isFinite(this.tUltimo) && t - this.tUltimo > HUECO_MAX) {
      this.enAire = false;
      this.hist.length = 0;
    }
  }

  // obs = { tobillo: y | NaN (el más bajo con c ≥ 0.3), base: y del borde inferior de la caja,
  //         alto: alto de la caja, borde: la caja toca un costado o el borde de abajo de la imagen,
  //         disputada: la caja se pisa con la de otra persona }
  actualizar(t, obs, cfg = {}) {
    const umbral = finito(cfg.umbral, 0.07);
    if (!Number.isFinite(t) || !obs || !(obs.alto > 0.005) || !Number.isFinite(obs.base)) return null;
    // Sin pies: el tronco hace de "pies" y el alto estimado del cuerpo de "alto".
    const usaTronco = Number.isFinite(obs.tronco) && obs.escala > 0.02;
    const altoObs = usaTronco ? obs.escala : obs.alto;
    const hueco = Number.isFinite(this.tUltimo) ? t - this.tUltimo : Infinity;
    if (hueco <= 0) return null;    // el mismo cuadro dos veces: nada que hacer

    // Pies: tobillo si se ve; si no, la base de la caja menos el desfase aprendido.
    const tob = obs.tobillo;
    if (Number.isFinite(tob)) {
      const d = obs.base - tob;
      if (d > -0.05 && d < 0.5 * obs.alto) this.desfaseTobillo = Number.isFinite(this.desfaseTobillo) ? this.desfaseTobillo + 0.2 * (d - this.desfaseTobillo) : d;
    }
    const fuente = usaTronco ? 'tronco' : Number.isFinite(tob) ? 'tobillo' : Number.isFinite(this.desfaseTobillo) ? 'caja+' : 'caja';
    const pies = fuente === 'tronco' ? obs.tronco : fuente === 'tobillo' ? tob : obs.base - (fuente === 'caja+' ? this.desfaseTobillo : 0);
    // Pasar de "borde de la caja sin corregir" a tobillo, o de pies a tronco (o al revés), mueve la
    // medición de golpe de un cuadro al otro: no es un salto.
    const clase = f => (f === 'tronco' ? 2 : f === 'caja' ? 1 : 0);
    const cambioFuente = this.fuente !== '' && clase(this.fuente) !== clase(fuente);
    this.fuente = fuente;

    // Un hueco largo (la pista se perdió y volvió): el historial ya no sirve para velocidades, y si
    // fue muy largo la persona pudo haberse movido: piso y alto se vuelven a tomar.
    if (hueco > HUECO_MAX) {
      this.hist.length = 0;
      this.enAire = false;
      if (hueco > 1.5) { this.piso = NaN; this.alto = NaN; }
    }
    const dt = Number.isFinite(hueco) ? Math.min(hueco, 0.5) : 0;
    this.tUltimo = t;

    if (!Number.isFinite(this.piso) || !Number.isFinite(this.alto)) this._reasentar(t, pies, altoObs, obs.base);
    else if (cambioFuente && !this.enAire) this._reasentar(t, pies, altoObs, obs.base);
    // Con la caja cortada por un borde (alguien entrando o saliendo de cuadro, o con los pies fuera
    // de la imagen) o pisada con la de otra persona (un cruce: el modelo mezcla los keypoints de las
    // dos) la medición no es confiable: no se detectan saltos, y cuando vuelve a serlo el piso se toma
    // de nuevo.
    if (obs.borde || obs.disputada) {
      this.enBorde = true;
      this.tInicio = t;
      this.enAire = false;
    } else if (this.enBorde) {
      this.enBorde = false;
      this._reasentar(t, pies, altoObs, obs.base);
    }

    // Un salto de la MEDICIÓN (en un cruce la caja pasó a ser la de la otra persona, un tobillo que
    // se fue lejos): un cuerpo no sube ni baja a más de ~2 altos por segundo (un salto atlético de
    // 60 cm despega a ~1.9). Más de 4 no es la persona: piso nuevo y a calentar de nuevo.
    const previa = this.hist[this.hist.length - 1];
    if (previa && t - previa.t < 0.2 && Math.abs(pies - previa.pies) / Math.max(0.02, this.alto) / Math.max(t - previa.t, 1 / 60) > VEL_IMPOSIBLE) {
      this._reasentar(t, pies, 0);
    }

    this.hist.push({ t, pies });
    while (this.hist.length && t - this.hist[0].t > 0.3) this.hist.shift();

    const alto = Math.max(0.02, this.alto);
    const elev = (this.piso - pies) / alto;
    // Subida: la mayor velocidad hacia arriba entre este cuadro y cada uno de los anteriores con al
    // menos 50 ms de diferencia (menos amplifica el temblor de los keypoints).
    let subida = 0;
    for (const h of this.hist) {
      const d = t - h.t;
      if (d >= 0.05) subida = Math.max(subida, (h.pies - pies) / d / alto);
    }
    this.subida = subida;
    this.pies = pies;
    this.listo = t - this.tInicio >= CALENTAR && this.hist.length >= 3;

    let ev = null;
    if (!this.enAire) {
      if (this.listo && elev > umbral && subida > SUBIDA_MIN && elev < 1.5) {
        this.enAire = true;
        this.tDespegue = t;
        this.elevMax = elev;
        this.subidaDespegue = subida;
        if (cfg.disparo !== 'caida') ev = this._disparo(t, 'despegue', clamp01(0.35 + 0.65 * (subida - 0.3) / 1.5), cfg);
      } else {
        // En el piso: la línea de piso y el alto del cuerpo siguen (despacio).
        const ap = 1 - Math.exp(-dt / TAU_PISO), aa = 1 - Math.exp(-dt / TAU_ALTO);
        this.piso += ap * (pies - this.piso);
        this.alto += aa * (altoObs - this.alto);
        this.baseSuelo = Number.isFinite(this.baseSuelo) ? this.baseSuelo + ap * (obs.base - this.baseSuelo) : obs.base;
      }
    } else {
      this.elevMax = Math.max(this.elevMax, elev);
      if (elev < umbral * 0.4) {
        this.enAire = false;
        if (cfg.disparo === 'caida') ev = this._disparo(t, 'caida', clamp01(0.35 + 0.65 * (this.elevMax - umbral) / 0.25), cfg);
      } else if (t - this.tDespegue > AIRE_MAX || elev > 1.5) {
        // No era un salto (se subió a algo, la caja se confundió con otra persona…): piso nuevo.
        this.enAire = false;
        this.piso = pies;
      }
    }
    this.elevacion = clamp((this.piso - pies) / alto, -1, 2);
    return ev;
  }

  _disparo(t, tipo, fuerza, cfg) {
    const enfriamiento = Math.max(0, finito(cfg.enfriamiento, 0.3));
    if (t - this.tUltimoDisparo < enfriamiento) return null;
    this.tUltimoDisparo = t;
    return { tipo, fuerza, subida: this.subida, elevMax: this.elevMax };
  }
}

// Lo que el detector necesita de una detección cruda (ver actualizar). aspecto = ancho / alto de la
// imagen. Cortada abajo (los pies fuera de cuadro: una cámara cerca) se mide con el tronco; con la caja
// tocando un costado o cortada abajo sin tronco a la vista, la medición no sirve (borde).
export function observacion(det, aspecto = 16 / 9, disputada = false) {
  const tobillo = tobilloMasBajo(det.kp);
  const costado = det.x0 < 0.003 || det.x1 > 0.997;
  const sinPies = det.y1 > 0.995 && !Number.isFinite(tobillo);
  const tronco = sinPies ? troncoDe(det.kp, aspecto) : null;
  return {
    tobillo, base: det.y1, alto: det.y1 - det.y0, borde: costado || (sinPies && !tronco), disputada: !!disputada,
    tronco: tronco?.y ?? NaN, escala: tronco?.escala ?? NaN,
  };
}

// El tobillo más bajo de la imagen (y mayor) con confianza suficiente, o NaN. kp = [x, y, c]×17 plano.
export function tobilloMasBajo(kp) {
  if (!kp) return NaN;
  let y = NaN;
  for (const k of [15, 16]) {
    if (kp[3 * k + 2] >= CONF_TOBILLO && !(kp[3 * k + 1] <= y)) y = kp[3 * k + 1];
  }
  return y;
}

// Tronco para medir saltos sin pies: y de las caderas (o de los hombros si no se ven) y alto del
// cuerpo estimado (3.2 × torso, o 3.8 × ancho de hombros). aspecto = ancho / alto de la imagen.
// → { y, escala } o null.
export function troncoDe(kp, aspecto = 16 / 9) {
  if (!kp) return null;
  const media = ks => {
    let s = 0, n = 0;
    for (const k of ks) if (kp[3 * k + 2] >= 0.3) { s += kp[3 * k + 1]; n++; }
    return n ? s / n : NaN;
  };
  const caderas = media([11, 12]), hombros = media([5, 6]);
  let escala = NaN;
  if (Number.isFinite(caderas) && Number.isFinite(hombros) && caderas - hombros > 0.02) escala = 3.2 * (caderas - hombros);
  else if (kp[3 * 5 + 2] >= 0.3 && kp[3 * 6 + 2] >= 0.3) escala = 3.8 * Math.abs(kp[3 * 5] - kp[3 * 6]) * aspecto;
  const y = Number.isFinite(caderas) ? caderas : hombros;
  return Number.isFinite(y) && escala > 0.02 ? { y, escala } : null;
}

// Lado del golpe según la x de pantalla (bombo a la izquierda de `division`, salvo `invertir`).
export function ladoDe(xPantalla, cfg = {}) {
  const izquierda = xPantalla < finito(cfg.division, 0.5);
  return (izquierda !== !!cfg.invertir) ? 'bombo' : 'snare';
}

const finito = (v, d) => (Number.isFinite(v) ? v : d);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = v => clamp(Number.isFinite(v) ? v : 0, 0, 1);
