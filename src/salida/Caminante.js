// QUIÉN LLEVA LA LÍNEA en las escenas 2 y 3.
//
// La cámara puede ver a más de una persona (en la escena 3 la persona 1 ya está en el escenario,
// y puede haber alguien más). La línea sigue a UNA: la que está entrando.
//
//   · Se adquiere sólo a alguien CERCA de la línea (un poco atrás o hasta 0.25 de pantalla
//     adelante) que esté caminando hacia la derecha o que recién apareció. Así, al arrancar la
//     escena 3 con la línea afuera a la izquierda, la persona 1 parada (a la derecha o a la
//     izquierda) no se la lleva: la toma la persona 2 cuando entra.
//   · Una vez elegida se la sigue por id, esté donde esté, aunque la detección se corte un rato
//     (mientras el tracker conserve la pista, el id no se suelta).
//   · Si se la perdió del todo (oclusión larga, contraluz) y reaparece con un id nuevo más adelante,
//     se la retoma: una pista recién aparecida, delante de la línea y caminando a la derecha.
//   · Si el tracker confunde los ids al cruzarse (la "caminante" queda quieta más de 1 s mientras
//     otra, CERCA de la línea, sigue caminando hacia la derecha), se pasa a la que camina.
export class Caminante {
  constructor() { this.reiniciar(); }

  reiniciar() {
    this.id = null;
    this.quietoDesde = null;
    this.sinNadieDesde = null;
  }

  // personas: Escenario.personas · costuraX: dónde está la línea ahora · t: segundos.
  // Devuelve la Persona que lleva la línea, o null.
  elegir(personas, costuraX, t) {
    const todas = (personas ?? []).filter(p => Number.isFinite(p.xPantalla));
    const vivas = todas.filter(p => (p.perdida ?? 0) < 0.3);
    const ref = Math.max(costuraX, 0);
    const vx = p => p.vx ?? 0;
    let actual = this.id != null ? vivas.find(p => p.id === this.id) ?? null : null;

    if (actual) {
      this.sinNadieDesde = null;
      if (vx(actual) > 0.04) this.quietoDesde = null;
      else this.quietoDesde ??= t;
      if (this.quietoDesde != null && t - this.quietoDesde > 1.0) {
        const otra = vivas
          .filter(p => p.id !== actual.id && vx(p) > 0.08 && p.xPantalla >= costuraX - 0.12 && Math.abs(p.xPantalla - costuraX) < 0.2)
          .sort((a, b) => Math.abs(a.xPantalla - ref) - Math.abs(b.xPantalla - ref))[0];
        if (otra) { actual = otra; this.id = otra.id; this.quietoDesde = null; }
      }
      return actual;
    }

    // La que llevaba la línea no se ve en este momento: si el tracker todavía tiene su pista, se la
    // espera (vuelve con el mismo id, esté donde esté).
    if (this.id != null && todas.some(p => p.id === this.id)) return null;

    this.sinNadieDesde ??= t;
    const ventana = p => p.xPantalla >= costuraX - 0.15 && p.xPantalla <= ref + 0.25;
    const entrando = p => vx(p) > 0.03 || (p.edad ?? 99) < 1.5;
    let candidatas = vivas.filter(p => ventana(p) && entrando(p));
    // Sin nadie hace un rato: aceptar a quien reapareció más adelante (pista nueva, caminando a la derecha).
    if (!candidatas.length && t - this.sinNadieDesde > 0.4) {
      candidatas = vivas.filter(p => p.xPantalla > costuraX && vx(p) > 0.05 && (p.edad ?? 99) < 1.5);
    }
    if (!candidatas.length) { this.id = null; return null; }
    const costo = p => Math.abs(p.xPantalla - ref)
      - (vx(p) > 0.05 ? 0.2 : 0)
      + (vx(p) < -0.05 ? 0.3 : 0);
    actual = candidatas.sort((a, b) => costo(a) - costo(b))[0];
    this.id = actual.id;
    this.quietoDesde = null;
    this.sinNadieDesde = null;
    return actual;
  }
}
