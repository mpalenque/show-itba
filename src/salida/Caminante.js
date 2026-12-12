// QUIÉN LLEVA LA LÍNEA en las escenas 2 y 3.
//
// La persona puede entrar por la IZQUIERDA o por la DERECHA, y la línea la sigue para los dos lados
// (va y viene con ella). La cámara puede ver a más de una persona (en la escena 3 la persona 1 ya está
// en el escenario): la línea sigue a UNA, la que está entrando.
//
//   · Antes de que haya línea (lado 0): se toma a alguien que recién apareció (pista nueva) o que
//     está cerca de un borde caminando hacia adentro. Por qué borde entró define el lado: entró por la
//     izquierda → lo nuevo se despliega a su izquierda, y al revés. La persona 1 parada hace rato en
//     cualquier lugar no se la lleva.
//   · Una vez elegida se la sigue por id, esté donde esté, aunque la detección se corte un rato
//     (mientras el tracker conserve la pista, el id no se suelta).
//   · Si se la perdió del todo y reaparece con otro id, se toma a una pista nueva cerca de la línea
//     (o, pasado un momento, a cualquier pista nueva).
//   · Si el tracker confunde los ids al cruzarse (la "caminante" queda quieta más de 1 s mientras
//     otra, CERCA de la línea, camina), se pasa a la que camina.
export class Caminante {
  constructor() { this.reiniciar(); }

  reiniciar() {
    this.id = null;
    this.quietoDesde = null;
    this.sinNadieDesde = null;
  }

  // personas: Escenario.personas · costura: { x, lado } (lado 0 = todavía no hay línea) · t: segundos.
  // Devuelve la Persona que lleva la línea, o null.
  elegir(personas, costura, t) {
    const todas = (personas ?? []).filter(p => Number.isFinite(p.xPantalla));
    const vivas = todas.filter(p => (p.perdida ?? 0) < 0.3);
    const vx = p => p.vx ?? 0;
    const edad = p => p.edad ?? 99;
    const lado = costura?.lado ?? 0;
    const x = Math.min(1, Math.max(0, costura?.x ?? 0));
    let actual = this.id != null ? vivas.find(p => p.id === this.id) ?? null : null;

    if (actual) {
      this.sinNadieDesde = null;
      if (Math.abs(vx(actual)) > 0.04) this.quietoDesde = null;
      else this.quietoDesde ??= t;
      if (lado && this.quietoDesde != null && t - this.quietoDesde > 1.0) {
        const otra = vivas
          .filter(p => p.id !== actual.id && Math.abs(vx(p)) > 0.08 && Math.abs(p.xPantalla - x) < 0.2)
          .sort((a, b) => Math.abs(a.xPantalla - x) - Math.abs(b.xPantalla - x))[0];
        if (otra) { actual = otra; this.id = otra.id; this.quietoDesde = null; }
      }
      return actual;
    }

    // La que llevaba la línea no se ve en este momento: si el tracker todavía tiene su pista, se la
    // espera (vuelve con el mismo id, esté donde esté).
    if (this.id != null && todas.some(p => p.id === this.id)) return null;
    this.sinNadieDesde ??= t;

    let candidatas;
    let costo;
    if (!lado) {
      // Todavía no hay línea: alguien que entra por un borde (pista nueva, o cerca del borde y
      // caminando hacia adentro).
      const aBorde = p => Math.min(Math.abs(p.xPantalla), Math.abs(1 - p.xPantalla));
      const haciaAdentro = p => (p.xPantalla < 0.5 ? vx(p) : -vx(p)) > 0.05;
      candidatas = vivas.filter(p => edad(p) < 2 || (aBorde(p) < 0.25 && haciaAdentro(p)));
      costo = p => aBorde(p) - (haciaAdentro(p) ? 0.15 : 0);
    } else {
      // Ya hay línea: alguien cerca de ella que camina o que recién apareció; pasado un momento sin
      // nadie, cualquier pista nueva (la misma persona que volvió con otro id).
      candidatas = vivas.filter(p => Math.abs(p.xPantalla - x) < 0.3 && (Math.abs(vx(p)) > 0.03 || edad(p) < 1.5));
      if (!candidatas.length && t - this.sinNadieDesde > 0.4) candidatas = vivas.filter(p => edad(p) < 1.5);
      costo = p => Math.abs(p.xPantalla - x) - (Math.abs(vx(p)) > 0.05 ? 0.1 : 0);
    }
    if (!candidatas.length) { this.id = null; return null; }
    actual = candidatas.sort((a, b) => costo(a) - costo(b))[0];
    this.id = actual.id;
    this.quietoDesde = null;
    this.sinNadieDesde = null;
    return actual;
  }
}
