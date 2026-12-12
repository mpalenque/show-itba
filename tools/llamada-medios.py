"""Videos de prueba para Manos (shaker): una mano sobre un fondo tipo videollamada.

    python -I tools/llamada-medios.py   (con opencv + numpy; ffmpeg en /opt/homebrew/bin)

Arma la mano con la foto de muestra de MediaPipe (pruebas/medios/llamada-manos-fuente.jpg, la mano
derecha sobre fondo blanco), le agrega antebrazo y manga, y la mueve sobre una "habitación" con una
persona difusa atrás. Cada cuadro promedia sub-cuadros (desenfoque de movimiento de una webcam a
1/60 s), suma ruido de sensor y se comprime en H.264 (yuv420p) como una llamada.

Escribe en pruebas/medios/:
  llamada-mano.mp4 / .json    quieta 2 s · sacude de lado a lado (4 cambios/s) · lento · arriba-abajo · vuelve
  llamada-ritmos.mp4 / .json  sacudidas a 2, 3, 6 y 8 cambios/s, gesticular lento, diagonal

El JSON tiene la verdad: los tiempos (s del video) de cada cambio de sentido y la velocidad pico
del trazo anterior, en "tamaños de mano por segundo" (tam = muñeca → nudillo medio).
"""
import json
import math
import os
import subprocess
import sys

import cv2
import numpy as np

AQUI = os.path.dirname(os.path.abspath(__file__))
MEDIOS = os.path.join(AQUI, '..', 'pruebas', 'medios')
FFMPEG = '/opt/homebrew/bin/ffmpeg'
W, H, FPS = 1280, 720, 30
SUB = 5                 # sub-cuadros por cuadro (desenfoque de movimiento)
EXPOSICION = 1 / 60     # s
# Tamaño de la mano en el video = muñeca → nudillo medio SEGÚN MEDIAPIPE (landmarks 0 → 9), px. Así
# las velocidades de la verdad están en las mismas unidades que mide Manos (tam/s). 118 px (0.16 del
# alto) es una mano mostrada a la cámara en una llamada; bastante más chica, el detector de palmas de
# MediaPipe (que ve el cuadro entero achicado a 192 px) no la encuentra si está quieta.
TAM_PX = 118
P0 = (0.64 * W, 0.50 * H)  # dónde está el centro de la mano en reposo

# Landmarks de MediaPipe en la foto recortada (x desde 360), medidos con pruebas/llamada-sonda.html:
# muñeca (0) y nudillos índice (5), medio (9) y meñique (17).
MUNECA = np.array([222.0, 327.0])
NUDILLO_MEDIO = np.array([184.0, 208.0])
NUDILLOS = [np.array([137.0, 216.0]), NUDILLO_MEDIO, np.array([254.0, 220.0])]


# ── La mano ─────────────────────────────────────────────────────────────────────────────────────

def sprite_brazo():
    """RGBA del brazo (mano + antebrazo + manga) y el centro de la mano en sus coordenadas."""
    img = cv2.imread(os.path.join(MEDIOS, 'llamada-manos-fuente.jpg'))
    crop = img[:, 360:720].astype(np.float32)
    b, g, r = crop[..., 0], crop[..., 1], crop[..., 2]
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    mano = (~((mn > 215) & ((mx - mn) < 30))).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(mano, 8)
    k = 1 + int(np.argmax(stats[1:, 4]))
    m = (lab == k).astype(np.uint8) * 255
    hh, ww = m.shape
    largo = 900  # antebrazo + manga, en px de la foto
    alto_total = hh + largo
    ancho_total = ww + 160
    rgb = np.zeros((alto_total, ancho_total, 3), np.float32)
    a = np.zeros((alto_total, ancho_total), np.float32)
    rgb[:hh, :ww] = crop
    a[:hh, :ww] = m / 255.0
    # Antebrazo: sigue la muñeca hacia abajo (algo inclinado a la derecha y ensanchándose) con el
    # color de las últimas filas de la foto, y una manga azul oscura más abajo.
    fila = m[-1] > 0
    xs = np.nonzero(fila)[0]
    x0, x1 = float(xs.min()), float(xs.max())
    ult = crop[-6:].mean(axis=0)  # color de la muñeca por columna
    manga_desde = 70
    rng = np.random.default_rng(3)
    tela = rng.normal(0, 6, (alto_total, ancho_total)).astype(np.float32)
    tela = cv2.GaussianBlur(tela, (0, 0), 1.2)
    for j in range(largo):
        y = hh + j
        d = j / largo
        cx0 = x0 + 0.30 * j - 4 * math.sqrt(j)
        cx1 = x1 + 0.42 * j + 4 * math.sqrt(j)
        if j >= manga_desde:
            cx0 -= 14
            cx1 += 14
        i0, i1 = int(max(0, cx0)), int(min(ancho_total - 1, cx1))
        if i1 <= i0:
            continue
        cols = np.arange(i0, i1 + 1)
        u = (cols - cx0) / max(1.0, cx1 - cx0)
        if j < manga_desde:
            src = np.clip(x0 + u * (x1 - x0), 0, ww - 1).astype(int)
            col = ult[src] * (1.0 - 0.25 * d)
        else:
            base = np.array([70, 48, 38], np.float32)  # BGR: azul marino
            luz = 0.75 + 0.5 * np.exp(-((u - 0.35) / 0.25) ** 2)
            col = base[None, :] * luz[:, None] + tela[y, cols][:, None]
        rgb[y, cols] = col
        borde = np.clip(np.minimum(u, 1 - u) * (cx1 - cx0) / 2.0, 0, 1)
        a[y, cols] = borde
    a = cv2.GaussianBlur(a, (0, 0), 0.8)
    centro = (MUNECA + sum(NUDILLOS)) / 4.0
    tam_foto = float(np.linalg.norm(MUNECA - NUDILLO_MEDIO))
    return rgb, a, centro, tam_foto


# ── El fondo (una habitación con alguien atrás, desenfocada) ─────────────────────────────────

def fondo():
    f = np.zeros((H, W, 3), np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    pared = np.array([150, 168, 186], np.float32)  # BGR beige cálido
    f[:] = pared * (0.85 + 0.25 * (1 - yy / H))[..., None]
    # ventana con luz a la izquierda
    cv2.rectangle(f, (60, 80), (330, 430), (235, 240, 245), -1)
    cv2.rectangle(f, (60, 80), (330, 430), (120, 130, 140), 8)
    cv2.line(f, (195, 80), (195, 430), (120, 130, 140), 6)
    # estante con libros a la derecha
    cv2.rectangle(f, (900, 150), (1250, 165), (60, 80, 100), -1)
    rng = np.random.default_rng(7)
    x = 910
    while x < 1240:
        w = int(rng.integers(14, 30))
        h = int(rng.integers(60, 110))
        c = tuple(int(v) for v in rng.integers(40, 200, 3))
        cv2.rectangle(f, (x, 150 - h), (x + w, 150), c, -1)
        x += w + 2
    # planta
    for _ in range(40):
        cx, cy = int(rng.normal(1150, 40)), int(rng.normal(520, 60))
        cv2.ellipse(f, (cx, cy), (int(rng.integers(15, 35)), int(rng.integers(6, 12))),
                    float(rng.uniform(0, 180)), 0, 360, (60, 120 + int(rng.integers(0, 40)), 50), -1)
    cv2.rectangle(f, (1100, 590), (1200, 720), (70, 90, 150), -1)
    # persona atrás (cabeza y hombros, sin cara: sólo volúmenes)
    cv2.ellipse(f, (560, 760), (300, 230), 0, 180, 360, (90, 70, 60), -1)      # hombros
    cv2.rectangle(f, (525, 430), (595, 560), (120, 150, 190), -1)              # cuello
    cv2.ellipse(f, (560, 330), (118, 150), 0, 0, 360, (40, 45, 60), -1)        # pelo
    cv2.ellipse(f, (560, 360), (98, 128), 0, 0, 360, (130, 160, 205), -1)      # cara
    f = cv2.GaussianBlur(f, (0, 0), 5.0)
    # viñeta suave de webcam
    r = np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2)
    f *= (1.0 - 0.18 * r ** 2)[..., None]
    return f


# ── Trayectorias (en tamaños de mano, relativas a P0) ──────────────────────────────────────────

def armar(segmentos, dt=1e-3):
    """Lista de segmentos → (t, pos[N,2]) muestreado fino, y la descripción de cada tramo."""
    t_all, p_all, tramos = [], [], []
    pos = np.zeros(2)
    t0 = 0.0
    for seg in segmentos:
        tipo = seg[0]
        if tipo == 'quieta':
            dur = seg[1]
            ts = np.arange(0, dur, dt)
            ps = np.repeat(pos[None], len(ts), 0)
            nombre = seg[2] if len(seg) > 2 else 'quieta'
        elif tipo == 'sacudir':
            _, dur_obj, f, A, eje, nombre = seg
            n = round(2 * f * dur_obj - 0.5)
            dur = (n + 0.5) / (2 * f)  # termina en un extremo (velocidad 0)
            ts = np.arange(0, dur, dt)
            e = np.array(eje, float)
            e /= np.linalg.norm(e)
            ps = pos[None] + A * np.sin(2 * np.pi * f * ts)[:, None] * e[None]
        elif tipo == 'ir':
            _, dur, dest, nombre = seg
            ts = np.arange(0, dur, dt)
            s = 0.5 - 0.5 * np.cos(np.pi * ts / dur)
            ps = pos[None] + (np.array(dest, float) - pos)[None] * s[:, None]
        elif tipo == 'gesticular':
            _, dur, amp, semilla, nombre = seg
            rng = np.random.default_rng(semilla)
            ts = np.arange(0, dur, dt)
            ventana = np.sin(np.pi * ts / dur) ** 2
            d = np.zeros((len(ts), 2))
            for _ in range(4):
                fr = rng.uniform(0.25, 0.7)
                fase = rng.uniform(0, 2 * np.pi)
                ang = rng.uniform(0, 2 * np.pi)
                d += np.sin(2 * np.pi * fr * ts + fase)[:, None] * np.array([math.cos(ang), math.sin(ang)])[None]
            d *= ventana[:, None]
            v = np.linalg.norm(np.gradient(d, dt, axis=0), axis=1)
            d *= amp / max(1e-6, v.max())  # amp = velocidad pico (tam/s)
            ps = pos[None] + d
        else:
            raise ValueError(tipo)
        t_all.append(t0 + ts)
        p_all.append(ps)
        tramos.append({'nombre': nombre, 'tipo': tipo, 'desde': round(t0, 4), 'hasta': round(t0 + dur, 4)})
        pos = ps[-1].copy() if len(ps) else pos
        t0 += dur
    return np.concatenate(t_all), np.concatenate(p_all), tramos, t0


def temblor(t):
    """La mano nunca está quieta del todo: deriva lenta + temblor fisiológico, en px."""
    x = 1.2 * np.sin(2 * np.pi * 0.31 * t) + 0.5 * np.sin(2 * np.pi * 0.77 * t + 1) + 0.25 * np.sin(2 * np.pi * 9.3 * t)
    y = 1.0 * np.sin(2 * np.pi * 0.23 * t + 2) + 0.4 * np.sin(2 * np.pi * 0.91 * t) + 0.25 * np.sin(2 * np.pi * 8.7 * t + 0.5)
    return np.stack([x, y], -1)


def verdad(t, p, tramos):
    """Cambios de sentido de la trayectoria (sin el temblor): la velocidad apunta contra la dirección
    del pico del trazo anterior. Andar casi quieto (< 0.3 tam/s) más de 0.15 s termina el trazo: lo
    que venga después es un movimiento nuevo, no un cambio de sentido del anterior."""
    dt = t[1] - t[0]
    v = np.gradient(p, dt, axis=0)  # tam/s
    rap = np.linalg.norm(v, axis=1)

    def tramo(tt):
        for tr in tramos:
            if tr['desde'] <= tt < tr['hasta']:
                return tr['nombre']
        return tramos[-1]['nombre']

    cambios = []
    dire, pico, quieto = None, 0.0, 0.0
    for k in range(len(t)):
        if rap[k] < 0.3:
            quieto += dt
            if quieto > 0.15:
                dire, pico = None, 0.0
            continue
        quieto = 0.0
        u = v[k] / rap[k]
        if dire is None:
            dire, pico = u, rap[k]
        elif v[k] @ dire < 0:
            cambios.append({'t': round(float(t[k]), 4), 'tramo': tramo(t[k]), 'picoPrevio': round(float(pico), 2)})
            dire, pico = u, rap[k]
        elif rap[k] > pico:
            dire, pico = u, rap[k]
    return cambios


# ── Render ──────────────────────────────────────────────────────────────────────────────────────

def render(nombre, segmentos, extra_tramos_info=''):
    rgb_b, a_b, centro_foto, tam_foto = sprite_brazo()
    escala = TAM_PX / tam_foto
    t, p, tramos, dur = armar(segmentos)
    total = int(round(dur * FPS))
    bg = fondo()
    rng = np.random.default_rng(11)
    dt = t[1] - t[0]

    def pose(tt):
        """Matriz afín foto → video para el instante tt (s)."""
        i = min(len(p) - 1, max(0, int(round(tt / dt))))
        d = p[i] * TAM_PX + temblor(np.array([tt]))[0]
        ang = -0.10 * p[i][0]  # gira un poco alrededor del codo al ir de lado a lado
        c, s = math.cos(ang) * escala, math.sin(ang) * escala
        # centro de la mano (foto) → P0 + d
        tx = P0[0] + d[0] - (c * centro_foto[0] - s * centro_foto[1])
        ty = P0[1] + d[1] - (s * centro_foto[0] + c * centro_foto[1])
        return np.array([[c, -s, tx], [s, c, ty]], np.float32)

    ruta = os.path.join(MEDIOS, nombre + '.mp4')
    cmd = [FFMPEG, '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}', '-r', str(FPS),
           '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-g', '30',
           '-movflags', '+faststart', ruta]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    premult = rgb_b * a_b[..., None]
    for k in range(total):
        acc = np.zeros((H, W, 3), np.float32)
        for j in range(SUB):
            tt = k / FPS + (j / max(1, SUB - 1) - 0.5) * EXPOSICION
            M = pose(max(0.0, tt))
            col = cv2.warpAffine(premult, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
            al = cv2.warpAffine(a_b, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
            acc += bg * (1 - al[..., None]) + col
        cuadro = acc / SUB + rng.normal(0, 2.2, (H, W, 3)).astype(np.float32)
        proc.stdin.write(np.clip(cuadro, 0, 255).astype(np.uint8).tobytes())
    proc.stdin.close()
    proc.wait()
    # Verdad (en t del video). Posición del centro (para referencia) en norm del video.
    cambios = verdad(t, p, tramos)
    info = {
        'video': f'pruebas/medios/{nombre}.mp4', 'ancho': W, 'alto': H, 'fps': FPS, 'duracion': round(total / FPS, 4),
        'tamPx': TAM_PX, 'tamNormAlto': round(TAM_PX / H, 4), 'reposo': [round(P0[0] / W, 4), round(P0[1] / H, 4)],
        'tramos': tramos, 'cambios': cambios, 'nota': extra_tramos_info,
    }
    with open(os.path.join(MEDIOS, nombre + '.json'), 'w') as fh:
        json.dump(info, fh, indent=1, ensure_ascii=False)
    print(nombre, f'{total} cuadros', f'{len(cambios)} cambios de sentido')
    for tr in tramos:
        n = sum(1 for c in cambios if c['tramo'] == tr['nombre'])
        picos = [c['picoPrevio'] for c in cambios if c['tramo'] == tr['nombre']]
        print(f"  {tr['nombre']:>22}  {tr['desde']:6.3f}–{tr['hasta']:6.3f}  cambios={n:2d}  picos={picos[:3]}…")


MANO = [
    ('quieta', 2.0, 'quieta'),
    ('sacudir', 2.9, 2.0, 0.75, (1, 0), 'lado-a-lado'),       # 4 cambios/s, pico ≈ 9.4 tam/s
    ('quieta', 0.375, 'pausa1'),
    ('ir', 0.7, (-1.05, 0.0), 'lenta'),                        # sigue lento hacia la izquierda
    ('ir', 1.05, (0.0, 0.0), 'lenta'),                         # y vuelve, lento (pico ≈ 1.6 tam/s)
    ('sacudir', 1.9, 2.5, 0.6, (0, 1), 'arriba-abajo'),        # 5 cambios/s, pico ≈ 9.4 tam/s
    ('quieta', 0.3, 'pausa2'),
    ('ir', 0.7, (0.0, 0.0), 'vuelve'),
    ('quieta', 0.1, 'quieta-fin'),
]

RITMOS = [
    ('quieta', 1.0, 'quieta'),
    ('sacudir', 2.0, 1.0, 1.0, (1, 0), 'c2-por-s'),            # 2 cambios/s, amplio (pico 6.3 tam/s)
    ('quieta', 0.4, 'p1'),
    ('ir', 0.5, (0.0, 0.0), 'centrar1'),
    ('sacudir', 2.0, 1.5, 0.7, (1, 0), 'c3-por-s'),            # 3 cambios/s (pico 6.6)
    ('quieta', 0.4, 'p2'),
    ('ir', 0.5, (0.0, 0.0), 'centrar2'),
    ('sacudir', 2.0, 3.0, 0.25, (1, 0.15), 'c6-por-s'),        # 6 cambios/s, corto (pico 4.7)
    ('quieta', 0.4, 'p3'),
    ('ir', 0.4, (0.0, 0.0), 'centrar3'),
    ('sacudir', 2.0, 4.0, 0.18, (0.2, 1), 'c8-por-s'),         # 8 cambios/s, muy corto (pico 4.5)
    ('quieta', 0.4, 'p4'),
    ('ir', 0.4, (0.0, 0.0), 'centrar4'),
    ('gesticular', 3.0, 1.4, 5, 'gesticular'),                 # gestos lentos (≤ 1.4 tam/s): 0 golpes
    ('sacudir', 2.0, 2.0, 0.28, (1, 0), 'suave-por-s'),        # sacudida suave: 4 cambios/s, pico 3.5
    ('quieta', 0.4, 'p5'),
    ('ir', 0.4, (0.0, 0.0), 'centrar5'),
    ('sacudir', 2.6, 0.6, 0.6, (1, 0), 'saludo-lento'),        # saludo lento: cambios a 2.3 tam/s, no suenan
    ('quieta', 0.4, 'p6'),
    ('ir', 0.5, (0.0, 0.0), 'centrar6'),
    ('sacudir', 1.5, 2.0, 0.55, (1, -1), 'diagonal'),          # 4 cambios/s en diagonal (pico 6.9)
    ('quieta', 0.4, 'p7'),
    ('ir', 0.6, (0.0, 0.0), 'centrar7'),
    ('quieta', 0.3, 'quieta-fin'),
]

if __name__ == '__main__':
    cuales = sys.argv[1:] or ['mano', 'ritmos']
    if 'mano' in cuales:
        render('llamada-mano', MANO)
    if 'ritmos' in cuales:
        render('llamada-ritmos', RITMOS)
