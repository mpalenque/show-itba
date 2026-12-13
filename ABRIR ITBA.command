#!/bin/bash
# Doble clic: arranca el SHOW ITBA. Independiente del show («ABRIR VISUALES.command») y de la muestra:
# otro puerto (5190), otro perfil de Chrome. Pueden correr los tres a la vez.
#
#   ./"ABRIR ITBA.command"              normal: SALIDA a pantalla completa en el proyector (segunda
#                                       pantalla) y BOTONERA en la pantalla de la Mac
#   ./"ABRIR ITBA.command" --preparar   la primera vez: ventanas comunes, para aceptar el permiso de
#                                       la cámara en la salida (y probar la captura de la llamada)
#
# ITBA_PANTALLA=0  la salida como ventana común aunque haya proyector (después F = pantalla completa)

set -u
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
URL="http://localhost:5190"
CHROME="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
# Perfil propio: los permisos (cámara, captura) y lo guardado quedan separados del show y de la muestra.
PERFIL="$HOME/Library/Application Support/ITBA-Show-Chrome"
# La SALIDA va en OTRO Chrome (otro perfil): cuando la botonera captura la pestaña de la llamada, Chrome
# le pone la barra «Compartiendo … · Dejar de compartir» a TODAS las ventanas de su mismo Chrome, y en
# la pantalla del show esa barra no puede aparecer. En un Chrome aparte no llega nunca.
PERFIL_SALIDA="$HOME/Library/Application Support/ITBA-Salida-Chrome"
PREPARAR=0
[ "${1:-}" = "--preparar" ] && PREPARAR=1

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1

fallar() { echo "[ERROR] $1"; echo; read -r -p "Enter para cerrar..." _; exit 1; }

command -v node >/dev/null 2>&1 || fallar "Node.js no está instalado (https://nodejs.org)."
[ -x "$CHROME" ] || fallar "No encuentro Google Chrome en: $CHROME"
cd "$APP_DIR" || fallar "No pude entrar a $APP_DIR"

if [ ! -x node_modules/.bin/vite ]; then
  echo "Instalando dependencias por primera vez..."
  npm ci || fallar "No se pudieron instalar las dependencias."
fi

servidor_arriba() { curl -s -f -o /dev/null --max-time 1 "$URL/"; }

SERVIDOR=""
SOLO_BOTONERA=0
if servidor_arriba; then
  # Ya había un servidor: ¿es el del modo show? ¿ya hay una salida abierta?
  ESTADO_SALA="$(curl -s --max-time 2 "$URL/sala/estado" || true)"
  if echo "$ESTADO_SALA" | grep -q '"show":false'; then
    echo "[ATENCIÓN] El servidor que está corriendo NO es el del modo show (es npm run dev: recarga las páginas"
    echo "           al guardar archivos). Para la función, cerralo y volvé a abrir este lanzador."
  fi
  if echo "$ESTADO_SALA" | grep -Eq '"salidas":[1-9]'; then
    SOLO_BOTONERA=1
    echo "Ya hay una SALIDA conectada: abro sólo la botonera."
  fi
fi
if ! servidor_arriba; then
  echo "Iniciando el servidor del show ITBA..."
  # caffeinate: la Mac no se duerme ni apaga la pantalla mientras viva el servidor.
  # Modo show: sin recarga automática (guardar un archivo no recarga la salida en plena función).
  caffeinate -dims npm run show &
  SERVIDOR=$!
  for _ in $(seq 1 30); do servidor_arriba && break; sleep 1; done
  servidor_arriba || fallar "El servidor no respondió en $URL."
fi

IP_MAC="$(ipconfig getifaddr en0 2>/dev/null || true)"
echo
echo "[OK] Salida:    $URL/"
echo "[OK] Botonera:  $URL/control.html"
[ -n "$IP_MAC" ] && echo "     Botonera desde otro dispositivo de la red:  http://$IP_MAC:5190/control.html"
[ -n "$IP_MAC" ] && echo "     Botonera SIMPLE para el iPad:               http://$IP_MAC:5190/simple.html"
[ -n "$IP_MAC" ] && echo "     iPad para DIBUJAR (escena 6):               http://$IP_MAC:5190/ipad.html"
echo

# El proyector: la primera pantalla que NO es la de la MacBook (sirve aunque el proyector esté puesto
# como pantalla principal). Imprime "x y ancho alto xMac yMac" (xMac/yMac: dónde va la botonera).
detectar_proyector() {
  /usr/bin/osascript -l JavaScript 2>/dev/null <<'JXA'
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
const pantallas = $.NSScreen.screens;
const principal = pantallas.objectAtIndex(0).frame;
const arriba = f => Math.round(principal.size.height - (f.origin.y + f.size.height));
let proyector = null, mac = null;
for (let i = 0; i < pantallas.count; i++) {
  const s = pantallas.objectAtIndex(i);
  const integrada = $.CGDisplayIsBuiltin(ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber')));
  if (integrada) mac = mac || s.frame; else proyector = proyector || s.frame;
}
let salida = '';
if (pantallas.count > 1 && proyector) {
  const m = mac || principal;
  salida = [Math.round(proyector.origin.x), arriba(proyector), Math.round(proyector.size.width), Math.round(proyector.size.height),
    Math.round(m.origin.x) + 40, arriba(m) + 40].join(' ');
}
salida;
JXA
}

COMUNES=(
  --no-first-run --no-default-browser-check
  # El audio de la salida arranca sin que nadie haga click en ella (está en el proyector).
  --autoplay-policy=no-user-gesture-required
  # Que Chrome no frene la salida ni la botonera aunque queden tapadas.
  --disable-backgrounding-occluded-windows --disable-renderer-backgrounding
  --disable-background-timer-throttling
)
OPCIONES=("--user-data-dir=$PERFIL" "${COMUNES[@]}")
OPCIONES_SALIDA=("--user-data-dir=$PERFIL_SALIDA" "${COMUNES[@]}")

# Los permisos de la salida (cámara, micrófono, MIDI) quedan dados de entrada en su perfil: en pantalla
# completa en el proyector no hay quién acepte un cartel. Sólo con ese Chrome cerrado (al cerrarse
# reescribe el archivo).
sembrar_permisos() {
  pgrep -f -- "--user-data-dir=$PERFIL_SALIDA" >/dev/null 2>&1 && return 0
  PERFIL_SALIDA="$PERFIL_SALIDA" ORIGEN="$URL" node -e '
    const fs = require("fs"), path = require("path");
    const dir = path.join(process.env.PERFIL_SALIDA, "Default"), f = path.join(dir, "Preferences");
    fs.mkdirSync(dir, { recursive: true });
    let p = {};
    try { p = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
    const ex = (((p.profile ??= {}).content_settings ??= {}).exceptions ??= {});
    const clave = process.env.ORIGEN + ",*";
    for (const k of ["media_stream_camera", "media_stream_mic", "midi", "midi_sysex"]) (ex[k] ??= {})[clave] = { last_modified: "13441668242919664", setting: 1 };
    fs.writeFileSync(f, JSON.stringify(p));
  ' || echo "[ATENCIÓN] No pude dejar dados los permisos de la salida (cámara, MIDI): si la salida los pide, aceptalos."
}

read -r POS_X POS_Y ANCHO_P ALTO_P MAC_X MAC_Y <<<"$(detectar_proyector)"
if [ "$SOLO_BOTONERA" = 1 ]; then
  :
elif [ "$PREPARAR" = 0 ] && [[ "${POS_X:-}" =~ ^-?[0-9]+$ ]] && [ "${ITBA_PANTALLA:-1}" != 0 ]; then
  echo "Salida a pantalla completa en el proyector (esquina $POS_X,${POS_Y:-0}), en su propio Chrome."
  sembrar_permisos
  "$CHROME" "${OPCIONES_SALIDA[@]}" "--app=$URL/?limpio" "--window-position=$POS_X,${POS_Y:-0}" \
    "--window-size=${ANCHO_P:-1920},${ALTO_P:-1080}" --start-fullscreen >/dev/null 2>&1 &
else
  if [ "$PREPARAR" = 1 ]; then
    echo "Modo preparación: la salida en una ventana común (su Chrome ya tiene dados cámara y MIDI)."
    echo "Si macOS pregunta por la cámara o la grabación de pantalla, aceptá."
  else
    echo "[ATENCIÓN] No detecté un proyector en Escritorio extendido: la salida se abre en ESTA pantalla."
    echo "           Activá Escritorio extendido (no Duplicar) y volvé a abrir el lanzador, o tocá F en la salida."
  fi
  sembrar_permisos
  "$CHROME" "${OPCIONES_SALIDA[@]}" --new-window "$URL/" >/dev/null 2>&1 &
fi
sleep 2
# La botonera, en la pantalla de la Mac, en el Chrome de siempre (ahí también va la llamada: VDO.Ninja o
# Meet, en otra ventana de ESTE Chrome, para poder capturarla).
"$CHROME" "${OPCIONES[@]}" "--app=$URL/control.html" "--window-position=${MAC_X:-40},${MAC_Y:-40}" --window-size=1440,900 >/dev/null 2>&1 &

if [ -n "$SERVIDOR" ]; then
  echo "ESTA VENTANA ES EL SERVIDOR: no cerrarla durante el show. Ctrl+C para apagarlo."
  wait "$SERVIDOR"
fi
