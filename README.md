# Show ITBA — la escaleta (v3)

Página web para el show: una **salida** que va a la pantalla LED detrás de los performers (visuales,
sonido, la cámara que detecta personas, la llamada) y una **botonera** aparte para disparar las
escenas. La línea de la escena 1 se maneja con el **fader de un controlador MIDI**.

Es un proyecto **aparte** del show (`../show`) y de la muestra (`../muestra`): otro servidor, otro
puerto (**5190**) y otro perfil de Chrome. No importa ni toca nada de ellos; pueden correr los tres a
la vez.

## Arrancar

Doble clic en **`ABRIR ITBA.command`**. Abre el servidor en modo show (sin recarga automática), la
**salida** a pantalla completa en la pantalla LED / proyector (la pantalla que no es la de la
MacBook, en Escritorio extendido) y la **botonera** en la pantalla de la Mac. Si el servidor ya estaba
corriendo y ya hay una salida abierta, abre sólo la botonera. Si no encuentra la otra pantalla, lo
avisa en la Terminal.

La **salida abre en su propio Chrome** (perfil `ITBA-Salida-Chrome`), separado del de la botonera y la
llamada: cuando la botonera captura la pestaña de la llamada, Chrome le pone la barra «Compartiendo… ·
Dejar de compartir» a todas las ventanas de su mismo Chrome, y así nunca le llega a la pantalla del
show. Ese perfil arranca con la cámara, el micrófono y el MIDI ya permitidos para la salida (nadie
tiene que aceptar carteles en el proyector). La llamada (VDO.Ninja o Meet) va en una ventana del Chrome
de la **botonera** (⌘N desde la botonera).

La primera vez, desde Terminal: `./"ABRIR ITBA.command" --preparar` (ventanas comunes) para aceptar lo
que pida macOS (macOS también le pide permiso de cámara a Chrome la primera vez:
Ajustes del Sistema › Privacidad y seguridad › Cámara). Para capturar la llamada, macOS además pide
permiso de **Grabación de pantalla** para Chrome (Ajustes del Sistema › Privacidad y seguridad ›
Grabación de pantalla y audio del sistema) y hay que reabrir Chrome. El permiso de **MIDI** se da
desde la botonera con **BUSCAR MIDI** (ver [El controlador MIDI](#el-controlador-midi)).

La pantalla LED tiene que estar como **pantalla extendida**, no duplicada: Ajustes del Sistema ›
Pantallas › (la pantalla) › Usar como: Pantalla extendida.

A mano:

```bash
npm install
npm run show    # salida:   http://localhost:5190/
                # botonera: http://localhost:5190/control.html  (o desde otro equipo de la red: la dirección que imprime)
```

`npm run show` es el modo para la función: **no recarga las páginas** cuando se guarda un archivo.
`npm run dev` es para programar: recarga todo al guardar (no usarlo en el show).

### La botonera SIMPLE en un iPad

La Mac va conectada a la pantalla por HDMI (la salida) y en su propia pantalla queda la botonera
**COMPLETA**: ahí se prepara todo (capturar la llamada, la cámara, la calibración, el MIDI). Para
operar el show desde un **iPad** en el mismo WiFi, la botonera **SIMPLE**:

**`http://<ip-de-la-mac>:5190/simple.html`**

La IP cambia con la red: la dirección exacta la imprime la ventana del servidor al arrancar y está en
la botonera de la Mac, panel SISTEMA.

Tiene sólo las 7 escenas grandes, el **fader de la línea** (la intro: mueve la línea y el tono, igual
que el fader MIDI), la cámara en chico y la llamada; y **abajo, la herramienta de dibujar** de la
escena 6 (la misma del iPad del dibujo). En la escena 6 el fader, la cámara y la llamada se esconden y
el dibujo ocupa toda la pantalla del iPad. Abajo de todo, **LIMPIAR EL MAR** (dos toques): borra todos
los bichos y lo que esté a medio dibujar, para dejar el mar vacío (por ejemplo al final). Nada para
preparar la llamada: eso se hace en la completa de la Mac. En el iPad conviene agregarla a la pantalla de inicio y poner Bloqueo automático en Nunca. Cada aparato recuerda su vista: en la Mac sigue la completa.
SIMPLE / COMPLETA (arriba a la derecha, o la tecla **V**) cambia de una a la otra cuando haga falta.

Con eso un solo iPad alcanza para la botonera y el dibujo. Si se quiere un iPad aparte sólo para
dibujar, sigue estando `ipad.html` (ver [Escena 6](#escena-6--dibujo-los-peces-del-ipad)).

### Dos salidas a la vez (la del show y un monitor)

Se pueden tener varias salidas abiertas, en Chrome o en Safari, y andan todas a la vez. Una es la
**principal**: es la que suena, abre la cámara del escenario, busca la mano de la llamada y le habla a la
botonera y a los iPads. Las otras son **monitores**: muestran lo mismo, mudos, con lo que ve la cámara de
la principal (mismas personas, mismos territorios, mismos saltos), y **la llamada capturada les llega a
todas**. La botonera lo muestra en la pastilla SALIDA (`+1 MONITOR`).

- La principal es la primera que se abrió. Para que una sea monitor sí o sí, abrila con `?monitor`:
  **`http://localhost:5190/?monitor`** (desde otra compu de la red: `http://<ip-de-la-mac>:5190/?monitor`).
- Si la principal se cierra, un monitor toma su lugar solo (empieza a sonar y abre la cámara); si
  después se abre una salida normal, vuelve a ser ella la principal.
- El **MIDI** lo lee una sola salida: la principal si puede; si no (Safari no tiene MIDI), una de
  Chrome que esté abierta (por ejemplo el monitor), y lo que manda el controlador llega a todas.

**La salida del show en Safari** (`http://localhost:5190/?limpio`, pantalla completa con ⌃⌘F): anda,
con tres cosas a tener en cuenta. Safari no tiene MIDI, así que para el fader y los botones del
controlador tiene que haber otra salida abierta en Chrome (el monitor sirve). El sonido arranca con un
clic en la ventana de Safari (hasta entonces la botonera dice AUDIO BLOQUEADO). Y suena por la salida de
audio de macOS (Safari no deja elegirla desde la página). Igual no hace falta Safari para sacarse la
barra de "Compartiendo": la salida que abre `ABRIR ITBA.command` ya va en su propio Chrome, sin esa barra.

| Puerto | Qué |
|---|---|
| **5190** | Salida, botonera y la "sala" (WebSocket `/ws`) en el mismo servidor |
| 5173 / 8081 / 5180 | Son del show y de la muestra. El show ITBA no los toca |

## Antes de la función (lista)

1. `ABRIR ITBA.command`. En la botonera, arriba, todas las pastillas en verde (SERVIDOR, SALIDA,
   AUDIO, MIDI, CÁMARA, LLAMADA, MANOS, RENDER). Si AUDIO dice BLOQUEADO: tocá **ACTIVAR**.
2. **Controlador MIDI** enchufado a la Mac de la salida → **BUSCAR MIDI** en la botonera de esa
   Mac → mové el fader y fijate que se mueva el fader ALTURA (y se prenda la luz MIDI). Si querés,
   APRENDÉ el fader y los botones de escena. Ver [El controlador MIDI](#el-controlador-midi).
3. **Cámara**: calibrá los 4 bordes de la pantalla con click, dejá **Ignorar llamada** prendido y
   poné la **exposición en FIJA** con contenido típico en la pantalla. Ver
   [Preparar la cámara](#preparar-la-cámara).
4. **Llamada**: conectá a quien llama por VDO.Ninja y capturá la ventana (panel LLAMADA). Fijate la
   miniatura y el contador de manos. Ver [La llamada](#la-llamada-qué-usar).
5. **Audio**: elegí la salida que va al PA (panel AUDIO › Salida de audio) y probá con los pads
   BOMBO / SNARE / MARACAS / RING de "Probar".
6. Dejá la salida en **0 · Negro**.

## La escaleta: qué apretar en cada momento

Las escenas se disparan con la **barra de escenas** de arriba de la botonera, con las teclas
**0–6** (en la botonera o en la salida) o con los botones del controlador MIDI si los asignaste. En
cada botón de la barra se ve si la salida lo confirmó (EN PANTALLA, SONANDO en la 4, QUIEBRE n % y
APAGADO en la 5).

| Paso | Qué apretás | Qué hacen los performers | Qué pasa en la pantalla | Qué suena |
|---|---|---|---|---|
| Previa | **0** (Negro) | — | negro | silencio |
| 1 | **1** (Línea) | — | una **línea blanca horizontal** se despliega desde el centro hacia los costados (1,6 s) | entra el **pad** grave, en el mismo tiempo |
| 2 | el **fader del controlador MIDI** (o el fader ALTURA de la botonera) | — | la línea sube y baja con el fader, sin retraso. Primero lento, después cada vez más rápido | el **tono del pad** sigue a la línea: arriba más agudo, abajo más grave (dos octavas, de Mi 1 a Mi 3), y el filtro se abre con la altura |
| 3 | dejá el fader **abajo** y apretá **2** (Entrada) | — | la línea se repliega hacia el centro y queda negro | el pad se va en el mismo tiempo |
| 4 | — | el **performer 1 entra por la izquierda**, va y viene, cruza toda la pantalla | **AGUA** desde el borde izquierdo hasta él; lo acompaña. Cuando llega al otro borde la pantalla se completa | **agua corriendo en el parlante izquierdo**; con la pantalla completa, en los dos |
| 5 | — | vuelve a la izquierda y se queda | el agua vuelve con él | el agua otra vez sólo a la izquierda |
| 6 | — | el **performer 2 entra por la derecha**, va y viene, se frena frente al 1 y vuelve al medio | **FUEGO** desde el borde derecho hasta él | **fogata en el parlante derecho** |
| 7 | — | el 1 se acerca al medio: quedan **enfrentados** | la pantalla **dividida en una sola línea**: agua de un lado, fuego del otro | agua de un lado, fuego del otro |
| 8 | — | **se cruzan** hasta el otro lado | las dos imágenes **se mezclan** (efecto tipo displacement) y en 2,5 s la mezcla llena la pantalla y queda quieta (ya no sigue a nadie) | sube el **vapor** (el agua apagando el fuego), el agua y el fuego se apagan y a los 6 s queda **silencio** |
| 9 | **3** (Saltos) | el performer 2 (ahora a la izquierda) **salta** | al caer, **flash** (un negativo de la pantalla, un instante) | **bombo** |
| 10 | — | el performer 1 (a la derecha) salta | flash **rojo** (negativo teñido) | **snare** |
| 11 | — | ritmo básico entre los dos | flashes | bombo / snare |
| 12 | **4** (Llamada) | el tercer performer (Iguazú) **saluda con la mano** | aparece la **llamada en el medio** de la pantalla, sobre la mezcla | primero **suena el teléfono** 4 s; después las **maracas** con la mano de quien llama |
| 13–15 | — | siguen saltando y el tercero suma las maracas; aceleran hasta el caos | flashes, la llamada | bombo, snare, maracas |
| 16 | **5** (Final) | — | la imagen **se empieza a quebrar** (vidrio, cortes, bloques, parpadeos) cada vez más, durante 10 s, hasta el **apagón total** | entra una **interferencia** que crece hasta el corte total |
| Fin | (después) **0** | — | negro | silencio. Todo vuelve a la normalidad, en negro |
| Extra | **6** (Dibujo) | una chica **dibuja en el iPad** | el **mar**: lo que dibuja aparece en vivo y, al soltarlo, se vuelve un **bicho que nada** (pez, cardumen, medusa, depredador…) | silencio |

Detalles que conviene saber:

- **Quién trae qué**: quien entra **primero** trae el AGUA y quien entra **segundo** el FUEGO (se
  cambia en ENTRADA › Entra primero / Entra segundo). Cada uno lo trae **desde el lado por donde
  entra**: si el primero entra por la derecha, el agua viene de la derecha.
- **En la escena 2 no hace falta apretar nada**: la cámara hace todo. Si algo falla, están los
  respaldos de abajo (PASO AUTO, MEZCLAR, los deslizadores A/B).
- **Los saltos ya suenan apenas terminó la mezcla** (sin apretar 3), porque SALTOS › "Tras la mezcla"
  viene prendido. Apretar 3 igual está bien: deja el fondo quieto y apaga los ambientes. Si la mezcla
  no se armó (por ejemplo, la cámara falló en el cruce), **3, 4 y 5 la arman solos**: nunca queda un
  fondo vacío para los saltos.
- **La 4 sin esperar el teléfono**: **ATENDER** (tecla **A**) abre la llamada ya. **COLGAR** (**C**)
  la cierra; **4** (o ATENDER) la vuelve a abrir. **RING** (**R**) prende y apaga el teléfono a mano.
- **Durante el quiebre** los saltos y las maracas siguen sonando (son parte del caos). En el apagón
  nada suena, ni los golpes manuales: queda así hasta que aprietes otra escena.
- **Volver a apretar la escena en la que estás no hace nada** (salvo 0, y 4 después de COLGAR): un
  doble toque sin querer no reinicia nada. Apretar **2** de nuevo desde otra escena arranca la
  entrada de cero.
- **0 es el botón de pánico**: negro en 1,5 s y silencio, cierra la llamada.
- Si la salida se recarga en medio del show, **retoma la escena en la que estaba** (si pasaron menos
  de 5 minutos), incluso a mitad de la entrada o en el apagón.
- Opción: en ENTRADA › "La línea se va" → **CUANDO ENTRA ALGUIEN**: al apretar 2 la línea y el pad
  quedan hasta que entra el primer performer (por defecto se van al apretar 2).

## Escena 6 · Dibujo (los peces del iPad)

Es la herramienta de dibujo de la muestra (`showmisiones/muestra`), copiada adentro del show: anda
con el mismo servidor, la misma botonera y la misma Mac. La muestra sigue igual y aparte.

1. **El iPad** (en el mismo WiFi que la Mac, con ABRIR ITBA.command abierto): Safari →
   **`http://<ip-de-la-mac>:5190/ipad.html`**. La dirección exacta está en la botonera, panel
   **DIBUJO · PECES**, y la imprime la ventana del servidor al arrancar (la IP cambia con la
   red). Conviene agregarla a la pantalla de inicio (Compartir ›
   Agregar a pantalla de inicio: abre sin barras) y poner Bloqueo automático en Nunca.
2. **Apretá 6**: el show queda en negro y en silencio, y aparece el mar.
3. **Se dibuja** con el dedo o el Pencil. El trazo aparece en vivo en la pantalla; al **Soltar**
   (botón, o solo a los 2,5 s de dejar de dibujar) el dibujo se vuelve un bicho que nada. Según la
   forma es pez (en cardumen), medusa, depredador (con dientes o puntas: come a los otros),
   gusano, caracol, ameba o plancton. El iPad avisa qué nació ("Nació: Pez").
4. Se puede dibujar antes de apretar 6: lo dibujado queda guardado y aparece al entrar. Al salir de
   la 6 los bichos se quedan quietos guardados; vuelven a nadar si se vuelve a la 6.

En la botonera, panel **DIBUJO · PECES**: la dirección del iPad, cuántos iPads hay conectados,
cuántos bichos hay, **bichos de prueba** (PEZ, CARDUMEN, MEDUSA, DEPREDADOR, AL AZAR: sirven sin
iPad), **SOLTAR** (suelta lo que se esté dibujando), **LIMPIAR** (dos toques: todos los bichos se van y
lo que esté a medio dibujar se borra, también en el iPad; fuera de la escena 6 el mar queda vacío al
instante; el mismo botón está abajo de la botonera simple como LIMPIAR EL MAR) y
**Resplandor**: el brillo difuso de los bichos de luz, como en la muestra. Lo dejé como en la
muestra (100 %); si lo querés sin brillo, como el resto del show, bajalo a 0.

En GitHub Pages (sin servidor) un iPad aparte no se puede conectar, pero sí se dibuja desde la
**botonera simple** abierta en el mismo Chrome que la salida (el dibujo de abajo de todo, con sus
botones de bichos de prueba).

### La música de los peces

Cada bicho suena a su manera, y todo junto es un ambiente suave que va cambiando solo:

| Bicho | Cómo suena |
|---|---|
| Pez | Una kalimba / marimba suave; los rápidos tocan más seguido, un giro brusco es una nota |
| Plancton | Destellos agudos, como vidrio |
| Gusano | Un soplo que se desliza de una nota a la otra |
| Ameba | Burbujas |
| Caracol | Una campana grave |
| Medusa | Un colchón que respira con su latido (se abre al contraerse) |
| Depredador | Un zumbido grave que se abre cuando embiste |

Cada bicho tiene su nota (los grandes más graves), camina de a un paso por las notas del acorde (son
frases, no notas sueltas) y suena del lado de la pantalla donde está. Nacer, que te coman, asustarse
o irse también suenan, y **el lápiz deja destellos** mientras se dibuja (más agudos arriba del iPad).
La armonía (acordes de Re mayor / Si menor) cambia sola cada 20–50 s y se oscurece con depredadores
en el agua. Debajo hay un lecho muy bajo (el grave del acorde y el agua), así el mar vacío tampoco
queda en silencio. Un cardumen grande no hace más ruido: los de la misma especie se reparten el lugar.

Entra y sale con la imagen de la escena 6; fuera de la 6 se apaga del todo. Volumen: **Música** en el
panel DIBUJO · PECES (y en AUDIO). La escena guionada de la prueba se puede escuchar:
`capturas/musica-peces/peces-escena6.wav` (`node tools/musica-peces-prueba.mjs` la genera).

## Si algo falla (respaldos)

| Qué falla | Qué hacés |
|---|---|
| El controlador MIDI | El **fader ALTURA** del panel LÍNEA hace lo mismo (también con el dedo en un iPad). |
| La cámara en la escena 2 (no detecta, se confunde, no aparece un territorio) | **PASO AUTO** (botón en ENTRADA o **ESPACIO**): 1.er toque entra el agua por la izquierda hasta el medio; 2.º toque entra el fuego por la derecha hasta encontrarse (pantalla dividida); 3.er toque se mezclan. Cada paso dura 4 s. |
| Se cruzaron y no se mezclaron | **MEZCLAR** (ENTRADA): se mezclan ya en toda la pantalla (si falta uno, entra barriendo). O directamente **3**. |
| Un borde se fue a cualquier lado | Los deslizadores **Territorio A / Territorio B** (ENTRADA) lo llevan a mano, incluso afuera de la pantalla. Ese territorio deja de seguir a la persona hasta **SEGUIR PERSONAS**. |
| Hay que empezar la entrada de nuevo | **REINICIAR** (ENTRADA, dos toques: el segundo confirma) o apretar **2** desde otra escena. |
| Los saltos no se detectan | Pads **BOMBO** (**B**) y **SNARE** (**N**) en SALTOS: suenan y hacen el flash igual que los detectados. |
| Las maracas no suenan con la mano | Pad **MARACAS** (**M**) en LLAMADA. O cambiá "Maracas con" a **MOVIMIENTO** (suena con cualquier movimiento del video). |
| La llamada no se abre sola | **ATENDER** (**A**). Si dice "esperando video", la captura se cortó: volvé a capturar (panel LLAMADA). |
| La botonera se cuelga | En la ventana de la salida andan las mismas teclas: **0–6**, **B/N/M**, **R/A/C**, **ESPACIO**. |
| La salida se traba | SISTEMA › **RECARGAR SALIDA** (dos toques): retoma la escena en la que estaba. |

Las acciones de la entrada (PASO AUTO, MEZCLAR, SEGUIR, REINICIAR, deslizadores A/B) sólo andan en la
escena 2; fuera de ella la botonera avisa y no pasa nada.

## El controlador MIDI

La salida escucha el controlador (no hace falta Ableton ni nada en el medio). La salida **nunca pide
el permiso** de MIDI (si no, el cartel de Chrome aparecería en la pantalla LED): lo da la botonera.

1. Enchufá el controlador por USB a **la Mac de la salida**.
2. En **la botonera de esa misma Mac** (la que abre `ABRIR ITBA.command`), panel **LÍNEA** ›
   MIDI › **BUSCAR MIDI**. Chrome pide permiso: **Permitir**. La salida busca el controlador sola.
   Desde un iPad no sirve: el permiso tiene que darse en la Mac de la salida (una sola vez; queda
   guardado).
3. El chip **Permiso** tiene que quedar en verde con el nombre del controlador. Si dice SIN PERMISO,
   repetí BUSCAR MIDI. Si dice BLOQUEADO: candado de la barra de direcciones › MIDI › Permitir, y
   BUSCAR MIDI otra vez. Si dice SIN ENTRADAS, el controlador no está conectado (o no lo ve la Mac).
4. **Entrada**: por defecto escucha todas; si hay más de un controlador, elegí el que corresponde.

**El fader de la línea**: sin asignar (**CUALQUIERA**) cualquier fader o perilla del controlador mueve
la línea (menos los botones asignados a escenas). Para que sólo la mueva uno: **APRENDER** al lado de
"Fader" y mové ese fader. **OLVIDAR** vuelve a "cualquiera". **Invertir** da vuelta el sentido
(fader arriba = línea abajo). El medidor "Fader MIDI" y la luz MIDI del fader ALTURA muestran lo que
llega.

Si la línea está en **AUTO** y movés el fader MIDI, pasa a manual sola; para que vuelva a derivar,
tocá **AUTO** otra vez.

**Botones de escena**: panel **AUDIO** › "Botones de escena del controlador MIDI": una fila por escena
(0–6). **APRENDER** en la fila y tocá el botón del controlador (sirve una nota o un botón que mande
CC). **OLVIDAR** lo suelta. Cada control hace una sola cosa: si asignás un botón que ya estaba en otra
escena (o era el fader), se suelta de ahí y la botonera avisa. **Esc** cancela un APRENDER. El
**monitor** muestra el último mensaje que llegó y qué hace.

**MIDI de salida** (opcional, lo de antes): AUDIO › Salida MIDI (por ejemplo IAC Driver): cada golpe
manda además una nota a Ableton (bombo 36, snare 38, maracas 82, canal 10).

## Preparar la cámara

La cámara **mira a la pantalla desde el público**: ve a los performers de espaldas o de costado, con la
imagen de la pantalla detrás. **Sin espejo**: lo que está a la izquierda en la cámara es la izquierda
de la pantalla.

- Elegí la cámara en CÁMARA › Calibración y detección › Cámara (la "por defecto" puede ser la de la
  MacBook o un iPhone con Cámara de Continuidad).
- Ubicación: del lado del público, a ~1–1,5 m de altura, que vea **toda la pantalla** y a los
  performers **de cuerpo entero, con los pies** (si la cámara corta a la persona abajo, los saltos se
  miden con la cadera o los hombros).
- **Calibrar los 4 bordes de la pantalla** (panel CÁMARA): **FIJAR IZQ** y hacé click en la imagen
  justo sobre el borde izquierdo de la pantalla LED; lo mismo con **FIJAR DER**, **FIJAR ARRIBA** y
  **FIJAR ABAJO**. Queda dibujado el rectángulo de la pantalla sobre la imagen (lo de afuera se ve
  oscurecido: ahí nadie cuenta). Con izquierda y derecha bien puestas, el borde del agua y del fuego
  queda justo detrás de cada persona; arriba y abajo sirven para saber dónde cae la ventana de la
  llamada. **Esc** cancela. Los valores finos están en "Calibración y detección".
- **Ignorar llamada** (prendido): con la llamada abierta, la persona que se ve **adentro de la
  ventana de la llamada** en la pantalla no cuenta (no camina, no salta). Sobre la imagen aparece
  "ZONA IGNORADA · LLAMADA". Necesita los bordes de arriba y abajo calibrados. Un performer parado
  delante de la ventana sí cuenta.
- **Exposición FIJA**: la pantalla LED cambia mucho de brillo (flashes, negro, la mezcla) y en
  automático la cámara se oscurece y aclara todo el tiempo. Poné contenido típico en la pantalla (por
  ejemplo la escena 2 con la mezcla) y pasá Exposición a **FIJA**: traba la exposición de ese
  momento. Para volver a trabarla: AUTO y después FIJA. Si el chip dice **NO SOPORTADA**, esa cámara
  no lo permite y queda en automático.
- **Piso mínimo** (opcional): sólo cuentan las personas con los pies por debajo de esa línea.
- Modelo: **RÁPIDO (n)** el de siempre; **PRECISO (s)** si la Mac va sobrada.
- Luz: los performers tienen que estar iluminados de frente; a contraluz de la pantalla la cámara
  puede verlos como siluetas.

Si la botonera está en la misma compu que la salida, la vista del panel CÁMARA es la cámara en vivo
con un punto, el número de cada persona y a qué territorio lleva (A o B). Desde un iPad o un
teléfono se ven miniaturas.

## Qué hay en cada panel de la botonera

Los paneles de la escena en curso se marcan solos. En la Mac van en 3 columnas, en el iPad en 2 y en
el teléfono en 1.

- **SIMPLE / COMPLETA** (arriba a la derecha, tecla **V**): la vista simple deja sólo las escenas
  (número y nombre), el fader de la línea, la cámara en chico y la llamada. Los atajos de teclado y
  los avisos grandes siguen andando. Ver [La botonera SIMPLE en un iPad](#la-botonera-simple-en-un-ipad).

- **Barra de escenas** (arriba): 0 Negro · 1 Línea · 2 Entrada · 3 Saltos · 4 Llamada · 5 Final, y las
  pastillas de estado (SERVIDOR, SALIDA, AUDIO, MIDI, CÁMARA, LLAMADA, MANOS, RENDER). Los avisos
  importantes aparecen en una franja debajo.
- **LÍNEA** (esc. 1): fader **ALTURA**, modo **MANUAL / AUTO** (auto = deriva sola), estilo **LÍNEA /
  HORIZONTE**, nivel del pad, medidores (Suena, Despliegue), el **tono** en Hz y nota, Tono abajo /
  Tono arriba, Despliegue (segundos), Suavizado. **MIDI**: Permiso + **BUSCAR MIDI**, Entrada, Fader
  con **APRENDER / OLVIDAR**, Invertir, medidor del fader y monitor. Avanzado: filtro, grosor,
  velocidad de la deriva y nivel del pad al entrar a cada escena.
- **ENTRADA** (esc. 2): la pista con los dos territorios (en el color de su elemento, la zona
  mezclada rayada) y las personas; chips de A y B (**VACÍO / SIGUE #n / MANUAL / AUTO / MEZCLA**, y
  PERDIDA si perdió a su persona); estado (**ESPERANDO, SÓLO A, SEPARADOS, ENFRENTADOS, CRUZANDO,
  MEZCLADOS, SILENCIO**); **PASO AUTO, MEZCLAR, SEGUIR PERSONAS, REINICIAR**; medidores de mezcla,
  silencio y lo que suena en cada parlante (I / D); deslizadores **Territorio A / B**; Entra primero /
  Entra segundo; La línea se va. Plegables: seguimiento, contacto y mezcla (desfase, contacto, mezcla
  desde, duración de la mezcla, hasta el silencio, llega al borde, duración del paso, velocidad
  máxima, suavizado) y aspecto de los bordes (ondulación, fusión, desplazamiento, línea, grosor).
- **SALTOS** (esc. 3): pads **BOMBO (B)** y **SNARE (N)** con el color de su flash, la pista con las
  personas y su altura de salto, interruptores **Saltos activos / Tras la mezcla / En llamada y
  final**, duración del flash, **Color bombo / Color snare** (blanco = negativo; con color = negativo
  teñido), detección (umbral, suena al CAER o al DESPEGAR, enfriamiento, división, invertir lados) y
  la ranura con otro elemento (opcional).
- **LLAMADA** (esc. 4): **RING (R), ATENDER (A), COLGAR (C)**, Ring antes (segundos), pad **MARACAS
  (M)** y su medidor, maracas activas, "Maracas con" LA MANO / MOVIMIENTO, sensibilidad; la fuente del
  video (VENTANA CAPTURADA / DISPOSITIVO / ARCHIVO), **CAPTURAR VENTANA DE LA LLAMADA**, miniaturas y
  el encuadre (recortes, espejo, alto y centro de la ventana).
- **FINAL** (esc. 5): progreso del quiebre (QUEBRANDO / APAGADO), Duración, Intensidad y el volumen
  de la interferencia.
- **CÁMARA DEL ESCENARIO**: la vista con personas, rectángulo de la pantalla y zona ignorada; **FIJAR
  IZQ / DER / ARRIBA / ABAJO**; Ignorar llamada; Espejo; Exposición AUTO / FIJA; Calibración y
  detección (bordes, piso mínimo, alto mínimo, confianza, modelo, cámara, resolución).
- **ELEMENTOS**: los 4 elementos (nombre y archivo de cada uno) y **↻ ACTUALIZAR LISTA**.
- **AUDIO**: volúmenes (Master, Pad, Bombo, Snare, Maracas, Ring; Agua, Fuego, Tierra, Aire, Vapor,
  Interferencia), la salida de audio, los **botones de escena del controlador MIDI** con APRENDER,
  el monitor MIDI, el MIDI de salida y pads para probar.
- **SISTEMA**: **RECARGAR SALIDA** (dos toques), volver a los valores de fábrica (todo o una
  sección), resolución y grano del render, las direcciones para abrir la botonera desde otro equipo
  y el registro.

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
4. En la botonera, panel LLAMADA, fuente **VENTANA CAPTURADA** → **CAPTURAR VENTANA DE LA LLAMADA** →
   elegí la **pestaña** de VDO.Ninja. El video llega a la salida (sin internet de por medio: es local).
   **No cierres ni recargues la botonera con la llamada al aire**: la captura vive en ella. Si pasa,
   reabrí la botonera, volvé a capturar y tocá 4 (o ATENDER).
5. En vivo: **4** → suena el teléfono (Ring antes: 4 s) y se abre la ventana en el medio. **ATENDER**
   la abre antes.

La conexión con quien llama se hace **antes** de la escena y se verifica en la botonera (miniatura de
la llamada, contador de manos). Así el "llamado" es parte de la puesta y no depende de que alguien
atienda a tiempo.

También sirve **Google Meet, Zoom o FaceTime**: capturás esa pestaña/ventana igual. Tienen interfaz
(nombres, íconos, tu propia cámara en un rincón): sacala con los recortes de "Encuadre de la llamada en
la pantalla". VDO.Ninja necesita internet en la sala sólo para la llamada; probala en el lugar.

Para que las maracas funcionen bien, quien llama tiene que tener **la mano a la vista y buena luz**,
encuadre de medio cuerpo, y sacudirla como una maraca. Si el modelo de manos falla con esa luz, en el
panel LLAMADA cambiá "Maracas con" a **MOVIMIENTO**.

## Los elementos y los medios del equipo

Hay 4 elementos: **1 Fuego, 2 Agua, 3 Tierra, 4 Aire**. Fuego y Agua ya usan **los videos del
equipo**; Tierra y Aire son visuales generados.

| Archivo | Para qué | Estado |
|---|---|---|
| `public/elementos/fuego.mp4` | el video del Fuego | ya puesto (elemento 1) |
| `public/elementos/agua.mp4` | el video del Agua | ya puesto (elemento 2) |
| `public/audio/agua.m4a` | el sonido del agua (escena 2) | ya puesto: reemplaza al sintetizado |
| `public/audio/fuego.m4a` | el sonido del fuego (escena 2) | ya puesto: reemplaza al sintetizado |

**Imágenes o videos** (jpg, png, webp, gif, avif, mp4, webm, mov, m4v): copialos a
**`itba/public/elementos/`**, tocá **↻ ACTUALIZAR LISTA** en ELEMENTOS y elegí el archivo en el
elemento que quieras. Cubren toda la pantalla (centrados). "(generado)" vuelve al visual generado.
En ENTRADA elegís qué elemento trae cada performer y en SALTOS cuál asoma en la ranura (si la usás).

**Sonidos** (wav, mp3, ogg o m4a): poné en **`itba/public/audio/`** un archivo con uno de estos
nombres y tocá RECARGAR SALIDA:

| Nombre | Reemplaza |
|---|---|
| `pad` (o `grave`) | el pad de la línea (escena 1). Se usa en bucle: suena tal cual está grabado con la línea en el medio, una octava arriba con la línea arriba de todo y una abajo con la línea abajo |
| `agua`, `fuego`, `tierra`, `aire` | el sonido de cada elemento en la escena 2 |
| `vapor` | el agua apagando el fuego (donde se mezclan) |
| `interferencia` | la interferencia del final |
| `bombo`, `snare` | los golpes de los saltos |
| `shaker` | las maracas |

- Si hay dos con el mismo nombre gana el **.wav**, después .mp3, .ogg y .m4a (por ejemplo, un
  `agua.wav` le gana a `agua.m4a`). Para volver al sintetizado, sacá el archivo.
- Los sonidos de los elementos se usan **en mono**: el motor toma el tramo seguido más largo en el
  que el archivo suena, lo pasa a mono y lo lleva al mismo nivel que el sintetizado. El estéreo lo da
  la posición en la pantalla (el agua a la izquierda suena en el parlante izquierdo), no el archivo.
  Tienen que estar en bucle sin costura.
- Los archivos actuales ya están preparados: `fuego.m4a` (59,5 s) y `agua.m4a` (2 min 5 s) salen de
  los WAV del equipo sin los silencios que tenían (el fuego terminaba con 52 s mudos y el agua tenía
  un fundido a silencio en el segundo 34), en bucle sin costura y los dos al mismo nivel (−20 LUFS).
  El motor los usa enteros. Si hace falta emparejarlos con el resto, están los volúmenes **Agua** y
  **Fuego** del panel AUDIO.

## Sonido

Todo sale de la salida (Web Audio), por la salida de audio que elijas en el panel AUDIO.

- **Pad** (escena 1): grave y cálido; el **tono sigue a la línea** (Tono abajo / Tono arriba en
  LÍNEA; de fábrica Mi 1 a Mi 3) y el filtro se abre con la altura. No hace escalones aunque el
  fader MIDI tenga sólo 128 pasos.
- **Ambientes** (escena 2): agua corriendo y fogata (de los archivos del equipo), tierra, aire y
  vapor (sintetizados si no hay archivo). **El sonido sale de donde está la imagen**: una franja de
  agua a la izquierda suena sólo en el parlante izquierdo; la pantalla completa, en los dos.
- **Bombo, snare, maracas, ring**: sintetizados (o tus archivos).
- **Peces** (escena 6): cada bicho dibujado suena (ver [La música de los peces](#la-música-de-los-peces)).
- **Interferencia** (escena 5): estática, zumbido y cortes digitales que crecen con el quiebre; desde
  la mitad también mete cortes en el resto del sonido (más hondos cuanto más alto el volumen
  Interferencia; en 0 no hay cortes). En el apagón **todo** se corta de golpe.

## GitHub Pages (sin servidor)

El show también está publicado en **https://mpalenque.github.io/show-itba/** (se actualiza solo con
cada cambio en el repo, por GitHub Actions). Ahí no hay servidor: la salida y la botonera se hablan
dentro del navegador.

- Abrí la **salida** (`https://mpalenque.github.io/show-itba/`) y la **botonera**
  (`https://mpalenque.github.io/show-itba/control.html`) en **el mismo Chrome, mismo perfil** (dos
  ventanas). Desde otro equipo, otro perfil, una ventana de incógnito u otro navegador no se ven.
- En la salida: aceptá el permiso de **cámara**, llevá la ventana a la pantalla, **F** para pantalla
  completa y **H** para esconder el panel de estado. Hacé **un click en la ventana de la salida**
  para que arranque el sonido (Chrome lo exige; el lanzador local lo evita con un ajuste).
- El MIDI anda igual: **BUSCAR MIDI** en la botonera (mismo Chrome).
- Los elementos se suben con **＋ CARGAR ARCHIVO** (panel ELEMENTOS): quedan guardados en ese
  navegador. También se pueden subir al repo en `public/elementos/` (hasta 100 MB por archivo).
- **Los videos y sonidos del equipo** (`public/elementos/*.mp4`, `public/audio/*.m4a`) aparecen en
  Pages sólo si están subidos al repo.
- La configuración queda guardada en ese navegador.
- Necesita internet para abrir (y para recargar) la página; la cámara, la detección y la llamada
  capturada funcionan igual que en local.
- **Para la función conviene el modo local** (`ABRIR ITBA.command`): no depende de internet,
  permite la botonera desde un iPad y no hace falta el click para el sonido.

Para probar el modo sin servidor en local: agregá `?sinservidor` a las dos direcciones.

Al crear el repo hay que activar Pages una vez: Settings › Pages › Source: **GitHub Actions**.

## Teclas

En la botonera y en la salida:

| Tecla | Qué hace |
|---|---|
| **0–6** | Escenas (0 Negro, 1 Línea, 2 Entrada, 3 Saltos, 4 Llamada, 5 Final, 6 Dibujo) |
| **ESPACIO** | PASO AUTO (escena 2) |
| **B / N / M** | Bombo / snare / maracas |
| **R / A / C** | Ring (prende/apaga) / atender / colgar |
| **V** | (botonera) vista SIMPLE / COMPLETA |
| **Esc** | (botonera) cancela un APRENDER o un FIJAR de la cámara |
| **H** | (salida) panel de estado. `?limpio` en la dirección lo esconde |
| **F** | (salida) pantalla completa |

En la botonera las teclas no hacen nada mientras escribís en un campo de texto.

## Configuración

Todo lo que se ajusta en la botonera se guarda en `itba/config.local.json` (sobrevive a recargar y
reiniciar). Para volver a los valores de fábrica: panel SISTEMA, o borrar ese archivo.

Una configuración guardada de la versión anterior se adapta sola: conserva tus ajustes (cámara,
calibración, volúmenes, llamada…), pero los niveles del pad por escena vuelven a los de fábrica (las
escenas cambiaron), la línea arranca en MANUAL, y si Fuego o Agua estaban en "(generado)" pasan a los
videos del equipo.

## Lo que queda por probar en el lugar

- **El controlador MIDI de verdad**: BUSCAR MIDI en la botonera de la Mac de la salida, mover el
  fader (que la línea y el tono lo sigan sin escalones ni retraso), APRENDER el fader y los botones de
  escena. Con la línea en AUTO, mover el fader MIDI y después tocar AUTO (tiene que volver a derivar).
  Hasta ahora sólo se probó con mensajes simulados.
- **La cámara real con personas**: calibración de los 4 bordes, la entrada completa (pasos 4–8), y
  sobre todo el **cruce** (enfrentados un rato y después se cruzan: tiene que mezclarse solo; en la
  simulación anda también quietos y muy pegados; si en el lugar no se mezcla, MEZCLAR o 3). Probar también la **exposición FIJA** con esa cámara (¿dice NO
  SOPORTADA?) y la **zona ignorada** con la llamada real (que los pies de los performers queden por
  debajo del borde de abajo de la pantalla).
- **La pantalla LED de 3×2 m**: colores y brillo (el fuego puede verse blando; las cáusticas del
  agua), cómo se ven los videos y la mezcla en 3:2, y los 60 cuadros por segundo a la resolución
  real. Si la "lente líquida" junto a los bordes molesta, bajá ENTRADA › Aspecto › Desplazamiento.
- **El PA**: el balance entre pad, agua, fuego, vapor y los golpes (se ajusta con los volúmenes del
  panel AUDIO) y si los cortes de la interferencia sobre el resto gustan. Los WAV de
  `capturas/audio-v3/` son de prueba con el agua y el fuego **sintetizados** (en el show suenan los
  archivos del equipo).
- La botonera en un **iPad real** (Safari, iOS 16 o más nuevo) y la conexión de **VDO.Ninja** con
  el internet de la sala.

## Licencias de terceros

- **YOLO11-pose** (Ultralytics), los modelos de `public/modelos/yolo11*-pose.onnx`: AGPL-3.0. Un uso
  comercial o en un proyecto cerrado necesita la licencia de Ultralytics.
- **MediaPipe Hands** (Google), `public/modelos/hand_landmarker.task` y tasks-vision: Apache-2.0.
- **ONNX Runtime Web** (Microsoft): MIT.

## Cómo está hecho

```
botonera (control.html) ── WebSocket ──→ sala (server/sala.mjs) ──→ salida (index.html)
                         ── WebRTC local (llamada capturada) ──────→ salida
controlador MIDI ─→ MidiEntrada (en la salida) ─→ Show (fader de la línea, botones de escena)

salida: Show (escenas 0–6) → Render (WebGL2: línea, territorios, mezcla, flash, llamada, quiebre)
        cámara → Escenario (YOLO11-pose + tracker + zona ignorada + saltos) → Territorios / saltos
        llamada → Llamada (rtc | dispositivo | archivo) → Manos (MediaPipe Hands) → maracas
        → AudioMotor (Web Audio: pad, ambientes, golpes, ring, interferencia, apagón)
```

Los contratos entre módulos están en [SPEC.md](SPEC.md).
