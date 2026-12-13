import * as THREE from 'three/webgpu';
import { pass, uniform } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { CONFIG } from '../config.js';
import { LoteLuz } from './LoteLuz.js';
import { crearFondo } from './Fondo.js';

// El render de los PECES (escena 6 del show ITBA). Copiado de muestra/src/render/Lienzo.js (no se
// importa: la muestra sigue siendo independiente) y adaptado a vivir en la salida del ITBA, encima
// del canvas WebGL2 del show:
//   · mide su contenedor (no la ventana) y va a 1 píxel por punto de pantalla como el resto de la
//     salida (en un proyector da igual; en una Retina es 4 veces menos trabajo);
//   · el bloom se puede bajar en vivo (`setBrillo`, 0 = sin resplandor) desde la botonera.
// three.js WebGPU con caída a WebGL2 si no hay WebGPU (`?webgl` la fuerza para probar).
//
// Cámara ortográfica: el mundo mide 2 de alto y 2·aspecto de ancho, en cualquier pantalla.
export class Lienzo {
  static async crear(contenedor) {
    const q = new URLSearchParams(location.search);
    const renderer = new THREE.WebGPURenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', forceWebGL: q.has('webgl') });
    await renderer.init();
    return new Lienzo(renderer, contenedor, q);
  }

  constructor(renderer, contenedor, q) {
    this.renderer = renderer;
    this.backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    // Densidad de píxeles: 1 (como el render del show), salvo que se pida otra con ?dpr=2.
    this.contenedor = contenedor;
    this.dpr = Number(q.get('dpr')) || 1;
    renderer.setPixelRatio(this.dpr);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 1);
    contenedor.appendChild(renderer.domElement);
    this.canvas = renderer.domElement;

    this.uTiempo = uniform(0);
    this.uAspecto = uniform(16 / 9);
    this.escena = new THREE.Scene();
    this.camara = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
    this.fondo = crearFondo(this.uTiempo, this.uAspecto);
    this.escena.add(this.fondo);
    this.lote = new LoteLuz();
    this.escena.add(this.lote.mesh);

    // Como el Compositor del show: pase de escena + bloom sumado. El tone mapping ACES va al final
    // y es el que hace que el centro de las líneas más fuertes se vuelva blanco y el halo quede
    // de color, que es como se ve la bioluminiscencia.
    this.post = new THREE.PostProcessing(renderer);
    const escenaPass = pass(this.escena, this.camara);
    const color = escenaPass.getTextureNode('output');
    this.bloom = bloom(color, CONFIG.bloom.fuerza, CONFIG.bloom.radio, CONFIG.bloom.umbral);
    this.brillo = 1;
    this.post.outputNode = color.add(this.bloom);

    this.aspecto = 16 / 9;
    this.redimensionar();
    addEventListener('resize', () => this.redimensionar());
  }

  // 0..1.5 × la fuerza de CONFIG.bloom (0 = sin resplandor: sólo las líneas de luz).
  setBrillo(b) {
    const v = Number(b);
    this.brillo = Number.isFinite(v) ? Math.min(1.5, Math.max(0, v)) : 1;
    this.bloom.strength.value = CONFIG.bloom.fuerza * this.brillo;
  }

  redimensionar() {
    const w = Math.max(1, this.contenedor.clientWidth || innerWidth), h = Math.max(1, this.contenedor.clientHeight || innerHeight);
    if (w === this._w && h === this._h) return;
    this._w = w; this._h = h;
    this.renderer.setSize(w, h);
    const A = w / h;
    this.aspecto = A;
    this.uAspecto.value = A;
    this.camara.left = -A; this.camara.right = A; this.camara.top = 1; this.camara.bottom = -1;
    this.camara.updateProjectionMatrix();
    this.fondo.scale.set(A, 1, 1);
    this.alCambiarAspecto?.(A);
  }

  render(t) {
    this.uTiempo.value = t;
    this.post.render();
  }
}
