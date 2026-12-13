import * as THREE from 'three/webgpu';
import { Fn, uv, vec2, vec3, float, mix, pow, mx_noise_float, smoothstep, length } from 'three/tsl';

// EL FONDO DEL MAR: casi negro, apenas azul arriba, con haces de luz que bajan en diagonal y se
// apagan con la profundidad. Tiene que ser OSCURO: los organismos son luz propia y sólo se leen
// sobre negro. Los haces son ruido estirado a lo largo de la diagonal y elevado a la cuarta (sin
// eso es niebla pareja; con eso son bandas).
export function crearFondo(uTiempo, uAspecto) {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  m.colorNode = Fn(() => {
    const p = uv();
    const y = p.y;
    const base = mix(vec3(0.0, 0.002, 0.007), vec3(0.004, 0.022, 0.040), pow(y, 1.8));
    const x = p.x.mul(uAspecto);
    const sesgo = x.add(y.mul(0.45));
    const n1 = mx_noise_float(vec3(sesgo.mul(2.2), uTiempo.mul(0.035), 0.0)).mul(0.5).add(0.5);
    const n2 = mx_noise_float(vec3(sesgo.mul(6.5), uTiempo.mul(0.06), 4.0)).mul(0.5).add(0.5);
    const haces = pow(n1.mul(0.7).add(n2.mul(0.3)), 4.0).mul(pow(y, 2.5)).mul(0.2);
    const col = base.add(vec3(0.04, 0.13, 0.17).mul(haces));
    const vineta = smoothstep(1.05, 0.3, length(p.sub(0.5).mul(vec2(1.0, 1.25))));
    return col.mul(float(0.55).add(vineta.mul(0.45)));
  })();
  const malla = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  malla.renderOrder = 0;
  malla.frustumCulled = false;
  return malla;
}
