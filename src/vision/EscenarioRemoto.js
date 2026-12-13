// LA CÁMARA DE OTRA SALIDA: lo que usa una salida MONITOR en vez de abrir la cámara y correr YOLO.
// La salida principal manda a la sala lo que ve ('vision', ~30 por segundo: id, x en la pantalla,
// velocidad, edad, si está en el aire…) y la sala se lo reenvía a los monitores. Así el monitor
// muestra lo mismo que la pantalla del show (los mismos territorios, las mismas personas) sin cargar la
// Mac con una segunda cámara y un segundo YOLO.
//
//   const remoto = new EscenarioRemoto();
//   remoto.recibir(vision)     cada 'vision' de la principal
//   remoto.personas            como Escenario.personas (vacío si hace más de 1 s que no llega nada)
//   remoto.estado              como Escenario.estado (camara/modelo: 'remota')
//   remoto.miniatura() → null · remoto.setZonasIgnoradas() → nada (eso lo hace la principal)
const VIGENCIA_MS = 1000;

export class EscenarioRemoto {
  constructor() {
    this._personas = [];
    this._t = -Infinity;
    this.estado = { camara: 'remota', camaraError: null, modelo: 'remota', modeloError: null, backend: 'principal', ms: 0, fps: 0, ancho: 0, alto: 0 };
  }

  recibir(v) {
    if (!v || !Array.isArray(v.personas)) return;
    const num = x => (Number.isFinite(x) ? x : undefined);
    this._personas = v.personas.filter(p => p && p.id != null).map(p => ({
      id: p.id, xPantalla: num(p.xPantalla), vx: num(p.vx), edad: num(p.edad), perdida: num(p.perdida),
      enAire: !!p.enAire, elevacion: num(p.elevacion) ?? 0, caja: p.caja ?? null,
    }));
    const ahora = performance.now();
    if (Number.isFinite(this._t) && ahora > this._t) this.estado.fps = Math.round(0.8 * this.estado.fps + 0.2 * (1000 / (ahora - this._t)));
    this._t = ahora;
    this.estado.ancho = Number(v.w) || 0;
    this.estado.alto = Number(v.h) || 0;
  }

  get personas() { return performance.now() - this._t > VIGENCIA_MS ? [] : this._personas; }
  miniatura() { return null; }
  setZonasIgnoradas() {}
  setConfig() {}
}
