# SHOW ITBA — especificación técnica (contratos entre módulos)

Proyecto **aparte** del show (`../show`) y de la muestra (`../muestra`): no importa nada de ellos y
no los toca. Puerto propio **5190**. Chrome con perfil propio.

## Qué pasa en el show

| Escena | Qué se ve | Qué suena | Qué detecta |
|---|---|---|---|
| **0 Negro** | negro | silencio | — |
| **1 Horizontal** | blanco y negro: una línea horizontal blanca sobre negro (o un horizonte) que se mueve | un **grave** (drone) cuyo **filtro pasabajos** sigue la altura de la línea | nada (no hay personas) |
| **2 Persona 1** | la persona 1 entra por la izquierda o la derecha; detrás de ella se **despliega un elemento** (de 4): del lado por donde entró el nuevo, del otro lo anterior, con un **borde orgánico que funde los dos contenidos** (desplazamiento + mezcla por ruido) y una línea fina vertical; la línea **va y viene** con la persona | el grave sigue; el filtro se abre a medida que avanza | personas (cámara + YOLO11-pose) |
| **3 Persona 2** | entra la persona 2 y despliega otro elemento sobre el anterior, igual | el filtro del grave se cierra un poco (0.55) y se vuelve a abrir con su avance | personas |
| **4a Saltos** | fondo = último elemento; al **caer** de cada salto la pantalla hace un **flash invertido** (un instante en negativo; la ranura con otro elemento queda como opción) | al caer: persona de la **izquierda = bombo**, de la **derecha = snare** | saltos |
| **4b Llamada** | aparece una **llamada real** (video de otra persona en otro lugar) en una ventana que se abre con dos líneas verticales | cuando quien llama **mueve la mano = shaker**; los saltos siguen sonando | manos en el video de la llamada (MediaPipe Hands) |

La línea entre elementos tiene que leerse como **una línea vertical** fina y nítida (SIN brillos ni
halos: nada de glow en ningún contenido) pero **orgánica**: ondula a lo largo de y, y cerca de ella
los dos contenidos se **funden** (lenguas de uno metidas en el otro) y se **desplazan** (displacement
líquido).

## Estructura

```
itba/
  index.html               SALIDA: la página que va a la pantalla (visual + audio + cámara + llamada)
  control.html             BOTONERA
  server/sala.mjs          relé WebSocket /ws + configuración persistida (config.local.json)
  src/comun/config.js      CONFIG_DEFECTO, ESCENAS y ayudas  ← LEER: es el esquema de la configuración
  src/comun/Enlace.js      cliente WebSocket con reconexión (rol 'salida' | 'control')
  src/comun/rtc.js         WebRTC local: EmisorRTC (botonera) → ReceptorRTC (salida)
  src/salida/main.js       arranque de la salida, bucle, HUD, teclado
  src/salida/Show.js       la máquina de escenas (pega todo)
  src/salida/Caminante.js  quién de las personas detectadas lleva la línea
  src/render/              WebGL2: capas, elementos, costura, golpes, llamada, chispas
  src/audio/               Web Audio: grave filtrado, bombo, snare, shaker, ring, MIDI opcional
  src/vision/Escenario.js  cámara del escenario + YOLO11-pose (ONNX Runtime Web, WebGPU) + tracker + saltos
  src/vision/Llamada.js    fuente del video de la llamada (rtc | dispositivo | archivo)
  src/vision/Manos.js      MediaPipe HandLandmarker sobre la llamada → golpes de shaker
  src/control/             la botonera
  public/vendor/ort/       ONNX Runtime Web (copiado por scripts/vendor.mjs; se importa por URL)
  public/vendor/mediapipe/ MediaPipe tasks-vision (vision_bundle.mjs + wasm/)
  public/modelos/          yolo11n-pose.onnx, yolo11s-pose.onnx (entrada 1×3×384×640, salida 1×56×5040), hand_landmarker.task
  public/elementos/        imágenes / videos de los 4 elementos (los pone Manuel)
  public/audio/            muestras opcionales: bombo.*, snare.*, shaker.*, grave.* (wav/mp3/ogg/m4a)
  tools/cdp.mjs            Chrome sin ventana para pruebas (cámara falsa desde .y4m)
```

**Reglas para todo el código**: JavaScript moderno (ES2022, módulos), sin TypeScript, sin
frameworks, sin dependencias nuevas de npm. Comentarios y nombres en castellano (como el resto).
Nada se carga de internet en tiempo de show: todo desde el servidor local. Los runtimes de visión se
importan por URL con `import(/* @vite-ignore */ new URL('vendor/…', document.baseURI).href)`.
Las rutas a archivos públicos se arman relativas (`new URL('modelos/x.onnx', document.baseURI)`)
porque `base: './'`.

## Coordenadas (en todo el proyecto)

- Imagen de cámara, video de la llamada y pantalla: **normalizadas, x 0 = izquierda → 1 = derecha,
  y 0 = arriba → 1 = abajo** ("norm").
- `horizontal.altura` es la única excepción: 0 = abajo, 1 = arriba.
- `xPantalla`: x de una persona traducida a la pantalla con la calibración
  `xPantalla = (xCam − camara.xIzq) / (camara.xDer − camara.xIzq)`, donde `xCam` ya está espejada si
  `camara.espejo`. Puede ser < 0 o > 1 (fuera de la pantalla).

## Protocolo (WebSocket `/ws?rol=salida|control`)

Lo implementa `server/sala.mjs` (ya escrito; leerlo). Todo mensaje es JSON `{ t: '<tipo>', ... }`.
La sala le pone `de: <id del cliente>` a lo que reenvía.

**Botonera → salida** (la sala reenvía):
- `{ t:'escena', id }` con id ∈ `'0'|'1'|'2'|'3'|'4a'|'4b'`.
- `{ t:'accion', a, ... }`:
  - `a:'barrido'` — la línea cruza sola en `costura.barridoSeg` s (respaldo si la cámara falla).
  - `a:'completar'` — la línea termina de cruzar ya (≈1 s).
  - `a:'costura', x` — posición manual de la línea (0..1); pasa a modo manual.
  - `a:'seguir'` — vuelve a seguir a la persona.
  - `a:'golpe', s:'bombo'|'snare'|'shaker'` — golpe manual (sonido + visual), en cualquier escena.
  - `a:'ring', on:boolean` — tono de llamada entrante + línea que late (previa de 4b).
  - `a:'atender'` — abre la llamada (= escena 4b). `a:'colgar'` — cierra la ventana de la llamada.
  - `a:'altura', v` — altura de la horizontal (0..1, 0 = abajo); pone horizontal en manual.
  - `a:'audio'` — intenta reanudar el AudioContext.
  - `a:'recargar'` — la salida se recarga.
- `{ t:'config', cambios }` — objeto PARCIAL; la sala lo mezcla, guarda y reparte `{ t:'config', config }` completo.
- `{ t:'config-reset', seccion? }` — vuelve a los valores por defecto una sección o todo.
- `{ t:'archivos' }` — pide la lista de archivos de public/elementos y public/audio.

**Salida → botoneras** (la sala reenvía y guarda el último `estado` y `dispositivos`):
- `{ t:'estado', ... }` 10 veces por segundo (forma abajo).
- `{ t:'vision', w, h, personas:[...], manos:[...] }` ≤ 15 Hz, para dibujar encima de la miniatura.
- `{ t:'miniatura', img }` dataURL JPEG ~320×180 de la cámara, ≤ 5 Hz, sólo si hay botoneras.
- `{ t:'miniatura-llamada', img }` del video de la llamada, ≤ 2 Hz, si hay video y botoneras.
- `{ t:'evento', tipo, texto, ... }` — tipo ∈ `bombo|snare|shaker|escena|aviso|error`.
- `{ t:'dispositivos', camaras:[{id,nombre}], audio:[{id,nombre}], midi:[{id,nombre}] }`.

**Sala → salida**: `hola {id}`, `config {config}`, `controles {n}`, `restaurar {estado: persistente}`.
**Sala → botonera**: `hola {id}`, `config`, `salida {viva, n}`, `archivos {elementos, audio}`, `red {urls}`, y el último `estado`/`dispositivos`.

**WebRTC** (llamada capturada en la botonera → salida): `{ t:'rtc', tipo, para?, sdp?, candidato? }`.
La sala reenvía los de la botonera a todas las salidas y los de la salida a la botonera `para`
(o a todas si no hay `para`). Flujo en §rtc.

### Forma de `estado`

```js
{
  t: 'estado',
  escena: '0'|'1'|'2'|'3'|'4a'|'4b', escenaSeg: number,      // segundos desde que entró
  costura: { x, modo: 'persona'|'manual'|'barrido'|'completando'|'quieta', caminante: id|null, completa: bool },
  base: 'negro'|'horizontal'|'e0'..'e3', nuevo: null|'e0'..'e3',
  horizontal: { altura, modo },
  grave: { nivel: 0..1 (ganancia actual), corte: 0..1 },
  audio: { estado: 'running'|'suspended'|'closed'|'sin-iniciar', salidaId, error: string|null },
  camara: { camara, camaraError, modelo, modeloError, backend, ms, fps, ancho, alto },   // = Escenario.estado
  personas: number,
  llamada: { fuente, conectada, ancho, alto, detalle, abierta: bool, ring: bool },  // + Llamada.estado
  manos: { modelo, error, n, sonajero, ms, modo },
  render: { fps, ms, ancho, alto, elementos: [{ nombre, tipo, ok, error }] },
  persistente: { escena, base, nuevo, costuraX, completa, llamadaAbierta },
}
```
`vision.personas[i] = { id, caja:{x0,y0,x1,y1}, kp: [[x,y,c]×17] | null, xPantalla, enAire, elevacion, caminante: bool }`
(norm de cámara, ya espejado). `vision.manos[i] = { x, y }` (norm del video de la llamada, sin recorte ni espejo).

---

## Render (`src/render/`) — WebGL2

```js
import { Render } from './render/Render.js';
const render = await Render.crear(canvas, { escala: 1 });    // lanza Error si no hay WebGL2
render.setEscala(e)                       // 0.5..1, resolución interna respecto de la ventana × devicePixelRatio (tope dpr 2)
await render.cargarElemento(i, { nombre, archivo })  // i 0..3. archivo '' → generado (procedural i). Si no, 'elementos/<archivo>' (o URL absoluta);
                                          // imagen (jpg/png/webp/gif/avif) o video (mp4/webm/mov/m4v: muted, loop, playsInline, autoplay).
                                          // Si falla: queda el generado y estadoElementos[i].error explica. Nunca lanza.
render.estadoElementos                    // [{ nombre, tipo: 'generado'|'imagen'|'video', ok: bool, error: string|null }] ×4
render.setVideoLlamada(video | null)      // HTMLVideoElement de la llamada (se sube como textura cada cuadro si avanzó)
render.dibujar(ev)                        // un cuadro (ev abajo)
render.rectLlamada                        // { x0, y0, x1, y1 } norm de pantalla donde se dibujó el video de la llamada
                                          // (rect completo, aunque esté abriéndose) | null si no hay llamada
render.chispas(x, y, { n = 24, fuerza = 1, color = [1, 1, 1] })  // partículas aditivas en norm de pantalla, vida 0.6–1.2 s
render.aspecto                            // ancho / alto del canvas
render.ancho, render.alto                 // px internos
render.ms                                 // ms de GPU/CPU aprox. del último dibujar (promedio)
```

`ev` (lo arma Show cada cuadro):
```js
{
  t,                                // segundos, monótono
  fundido: 0..1,                    // 1 = todo negro encima
  base: 'negro'|'horizontal'|'e0'|'e1'|'e2'|'e3',   // capa a la DERECHA de la costura (o toda la pantalla si nuevo == null)
  nuevo: null | (igual que base),   // capa a la IZQUIERDA de la costura
  costura: { x, lado: 1 | -1, alfa: 0..1, amplitud, ancho, desplazamiento, fusion, linea, grosor },
                                    // lado 1: lo nuevo a la IZQUIERDA del borde (entró por la izquierda); −1: a la derecha.
                                    // amplitud..grosor = config.costura
  horizontal: { altura: 0..1 (0 abajo), grosor, estilo: 'linea'|'horizonte', pulso: 0..1 },
  golpes: [ { x, edad /*s*/, fuerza: 0..1, capa: 'e0'..'e3', tipo: 'bombo'|'snare' } ],   // ≤ 6 activos
  llamada: null | { abre: 0..1, ring: 0..1, alto, cy, recorte: {l,r,t,b}, espejo: bool, destello: 0..1 },
  destello: 0..1,                   // flash blanco global breve (sin uso por defecto)
  invertir: 0 | 1,                  // flash invertido (negativo) de la pantalla: el golpe de un salto
  grano: 0..1,
  energia: [e0, e1, e2, e3],        // 0..1 reacción de cada elemento (sube con golpes)
}
```

Detalles de look (el agente de render decide lo fino, pero esto es obligatorio):
- **Capas**: cada capa necesaria ese cuadro se dibuja a su FBO (sólo las que se usan: base, nuevo,
  capas de golpes). 'negro' = negro. 'horizontal' = estrictamente blanco y negro: fondo negro, línea
  blanca horizontal a `1 − altura` (y norm), grosor `grosor` del alto, levemente orgánica (ondula
  muy poco en x), con brillo que late con `pulso`; grano fílmico sutil. Estilo 'horizonte': blanco
  arriba, negro abajo, borde suave con la misma ondulación.
- **Elementos generados** (placeholders hasta que lleguen los archivos; tienen que verse bien,
  lentos y elegantes, llenando la pantalla): e0 **Fuego** (fbm con dominio deformado que sube;
  negro→rojo→naranja→amarillo→blanco), e1 **Agua** (cáusticas sobre azul profundo, rayos desde
  arriba, ondulación), e2 **Tierra** (estratos/grietas tipo Voronoi, ocre/marrón/verde oscuro, relieve
  con luz falsa), e3 **Aire** (nubes/vientos que fluyen en horizontal, celeste pálido/blanco/lila).
  `energia[i]` los aviva (brillo/velocidad) un instante.
- **Imágenes/videos**: cubren la pantalla (cover), centrados.
- **Costura**: borde en `x + amplitud·ruido(y, t)` (ondulación orgánica lenta + algo fino); a la
  izquierda `nuevo`, a la derecha `base`. Desplazamiento líquido a ambos lados en una banda de
  ancho `ancho` (cae con la distancia) con fuerza `desplazamiento`; algo de separación cromática en
  la banda. **La línea**: núcleo blanco nítido (≈ 2–4 px a 1080p, × `grosor`) cuyo grosor varía a
  lo largo de y + brillo suave alrededor; intensidad `linea·alfa`. Con `x` fuera de [−0.05, 1.05]
  no se ve nada. Si `nuevo == null`, no hay costura.
- **Golpes**: cada golpe abre una **ranura vertical** centrada en `x` (bombo más ancha ≈ 0.2 del
  ancho, snare ≈ 0.12) que se abre rápido (≈ 60 ms) y se cierra (bombo ≈ 0.55 s, snare ≈ 0.35 s);
  adentro asoma la capa `capa`, con bordes de costura (mismo lenguaje: líneas blancas orgánicas +
  desplazamiento). Bombo: además un "punch" (zoom ~1.5 % que vuelve) en todo el cuadro. Snare:
  destello más seco/granulado.
- **Llamada**: rectángulo centrado en x = 0.5, centro vertical `cy`, alto `alto` (norm), ancho según
  el aspecto del video ya recortado (`recorte` saca esa fracción de cada borde; `espejo` lo invierte).
  `abre` 0→1: se abre desde el centro hacia los costados, con los dos bordes verticales como costuras
  (líneas blancas orgánicas). Con `abre == 0` y `ring > 0`: una sola línea vertical en el centro, del
  alto de la ventana, que late con `ring`. `destello`: los bordes brillan. Si no hay video aún, el
  interior es negro.
- **Final**: `destello` global, `grano`, viñeta muy suave, `fundido` a negro.
- Todo a 60 fps en una Mac M4 Pro a 1920×1080 (y aguantar 2688×1008).

## Audio (`src/audio/`) — Web Audio

```js
import { AudioMotor } from './audio/AudioMotor.js';
const audio = new AudioMotor();
await audio.iniciar();            // AudioContext({ latencyHint: 'interactive' }), cadena master (ganancia → compresor/limitador → destino),
                                  // sintetiza las muestras por defecto (OfflineAudioContext) y prueba cargar
                                  // audio/{bombo,snare,shaker,grave}.{wav,mp3,ogg,m4a} (la primera que exista reemplaza la sintetizada). Nunca lanza.
audio.estado                      // 'sin-iniciar'|'running'|'suspended'|'closed'
audio.error                       // string | null
audio.reanudar()                  // Promise; ctx.resume()
audio.setConfig(cfg)              // cfg = config completa: usa cfg.audio (niveles, salidaId, midi) y cfg.horizontal (corteMin, corteMax, resonancia)
audio.dispositivos()              // Promise<[{ id, nombre }]> salidas de audio (enumerateDevices 'audiooutput')
audio.midiSalidas()               // Promise<[{ id, nombre }]> (pide acceso MIDI sólo al llamarla o si cfg.audio.midiSalida != '')
audio.grave.objetivo(nivel, seg)  // lleva la ganancia del grave a nivel (0..1, × cfg.audio.grave) en seg
audio.grave.corte(c)              // 0..1 → frecuencia exponencial corteMin..corteMax (suavizado ~50 ms)
audio.grave.nivelActual           // 0..1 RMS de la salida del grave (para el pulso visual), actualizado al leerlo
audio.golpe(tipo, fuerza = 1)     // 'bombo'|'snare'|'shaker'; fuerza 0..1 → volumen; pequeña variación aleatoria de tono
                                  // si hay MIDI configurado, además manda nota on/off (cfg.audio.notas, midiCanal)
audio.sonajero(nivel)             // 0..1, capa continua de shaker (ruido granular) — se llama cada cuadro
audio.ring(on)                    // tono de llamada entrante en bucle (sintetizado, suave, moderno) on/off
```
- **Grave**: drone rico en armónicos para que el filtro se oiga: 2 sierras desafinadas a ~55 Hz,
  sub a 27.5 Hz, algo de ruido rosado, saturación suave, **pasabajos 24 dB/oct** (2 biquads) con
  resonancia `horizontal.resonancia`; LFO muy lento para que respire. Si existe `audio/grave.*`, ese
  archivo en bucle reemplaza a los osciladores (pasa por el mismo filtro).
- **Bombo**: seno con barrido de tono ~160→48 Hz, cuerpo ~0.45 s + click corto. **Snare**: ruido
  pasa-banda ~1.8 kHz + cuerpo ~190 Hz, ~0.2 s. **Shaker**: ruido agudo (HP ~5 kHz), ataque 3 ms,
  caída ~70 ms. Tienen que sonar bien en un PA.
- Sin clics al cambiar niveles (rampas). Sin NaN. Nada se rompe si el contexto está suspendido.

## Escenario (`src/vision/Escenario.js` + ayudantes) — cámara + YOLO11-pose

```js
import { Escenario } from './vision/Escenario.js';
const esc = new Escenario({ alSalto: ev => {} });
await esc.iniciar(cfg);           // cfg = config completa (usa cfg.camara y cfg.saltos). Abre la cámara (getUserMedia con
                                  // deviceId/ancho/alto/fps), carga ONNX Runtime (WebGPU; si no, wasm) y el modelo cfg.camara.modelo.
                                  // Nunca lanza: los errores van a esc.estado. Corre su propio bucle (requestVideoFrameCallback
                                  // + un reloj en un Worker, por si rVFC se frena): nunca dos inferencias a la vez; al terminar
                                  // una, procesa el último cuadro que llegó (sin cola).
esc.setConfig(cfg)                // en vivo: cambio de deviceId/resolución → reabre cámara; de modelo → recarga; el resto al instante
esc.personas                      // Persona[] confirmadas (ver abajo), actualizado tras cada inferencia
esc.estado                        // { camara: 'iniciando'|'ok'|'error', camaraError, modelo: 'cargando'|'ok'|'error', modeloError,
                                  //   backend: 'webgpu'|'wasm'|null, ms /*inferencia, promedio*/, fps /*inferencias por s*/, ancho, alto }
esc.video                         // HTMLVideoElement de la cámara
esc.miniatura(ancho = 320)        // dataURL JPEG (calidad ~0.6) del último cuadro, ESPEJADO si camara.espejo | null
esc.camaras()                     // Promise<[{ id, nombre }]>
esc.detener()
```
`Persona = { id, caja:{x0,y0,x1,y1}, kp: [[x,y,c]×17] | null, x, xPantalla, vx /*pantallas por s, suavizada*/, alto,
pies /*y de los pies*/, elevacion /*fracción del alto del cuerpo sobre su línea de piso*/, enAire: bool,
edad /*s desde confirmada*/, perdida /*s sin verla; 0 si se vio en esta inferencia*/ }` — todo en norm de
cámara ya espejado, salvo xPantalla (calibrado).

- **Pre/post de YOLO11-pose**: entrada 1×3×384×640 RGB float 0..1 (letterbox centrado con relleno
  gris 114/255 si el aspecto de la cámara no es 5:3); salida 1×56×5040: por columna `cx, cy, w, h,
  conf, (x, y, v)×17` en píxeles de la entrada. Filtrar conf ≥ `camara.confianza`, NMS IoU 0.5, des-
  letterbox a norm de cámara. Keypoints COCO: 0 nariz … 11/12 caderas, 15/16 tobillos.
- **Filtros**: descartar personas con alto de caja < `alturaMin` o con pies (y) < `pisoMin`.
- **Tracker**: asociación por IoU + distancia de centros (greedy por costo), estados tentativo
  (≥ 3 detecciones para confirmar) / confirmado / perdido (se conserva 0.8 s). Suavizado de cajas y
  keypoints (One Euro o EMA adaptativa). ids enteros crecientes que no se reusan.
- **Saltos** (por persona, siempre calculados; el que decide si suenan es Show):
  pies = la y MÁS BAJA de la imagen entre los dos tobillos con confianza ≥ 0.3 (o el borde inferior
  de la caja); alto del cuerpo = alto suavizado de la caja mientras está en el piso. Línea de piso =
  EMA lenta (τ≈0.6 s) de pies, actualizada sólo mientras NO está en el aire. elevacion = (piso − pies)
  / alto. Entra en el aire con elevacion > `saltos.umbral` y velocidad vertical hacia arriba;
  aterriza con elevacion < umbral·0.4. Caminar no es saltar (un pie siempre toca el piso). Disparo
  `alSalto` al despegar (o al aterrizar si `saltos.disparo == 'caida'`), con `enfriamiento` por
  persona. `ev = { id, xPantalla, lado: 'bombo'|'snare', fuerza: 0..1 (según velocidad/altura), t }`;
  lado = xPantalla < `division` ? 'bombo' : 'snare' (al revés si `invertir`).

## Llamada (`src/vision/Llamada.js`) y WebRTC (`src/comun/rtc.js`)

```js
import { Llamada } from './vision/Llamada.js';
const ll = new Llamada({ enviar: m => enlace.enviar(m) });   // salida
ll.setConfig(cfg)                 // usa cfg.llamada.fuente: 'rtc' | 'dispositivo' (getUserMedia deviceId) | 'archivo' (elementos/<archivo> o URL, en bucle)
ll.mensaje(m)                     // pasarle los { t:'rtc' } y { t:'controles' } que llegan a la salida
ll.video                          // HTMLVideoElement con video andando (videoWidth > 0) | null
ll.estado                         // { fuente, conectada: bool, ancho, alto, detalle: string }
```
**rtc.js** exporta `EmisorRTC` (botonera) y `ReceptorRTC` (salida), con iceServers vacíos (misma
Mac; candidatos de host):
- `new ReceptorRTC({ enviar, alStream(stream|null) })`, `.pedir()`, `.mensaje(m)`, `.cerrar()`.
  Al crearse y al llegar `controles` con n > 0 sin stream: manda `{t:'rtc', tipo:'pedir'}`. Ante
  `oferta` (de X): cierra la conexión anterior, responde `{t:'rtc', tipo:'respuesta', sdp, para:X}`;
  candidatos con `para:X`. `cortar` o conexión 'failed'/'closed' → alStream(null) y vuelve a pedir.
- `new EmisorRTC({ enviar })`, `.setStream(stream|null)`, `.mensaje(m)`, `.cerrar()`. Con stream:
  ante `pedir` (o al poner un stream nuevo) crea un RTCPeerConnection, agrega la pista de video
  (contentHint 'motion', sin audio), manda `oferta`; aplica `respuesta` y candidatos que vengan
  `para` su id. setStream(null) → manda `cortar`. Preferir alta calidad: maxBitrate ~8 Mbps,
  degradationPreference 'maintain-resolution'.

## Manos (`src/vision/Manos.js`) — shaker

```js
import { Manos } from './vision/Manos.js';
const manos = new Manos({ alGolpe: ({ fuerza, x, y }) => {} });   // x, y norm del video de la llamada
await manos.iniciar();            // HandLandmarker (vendor/mediapipe/vision_bundle.mjs, wasm en vendor/mediapipe/wasm,
                                  // modelo modelos/hand_landmarker.task), delegate GPU (si falla, CPU), runningMode VIDEO, numHands 2.
                                  // Nunca lanza.
manos.setConfig(cfg)              // usa cfg.shaker (modo, sensibilidad)
manos.procesar(video, ahoraMs)    // llamar cada cuadro; internamente ≤ 30 Hz y sólo si el video avanzó (currentTime)
manos.manos                       // [{ x, y, tam, velocidad }] norm del video (sin recorte ni espejo)
manos.sonajero                    // 0..1 nivel continuo (suavizado), para audio.sonajero()
manos.estado                      // { modelo: 'cargando'|'ok'|'error', error, ms, modo, n }
```
- Modo **'mano'**: centro de la mano = promedio de muñeca (0) y nudillos (5, 9, 17); tamaño =
  distancia muñeca→nudillo medio (9). Velocidad en "tamaños de mano por segundo" (invariante a la
  distancia a la cámara), suavizada. Un **golpe** = cambio de sentido del movimiento (producto
  punto de la velocidad con la dirección del pico del trazo < 0) cuando la velocidad pico del trazo
  superó un umbral (∝ 1/sensibilidad), con ≥ 70 ms entre golpes; fuerza según la velocidad pico.
  `sonajero` = velocidad por encima de un umbral bajo, suavizada. Si la mano se pierde moviéndose,
  el sonajero cae en ~200 ms.
- Modo **'movimiento'** (respaldo sin modelo): diferencia de cuadros en escala de grises a ~160×90;
  energía de movimiento; golpe en los picos; sonajero = energía.

## Show (`src/salida/Show.js`) — lo escribe el integrador

Arma `ev` para Render, maneja escenas, costura, caminante, golpes, llamada, grave, estado y
miniaturas. Ver el código.
