import { CONFIG } from '../config.js';

// LA CORRIENTE DEL OCÉANO: un campo de velocidad sin divergencia (el agua no se junta ni se
// vacía en ningún lado), hecho como el rotor de una suma de ondas: ψ = Σ a·sin(k·p + ω·t + φ),
// u = (∂ψ/∂y, −∂ψ/∂x). Es barato, suave y no tiene sumideros donde se apelmacen los organismos
// (la trampa de "todo se junta contra un borde" del show, que allá se paga con reciclado).
//
// Que la corriente cambie A LO LARGO del cuerpo es lo que deforma y hace girar a los organismos:
// cada punto la siente distinta y la forma elástica lo compensa con atraso.
const ONDAS = [
  // kx, ky: escala (≈ 2–4 de largo de onda: más grande que un organismo); w: qué tan rápido cambia
  { kx: 1.1, ky: 0.8, w: 0.050, a: 0.022, f: 0.3 },
  { kx: -0.7, ky: 1.4, w: 0.037, a: 0.020, f: 2.1 },
  { kx: 1.9, ky: -1.2, w: 0.090, a: 0.010, f: 4.0 },
  { kx: -2.6, ky: -2.1, w: 0.130, a: 0.006, f: 1.2 },
];

export function corriente(x, y, t, out) {
  let ux = 0, uy = 0;
  for (let i = 0; i < ONDAS.length; i++) {
    const o = ONDAS[i];
    const c = Math.cos(o.kx * x + o.ky * y + o.w * t + o.f) * o.a;
    ux += c * o.ky;
    uy -= c * o.kx;
  }
  // Una deriva lenta de todo el mar, que cambia de lado cada varios minutos.
  ux += 0.008 * Math.sin(t * 0.011);
  const k = CONFIG.corriente;
  out.x = ux * k;
  out.y = uy * k;
  return out;
}
