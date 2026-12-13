# SHOW ITBA — especificación técnica v3 "la escaleta" (contratos entre módulos)

Proyecto **aparte** del show (`../show`) y de la muestra (`../muestra`): no importa nada de ellos y
no los toca (ni sus servidores: 5173, 8081, 5180). Puerto propio **5190**. Chrome con perfil propio.
El manual de operación está en [README.md](README.md).

## Qué pasa en el show

Pantalla LED de 3 × 2 m (aspecto 3:2; todo anda con cualquier aspecto). Una cámara mira a la
pantalla **desde el público**: ve a los performers de espaldas o de costado, con la imagen de la
pantalla detrás (sin espejo: izquierda de la cámara = izquierda de la pantalla).

| Escena | Qué se ve | Qué suena | Qué detecta |
|---|---|---|---|
| **0 Negro** | fundido a negro (1.5 s) | silencio (pad, ambientes, interferencia a 0) | — |
| **1 Línea** | línea blanca horizontal que se **despliega desde el centro** (`horizontal.despliegueSeg`); el fader (MIDI o botonera) la sube y la baja | **pad** grave cuyo **tono** (y filtro) sigue a la altura | — |
| **2 Entrada** | la línea se repliega; **territorios**: quien entra primero trae `entrada.primero` (Agua) desde su lado, el segundo `entrada.segundo` (Fuego) desde el suyo; enfrentados = una sola línea; cruzados = **MEZCLA** tipo displacement que llena la pantalla y queda | agua / fuego **espacializados según la región visible**; al mezclarse **vapor** y después **silencio** | personas (YOLO11-pose + tracker) |
| **3 Saltos** | fondo = la mezcla (quieta); al caer de un salto **flash** (negativo, teñido con el color del golpe) | izquierda = **bombo**, derecha = **snare** | saltos |
| **4 Llamada** | igual fondo; **ring** `llamada.ringSeg` s y después la llamada en el medio | teléfono, después **maracas** (shaker) con la mano de quien llama; saltos si `saltos.enLlamada` | manos (MediaPipe) |
| **5 Final** | **quiebre** de la imagen 0→1 en `final.seg` s (acelera) y **apagón** | **interferencia** que crece con el quiebre; en el apagón todo cortado en 15 ms | — |

Reglas de look (inviolables): **nada de glow / halo / brillo difuso en ningún contenido**; líneas
finas y nítidas; 60 fps a 1920×1080 en una Mac M4 Pro (y aguantar 2688×1008).

## Estructura

```
itba/
  index.html               SALIDA: la página que va a la pantalla (visual + audio + cámara + llamada + MIDI)
  control.html             BOTONERA
  ABRIR ITBA.command       lanzador (servidor en modo show + salida en la pantalla extendida + botonera, mismo perfil de Chrome)
  server/sala.mjs          relé WebSocket /ws + configuración persistida (config.local.json)
  server/listas.mjs        al compilar: elementos/lista.json y audio/lista.json (sin servidor no hay quién liste)
  src/comun/config.js      CONFIG_DEFECTO, ESCENAS, RE_MIDI, RE_COLOR, normalizar/migrar  ← es el esquema
  src/comun/Enlace.js      cliente WebSocket con reconexión (rol 'salida' | 'control')
  src/comun/SalaLocal.js   la sala dentro del navegador (modo sin servidor: BroadcastChannel + localStorage)
  src/comun/rtc.js         WebRTC local: EmisorRTC (botonera) → ReceptorRTC (salida)
  src/salida/main.js       arranque de la salida, bucle, HUD, teclado
  src/salida/Show.js       la máquina de escenas (pega todo)
  src/salida/Territorios.js  los territorios de la escena 2 (puro, se prueba en Node)
  src/salida/MidiEntrada.js  el controlador MIDI de la operadora (fader + botones de escena)
  src/render/              WebGL2: Render.js, Medios.js (imágenes/videos), Chispas.js, gl.js,
                           shaders/{composicion,mezcla,elementos,chispas,comun}.js
  src/audio/               Web Audio: AudioMotor.js, Grave.js (pad), Ambientes.js, texturas.js,
                           Interferencia.js, sintesis.js (golpes, ring), utiles.js
  src/vision/Escenario.js  cámara del escenario + YOLO11-pose (yolo.js) + Tracker.js + Zonas.js + Saltos.js
  src/vision/Llamada.js    fuente del video de la llamada (rtc | dispositivo | archivo)
  src/vision/Manos.js      MediaPipe HandLandmarker sobre la llamada → golpes de shaker (+ manos-*.js)
  src/control/             la botonera (main.js, paneles.js, ui.js, dibujos.js, captura.js, control.css)
  public/vendor/ort/       ONNX Runtime Web (copiado por scripts/vendor.mjs; se importa por URL)
  public/vendor/mediapipe/ MediaPipe tasks-vision (vision_bundle.mjs + wasm/)
  public/modelos/          yolo11n-pose.onnx, yolo11s-pose.onnx (entrada 1×3×384×640, salida 1×56×5040), hand_landmarker.task
  public/elementos/        imágenes / videos de los elementos (fuego.mp4, agua.mp4 del equipo)
  public/audio/            sonidos opcionales (agua.m4a, fuego.m4a del equipo; ver §Audio)
  tools/                   pruebas y servidores aislados (ver §Pruebas); tools/cdp.mjs = Chrome sin ventana
  pruebas/                 páginas de banco de cada módulo (audio, render, escenario, llamada)
```

`src/salida/Caminante.js` (v2: quién llevaba la línea) ya no existe.

**Reglas para todo el código**: JavaScript moderno (ES2022, módulos), sin TypeScript, sin
frameworks, sin dependencias nuevas de npm. Comentarios y nombres en castellano (explican el porqué).
Nada se carga de internet en tiempo de show: todo desde el servidor local. Los runtimes de visión se
importan por URL con `import(/* @vite-ignore */ new URL('vendor/…', document.baseURI).href)`.
Las rutas a archivos públicos se arman relativas (`new URL('modelos/x.onnx', document.baseURI)`)
porque `base: './'`. Ningún módulo lanza hacia afuera: un error queda en su `estado`/`error` y el
show sigue.

## Coordenadas (en todo el proyecto)

- Imagen de cámara, video de la llamada y pantalla: **normalizadas, x 0 = izquierda → 1 = derecha,
  y 0 = arriba → 1 = abajo** ("norm").
- `horizontal.altura` es la única excepción: 0 = abajo, 1 = arriba.
- Calibración (dónde cae la PANTALLA en la imagen de la cámara, ya espejada):
  `xPantalla = (xCam − camara.xIzq) / (camara.xDer − camara.xIzq)` (puede ser < 0 o > 1) y
  `camara.yArriba` / `camara.yAbajo` (sólo para ubicar la ventana de la llamada en la imagen).
- Territorios: x de pantalla; "afuera" = **−0.08** (izquierda) / **1.08** (derecha).

## Escenas (`ESCENAS` en config.js; ids `'0'`…`'6'`, teclas 0–6)

| id | nombre | qué hace al entrar (Show.entrar) |
|---|---|---|
| 0 | Negro | `fundido` → 1 en 1.5 s, pad a `escenas.grave['0']` en 1.5 s, ambientes a 0, llamada cerrada, ring apagado. Los territorios quedan **congelados** (0 → 3 muestra la misma mezcla). Si se venía del apagón: `audio.apagar(false)`, quiebre e interferencia a 0 (todo normal, en negro). |
| 1 | Línea | base `'horizontal'`, territorios reiniciados (y ocultos), `despliegue` 0 → 1 en `despliegueSeg`, pad a `escenas.grave['1']` en el mismo tiempo. Desde negro se despliega ya; desde otra escena, primero un negro corto (0.35 s). |
| 2 | Entrada | territorios **siempre limpios**; fundido a 0 (1 s desde negro, 0.6 s si no); ambientes a 1 en 0.5 s; llamada cerrada. `entrada.lineaSeVa === 'apretar'` → `despliegue` 1 → 0 y pad a `escenas.grave['2']` en `despliegueSeg`; `'entrada'` → quedan hasta que el primer territorio se activa. Viniendo de negro la línea no reaparece. Con el despliegue en 0, base = `'negro'`. |
| 3 | Saltos | si no hay mezcla, `terr.mezclar(mezclaSeg/2)` (los que faltan entran barriendo); ambientes a 0 en 2 s; la línea se repliega si quedaba; llamada cerrada. Fondo = la mezcla, quieta. |
| 4 | Llamada | igual fondo que 3 (si no hay mezcla, se arma). Ring `llamada.ringSeg` s y después `abrirLlamada()` (0 = abre ya). ATENDER abre antes; COLGAR cierra; 4 otra vez después de colgar la reabre. |
| 6 | Dibujo | `fundido` → 1 en 0.8 s, pad a `escenas.grave['6']` (0), ambientes a 0, llamada cerrada, ring apagado; `peces.mostrar(true)` (el canvas de los peces aparece en 0.6 s). Al entrar a cualquier otra escena, `peces.mostrar(false)`. Si se venía del apagón, `audio.apagar(false)`. |
| 5 | Final | `quiebre = k²` e `interferencia = k^1.4` con `k = (t − t0) / final.seg`; en k = 1 **apagón**: `fundido = 1` al instante, `audio.apagar(true)`, llamada cerrada, ring apagado, golpes y flash cortados. La llamada abierta sigue durante el quiebre. Queda así hasta otra escena. |

Reglas:
- Volver a apretar la escena en la que se está no hace nada (avisa), salvo **0** y **4 después de
  COLGAR** (reabre la llamada).
- Lo programado por una escena (negro corto, ring antes de abrir) se cancela al entrar a otra.
- 3/4/5 sin mezcla previa la arman: nunca hay un fondo vacío en los saltos.
- Si se sale de 5 antes del apagón, quiebre e interferencia bajan a 0 en 0.3 s.
- **Saltos suenan** si `saltos.activo`, no hay apagón y: escena 3; escena 2 con la mezcla terminada y
  `saltos.trasMezcla`; escena 4 y `saltos.enLlamada`; escena 5 y (`saltos.enLlamada` o se venía de
  3). Los golpes manuales suenan en cualquier escena, salvo en el apagón (avisan).
- **Maracas** (shaker por la mano) sólo con la llamada abierta (`abre > 0.5`) en 4 o 5, y
  `shaker.activo`.
- **ATENDER**: en 5 abre la llamada ahí mismo (sin salir del final); en el apagón sólo avisa
  ("Apagón: apretá una escena para volver"); desde otra escena pasa a 4 y abre **sin ring**.

## Peces (`src/salida/Peces.js` + `src/peces/`) — escena 6

La herramienta de dibujo de `showmisiones/muestra`, **copiada** (no importada) en `src/peces/`
(`config.js`, `mundo/*`, `render/{Lienzo,LoteLuz,Fondo}.js`) y `public/ipad.html` (+ `ipad.webmanifest`).
Cambios respecto de la muestra: `Lienzo` mide su contenedor, va a 1 píxel por punto (`?dpr=2` para
otra cosa) y tiene `setBrillo(0..1.5)` (× `CONFIG.bloom.fuerza`); sin Ableton (`ritmo` = `{ pulso: 0,
reloj: () => null }`: cada bicho late a su ritmo).

```js
const peces = new Peces({ contenedor: $('peces'), enviar: m => enlace.enviar(m) });   // salida/main.js
peces.iniciar()          // carga three (import dinámico, chunk aparte) y compila con un cuadro invisible; main lo llama a los 4 s
peces.mostrar(on)        // Show: true sólo en la 6 (fundido de 0.6 s; apagado no cuesta nada)
peces.cuadro(dt)         // Show.update, cada cuadro, después de render.dibujar
peces.mensaje(m)         // un mensaje del iPad (con `de`); 'demo' → un bicho de prueba
peces.lanzar(especie?) · peces.soltar() · peces.limpiar()     // acción 'peces' {op: 'demo'|'soltar'|'limpiar', especie?}
peces.setConfig(cfg)     // cfg.peces.brillo
peces.estado             // { lienzo: 'sin-iniciar'|'cargando'|'ok'|'error', backend, error, organismos, ipads, dibujando, visible } → estado.peces
```
`#peces` (index.html) es un div fijo encima del canvas del show (z-index 1, debajo del HUD).

**Sala, rol `ipad`** (`/ws?rol=ipad`, el protocolo de la sala de la muestra): el iPad no recibe nada
del show (ni `hola`, ni config, ni estado). iPad → sala: `hola {sesion}`, `trazo {id, pts[u,v,p…], fin}`,
`deshacer`, `borrar`, `soltar`, `dibujo {trazos}`, `demo {especie}`, `ping` → a la salida como
`{ t:'ipad', m: {…, de: sesion} }` (+ `ipad-fuera` al cerrarse). Sala → salida: `{ t:'ipads', n }`.
Salida → sala: `{ t:'peces', m }` con `m` = `pantalla {aspecto}` | `estado {organismos}` (a todos los
iPads, y se recuerdan para el que entra) | `aviso {de, texto, color, borrar?}` (sólo al iPad de esa
sesión). Sala → iPad: `pantalla`, `estado`, `salida {viva}`, `aviso`, `pong`. En modo sin servidor
(SalaLocal) no hay iPads.

## Protocolo (WebSocket `/ws?rol=salida|control|ipad`)

**Varias salidas** (`/ws?rol=salida&monitor=1` para un monitor). La sala elige la PRINCIPAL (la primera
conectada sin `monitor`; si no hay, el monitor más viejo) y el DUEÑO DEL MIDI (la principal si su
`capacidad` dice `midi: true`; si no, la primera que sí), y se lo dice a cada salida con
`{ t:'rol', principal, midi, n }` cada vez que cambia. Sólo la principal le habla a las botoneras
(estado, vision, miniaturas, eventos, dispositivos) y a los iPads (peces); si el MIDI lo lee otra, el
`estado.midi` que ven las botoneras es el de ésa (`otraSalida`). La principal: suena, abre la cámara,
busca las manos; su `vision` (con vx, edad, perdida por persona) les llega a los monitores como
`{ t:'espejo', m }`, y también sus saltos y golpes de mano (`espejo { m: { t:'salto', ev } | { t:'golpe-mano', g } }`).
Un monitor: `audio.silenciar(true)` (master 0, sin MIDI de salida), sin cámara (`show.esc` =
`EscenarioRemoto`), sin manos, no publica. El dueño del MIDI aplica lo que manda el controlador y lo
pasa con `{ t:'midi-comando', m: { t:'escena', id } | { t:'accion', a:'altura', v } }` → la sala lo
reenvía a las demás salidas. La llamada capturada (`rtc`) llega a todas (el EmisorRTC tiene una
conexión por salida). Cada salida manda `{ t:'capacidad', midi, midiEstado }` al conectar y al cambiar.

Lo implementa `server/sala.mjs` (sin cambios en v3) y, sin servidor, `src/comun/SalaLocal.js`. Todo
mensaje es JSON `{ t: '<tipo>', ... }`. La sala le pone `de: <id del cliente>` a lo que reenvía.

**Botonera → salida** (la sala reenvía):
- `{ t:'escena', id }` con id ∈ `'0'…'6'`.
- `{ t:'accion', a, ... }`:
  - `a:'paso'` — PASO AUTO (escena 2; ver Territorios). `'barrido'` queda como alias (v2).
  - `a:'mezclar'` — los dos territorios a toda la pantalla en `entrada.mezclaSeg`.
  - `a:'reiniciar'` — los dos territorios vacíos y afuera (la botonera pide dos toques).
  - `a:'seguir'` — los territorios en 'manual'/'auto' vuelven a seguir personas.
  - `a:'territorio', cual:'A'|'B', x` — borde manual (x en [−0.08, 1.08]); ese territorio pasa a 'manual'.
  - `a:'golpe', s:'bombo'|'snare'|'shaker'` — golpe manual (sonido + flash / destello), en cualquier escena salvo el apagón.
  - `a:'ring', on:boolean` — teléfono on/off (y la línea que late en el centro).
  - `a:'atender'` — abre la llamada (ver reglas). `a:'colgar'` — cierra la ventana y apaga el ring.
  - `a:'altura', v` — altura de la línea (0..1, 0 = abajo). Con la config en 'auto' la fuerza a manual
    sin tocar la config (`alturaForzada`). `a:'altura', auto:true` la suelta (lo manda AUTO).
  - `a:'audio'` — intenta reanudar el AudioContext. `a:'recargar'` — la salida se recarga.
  - `a:'dispositivos'` — la salida re-intenta la entrada MIDI (`midi.reintentar()`) y vuelve a publicar `dispositivos`.
  - `'completar'` y `'costura'` (v2) ya no existen: la salida contesta un aviso.
  - Las acciones de territorios fuera de la escena 2 sólo avisan.
- `{ t:'config', cambios }` — objeto PARCIAL; la sala lo mezcla, guarda y reparte `{ t:'config', config }` completo.
- `{ t:'config-reset', seccion? }` — vuelve a los valores por defecto una sección o todo.
- `{ t:'archivos' }` — pide la lista de archivos de public/elementos y public/audio.

Ritmo de la botonera: los ajustes de config como mucho ~10/s; `altura` y `territorio` mientras se
arrastra van a ritmo de cuadro (~60/s, el último sale al soltar), porque la salida los sigue con un
suavizado de 40–50 ms.

**Salida → botoneras** (la sala reenvía y guarda el último `estado` y `dispositivos`):
- `{ t:'estado', ... }` 10 veces por segundo (forma abajo).
- `{ t:'vision', w, h, personas:[...], manos:[...] }` ≤ 30 Hz, sólo si hay botoneras.
- `{ t:'miniatura', img }` dataURL JPEG 320 px de la cámara, ≤ 15 Hz, sólo si hay botoneras.
- `{ t:'miniatura-llamada', img }` del video de la llamada (240 px), ≤ 2 Hz, si hay video y botoneras.
- `{ t:'evento', tipo, texto, ... }` — tipo ∈ `bombo|snare|shaker|escena|aviso|error|midi`. Los
  golpes traen `{ x, fuerza }`; los avisos iguales salen como mucho cada 2 s; el shaker por la mano,
  ≤ ~8/s.
- **`{ t:'evento', tipo:'midi', texto:'', midi: { tipo:'cc'|'nota', canal: 1..16, num: 0..127, valor: 0..127 } }`**
  — cada mensaje del controlador (notas siempre; cada CC como mucho uno cada 50 ms por control, y el
  último valor siempre llega). La botonera **no** los anota en el registro: los usa para el monitor
  y para APRENDER (descarta canal/num/valor fuera de rango o no enteros).
- `{ t:'dispositivos', camaras:[{id,nombre}], audio:[{id,nombre}], midi:[{id,nombre}], midiEntradas:[{id,nombre}] }`
  (`midi` = salidas MIDI del motor de audio, sólo si el permiso ya está dado; `midiEntradas` = lo
  que ve MidiEntrada).

**Sala → salida**: `hola {id}`, `config {config}`, `controles {n}`, `restaurar {estado: persistente}`
(al conectarse, si el último persistente no es de la escena 0 y tiene menos de 5 min; la salida lo
aplica una sola vez por carga y sólo si todavía no se pidió ninguna escena).
**Sala → botonera**: `hola {id}`, `config`, `salida {viva, n}`, `archivos {elementos, audio}`, `red {urls}`, y el último `estado`/`dispositivos`.

**WebRTC** (llamada capturada en la botonera → salida): `{ t:'rtc', tipo, para?, sdp?, candidato? }`.
La sala reenvía los de la botonera a todas las salidas y los de la salida a la botonera `para`
(o a todas si no hay `para`). Flujo en §Llamada.

### Forma de `estado`

```js
{
  t: 'estado',
  escena: '0'..'5', escenaSeg: number,                     // segundos desde que entró
  base: 'negro'|'horizontal'|'e0'..'e3',
  horizontal: { altura: 0..1, modo: 'manual'|'auto', despliegue: 0..1, tonoHz },
  entrada: {
    territorios: [ { cual: 'A'|'B', capa: 'e0'..'e3', lado: 1|-1|0, x, xVis, modo: 'espera'|'persona'|'manual'|'auto'|'mezcla',
                     id: number|null, perdido: bool, perdidoSeg, retirando: bool } ×2 ],
    mezcla: 0..1,            // ancho mezclado visible
    mezclado: bool,          // la mezcla ya se disparó (va o llegó a toda la pantalla)
    silencio: 0..1,          // 1 = ya en silencio
    cruce: bool,             // las dos personas están en la zona de cruce (A/B por continuidad)
  },
  saltosActivos: bool,
  final: null | { progreso: 0..1, apagado: bool },        // sólo en la escena 5
  midi: { permiso: 'granted'|'prompt'|'denied'|'sin-midi'|'?', entradas: [{ id, nombre }], fader: 0..1|null, error: string|null },
  sonido: { fuego: [l, r], agua: [l, r], tierra?: [l, r], aire?: [l, r], vapor: [l, r], interferencia?: [n, n] },  // medidores aprox. (lo que pide Show)
  grave: { nivel: 0..1, corte: 0..1 /* = altura */ },
  audio: { estado: 'running'|'suspended'|'closed'|'sin-iniciar', salidaId, error: string|null },
  camara: { camara, camaraError, modelo, modeloError, backend, ms, fps, ancho, alto,
            exposicion: 'auto'|'fija'|'no-soportada', zonasIgnoradas: [{x0,y0,x1,y1}] /* norm de cámara espejada */, descartadas },
  personas: number,
  llamada: { fuente, conectada, ancho, alto, detalle, abierta: bool, ring: bool },
  manos: { modelo, error, ms, modo, n, sonajero },
  render: { fps, ms, ancho, alto, elementos: [{ nombre, tipo, ok, error }], perdido: bool, error, errores },
  persistente: { escena, base, territorios: [{ capa, lado, x, modo }×2], mezclado, llamadaAbierta, apagado, despliegue,
                 previaFinal?, finalSeg? /* sólo en 5: para retomar el final donde estaba */ },
}
```
`vision.personas[i] = { id, caja:{x0,y0,x1,y1}, kp: null, xPantalla, enAire, elevacion, territorio: 'A'|'B'|null }`
(norm de cámara, ya espejado; `territorio` reemplaza al `caminante` de v2). `vision.manos[i] = { x, y }`
(norm del video de la llamada, sin recorte ni espejo).

**Restaurar** (la salida se recargó): vuelve a la escena del persistente sin animaciones de entrada.
Territorios que seguían a alguien toman a la persona libre más cercana; los 'manual'/'auto' vuelven
como 'manual' quietos; una mezcla vuelve terminada y en silencio; 3/4/5 sin mezcla la arman ya; en 1
la línea siempre se ve; en 2–5 una línea a medio replegar termina de irse; el final retoma en
`finalSeg` y el apagón vuelve apagado. Sin servidor, la foto va a `sessionStorage`.

---

## Territorios (`src/salida/Territorios.js`) — escena 2, puro (Node)

```js
import { Territorios, FUERA_IZQ, FUERA_DER } from './salida/Territorios.js';   // −0.08, 1.08
const terr = new Territorios(cfg);
terr.setConfig(cfg)                    // el elemento de cada territorio sigue la config en vivo
terr.update(dt, t, esc.personas, cfg)  // cada cuadro (escenas 2–5; en 0 queda congelado)
terr.paso() · terr.mezclar(seg?) · terr.manual('A'|'B', x) · terr.seguir() · terr.reiniciar()
                                       // devuelven un texto para avisar, o null
terr.visibles()   → [{ capa, lado, x /* borde VISIBLE */, alfa: 1 }]        // → ev.territorios
terr.sonido()     → { capas: [{ el: 0..3, lo, hi, nivel }], vapor: 0..1 }    // → audio.ambiente
terr.estado()     → estado.entrada (arriba)
terr.de(id)       → 'A'|'B'|null
terr.activo · terr.mezclado · terr.mezclaCompleta
terr.persistente() / terr.restaurar(p) / terr.mezclaYa()   // mezcla terminada al instante y en silencio
```

Cada territorio: `{ cual, capa: 'eN', lado, x, xVis, modo, id, perdidoT, manualX }`. **A** lo trae
quien entra primero (`entrada.primero`), **B** quien entra segundo (`entrada.segundo`).
`lado` +1 = entró por la IZQUIERDA (región **[0, x]**); −1 = por la DERECHA (**[x, 1]**); 0 = vacío.

- **Asignación**: una persona "entrando" = libre (no es de A ni de B), con edad < 2 s, o cerca de un
  borde (< 0.25) moviéndose hacia adentro (|vx| > 0.05). Gana la más cercana a un borde. A vacío → la
  toma A con `lado = xPantalla < 0.5 ? 1 : −1`, arrancando afuera de su lado; A activo y B vacío → la
  toma B con SU lado.
- **Seguir**: objetivo = `xPantalla + costura.desfase·lado`; a menos de `entrada.bordeSnap` del
  borde de enfrente (o pasado) → afuera del borde de enfrente (la pantalla se completa). Suavizado
  exponencial `costura.suavizado`, tope `costura.velocidadMax`. Pistas con `perdida > 0.35 s` no se
  siguen.
- **Perdida**: el borde queda quieto. Re-adquiere una persona libre a menos de 0.3 del borde (nueva o
  moviéndose) después de 0.4 s. 1.2 s perdida con el borde a menos de 0.12 de su borde de entrada →
  se retira afuera y queda vacío (salió por donde entró).
- **Cruce**: con las dos personas a menos de 0.12, A/B se deciden por **continuidad** (posición +
  velocidad propia de cada persona, medida en su historia de 0.3 s), no por el id del tracker; a menos
  de 0.05 (o una tapa a la otra) es ambiguo hasta que se separan a 0.08; al separarse se decide si se
  cruzaron por la velocidad con que se venían acercando (> 0.08 pantallas/s). Juntas más de 1.2 s la
  velocidad vieja se descarta: se usan los ids del tracker si coinciden, si no cada una queda de su
  lado. El cruce se suelta si la que falta lleva > 1 s perdida o la que se ve se alejó > 0.15.
  Al salir de la zona ambigua, si la velocidad no dice que se cruzaron pero el tracker conservó los
  ids (en orden o intercambiados), mandan los ids: así enfrentados QUIETOS a 0.03–0.07 que después se
  cruzan se mezclan (200/200 en la simulación), y enfrentados que vuelven cada uno a su lado no.
- **Bordes visibles** (`izq` = el de lado +1, `der` = el de −1, d = der.x − izq.x, c = `entrada.contacto`,
  m = (izq.x + der.x)/2): separados/contacto (d ≥ 0): hueco visible g = 0 si d ≤ c; d si d ≥ 2c;
  `d·suave((d−c)/c)` en el medio; bordes `m ∓ g/2` (g = 0 → **una sola línea**). Superpuestos
  (d < 0): ancho mezclado visible w = 0 si e ≤ c/2; e si e ≥ 1.5c; `e·suave((e − c/2)/c)` en el medio
  (e = −d); bordes izq → `m + w/2`, der → `m − w/2`. Mismo lado: B se dibuja encima y nunca se mezcla
  solo.
- **Mezcla**: w ≥ `entrada.mezclaDesde` durante 0.3 s seguidos → los dos pasan a 'mezcla': izq.x →
  1.08 y der.x → −0.08 en `entrada.mezclaSeg` (ease-out) y quedan (`mezclado = true`).
- **PASO AUTO** (`paso()`): A vacío → entra (por la izquierda; si B ya está, por el lado contrario a B)
  hasta 0.5 (o hasta B) en `entrada.pasoSeg`; si no, B vacío → entra por el lado contrario a A hasta
  encontrarse con A; si no → `mezclar()`; mezclado → "Ya están mezclados". 'auto'/'manual' no siguen
  a nadie hasta `seguir()`.
- **MEZCLAR**: si falta un territorio entra barriendo desde el lado contrario al otro (sin ninguno: A
  desde la izquierda y B desde la derecha); con los dos del mismo lado, B pasa al otro lado.
- **Sonido**: por territorio activo la región visible [lo, hi] y `nivel` que sube de 0 a 1 con el
  primer 3 % de ancho visible (sin clic al entrar). Vapor = w, con un empujón al mezclarse (sube en
  `mezclaSeg/2`). Desde que empieza la mezcla: los elementos llegan a 0 en el 60 % de
  `entrada.silencioSeg` y el vapor en `silencioSeg` (el agua apagando el fuego es lo último).
- **Escenas**: la 1 reinicia los territorios (1 → 3 arma una mezcla nueva barriendo); la 0 los deja
  congelados.

## MidiEntrada (`src/salida/MidiEntrada.js`) — en la salida

```js
const midi = new MidiEntrada({ alAltura: v => {}, alEscena: id => {}, alMensaje: m => {} });
midi.setConfig(cfg)       // usa cfg.midi (entrada, fader, invertirFader, escenas); reintenta abrir si cambia
midi.reintentar()         // Promise; lo llama la acción 'dispositivos'
midi.estado               // { permiso, entradas: [{ id, nombre }], fader: 0..1|null, error: string|null }
midi.cerrar()
```
- **Nunca pide permiso** (el cartel de Chrome saldría en la pantalla del show): sólo abre si
  `navigator.permissions.query({name:'midi'})` da `'granted'`; lo da la botonera con BUSCAR MIDI en la
  misma Mac y el mismo perfil, que después manda `dispositivos`. Se entera sola si el permiso cambia
  (PermissionStatus.onchange; suelta el anterior) y reengancha entradas que se conectan después
  (onstatechange). Escucha todas las entradas o `midi.entrada` (id o nombre).
- CC que coincide con `midi.fader` (o, con `midi.fader === ''`, **cualquier CC que no sea el botón de
  una escena**) → `alAltura(valor/127)` (1 − eso si `invertirFader`). En main.js eso es la acción
  `altura` (la línea pasa a manual).
- Nota on (vel > 0) o CC que cruza 64 hacia arriba (flanco de subida) que coincida con
  `midi.escenas[id]` → `alEscena(id)`, con anti-rebote de 300 ms por escena.
- Cada mensaje → `alMensaje({ tipo, canal, num, valor })` con el ritmo del evento 'midi'.
- `error`: con permiso dado pero sin poder abrir (p. ej. `NotAllowedError` en Chrome sin ventana).
- Formato de las asignaciones: `RE_MIDI` (`''` | `'cc:<canal 1-16>:<num 0-127>'` | `'nota:<canal>:<num>'`).

---

## Render (`src/render/`) — WebGL2

```js
import { Render } from './render/Render.js';
const render = await Render.crear(canvas, { escala: 1 });    // lanza Error si no hay WebGL2
render.setEscala(e)                       // 0.5..1, resolución interna respecto de la ventana × devicePixelRatio (tope dpr 2)
await render.cargarElemento(i, { nombre, archivo })  // i 0..3. archivo '' → generado (procedural i). Si no, 'elementos/<archivo>' (o URL / blob:);
                                          // imagen (jpg/png/webp/gif/avif) o video (mp4/webm/mov/m4v: muted, loop, playsInline, autoplay).
                                          // Si falla: queda el generado y estadoElementos[i].error explica. Nunca lanza.
render.estadoElementos                    // [{ nombre, tipo: 'generado'|'imagen'|'video', ok: bool, error: string|null }] ×4
render.setVideoLlamada(video | null)      // HTMLVideoElement de la llamada (se sube como textura cada cuadro si avanzó)
render.dibujar(ev)                        // un cuadro (ev abajo). Nunca lanza
render.rectLlamada                        // { x0, y0, x1, y1 } norm de pantalla de la ventana de la llamada (completa) | null
render.chispas(x, y, { n = 24, fuerza = 1, color = [1, 1, 1] })  // partículas en norm de pantalla (nítidas, sin resplandor)
render.aspecto · render.ancho · render.alto · render.ms
render.perdido · render.error · render.errores   // contexto perdido (se recrea solo), último error, cuadros fallados
render.depurar                            // SÓLO pruebas: 1 = la composición saca los pesos de A, B y la mezcla
```

`ev` (lo arma Show cada cuadro):
```js
{
  t,                                 // segundos, monótono, avanza cuadro a cuadro (el tiempo de cada elemento avanza con dt, tope 0.1 s)
  fundido: 0..1,                     // 1 = todo negro encima (apagón: Show pone 1)
  base: 'negro'|'horizontal'|'e0'..'e3',          // lo que se ve donde no hay ningún territorio
  territorios: [ { capa: 'e0'..'e3', lado: 1|-1, x /* borde VISIBLE, en [−0.08, 1.08] */, alfa: 0..1 } ],   // 0..2; el 2.º encima
  costura: { amplitud, ancho, desplazamiento, fusion, linea, grosor },   // = config.costura: el look de TODOS los bordes
  horizontal: { altura: 0..1 (0 abajo), grosor, estilo: 'linea'|'horizonte', pulso: 0..1, despliegue: 0..1 },
  golpes: [ { x, edad /*s*/, fuerza: 0..1, capa: 'e0'..'e3', tipo: 'bombo'|'snare' } ],   // ranuras (sólo si saltos.ranura), ≤ 6
  llamada: null | { abre: 0..1, ring: 0..1, alto, cy, recorte: {l,r,t,b}, espejo: bool, destello: 0..1 },
  flash: null | { color: [r, g, b] 0..1 },        // también acepta '#rrggbb' o true (= blanco)
  quiebre: 0..1, quiebreFuerza: 0.3..1.5,         // escena 5; quiebre efectivo = quiebre·fuerza (tope 1.5)
  grano: 0..1,
  energia: [e0, e1, e2, e3],
}
```
Un `ev` v2 (`nuevo` + `costura.x/lado/alfa`, `invertir`) se traduce solo; `destello` global ya no se
dibuja. Todo se sanea (NaN, basura, territorios inválidos).

- **Composición** (shaders/composicion.js, un pase a resolución completa), con a = cobertura de A y b
  = la de B (bordes orgánicos: ondulación, fusión por ruido, desplazamiento líquido, línea fina
  nítida): `col = a(1−b)·A + b(1−a)·B + a·b·MEZCLA(A,B) + (1−a)(1−b)·base`. Dos bordes en la misma x
  son UNA línea con fusión directa entre A y B (comparten ondulación y ruido con signo opuesto cuando
  están a menos de 0.12): sin franja negra ni mezclada; transición continua al separarse. Líneas
  finas también en los bordes de la zona mezclada; con todo mezclado no hay líneas.
- **MEZCLA(A,B)** "tipo displacement": un campo de mármol líquido (ruido con dominio deformado dos
  veces) en un pase aparte a media resolución y sólo en la franja mezclada (shaders/mezcla.js); cada
  contenido muestreado corrido por el brillo del otro (`M_DESP = 0.032`, constante en Render.js) y
  reparto por umbral nítido que fluye, levemente sesgado al más brillante. Sin brillo agregado. Si el
  mármol no compila, reparte por brillo (nunca queda sólo B). Lee texturas de video igual que las
  generadas.
- **Capas**: cada capa generada que se ve se dibuja a su FBO sólo en la franja de x necesaria
  (generadas a ≤ 0.75 de la resolución, ~1 Mpx; la horizontal a resolución completa). Imágenes y
  videos se leen directo con "cover" centrado.
- **Línea desplegándose**: se ve donde |x − 0.5| < 0.5·despliegue (puntas nítidas apenas
  redondeadas).
- **Flash**: neg = 1 − col; blanco → negativo completo; con color → color·luma(neg) según la
  saturación (rojo = negativo monocromo rojo).
- **Quiebre**: vidrio en dos niveles de Voronoi con grietas finas, cortes horizontales que se
  desplazan (12 Hz), bloques trabados, parpadeos crecientes; rompe también la ventana de la llamada.
  0 = nada; ~1 casi irreconocible.
- **Elementos generados**: e0 Fuego (muro de llamas), e1 Agua (turquesa a azul hondo, cáusticas de
  líneas nítidas), e2 Tierra, e3 Aire. Por defecto Fuego y Agua usan `fuego.mp4` / `agua.mp4`.
- **Golpes** (ranura opcional): ranura vertical centrada en `x` donde asoma `capa`, con bordes de
  costura; bombo con "punch".
- **Llamada**: rectángulo centrado en x = 0.5, centro `cy`, alto `alto`, ancho según el aspecto del
  video recortado; se abre desde el centro con dos bordes verticales; con `abre == 0` y `ring > 0`,
  una línea vertical que late.
- Medido a 1920×1080 en la M4 Pro: peor caso ~6–7 ms por cuadro; 60 fps en vivo.

## Audio (`src/audio/`) — Web Audio

```js
import { AudioMotor } from './audio/AudioMotor.js';
const audio = new AudioMotor();
await audio.iniciar();            // nunca lanza; sintetiza muestras y texturas repartido en tramos (~0.7 s, sin trabar el visual)
                                  // y prueba cargar los archivos de public/audio/ (abajo)
audio.estado                      // 'sin-iniciar'|'running'|'suspended'|'closed'
audio.error                       // string | null
audio.reanudar()                  // Promise; ctx.resume()
audio.setConfig(cfg)              // usa cfg.audio (volúmenes, salidaId, midi*) y cfg.horizontal (tonoMin, tonoMax, corteMin, corteMax, resonancia)
audio.dispositivos()              // Promise<[{ id, nombre }]> salidas de audio
audio.midiSalidas()               // Promise<[{ id, nombre }]> (MIDI de salida hacia Ableton; opcional)
audio.grave.objetivo(nivel, seg)  // nivel del PAD (0..1, × cfg.audio.grave) en seg
audio.grave.tono(altura)          // 0..1 → tonoMin..tonoMax (exponencial), cada cuadro; deslizamiento adaptativo 15–250 ms
                                  // (sin escalones con un CC de 7 bits); también mueve el filtro
audio.grave.corte(c)              // 0..1 → corteMin..corteMax (el último entre tono/corte manda); nunca baja de 2.5× la fundamental
audio.grave.nivelActual           // 0..1 (pulso visual) · audio.grave.nivel · audio.grave.tonoHz
audio.ambiente({ capas: [{ el: 0..3 /* o capa:'eN' */, lo, hi, nivel }], vapor })   // cada cuadro; vapor: número o { nivel, lo, hi }
audio.interferencia(n)            // 0..1, cada cuadro
audio.peces.actualizar(lec, dt)   // escena 6, cada cuadro (Show): lec = peces.paraMusica() =
                                  // { nivel: opacidad de la escena, aspecto, bichos: [{ id, tipo, x, y, vx, vy, tam, pulso,
                                  //   destello, edad, vida, libre, comido, muriendo }], lapices: [{ id, n, u, v, p }] }
audio.peces.estado                // { acorde, voces, continuas, notas, eventos: { nacer, comido, susto, seVa, lapiz }, nivel, despierto, bichos, error }
audio.apagar(on)                  // sólo true (o 1) apaga: todo a 0 en 15 ms (después del limitador) y mudo; false = vuelve en 0.3 s.
                                  // Puede llegar antes de iniciar() y se recuerda. Durante el apagón golpe() no suena ni manda MIDI.
audio.golpe('bombo'|'snare'|'shaker', fuerza = 1)   // + nota MIDI si hay salida MIDI configurada
audio.sonajero(nivel)             // capa continua de shaker, cada cuadro
audio.ring(on)
audio.sonido                      // { fuego, agua, tierra, aire, vapor: [l, r] 0..1 antes del volumen, interferencia, apagado }
audio.apagado · audio.muestras    // origen de cada sonido ('sintetizado' | 'audio/agua.m4a' …)
```
- **Pad** (Grave.js): tres sierras desafinadas ±7 cents + octava + quinta suave (3f), coro sobre
  300 Hz, sala corta (1.6 s, 30 %), pasabajos resonante; +2.5 dB con la línea abajo (sonoridad
  pareja). Al entrar desde el silencio el filtro florece durante el fundido.
- **Ambientes** (Ambientes.js + texturas.js): bucles sintetizados sin costura (cada elemento dos
  bucles de largos distintos): agua (burbujas + correntada), fuego (chasquidos + siseo + rumor),
  tierra, aire, vapor. **Espacialización**: cada parlante = su mitad de pantalla; ganancia según
  cuánto de [lo, hi] cae en cada mitad, con piso (una franja del 15 % suena a −0.7 dB de la pantalla
  completa; [0, 0.15] → sólo izquierda); suavizado ~88 ms.
- **Interferencia** (Interferencia.js): estática, masa de 50 Hz + GSM 217 Hz, glitches, capa de caos,
  compuertas de cortes. Desde n = 0.5 mete cortes de 15–110 ms en el resto del sonido (hasta −10 dB;
  escalan con `audio.interferencia` / su valor de fábrica, tope 1: con volumen 0 no hay cortes);
  desde 0.75 una compuerta densa. (La curva es la función `profundidadCortes` de Interferencia.js:
  si devuelve 0 no hay cortes en la música.)
- **Archivos opcionales** en `public/audio/` (`EXTENSIONES = wav, mp3, ogg, m4a`, en ese orden; el
  primero que exista y decodifique gana; con `audio/lista.json` del build sólo se piden los listados):
  `bombo`, `snare`, `shaker`, `pad` (o `grave`), `agua`, `fuego`, `tierra`, `aire`, `vapor`,
  `interferencia`. Un 404 no es error; uno roto cae al sintetizado con el error explicado.
  - Ambientes de archivo: se usa el **tramo seguido más largo en el que suena** (silencio = 30 dB
    debajo del percentil 90 durante ≥ 1 s; bordes recortados mientras estén 12 dB abajo; < 3 s → el
    archivo entero), **en mono**, con el canal derecho = la misma textura corrida medio bucle, llevado
    al RMS de referencia del sintetizado; se espacializa igual. Async y repartido (sin trabar el
    visual). Con los del equipo: `agua.m4a` → 96 s (37.3–133.8 s), `fuego.m4a` → 60 s (0–60.4 s; tiene
    48 s de silencio digital de 62 a 110 s).
  - Pad de archivo: en bucle, tono por playbackRate/detune (como está grabado con la línea en el
    medio con el rango de fábrica), pasa por el mismo filtro.
  - `interferencia.*` reemplaza las capas sintetizadas.
- Calibración (CAL): pad ≈ −20 LUFS parejo en toda la altura; agua/fuego a pantalla completa ≈ −20;
  tierra, aire, vapor ≈ −21; interferencia a pleno ≈ −14; bombo ≈ −7.5. Todo junto con volúmenes al
  máximo: pico < 0 dBFS (limitador + recorte de seguridad). Agua de archivo ~+2.4 LU y fuego de
  archivo ~−1.3 LU respecto de los sintetizados (se ajustan con los volúmenes).
- Reglas: ningún método lanza; rampas sin clic; con el contexto suspendido no se agenda nada (se
  aplica lo último al reanudar; los golpes se descartan); voces que se liberan solas.

## Escenario (`src/vision/Escenario.js` + ayudantes) — cámara + YOLO11-pose

```js
import { Escenario } from './vision/Escenario.js';
const esc = new Escenario({ alSalto: ev => {} });
await esc.iniciar(cfg);           // cfg completa (usa cfg.camara y cfg.saltos). Abre la cámara, carga ONNX Runtime (WebGPU; si no, wasm)
                                  // y el modelo. Nunca lanza. Bucle propio (requestVideoFrameCallback + reloj en un Worker): nunca dos
                                  // inferencias a la vez; al terminar una procesa el último cuadro (sin cola).
esc.setConfig(cfg)                // en vivo: deviceId/resolución → reabre cámara; modelo → recarga; el resto al instante
esc.setZonasIgnoradas(rects)      // NUEVO: [{x0,y0,x1,y1}] en norm de PANTALLA (la ventana de la llamada) | []
esc.personas                      // Persona[] confirmadas
esc.estado                        // { camara, camaraError, modelo, modeloError, backend, ms, fps, ancho, alto,
                                  //   exposicion: 'auto'|'fija'|'no-soportada', zonasIgnoradas /* norm de cámara espejada */, descartadas }
esc.video · esc.miniatura(ancho = 320) · esc.camaras() · esc.detener()
```
`Persona = { id, caja:{x0,y0,x1,y1}, kp: [[x,y,c]×17] | null, x, xPantalla, vx /*pantallas por s*/, alto,
pies, elevacion, enAire: bool, edad /*s desde confirmada*/, perdida /*s sin verla*/ }` — norm de cámara
ya espejado, salvo xPantalla (calibrado). Sin cambios respecto de v2.

- **Zonas ignoradas** (Zonas.js): Show llama `setZonasIgnoradas` sólo cuando cambia, con
  `render.rectLlamada` si la llamada está abierta (`abre > 0.3`) y `camara.ignorarLlamada`; si no,
  `[]`. Escenario además respeta `camara.ignorarLlamada` por su cuenta. Los rects se pasan a cámara
  con xIzq/xDer, yArriba/yAbajo y espejo, y **antes del tracker** se descarta una detección si:
  (1) su caja cae ≥ 80 % adentro de la zona agrandada 2 % por lado; (2) sus pies no bajan hasta donde
  pisa la gente (con la pantalla calibrada en y, hasta 12 % del alto de la pantalla por debajo de la
  ventana, sin pasar yAbajo; sin calibrar, no se descarta a nadie con las piernas a la vista); (3) no
  continúa una pista real (IoU ≥ 0.65 con la caja predicha, alto parecido, vista hace ≤ 0.15 s, pies
  en el piso más abajo que el límite). Las descartadas no crean ni continúan pistas.
- **Exposición** (`camara.exposicion`): 'fija' → espera 1 s con una cámara nueva y
  `applyConstraints({ advanced: [{ exposureMode: 'manual', exposureTime }] })` (y balance de blancos
  si se puede), sólo si `getCapabilities()` lo permite; repone el tiempo trabado al reabrir o
  reconectar. 'auto' vuelve a continua sólo si la trabó este módulo. Si no se puede:
  `estado.exposicion = 'no-soportada'`.
- **Tracker** (Tracker.js): costo = (1 − IoU) + distancia de centros con la caja predicha + alto +
  línea de pies + colores del torso, con compuertas; **asignación de costo mínimo (húngaro)**, fuertes
  primero y flojas (≥ 0.6·confianza) sólo para continuar; en un cruce cada pista toma su x desde el
  borde libre de la caja; una pista tapada sigue avanzando más tiempo; durante 1 s después de un
  conflicto pesan más colores, pies y alto; cajas más anchas que altas (> 1.2 no crean, > 1.3 no
  continúan) se descartan. Tentativa (3 detecciones) → confirmada (id entero creciente, no se reusa)
  → perdida (se conserva 0.8 s). Suavizado One Euro.
- **Pre/post de YOLO11-pose**: entrada 1×3×384×640 RGB 0..1 (letterbox centrado, relleno 114/255);
  salida 1×56×5040 (`cx, cy, w, h, conf, (x, y, v)×17`); conf ≥ `camara.confianza`, NMS IoU 0.5.
  Filtros: alto de caja < `alturaMin` o pies < `pisoMin` → fuera.
- **Saltos** (Saltos.js, siempre calculados; Show decide si suenan): pies = la y más baja de los
  tobillos con confianza ≥ 0.3 (o el borde de la caja); piso = EMA lenta de pies fuera del aire;
  elevacion = (piso − pies) / alto. En el aire con elevacion > `saltos.umbral` subiendo; aterriza
  con < umbral·0.4. `alSalto` al aterrizar (`disparo: 'caida'`, por defecto) o al despegar, con
  `enfriamiento` por persona. `ev = { id, xPantalla, lado: 'bombo'|'snare', fuerza, t }`, lado =
  xPantalla < `division` ? 'bombo' : 'snare' (al revés si `invertir`).

## Llamada (`src/vision/Llamada.js`) y WebRTC (`src/comun/rtc.js`)

```js
import { Llamada } from './vision/Llamada.js';
const ll = new Llamada({ enviar: m => enlace.enviar(m) });   // salida
ll.setConfig(cfg)                 // cfg.llamada.fuente: 'rtc' | 'dispositivo' (getUserMedia deviceId) | 'archivo' (elementos/<archivo> o URL, en bucle)
ll.mensaje(m)                     // los { t:'rtc' } y { t:'controles' } que llegan a la salida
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
  `para` su id. setStream(null) → manda `cortar`. maxBitrate ~8 Mbps, 'maintain-resolution'.

## Manos (`src/vision/Manos.js`) — maracas

```js
import { Manos } from './vision/Manos.js';
const manos = new Manos({ alGolpe: ({ fuerza, x, y }) => {} });   // x, y norm del video de la llamada
await manos.iniciar();            // HandLandmarker (vendor/mediapipe), delegate GPU (si falla, CPU), VIDEO, numHands 2. Nunca lanza.
manos.setConfig(cfg)              // cfg.shaker (modo, sensibilidad)
manos.procesar(video, ahoraMs)    // cada cuadro; internamente ≤ 30 Hz y sólo si el video avanzó
manos.manos                       // [{ x, y, tam, velocidad }]
manos.sonajero                    // 0..1 nivel continuo, para audio.sonajero()
manos.estado                      // { modelo: 'cargando'|'ok'|'error', error, ms, modo, n }
```
- Modo **'mano'** (`manos-shaker.js`): un golpe por trazo rápido o brusco (velocidad en tamaños de
  mano por segundo, umbral ∝ 1/sensibilidad, ≥ 70 ms entre golpes). Un trazo claramente fuerte (2 ×
  el umbral: `anticipaExceso`) suena cuando la mano FRENA (velocidad < 0.2 × su pico: `anticipa`); los
  demás al cambiar de sentido; un trazo suena una sola vez. Posición filtrada con One Euro (minCorte
  1.5 Hz, beta 8). Con las detecciones grabadas (también de la salida real con YOLO, ~23/s): de
  50–100 ms de atraso a ~20–40 ms, 94–100 % de los cambios, 0 golpes al gesticular/saludar/quieta (`node tools/llamada-afinar.mjs capturas/llamada/<video>-mano-crudo.json [cada=2]`).
- Modo **'movimiento'** (respaldo sin modelo): diferencia de cuadros a ~160×90; golpe en los picos.
- Show sólo procesa manos cuando sirven: escena 4, 0 (para probar), ring o llamada abierta.

## Configuración v3 (`src/comun/config.js`)

`VERSION_CONFIG = 3`. `normalizar(guardado)` = `validar(podar(CONFIG_DEFECTO, mezclar(CONFIG_DEFECTO,
migrar(guardado))))`: sólo las claves que existen en CONFIG_DEFECTO, tipos equivocados descartados,
`saltos.colorBombo/colorSnare` validados con `RE_COLOR` (`#rrggbb`) y `midi.fader` /
`midi.escenas.*` con `RE_MIDI` (lo inválido vuelve al valor por defecto / `''`).

Lo nuevo o cambiado en v3 (valores por defecto):

| Sección | Claves |
|---|---|
| `camara` | `yArriba: 0`, `yAbajo: 1` (bordes de la pantalla en la imagen), `ignorarLlamada: true`, `exposicion: 'auto'` ('auto' \| 'fija'); `espejo: false` (la cámara mira a la pantalla desde el público) |
| `horizontal` | `modo: 'manual'`, `suavizado: 0.04` s, `despliegueSeg: 1.6`, `tonoMin: 41.2` Hz (Mi 1), `tonoMax: 164.8` Hz (Mi 3), `corteMin: 90`, `corteMax: 2400`, `resonancia: 4` dB |
| `entrada` (nueva) | `primero: 1` (Agua), `segundo: 0` (Fuego), `lineaSeVa: 'apretar'` \| `'entrada'`, `contacto: 0.1`, `mezclaDesde: 0.25`, `mezclaSeg: 2.5`, `silencioSeg: 6`, `bordeSnap: 0.06`, `pasoSeg: 4` |
| `costura` | `desfase: 0.05`, `velocidadMax: 4`, `suavizado: 0.05` + aspecto (`amplitud, ancho, desplazamiento, fusion, linea, grosor`) para todos los bordes. Ya no hay `barridoSeg`/completar |
| `escenas` | `grave: { '0': 0, '1': 1, '2': 0, '3': 0, '4': 0, '5': 0 }` (nivel del pad al entrar), `ranura: { bombo: 2, snare: 3 }` |
| `elementos` | `[{ Fuego, 'fuego.mp4' }, { Agua, 'agua.mp4' }, { Tierra, '' }, { Aire, '' }]` |
| `saltos` | `trasMezcla: true`, `enLlamada: true` (antes `en4b`), `flashMs: 90`, `colorBombo: '#ffffff'`, `colorSnare: '#ff2a2a'`, `ranura: false`, `disparo: 'caida'` |
| `llamada` | `ringSeg: 4` |
| `final` (nueva) | `seg: 10`, `intensidad: 1` (0.3..1.5) |
| `audio` | `grave: 0.8` (el pad), `agua`, `fuego`, `tierra`, `aire`, `vapor`, `interferencia: 0.8` |
| `midi` (nueva) | `entrada: ''` (todas), `fader: ''` (cualquier CC), `invertirFader: false`, `escenas: { '0'..'5': '' }` |

**Migración** (`migrar`, guardado con `version < 3`): se borra `escenas` (las ids 4a/4b no existen:
niveles por escena de fábrica); `saltos.en4b` → `saltos.enLlamada`; se borran `costura.desfase`,
`horizontal.modo`, `horizontal.corteMin`, `horizontal.resonancia` (toman los nuevos); un elemento con
`archivo: ''` toma el archivo de fábrica de su índice (Fuego → fuego.mp4, Agua → agua.mp4). (v < 2,
como antes: se sueltan valores viejos de costura y `saltos.disparo`.) El resto de los ajustes se
conserva.

### La música de los peces (`src/audio/MusicaPeces.js`)

Va al bus "música" (pasa por el limitador, el apagón y los cortes de la interferencia). Volumen
`cfg.audio.peces` (× CAL 1.9: el mar guionado de la prueba da −24 LUFS integrada). Cada especie un
timbre y un registro (plancton destello · pez kalimba FM 1:4 en grilla de corcheas · gusano soplo con
portamento · ameba burbuja · caracol campana FM 1:1.41 · medusa voz continua que respira con `pulso` ·
depredador zumbido que se abre con la velocidad y el destello). Cada bicho tiene su nota (los grandes
más graves; paso aleatorio de a una nota del acorde), su período (más corto si es rápido, × √n de su
especie) y su panorámico (x / aspecto × 0.8). Eventos: nacer (arpegio; con más de 2 por segundo, un
destello; más de 6, nada), comido (bajan 3 notas + golpe grave), susto (destello ≥ 0.9 desde < 0.5),
se va (a lo sumo 2 por segundo), lápiz (un destello cada 0.045 de trazo, agudo arriba). Armonía: 6
acordes diatónicos de Re mayor, cambia cada 22–48 s (más oscuros con depredadores); al cambiar, cada
voz va a la nota más cercana. Topes: 28 voces (40 con eventos), 5 notas/s en ráfagas de 7, 4 medusas
y 2 depredadores con voz continua. Lecho: grave del acorde (senos) + agua (ruido filtrado con LFO).
Nivel: entra en 2.2 s y sale en 1.4 s con la escena; 4 s en 0 → se apaga todo (sin nodos vivos).

## Botonera (`src/control/`)

**Vista SIMPLE / COMPLETA** (`simple.js`; botón de la cabecera o tecla V; recordada en
`localStorage` por aparato; `control.html?vista=simple` la elige y la guarda; `simple.html` es una
dirección corta para el iPad que redirige ahí). La simple esconde los paneles y las pastillas y deja
las escenas (número y nombre), el fader de la línea (`ctx.moverLinea`, el mismo del panel LÍNEA), la
cámara (`P.camara.fuente()`, se redibuja con cada cuadro de la cámara local) y la llamada (miniatura
que recibe la salida, con su estado). Nada de preparar la captura: eso se hace en la completa.
Abajo, el dibujo: `ipad.html?embebido` en un iframe (compacto; se conecta a la sala como un iPad
más), creado sólo mientras la vista simple está abierta y nunca en el modo sin servidor. Con la
escena 6 en pantalla (`body[data-escena="6"]`) se esconden fader, cámara y llamada, las escenas se
achican y el iframe toma el resto del alto (`--cab` y `--vistas` medidos con ResizeObserver).
Los paneles siguen armados por debajo (atajos, captura, MIDI, avisos).

Barra de escenas 0–6 (estado: EN PANTALLA / SONANDO / QUIEBRE n % / APAGADO / EN ESPERA / SIN
CONFIRMAR) y pastillas. Paneles: LÍNEA (fader ALTURA a ritmo de cuadro, MANUAL/AUTO — AUTO manda además
`{a:'altura', auto:true}` —, tono, MIDI con BUSCAR MIDI / APRENDER / OLVIDAR / invertir / monitor),
ENTRADA (pista, chips, PASO AUTO, MEZCLAR, SEGUIR PERSONAS, REINICIAR con dos toques, deslizadores A/B
de −0.08 a 1.08), SALTOS (colores del flash), LLAMADA, FINAL, DIBUJO · PECES (dirección del iPad =
las de `red` con `ipad.html`, iPads, bichos, bichos de prueba, SOLTAR, LIMPIAR con dos toques,
Resplandor), CÁMARA (FIJAR IZQ/DER/ARRIBA/ABAJO con
click, rectángulo de la pantalla y zona ignorada, ignorarLlamada, exposición), ELEMENTOS, AUDIO
(volúmenes, botones de escena por MIDI con APRENDER), SISTEMA. Teclado: 0–6, B/N/M, R, A, C, ESPACIO =
paso, Esc cancela APRENDER/FIJAR (ignorado mientras se escribe en un campo).

APRENDER con eventos 'midi': `midi.fader` sólo acepta CC (`'cc:c:n'`); `midi.escenas.<id>` acepta
nota con valor > 0 (`'nota:c:n'`) o CC ≥ 64 (`'cc:c:n'`). Un control hace una sola cosa: si ya estaba
asignado, en el mismo cambio la otra asignación pasa a `''` (y avisa). La regla de "con fader `''` un
CC asignado a una escena no mueve la línea" está duplicada en `ccMueveLinea` (paneles.js) y en
MidiEntrada: si cambia una, cambiar la otra. BUSCAR MIDI hace `requestMIDIAccess` en la botonera y
manda `dispositivos` siempre (aunque falle, p. ej. desde un iPad).

## Pruebas

Todas usan su propio servidor y puerto (nunca el **5190**, que puede estar abierto para la función,
salvo donde se dice) y Chrome sin ventana (`tools/cdp.mjs`, cámara falsa desde `.y4m`). Los
servidores aislados (`tools/botonera-servidor.mjs` → `levantarServidor(puerto)`) usan una carpeta
temporal: no tocan `config.local.json`. Capturas e informes en `capturas/` (no va a git).

| Qué | Comando | Puerto |
|---|---|---|
| Territorios (escaleta 4–8, cruces con ids cambiados, tapadas, PASO, MEZCLAR, restaurar) | `node tools/territorios-prueba.mjs [--semillas 200] [--ruido 0.02 --vacios 0.1] [--v]` | — (Node) |
| Máquina de escenas + MIDI (dobles de todo) | `node tools/show-prueba.mjs` | — (Node) |
| Zonas ignoradas | `node tools/escenario-zonas.mjs` | — (Node) |
| Tracker sobre detecciones guardadas | `node tools/escenario-cruce.mjs [capturas/escenario/dets-cruce.json] [--saltear=0.35 --semillas=200]` (necesita correr antes `escenario-prueba.mjs cruce`) | — (Node) |
| Render v3 (capturas, contacto por píxeles, continuidad, rendimiento, basura, contexto perdido) | `node tools/render-v3.mjs` · `tools/render-rapido.mjs <estados…>` · `tools/render-perf.mjs` · `tools/render-soak.mjs` | 5212 (`PUERTO=`) |
| Render v2 (regresión: imágenes, videos, archivos rotos) | `node tools/render-prueba.mjs` | efímero (`VITE=1` → 5190) |
| Audio (suite general, fugas, archivos opcionales, v3: pad, ambientes, interferencia, apagón) | `node tools/audio-prueba.mjs` · banco manual `node tools/audio-banco.mjs` | 5213 (`ITBA_AUDIO_PUERTO=`) |
| Botonera con salida simulada (Mac / iPad / teléfono / sin servidor) | `node tools/botonera-prueba.mjs` | 5196 (`PUERTO=`, o `BASE=` contra uno abierto) |
| Botonera contra la salida real | `node tools/botonera-con-salida.mjs [saltos\|caminata]` | 5197 (`PUERTO=`) |
| Visión (caminata, saltos, llamada, cruce, pantalla, exposición…) | `node tools/escenario-prueba.mjs [partes…]` (todo ~15 min) | 5214 (`PUERTO=`) |
| Visión integrada con la salida (escena 3) | `node tools/escenario-salida.mjs` | 5214 (`PUERTO=`) |
| Llamada (manos, fuentes, WebRTC, salida) | `node tools/llamada-probar.mjs [manos\|fuentes\|rtc\|salida\|banco]` | 5198 (`ITBA_PUERTO=`, o `ITBA_URL=`) |
| Escena 6 · dibujo (salida real + página real del iPad + iPad falso que dibuja un pez + botonera simulada; también la música en vivo: lápiz, nacimiento, medusa, nivel real, se calla y se duerme fuera de la 6) | `node tools/dibujo-prueba.mjs` (capturas en `capturas/dibujo/`) | 5250 (`PUERTO=`) |
| Varias salidas (principal + monitor: roles, sonido, cámara, personas y territorios en espejo, saltos, la llamada en las dos, MIDI de una sola salida —también si la principal no tiene, como Safari—, iPad sin avisos repetidos, el monitor toma el lugar de la principal y lo devuelve) | `node tools/dos-salidas-prueba.mjs` (capturas en `capturas/dos-salidas/`) | 5253 (`PUERTO=`) |
| Música de los peces (motor completo offline: el mar guionado de 76 s, estéreo, multitud de 80 bichos; WAV para escuchar en `capturas/musica-peces/`) | `node tools/musica-peces-prueba.mjs` | 5214 (`ITBA_AUDIO_PUERTO=`) |
| Punta a punta v3 (`npm run probar`): la escaleta entera con la cámara falsa `cruce.y4m` y MIDI simulado, la zona ignorada con `pantalla.y4m` y el sitio de GitHub Pages | `node tools/probar.mjs [--solo escaleta\|pantalla\|pages]` (capturas e `informe.json` en `capturas/e2e-v3/`) | 5240 y 5241 (`PUERTO=`, `PUERTO_PAGES=`) |

Los medios de prueba (`tools/medios/*.y4m`, p. ej. `cruce.y4m`, `saltos.y4m`, `caminata.y4m`) se
generan con `tools/escenario-medios.py` / `tools/llamada-medios.py` y no van a git.

Lo que ninguna prueba cubre todavía (falta el lugar): controlador MIDI físico (Chrome sin ventana no
abre Web MIDI aunque el permiso esté dado), cámara real con personas y exposición fija real, la
pantalla LED, la escucha en el PA y un iPad real.
