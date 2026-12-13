// Todo lo que se ajusta a ojo está acá, junto, con el porqué.
//
// UNIDADES: el mundo mide 2 de alto (y de -1 a 1) y 2·aspecto de ancho, igual en cualquier
// pantalla. Con 1080 px de alto, 0.01 ≈ 5.4 px. Los tiempos van en segundos.

export const CONFIG = {
  // Más organismos que esto y el más viejo se disuelve. 16 llena la pantalla sin volverla sopa.
  maxOrganismos: 16,

  // El trazo MIENTRAS se dibuja: blanco cálido, para que el cambio al color del organismo se lea
  // como una transformación y no como un ajuste de tono.
  colorDibujo: [1.0, 0.9, 0.78],

  // Bioluminiscencia: cada organismo toma un par (color principal, reflejo). El reflejo es el
  // tornasol que corre a lo largo de las líneas, como las filas de cilios de un ctenóforo.
  // Casi todo azul/verde, que es lo que brilla de verdad allá abajo; magenta y ámbar como rarezas.
  paleta: [
    [[0.08, 0.80, 1.00], [0.42, 0.30, 1.00]],   // cian → violeta
    [[0.06, 1.00, 0.70], [0.08, 0.50, 1.00]],   // turquesa → azul
    [[0.22, 0.48, 1.00], [0.10, 1.00, 0.85]],   // azul → turquesa
    [[0.55, 0.28, 1.00], [1.00, 0.22, 0.75]],   // violeta → magenta
    [[0.55, 1.00, 0.30], [0.06, 0.85, 1.00]],   // verde lima → cian
    [[1.00, 0.25, 0.62], [1.00, 0.52, 0.18]],   // magenta → ámbar
  ],

  // Un organismo más grande que este radio (medio alto de pantalla ≈ 1) se achica de a poco al
  // nacer. Si no, un dibujo que ocupa todo el iPad tapa la pantalla y no deja lugar a nadie.
  radioMax: 0.62,

  // Puntos por organismo. Más es más fino pero la física es O(n) por organismo.
  maxPuntos: 700,

  // ── El cuerpo elástico ────────────────────────────────────────────────────────────────────
  // Cada punto es un resorte hacia la forma dibujada (shape matching: la forma puede girar y
  // trasladarse entera, pero cada punto vuelve a su lugar relativo). Estos tres números son UN
  // equilibrio y se tocan juntos:
  //   rigidez 7 → el cuerpo oscila a ~0.4 Hz: gelatina lenta, no resorte.
  //   las puntas (lejos del centro) quedan al 30 %: se atrasan y flamean como tentáculos.
  //   amortiguación 1.8 → dos o tres rebotes visibles y se calma; con menos tiembla sin parar.
  rigidez: 7,
  rigidezPuntas: 0.3,
  amortiguacion: 1.8,
  // Al nacer el dibujo se mantiene rígido (no se deforma mientras se enciende) y se ablanda
  // en `vidaRampa` segundos.
  rigidezNacer: 45,
  vidaRampa: [0.35, 3.0],

  // Arrastre del agua: qué tan rápido la velocidad de cada punto se iguala a la corriente.
  // 0.8 → después de cada latido el organismo planea ~1.2 s antes de frenarse.
  arrastre: 0.8,

  // ── El latido (como una medusa: contracción rápida, relajación lenta) ──────────────────
  periodoLibre: [3.4, 5.0],   // s, sin reloj MIDI cada uno late a su ritmo
  compasesPorLatido: 1,       // con reloj MIDI: un latido por compás (4 negras)
  contraccion: 0.22,          // fracción del ciclo que dura la contracción
  aprietaX: 0.085,            // cuánto se angosta al contraerse
  estiraY: 0.05,              // y cuánto se alarga
  empuje: 0.14,               // impulso hacia "arriba del cuerpo" en cada contracción
  separacion: 0.4,           // qué tan fuerte se apartan dos organismos encimados

  // ── Ondas a lo largo de las líneas (los tentáculos) ──────────────────────────────────────
  // La onda corta sólo es plena en los trazos que van del centro hacia afuera (tentáculos): en un
  // arco o una espiral la misma onda abollaba la forma hasta volverla un polígono y el dibujo dejaba
  // de reconocerse. El vaivén largo sí va en todos: es lo que hace serpentear a un gusano.
  onda: { largo: 0.38, velocidad: 2.1, amplitud: 0.026, base: 0.003 },
  vaiven: { largo: 1.1, velocidad: 0.7, amplitud: 0.016 },

  // Cuerpo translúcido: una banda de luz muy tenue y ancha detrás de cada línea. Sin esto las
  // líneas se leen como tubos de neón; con esto, como la carne transparente de un bicho de fondo.
  membrana: { ancho: 0.038, intensidad: 0.05 },
  // Fotóforos: puntos de luz cada `paso` que se encienden en cadena. No todos los organismos los
  // tienen (`prob`): la variedad entre especies es parte de que parezca un ecosistema.
  fotoforos: { paso: 0.075, prob: 0.5 },

  // ── Luz ───────────────────────────────────────────────────────────────────────────────────
  // Bandas de luz que viajan del centro hacia las puntas.
  peine: { largo: 0.42, velocidad: 3.2, filo: 10, intensidad: 1.0 },
  encendido: 0.9,             // s que tarda el frente de encendido en recorrer cada trazo

  // Ancho del NÚCLEO de la línea (medio ancho); el halo se extiende 1/nucleo veces más.
  anchoDibujo: [0.0030, 0.0036],     // base + presión
  anchoOrganismo: [0.0040, 0.0040],
  nucleo: 0.28,

  // ── Corriente del océano ──────────────────────────────────────────────────────────────────
  // Velocidad típica ~0.04/s: cruzar la pantalla de punta a punta lleva más de un minuto.
  corriente: 1.0,

  // Bloom (como el del show: el post de three, pase de escena + bloom sumado).
  bloom: { fuerza: 0.85, radio: 0.55, umbral: 0.1 },

  // Si un iPad se va (se cortó el Wi-Fi, se bloqueó) con un dibujo a medias, se espera esto
  // antes de soltarlo solo. Al reconectar reenvía su dibujo y no se suelta nada.
  esperaIpadFuera: 8,

  // ── EL ECOSISTEMA ─────────────────────────────────────────────────────────────────────────
  // Cada dibujo se vuelve UNA especie (src/mundo/Especies.js decide cuál por la forma). La especie
  // se lee por el COLOR y por CÓMO SE MUEVE: en la pantalla no hay texto.
  //   radioMax   tamaño adulto (radio): arma la jerarquía de tamaños que hace posible comer
  //   crucero    velocidad normal (u/s) · rapido: huida o caza · embestida: el ataque final
  //   giro       rad/s máximo al doblar (normal, rápido)
  //   nado       ondulación del cuerpo: amp (× largo del cuerpo), largo de onda (cuerpos), Hz
  //   latido     cuánto late como medusa (1 = la medusa de antes, con impulso en cada latido)
  //   ameboide   deformación de la forma (seudópodos)
  //   come       a quién se puede comer · nieve: engloba nieve marina
  //   rigidez / puntas: cuerpo más firme para los que nadan rápido (con la gelatina de la medusa un
  //              tiburón doblando a 2 rad/s se estiraba hasta perder la forma)
  especies: {
    plancton: {
      nombre: 'Plancton', paleta: [[0.70, 1.00, 0.35], [0.30, 1.00, 0.55]], radioMax: 0.12,
      crucero: 0.0, rapido: 0.0, giro: [0.1, 0.1], latido: 0.3, ameboide: 0.25, rigidez: 2, come: [], nieve: false,
    },
    ameba: {
      nombre: 'Ameba', paleta: [[0.10, 1.00, 0.72], [0.45, 1.00, 0.90]], radioMax: 0.3, membrana: 2.6,
      crucero: 0.03, rapido: 0.05, giro: [0.05, 0.1], latido: 0.25, ameboide: 0.2, rigidez: 4,
      come: ['plancton'], nieve: true,
    },
    pez: {
      nombre: 'Pez', paleta: [[0.12, 0.50, 1.00], [0.15, 0.95, 1.00]], radioMax: 0.2,
      crucero: 0.15, rapido: 0.38, giro: [1.4, 2.6], latido: 0.03, rigidez: 14, puntas: 0.6,
      nado: { amp: 0.07, onda: 0.9, hz: 1.6 }, cardumen: true, huye: true, come: ['plancton'], nieve: true,
    },
    gusano: {
      nombre: 'Gusano', paleta: [[0.62, 0.30, 1.00], [0.30, 0.50, 1.00]], radioMax: 0.36,
      crucero: 0.09, rapido: 0.22, giro: [0.9, 1.6], latido: 0.03, rigidez: 9, puntas: 0.45,
      nado: { amp: 0.09, onda: 0.5, hz: 1.2 }, huye: true, come: ['plancton'], nieve: true,
    },
    medusa: {
      nombre: 'Medusa', paleta: [[1.00, 0.32, 0.78], [0.62, 0.32, 1.00]], radioMax: 0.42,
      crucero: 0.0, rapido: 0.0, giro: [0.2, 0.3], latido: 1, empuje: 0.2,
      come: ['pez', 'gusano', 'plancton'], pica: true, nieve: false,
    },
    caracol: {
      nombre: 'Caracol', paleta: [[1.00, 0.62, 0.15], [1.00, 0.85, 0.40]], radioMax: 0.26,
      crucero: 0.03, rapido: 0.03, giro: [0.1, 0.1], gira: 0.35, latido: 0.15, come: [], nieve: true,
    },
    depredador: {
      nombre: 'Depredador', paleta: [[1.00, 0.18, 0.10], [1.00, 0.10, 0.45]], radioMax: 0.48,
      crucero: 0.08, rapido: 0.3, embestida: 0.75, giro: [0.7, 1.3, 1.8], latido: 0.05, rigidez: 16, puntas: 0.6,
      nado: { amp: 0.05, onda: 0.9, hz: 1.0 },
      come: ['pez', 'gusano', 'ameba', 'plancton', 'medusa', 'depredador'], nieve: false,
    },
  },

  // Depredación. Pensado para que se VEA comer (una captura cada ~10–30 s con un depredador y
  // presas en pantalla) sin que en un minuto no quede nadie.
  caza: {
    hambreInicial: 0.65,     // un depredador recién dibujado sale a cazar a los pocos segundos
    hambreSube: 1 / 14,      // por segundo, sin digerir
    umbral: 0.55,            // desde acá caza
    alcance: 1.6,            // radio de detección
    proporcion: 0.72,        // sólo come lo que mide hasta 72 % de su tamaño (entre depredadores 50 %)
    pausaGlobal: 4,          // s mínimos entre dos capturas en todo el mundo
    inmunidad: 4,            // s de vida antes de poder ser comido
    refugio: 2,              // con esta cantidad de presas o menos, nadie caza
    trago: 1.4,              // s que tarda en tragar
    digestion: [8, 14],      // s (presa chica … presa grande)
    abandona: 10,            // s persiguiendo sin éxito → descansa
    hambruna: 90,            // s con el hambre al máximo → se va al fondo
  },
  maxPlancton: 24,           // el plancton es comida: tope aparte, no ocupa lugar de los 16
  maxDepredadores: 5,
  broteCada: 12,             // s: con menos de 3 planctons, la nieve marina brota uno
};
