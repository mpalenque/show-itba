// EL MÁRMOL de la mezcla: el campo que reparte la pantalla entre A y B donde se superponen.
//
// Es un ruido con el dominio deformado dos veces (Íñigo Quílez, "warping"): con deformaciones
// fuertes salen vetas y filamentos que se enroscan, como tinta sobre agua o el marmolado de papel.
// Se calcula en un pase aparte a media resolución (es suave: la frontera nítida la saca la
// composición umbralizando el valor interpolado) y sólo en la franja mezclada (tijera).
//
// Salida (RGBA8): r = valor del mármol (0.5 = frontera), gb = vector de la deformación (0.5 = cero;
// la composición arrastra los dos contenidos con él para que se vean llevados por el flujo y de ahí
// saca la dirección del corrimiento "displacement"), a = 1.
import { CABECERA, RUIDO } from './comun.js';

export const FS_MARMOL = /* glsl */ `${CABECERA}
out vec4 salida;
uniform vec2 uRes;
uniform float uAsp;
uniform float uT;
${RUIDO}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = vec2((uv.x - 0.5) * uAsp, uv.y - 0.5) * 1.15;
  float t = uT;
  // Las dos deformaciones fluyen en sentidos distintos y muy despacio: el dibujo cambia de forma
  // sin desplazarse en bloque (no parece una textura que se corre).
  vec2 q = vec2(fbm4(p + vec2(0.021, 0.047) * t),
                fbm4(p + vec2(5.2, 1.3) - vec2(0.038, 0.012) * t));
  vec2 r = vec2(fbm4(p + 2.6 * q + vec2(1.7, 9.2) + vec2(0.0, 0.055) * t),
                fbm4(p + 2.6 * q + vec2(8.3, 2.8) - vec2(0.05, 0.0) * t));
  float f = fbm4(p + 2.4 * r + vec2(0.012 * t, 0.0));
  // Centrado: fbm ronda 0, pero con las deformaciones se corre un poco; se compensa para que A y B
  // se repartan la pantalla parecido.
  float m = f + 0.02;
  salida = vec4(clamp(m * 0.5 + 0.5, 0.0, 1.0), clamp(r * 0.5 + 0.5, 0.0, 1.0), 1.0);
}
`;
