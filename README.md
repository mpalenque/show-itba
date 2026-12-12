# Show ITBA

Página web para el show: una **salida** que va a la pantalla detrás de los performers (visuales,
sonido, cámara que detecta personas, la llamada) y una **botonera** aparte para disparar las escenas.

Es un proyecto **aparte** del show (`../show`) y de la muestra (`../muestra`): otro servidor, otro
puerto (**5190**) y otro perfil de Chrome. No importa ni toca nada de ellos; pueden correr los tres a
la vez.

## Arrancar

Doble clic en **`ABRIR ITBA.command`**. Abre el servidor en modo show (sin recarga automática), la
**salida** a pantalla completa en el proyector (la pantalla que no es la de la MacBook, en Escritorio
extendido) y la **botonera** en la pantalla de la Mac. Si el servidor ya estaba corriendo y ya hay una
salida abierta, abre sólo la botonera. Si no encuentra el proyector, lo avisa en la Terminal.

La primera vez, desde Terminal: `./"ABRIR ITBA.command" --preparar` (ventanas comunes) para aceptar el
permiso de **cámara** en la salida (macOS también le pide permiso de cámara a Chrome la primera vez:
Ajustes del Sistema › Privacidad y seguridad › Cámara). Para capturar la llamada, macOS además pide
permiso de **Grabación de pantalla** para Chrome (Ajustes del Sistema › Privacidad y seguridad ›
Grabación de pantalla y audio del sistema) y hay que reabrir Chrome.

El proyector tiene que estar como **pantalla extendida**, no duplicada: Ajustes del Sistema ›
Pantallas › (el proyector) › Usar como: Pantalla extendida.

A mano:

```bash
npm install
npm run show    # salida:   http://localhost:5190/
                # botonera: http://localhost:5190/control.html  (o desde otro equipo de la red: la dirección que imprime)
```

`npm run show` es el modo para la función: **no recarga las páginas** cuando se guarda un archivo.
`npm run dev` es para programar: recarga todo al guardar (no usarlo en el show).

| Puerto | Qué |
|---|---|
| **5190** | Salida, botonera y la "sala" (WebSocket `/ws`) en el mismo servidor |
| 5173 / 8081 / 5180 | Son del show y de la muestra. El show ITBA no los toca |

## Las escenas

| Botón (tecla) | Qué pasa |
|---|---|
| **0 · Negro** | Todo a negro y silencio. Previa y botón de pánico. |
| **1 · Horizontal** | Blanco y negro: una línea horizontal blanca que deriva sola (o la movés con el fader ALTURA). La altura de la línea abre y cierra el **filtro del grave**: abajo oscuro y profundo, arriba brillante. Sin personas. |
| **2 · Persona 1** | La persona 1 entra **por la izquierda o por la derecha** y detrás de ella se **despliega un elemento**: del lado por donde entró el elemento nuevo, del otro lo anterior. El borde entre los dos es **orgánico**: los contenidos se **funden** uno en el otro con desplazamiento, y una línea fina vertical marca el corte (sin brillos). **La línea va y viene con la persona**: si retrocede, el elemento se vuelve a cerrar. El filtro del grave se abre a medida que avanza. Cuando llega al otro borde (o sale de cuadro de ese lado), termina de cruzar; si vuelve a salir por donde entró, la línea vuelve afuera y espera. |
| **3 · Persona 2** | Igual con la persona 2 y otro elemento (también por cualquier lado). La línea sigue a quien **entra**, no a la persona 1 que ya está en escena. |
| **4A · Saltos** | Cuando la persona **cae** de un salto: si está a la **izquierda suena un bombo**, a la **derecha un snare**, y la pantalla hace un **flash invertido** (un negativo de un instante, como un estrobo de un solo disparo). El grave se va. |
| **4B · Llamada** | Se abre la ventana con la **llamada real**. Cuando quien llama **sacude la mano suena un shaker** (un golpe por cada cambio de sentido, como uno de verdad) y salen chispas desde su mano. Los saltos siguen sonando. |

- Si una línea está a mitad de camino y apretás la escena siguiente, primero termina de cruzar
  (medio segundo) y después entra la nueva.
- Volver a apretar la escena en la que ya estás no hace nada (salvo NEGRO): un doble toque sin
  querer no reinicia a una persona a mitad de camino.
- Si la salida se recarga en medio del show, retoma la escena en la que estaba (si pasaron menos de
  5 minutos; una salida abierta de nuevo más tarde arranca en negro).
- Después de COLGAR, el botón 4B (o ATENDER) vuelve a abrir la llamada.

### La cámara en la botonera

Si la botonera está en la misma compu que la salida, la vista de la cámara del panel CÁMARA es la
cámara en vivo (30 cuadros por segundo), con un punto y una línea en la posición de cada persona
detectada. Desde un iPad o un teléfono se ven miniaturas (15 por segundo).

### Respaldo si la cámara falla (en vivo)

- **BARRIDO AUTO**: la línea cruza sola en 5 s (`ESPACIO` en la salida).
- **Fader MANUAL**: la línea va donde la pongas. **SEGUIR PERSONA** vuelve a la cámara.
- **COMPLETAR**: termina de cruzar ya.
- **Pads BOMBO / SNARE / SHAKER** (teclas **B / N / M**): suenan y se ven igual que los detectados.

## La llamada: qué usar

**Recomendado: VDO.Ninja** (gratis, sin cuentas, sin instalar nada, hecho para shows en vivo; da el
video limpio, a pantalla completa, sin la interfaz de una videollamada).

1. Elegí un nombre difícil de adivinar para la sala, por ejemplo `itba-7k2q`.
2. Quien llama abre en su teléfono o compu: `https://vdo.ninja/?push=itba-7k2q` y acepta la cámara.
3. En la Mac del show, **en el mismo Chrome de la botonera** (⌘N para una ventana nueva), abrí
   `https://vdo.ninja/?view=itba-7k2q&cleanoutput` (se ve sólo el video). No minimices esa ventana.
   La voz de quien llama sale por **la salida de audio del sistema** (no por la que elegiste en el
   panel AUDIO): para que se escuche en sala, poné como salida del sistema la interfaz que va al PA
   (Ajustes del Sistema › Sonido), o elegí la salida en VDO.Ninja.
4. En la botonera, panel LLAMADA, fuente **Ventana capturada** → **CAPTURAR VENTANA DE LA LLAMADA** →
   elegí la **pestaña** de VDO.Ninja. El video llega a la salida (sin internet de por medio: es local).
   **No cierres ni recargues la botonera con la llamada al aire**: la captura vive en ella. Si pasa,
   reabrí la botonera, volvé a capturar y tocá 4B.
5. En vivo: **RING** (opcional: suena el tono de llamada entrante y late una línea en el centro) →
   **ATENDER** (o el botón 4B): la ventana se abre.

La conexión con quien llama se hace **antes** de la escena y se verifica en la botonera (miniatura de
la llamada, contador de manos). Así el "llamado" es parte de la puesta y no depende de que alguien
atienda a tiempo.

También sirve **Google Meet, Zoom o FaceTime**: capturás esa pestaña/ventana igual. Tienen interfaz
(nombres, íconos, tu propia cámara en un rincón): sacala con los controles de **Recorte** del panel.
VDO.Ninja necesita internet en la sala sólo para la llamada; probala en el lugar.

Para que el shaker funcione bien, quien llama tiene que tener **la mano a la vista y buena luz**,
encuadre de medio cuerpo, y sacudirla como una maraca. Si el modelo de manos falla con esa luz, en el
panel LLAMADA cambiá el modo a **movimiento** (suena con cualquier movimiento del video).

## La cámara del escenario

La detección de personas usa **YOLO11-pose** (ONNX Runtime en la GPU por WebGPU). Elegido en vez de
MediaPipe Pose porque detecta varias personas de cuerpo entero a distancia, de perfil y caminando
(MediaPipe Pose está pensado para una persona cerca de la cámara). Hay dos modelos: **n** (rápido,
el de siempre) y **s** (más preciso, si la Mac va sobrada).

- Elegí la cámara del escenario en el panel CÁMARA › Calibración y detección › Cámara (la "por
  defecto" puede ser la de la MacBook o un iPhone con Cámara de Continuidad).
- Cámara de frente al escenario (del lado del público), a ~1–1,5 m de altura, que vea a las dos
  personas **de cuerpo entero, con los pies**. Si la cámara corta a la persona abajo (por ejemplo una
  webcam de compu, para ensayar), los saltos se miden con la cadera o los hombros. Que también vea la pantalla
  de fondo no molesta.
- **Calibración** (panel CÁMARA): pedile a alguien que se pare en el borde izquierdo de la pantalla y
  usá *Fijar borde IZQ con un click* sobre la miniatura; lo mismo con el derecho. Así la línea queda
  justo detrás de la persona. **Espejo** si la cámara invierte la imagen.
- **Piso mínimo**: una línea horizontal en la miniatura; sólo cuentan las personas con los pies
  por debajo. Sirve para que no cuente gente de la pantalla (por ejemplo, la persona de la llamada).
- Luz: los performers tienen que estar iluminados de frente; a contraluz de la pantalla la cámara
  puede verlos como siluetas.

## Los 4 elementos

Hasta que lleguen las imágenes o videos, hay 4 visuales generados: **Fuego, Agua, Tierra y Aire**.
Para usar los tuyos: copiá los archivos a **`itba/public/elementos/`** (jpg, png, webp, mp4, webm,
mov) y elegilos en el panel ELEMENTOS de la botonera (botón ↻ ACTUALIZAR LISTA). Cubren toda la pantalla. En
el panel LÍNEA elegís qué elemento despliega cada persona y en SALTOS cuál asoma con cada golpe.

## Sonido

Todo sale de la salida (Web Audio), por la salida de audio que elijas en el panel AUDIO.

- **Grave**: drone de dos sierras desafinadas + sub, con pasabajos de 24 dB/oct resonante.
- **Bombo, snare, shaker, ring**: sintetizados. Para usar muestras propias, poné
  `bombo.wav`, `snare.wav`, `shaker.wav` o `grave.wav` (o .mp3/.ogg/.m4a) en
  **`itba/public/audio/`** y recargá la salida.
- **MIDI** (opcional): en el panel AUDIO tocá **BUSCAR MIDI** (la primera vez Chrome pide permiso:
  aceptalo en la botonera), elegí una salida (por ejemplo IAC Driver) y cada golpe manda también una
  nota a Ableton (bombo 36, snare 38, shaker 82, canal 10).

## GitHub Pages (sin servidor)

El show también está publicado en **https://mpalenque.github.io/show-itba/** (se actualiza solo con
cada cambio en el repo, por GitHub Actions). Ahí no hay servidor: la salida y la botonera se hablan
dentro del navegador.

- Abrí la **salida** (`https://mpalenque.github.io/show-itba/`) y la **botonera**
  (`https://mpalenque.github.io/show-itba/control.html`) en **el mismo Chrome, mismo perfil** (dos
  ventanas). Desde otro equipo, otro perfil, una ventana de incógnito u otro navegador no se ven.
- En la salida: aceptá el permiso de **cámara**, llevá la ventana al proyector, **F** para pantalla
  completa y **H** para esconder el panel de estado. Hacé **un click en la ventana de la salida**
  para que arranque el sonido (Chrome lo exige; el lanzador local lo evita con un ajuste).
- Los elementos se suben con **＋ CARGAR ARCHIVO** (panel ELEMENTOS): quedan guardados en ese
  navegador. También se pueden subir al repo en `public/elementos/` (hasta 100 MB por archivo).
- La configuración queda guardada en ese navegador.
- Necesita internet para abrir (y para recargar) la página; la cámara, la detección y la llamada
  capturada funcionan igual que en local.
- **Para la función conviene el modo local** (`ABRIR ITBA.command`): no depende de internet,
  permite la botonera desde un iPad y no hace falta el click para el sonido.

Para probar el modo sin servidor en local: agregá `?sinservidor` a las dos direcciones.

Al crear el repo hay que activar Pages una vez: Settings › Pages › Source: **GitHub Actions**.

## Teclas de la salida

| Tecla | Qué hace |
|---|---|
| **H** | Panel de estado. `?limpio` en la dirección lo esconde |
| **F** | Pantalla completa |
| **0–5** | Escenas (0, 1, 2, 3, 4A, 4B) |
| **B / N / M** | Bombo / snare / shaker |
| **R / A / C** | Ring / atender / colgar |
| **ESPACIO** | Barrido automático de la línea (también en la botonera) |

## Configuración

Todo lo que se ajusta en la botonera se guarda en `itba/config.local.json` (sobrevive a recargar y
reiniciar). Para volver a los valores de fábrica: panel SISTEMA, o borrar ese archivo.

## Licencias de terceros

- **YOLO11-pose** (Ultralytics), los modelos de `public/modelos/yolo11*-pose.onnx`: AGPL-3.0. Un uso
  comercial o en un proyecto cerrado necesita la licencia de Ultralytics.
- **MediaPipe Hands** (Google), `public/modelos/hand_landmarker.task` y tasks-vision: Apache-2.0.
- **ONNX Runtime Web** (Microsoft): MIT.

## Cómo está hecho

```
botonera (control.html) ── WebSocket ──→ sala (server/sala.mjs) ──→ salida (index.html)
                         ── WebRTC local (llamada capturada) ──────→ salida

salida: Show (escenas) → Render (WebGL2: capas, costura, golpes, llamada, chispas)
        cámara → Escenario (YOLO11-pose + tracker + saltos) → Caminante / saltos
        llamada → Llamada (rtc | dispositivo | archivo) → Manos (MediaPipe Hands) → shaker
        → AudioMotor (Web Audio)
```

Los contratos entre módulos están en [SPEC.md](SPEC.md).
