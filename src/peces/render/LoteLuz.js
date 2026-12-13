import * as THREE from 'three/webgpu';
import { attribute, float, vec4, length, smoothstep, exp } from 'three/tsl';

// TODA la luz de la muestra (líneas de los organismos, el dibujo en vivo, nieve marina, chispas)
// es UNA geometría y UNA llamada de dibujo, rearmada en la CPU cada cuadro.
//
// Cada vértice lleva su posición local dentro del "pincel" (`aLocal`): en una línea va de -1 a 1
// a lo ancho; en un punto, de -1 a 1 en los dos ejes. El shader sólo mide la distancia al centro
// y pinta núcleo + halo, así que líneas y puntos son el mismo material. Se suma (aditivo): donde
// dos luces se cruzan, brilla más, como en el agua.
//
// aShape.x = qué fracción del ancho es núcleo (el resto es halo); aShape.y = cuánto halo.
export class LoteLuz {
  constructor(maxVertices = 120000, maxIndices = 360000) {
    this.maxV = maxVertices;
    this.maxI = maxIndices;
    this.pos = new Float32Array(maxVertices * 3);
    this.loc = new Float32Array(maxVertices * 2);
    this.col = new Float32Array(maxVertices * 3);
    this.shp = new Float32Array(maxVertices * 2);
    this.idx = new Uint32Array(maxIndices);
    this.nv = 0;
    this.ni = 0;
    this.desborde = false;

    const g = new THREE.BufferGeometry();
    const dyn = (arr, n) => new THREE.BufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    this.attrs = [
      [dyn(this.pos, 3), 3, 'position'],
      [dyn(this.loc, 2), 2, 'aLocal'],
      [dyn(this.col, 3), 3, 'aColor'],
      [dyn(this.shp, 2), 2, 'aShape'],
    ];
    for (const [a, , nombre] of this.attrs) g.setAttribute(nombre, a);
    this.aIdx = dyn(this.idx, 1);
    g.setIndex(this.aIdx);
    g.setDrawRange(0, 0);
    this.geo = g;

    const local = attribute('aLocal', 'vec2');
    const color = attribute('aColor', 'vec3');
    const forma = attribute('aShape', 'vec2');
    const d = length(local);
    // Núcleo de borde duro (1.5 px de transición) + halo gaussiano, y todo se apaga antes del borde
    // del quad para que nunca se vea su contorno.
    const nucleo = float(1).sub(smoothstep(forma.x.mul(0.55), forma.x.add(0.0001), d));
    const halo = exp(d.mul(d).mul(-6.0)).mul(forma.y);
    const borde = float(1).sub(smoothstep(0.82, 1.0, d));
    const m = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    m.colorNode = vec4(color.mul(nucleo.add(halo).mul(borde)), 1);
    this.material = m;
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  empezar() { this.nv = 0; this.ni = 0; this.desborde = false; }

  _cabe(v, i) {
    if (this.nv + v > this.maxV || this.ni + i > this.maxI) { this.desborde = true; return false; }
    return true;
  }

  _vertice(x, y, lx, ly, r, g, b, cw, halo) {
    const v = this.nv++;
    this.pos[v * 3] = x; this.pos[v * 3 + 1] = y; this.pos[v * 3 + 2] = 0;
    this.loc[v * 2] = lx; this.loc[v * 2 + 1] = ly;
    this.col[v * 3] = r; this.col[v * 3 + 1] = g; this.col[v * 3 + 2] = b;
    this.shp[v * 2] = cw; this.shp[v * 2 + 1] = halo;
  }

  // Una línea de n puntos. HW es el medio ancho TOTAL (núcleo + halo) en cada punto; R, G, B el
  // color ya multiplicado por su intensidad (puede pasar de 1: eso alimenta el bloom).
  cinta(n, X, Y, HW, R, G, B, cw, halo) {
    if (n < 2 || !this._cabe(n * 2, (n - 1) * 6)) return;
    const base = this.nv;
    let pnx = 0, pny = 1;
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? j - 1 : j, b = j < n - 1 ? j + 1 : j;
      const tx = X[b] - X[a], ty = Y[b] - Y[a];
      const l = Math.hypot(tx, ty);
      // En una vuelta cerrada (ida y vuelta sobre el mismo lugar) la tangente se anula: se
      // conserva la normal anterior en vez de inventar una.
      if (l > 1e-7) { pnx = -ty / l; pny = tx / l; }
      const w = HW[j];
      this._vertice(X[j] + pnx * w, Y[j] + pny * w, 0, 1, R[j], G[j], B[j], cw, halo);
      this._vertice(X[j] - pnx * w, Y[j] - pny * w, 0, -1, R[j], G[j], B[j], cw, halo);
    }
    for (let j = 0; j < n - 1; j++) {
      const v0 = base + j * 2;
      const i = this.ni;
      this.idx[i] = v0; this.idx[i + 1] = v0 + 1; this.idx[i + 2] = v0 + 2;
      this.idx[i + 3] = v0 + 1; this.idx[i + 4] = v0 + 3; this.idx[i + 5] = v0 + 2;
      this.ni += 6;
    }
  }

  // Un punto de luz de radio r (total, con halo).
  punto(x, y, r, cr, cg, cb, cw, halo) {
    if (!this._cabe(4, 6)) return;
    const v0 = this.nv;
    this._vertice(x - r, y - r, -1, -1, cr, cg, cb, cw, halo);
    this._vertice(x + r, y - r, 1, -1, cr, cg, cb, cw, halo);
    this._vertice(x + r, y + r, 1, 1, cr, cg, cb, cw, halo);
    this._vertice(x - r, y + r, -1, 1, cr, cg, cb, cw, halo);
    const i = this.ni;
    this.idx[i] = v0; this.idx[i + 1] = v0 + 1; this.idx[i + 2] = v0 + 2;
    this.idx[i + 3] = v0; this.idx[i + 4] = v0 + 2; this.idx[i + 5] = v0 + 3;
    this.ni += 6;
  }

  // Sube sólo lo usado este cuadro.
  terminar() {
    if (this.nv > 0) {
      for (const [a, n] of this.attrs) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, this.nv * n);
        a.needsUpdate = true;
      }
      this.aIdx.clearUpdateRanges();
      this.aIdx.addUpdateRange(0, this.ni);
      this.aIdx.needsUpdate = true;
    }
    this.geo.setDrawRange(0, this.ni);
  }
}
