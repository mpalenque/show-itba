#!/usr/bin/env python3
# Videos de prueba para la visión del escenario (src/vision/Escenario.js): escenas sintéticas a
# 1280×720 y 30 fps que Chrome usa como cámara falsa (.y4m, tools/cdp.mjs abrirChrome({ camara })).
#
#   python tools/escenario-medios.py            → tools/medios/{caminata,saltos,llamada,cruce,pantalla}.y4m + .json
#   python tools/escenario-medios.py --solo saltos --vista   (además una hoja de contacto PNG)
#
# 'cruce' y 'pantalla' (la escaleta v3) son más realistas y más chicos (960×540, para que entren en
# ~1 GB): la cámara mira a la PANTALLA LED en un cuarto oscuro, con los performers delante; la pantalla
# muestra contenido de colores que se mueve y cambia de brillo de golpe (flashes de los saltos,
# negros, blancos), y la cámara compensa con su exposición automática (todo el cuadro sube y baja).
#
# Se corre con el Python del venv de pruebas (opencv, numpy, ultralytics). Las personas salen de
# ultralytics/assets/bus.jpg recortadas con YOLO11-seg (máscara, no rectángulo: así el detector ve una
# persona sobre el fondo nuevo y no una "foto pegada"). Los recortes se guardan en tools/medios/ y la
# próxima vez no hace falta el modelo de segmentación.
#
# Cada cuadro lleva en la esquina superior derecha su número en binario (16 bits, bloques de 14 px,
# sólo luma): la página de prueba lo lee para saber qué cuadro del archivo está viendo aunque Chrome
# repita el archivo en bucle o saltee cuadros. Con eso se mide la latencia de los saltos contra la
# verdad del JSON.
import argparse
import json
import math
import os
import sys

import cv2
import numpy as np

W, H, FPS = 1280, 720, 30
AQUI = os.path.dirname(os.path.abspath(__file__))
MEDIOS = os.path.join(AQUI, 'medios')
# Carpeta del entorno de pruebas con ultralytics (python -m venv <ITBA_YOLO>/venv && pip install
# ultralytics opencv-python). Se indica con la variable ITBA_YOLO.
VENV = os.environ.get('ITBA_YOLO', os.path.join(AQUI, '..', '.yolo'))
ASSETS = os.path.join(VENV, 'venv/lib/python3.12/site-packages/ultralytics/assets')

# Código de cuadro: 16 bits, de más a menos significativo, en la esquina superior derecha. Las medidas
# son las de 1280×720; en otro tamaño se escalan (la página de prueba lee en proporción al ancho).
BITS, BLOQUE, CODIGO_Y = 16, 14, 4
CODIGO_X = 1280 - 8 - BITS * BLOQUE


def tamano(w, h):
    """Cambia el tamaño de los cuadros de lo que se genere después (W, H son globales del módulo)."""
    global W, H
    W, H = w, h


# ── Recortes de personas ──────────────────────────────────────────────────────────────────────────

def recortes(seg_modelo):
    """Devuelve {'A': rgba, 'B': rgba, 'C': rgba} (C = Zidane, medio cuerpo, para la 'llamada')."""
    rutas = {k: os.path.join(MEDIOS, f'persona_{k.lower()}.png') for k in 'ABC'}
    if all(os.path.exists(r) for r in rutas.values()):
        return {k: cv2.imread(r, cv2.IMREAD_UNCHANGED) for k, r in rutas.items()}
    from ultralytics import YOLO
    modelo = YOLO(seg_modelo)

    def personas(ruta):
        img = cv2.imread(ruta)
        r = modelo(img, verbose=False, retina_masks=True)[0]
        out = []
        for caja, cls, mask in zip(r.boxes.xyxy.cpu().numpy(), r.boxes.cls.cpu().numpy(), r.masks.data.cpu().numpy()):
            if int(cls) != 0:
                continue
            out.append((caja, mask))
        return img, out

    def recortar(img, mask):
        m = (mask > 0.5).astype(np.uint8) * 255
        # Borde suave (1–2 px) para que no quede un serrucho.
        m = cv2.GaussianBlur(m, (3, 3), 0)
        ys, xs = np.nonzero(m > 20)
        y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        rgba = np.dstack([img[y0:y1, x0:x1], m[y0:y1, x0:x1]])
        return rgba

    bus, ps = personas(os.path.join(ASSETS, 'bus.jpg'))
    # A = el del saco beige (caja x0 ≈ 49), B = el del saco negro (x0 ≈ 222): los dos de cuerpo entero.
    a = min(ps, key=lambda p: abs(p[0][0] - 49))
    b = min(ps, key=lambda p: abs(p[0][0] - 222))
    zid, pz = personas(os.path.join(ASSETS, 'zidane.jpg'))
    c = max(pz, key=lambda p: (p[0][2] - p[0][0]) * (p[0][3] - p[0][1]))
    res = {'A': recortar(bus, a[1]), 'B': recortar(bus, b[1]), 'C': recortar(zid, c[1])}
    os.makedirs(MEDIOS, exist_ok=True)
    for k, r in rutas.items():
        cv2.imwrite(r, res[k])
    return res


# ── Fondo: la pantalla detrás (visuales que se mueven y cambian la luz) + el piso ──────────────────

class Fondo:
    def __init__(self, semilla=7):
        rng = np.random.default_rng(semilla)
        self.grano = (rng.standard_normal((H, W)) * 5).astype(np.float32)
        self.textura = cv2.resize(rng.standard_normal((45, 80)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
        yy, xx = np.mgrid[0:90, 0:160].astype(np.float32)
        self.xx, self.yy = xx / 160, yy / 90
        self.piso_y = int(0.80 * H)

    def cuadro(self, t):
        xx, yy = self.xx, self.yy
        # Visual de la pantalla: manchas de color que derivan (tipo "fuego/agua" del show) a baja
        # resolución, agrandadas: barato y suave.
        a = np.sin(6 * xx + 0.7 * t) + np.sin(5 * yy - 0.5 * t + 2 * np.sin(3 * xx + 0.3 * t))
        b = np.sin(4 * (xx + yy) - 0.9 * t) + np.cos(7 * yy + 0.4 * t)
        r = 0.45 + 0.25 * np.tanh(a)
        g = 0.25 + 0.15 * np.tanh(b)
        bl = 0.35 + 0.25 * np.tanh(a - b)
        img = np.dstack([bl, g, r]).astype(np.float32)  # BGR
        img = cv2.resize(img, (W, H), interpolation=cv2.INTER_LINEAR)
        # Luz que cambia: respiración lenta + un destello cada ~4 s (como un golpe del show).
        luz = 0.75 + 0.2 * math.sin(0.8 * t) + 0.35 * math.exp(-((t % 4.1) / 0.12))
        img *= luz
        # Una línea vertical blanca que barre la pantalla (la "costura" del show).
        xl = int(((t * 0.13) % 1.2 - 0.1) * W)
        if 0 <= xl < W:
            x0, x1 = max(0, xl - 3), min(W, xl + 3)
            img[: self.piso_y, x0:x1] = 1.6
        img = img * 255 + self.textura[..., None] * 6
        # Piso del escenario: gris oscuro con degradé y algo del reflejo de la pantalla.
        piso = img[self.piso_y:].copy()
        grad = np.linspace(0.35, 0.18, H - self.piso_y, dtype=np.float32)[:, None, None]
        img[self.piso_y:] = 40 + piso[::-1][: H - self.piso_y] * 0.25 * grad + 30 * grad
        img[self.piso_y - 2: self.piso_y + 2] *= 0.6
        img += self.grano[..., None]
        return img


def pegar(img, rgba, cx, pies, alto, escala_y=1.0, espejo=False, luz=1.0, rim=None, recorte=None):
    """Pega una persona (rgba) con los pies en (cx, pies) [px] y alto `alto` [px]. Devuelve la caja
    (norm de W×H) del rectángulo pegado; en las escenas v3 (rim o recorte dados), la de lo que quedó a
    la vista (lo que tiene alfa), o None.
    espejo: la da vuelta (mira para el otro lado) · luz: multiplica sus colores (la luz de frente del
    escenario) · rim: BGR que se le suma (la luz de la pantalla que tiene detrás) · recorte: (x0, y0,
    x1, y1) px fuera de los cuales no se pega (la ventana de la llamada)."""
    h0, w0 = rgba.shape[:2]
    s = alto / h0
    w = max(1, int(round(w0 * s)))
    h = max(1, int(round(h0 * s * escala_y)))
    spr = cv2.resize(rgba, (w, h), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR)
    if espejo:
        spr = spr[:, ::-1]
    x0 = int(round(cx - w / 2))
    y1 = int(round(pies))
    y0 = y1 - h
    lx0, ly0, lx1, ly1 = recorte if recorte else (0, 0, W, H)
    ix0, iy0, ix1, iy1 = max(lx0, x0), max(ly0, y0), min(lx1, x0 + w), min(ly1, y1)
    if ix1 <= ix0 or iy1 <= iy0:
        return None
    sp = spr[iy0 - y0: iy1 - y0, ix0 - x0: ix1 - x0].astype(np.float32)
    al = sp[..., 3:4] / 255
    col = sp[..., :3] * luz if luz != 1.0 else sp[..., :3]
    if rim is not None:
        col = col + np.asarray(rim, np.float32)
    img[iy0:iy1, ix0:ix1] = img[iy0:iy1, ix0:ix1] * (1 - al) + col * al
    if rim is None and recorte is None:
        # Como siempre (los .json de caminata/saltos/llamada se generaron así).
        return [ix0 / W, iy0 / H, ix1 / W, iy1 / H]
    ys, xs = np.nonzero(al[..., 0] > 0.3)
    if not len(xs):
        return None
    return [(ix0 + xs.min()) / W, (iy0 + ys.min()) / H, (ix0 + xs.max() + 1) / W, (iy0 + ys.max() + 1) / H]


def sombra(img, cx, pies_piso, ancho, elevacion_px):
    """Sombra en el piso (se achica y aclara cuando la persona está en el aire)."""
    k = max(0.25, 1 - elevacion_px / 120)
    capa = np.zeros((H, W), np.float32)
    cv2.ellipse(capa, (int(cx), int(pies_piso + 3)), (max(2, int(ancho * 0.42 * k)), max(2, int(ancho * 0.07 * k))),
                0, 0, 360, 1.0, -1, lineType=cv2.LINE_AA)
    capa = cv2.GaussianBlur(capa, (0, 0), 6) * 0.55 * k
    img *= (1 - capa[..., None])


def codigo(img, n):
    k, kh = W / 1280, H / 720
    cv2.rectangle(img, (int((CODIGO_X - 4) * k), int((CODIGO_Y - 3) * kh)), (W - 4, int(round((CODIGO_Y + BLOQUE + 3) * kh))), (0, 0, 0), -1)
    y0, y1 = int(round(CODIGO_Y * kh)), int(round((CODIGO_Y + BLOQUE) * kh))
    for i in range(BITS):
        if (n >> (BITS - 1 - i)) & 1:
            x = CODIGO_X + i * BLOQUE
            img[y0:y1, int(round((x + 1) * k)): int(round((x + BLOQUE - 1) * k))] = 255


class Y4M:
    def __init__(self, ruta):
        self.f = open(ruta, 'wb')
        self.f.write(f'YUV4MPEG2 W{W} H{H} F{FPS}:1 Ip A1:1 C420jpeg\n'.encode())
        self.n = 0

    def cuadro(self, img):
        bgr = np.clip(img, 0, 255).astype(np.uint8)
        self.f.write(b'FRAME\n')
        self.f.write(cv2.cvtColor(bgr, cv2.COLOR_BGR2YUV_I420).tobytes())
        self.n += 1

    def cerrar(self):
        self.f.close()


def suave(u):
    u = min(1.0, max(0.0, u))
    return u * u * (3 - 2 * u)


# ── Escena (a): caminata ──────────────────────────────────────────────────────────────────────────
#  0–1 s escenario vacío · 1–7 s A entra por la izquierda y camina hasta x≈0.80 (rebote ±1.5 % del
#  alto de la imagen, 2 pasos/s) · A queda quieta · 8.5–14.5 s B (más cerca de la cámara: más grande
#  y con los pies más abajo) cruza de izquierda a derecha y pasa POR DELANTE de A · 14.5–16 s sólo A.

def caminata(p, vista):
    tamano(1280, 720)
    fondo = Fondo(3)
    dur = 16.0
    n = int(dur * FPS)
    sal = Y4M(os.path.join(MEDIOS, 'caminata.y4m'))
    verdad = {'video': 'caminata.y4m', 'fps': FPS, 'cuadros': n, 'ancho': W, 'alto': H,
              'descripcion': 'A camina de izq a der (1-7 s) y queda en x=0.80; B cruza por delante (8.5-14.5 s). Cero saltos.',
              'saltos': [], 'personas': []}
    hojas = []
    altoA, altoB = 0.60 * H, 0.66 * H
    piesA, piesB = 0.89 * H, 0.94 * H
    for i in range(n):
        t = i / FPS
        img = fondo.cuadro(t)
        reg = {'cuadro': i, 't': round(t, 4)}
        # A
        if t >= 1.0:
            u = (t - 1.0) / 6.0
            xa = -0.08 + 0.88 * min(1.0, u)
            camina = u < 1
            rebote = 0.015 * H * math.sin(2 * math.pi * 2.0 * t) if camina else 0.002 * H * math.sin(2 * math.pi * 0.3 * t)
        else:
            xa, rebote, camina = None, 0, False
        # B (delante de A: se pega después)
        if 8.5 <= t <= 14.5:
            ub = (t - 8.5) / 6.0
            xb = -0.10 + 1.22 * ub
            rebB = 0.015 * H * math.sin(2 * math.pi * 2.1 * t + 1.0)
        else:
            xb = None
        if xa is not None:
            sombra(img, xa * W, piesA, altoA * 0.38, max(0, -rebote))
            caja = pegar(img, p['A'], xa * W, piesA - rebote, altoA)
            if caja:
                reg['A'] = {'x': round(xa, 4), 'pies': round((piesA - rebote) / H, 4), 'caja': [round(c, 4) for c in caja], 'camina': camina}
        if xb is not None:
            sombra(img, xb * W, piesB, altoB * 0.30, max(0, -rebB))
            caja = pegar(img, p['B'], xb * W, piesB - rebB, altoB)
            if caja:
                reg['B'] = {'x': round(xb, 4), 'pies': round((piesB - rebB) / H, 4), 'caja': [round(c, 4) for c in caja], 'camina': True}
        codigo(img, i)
        sal.cuadro(img)
        verdad['personas'].append(reg)
        if vista and i % 45 == 0:
            hojas.append(cv2.resize(np.clip(img, 0, 255).astype(np.uint8), (320, 180)))
    sal.cerrar()
    escribir_json('caminata.json', verdad)
    if vista:
        hoja('caminata', hojas)
    return sal.n


# ── Escena (b): saltos ────────────────────────────────────────────────────────────────────────────
#  A parada en x≈0.25, B en x≈0.75. Saltan alternadas con pausas. Cada salto: agachada previa
#  (0.25 s, el cuerpo baja ~6 % sin mover los pies), vuelo parabólico de ~0.45 s (altura 12–18 % del
#  alto del cuerpo: eso es lo que da la física para 0.45 s en el aire), y una agachada corta al caer.
#  Hay un salto simultáneo y dos seguidos de la misma persona (para el enfriamiento).

SALTOS = [
    # (persona, t de despegue [s], altura [fracción del alto del cuerpo], tiempo en el aire [s])
    ('A', 2.00, 0.15, 0.45),
    ('B', 3.10, 0.13, 0.44),
    ('A', 4.20, 0.18, 0.47),
    ('B', 5.20, 0.16, 0.45),
    ('A', 6.10, 0.12, 0.42),
    ('B', 7.00, 0.17, 0.46),
    ('A', 7.90, 0.14, 0.44),
    ('A', 8.70, 0.13, 0.43),   # dos seguidos de A (0.8 s entre despegues)
    ('B', 9.80, 0.15, 0.45),
    ('A', 10.90, 0.16, 0.45),  # simultáneo con B
    ('B', 10.90, 0.14, 0.45),
    ('B', 12.00, 0.12, 0.43),
]


def perfil_salto(t, saltos):
    """Elevación de los pies (fracción del alto del cuerpo) y escala vertical del cuerpo en t."""
    elev, esc = 0.0, 1.0
    for (t0, h, T) in saltos:
        if t0 - 0.25 <= t < t0:            # agachada previa: el cuerpo se comprime, los pies quietos
            u = (t - (t0 - 0.25)) / 0.25
            # baja hasta −6 % y en el último 20 % vuelve a estirarse (el impulso)
            esc = min(esc, 1 - 0.06 * (math.sin(math.pi * 0.5 * u / 0.8) ** 2 if u < 0.8 else (1 - u) / 0.2))
        elif t0 <= t < t0 + T:             # vuelo parabólico
            u = (t - t0) / T
            elev = max(elev, 4 * h * u * (1 - u))
        elif t0 + T <= t < t0 + T + 0.15:  # amortigua al caer
            u = (t - t0 - T) / 0.15
            esc = min(esc, 1 - 0.05 * math.sin(math.pi * u))
    return elev, esc


def saltos(p, vista):
    tamano(1280, 720)
    fondo = Fondo(11)
    dur = 13.5
    n = int(dur * FPS)
    sal = Y4M(os.path.join(MEDIOS, 'saltos.y4m'))
    alto = {'A': 0.58 * H, 'B': 0.60 * H}
    pies = {'A': 0.90 * H, 'B': 0.91 * H}
    xs = {'A': 0.25, 'B': 0.75}
    porP = {k: [(t0, h, T) for (q, t0, h, T) in SALTOS if q == k] for k in 'AB'}
    verdad = {'video': 'saltos.y4m', 'fps': FPS, 'cuadros': n, 'ancho': W, 'alto': H,
              'descripcion': 'A en x=0.25 (izquierda → bombo), B en x=0.75 (derecha → snare). Saltos alternados.',
              'saltos': [], 'personas': []}
    for (q, t0, h, T) in SALTOS:
        verdad['saltos'].append({
            'persona': q, 'lado': 'bombo' if xs[q] < 0.5 else 'snare', 'x': xs[q],
            'despegue': t0, 'aterrizaje': round(t0 + T, 4),
            'cuadroDespegue': int(math.ceil(t0 * FPS - 1e-9)), 'cuadroAterrizaje': int(math.ceil((t0 + T) * FPS - 1e-9)),
            'altura': h, 'aire': T,
        })
    hojas = []
    for i in range(n):
        t = i / FPS
        img = fondo.cuadro(t)
        reg = {'cuadro': i, 't': round(t, 4)}
        for k in 'AB':
            e, es = perfil_salto(t, porP[k])
            # Balanceo leve parado (nadie está quieto del todo).
            x = xs[k] + 0.004 * math.sin(2 * math.pi * 0.35 * t + (0 if k == 'A' else 2))
            sube = e * alto[k]
            sombra(img, x * W, pies[k], alto[k] * 0.36, sube)
            caja = pegar(img, p[k], x * W, pies[k] - sube, alto[k], escala_y=es)
            reg[k] = {'x': round(x, 4), 'pies': round((pies[k] - sube) / H, 4), 'elevacion': round(e, 4), 'caja': [round(c, 4) for c in caja]}
        codigo(img, i)
        sal.cuadro(img)
        verdad['personas'].append(reg)
        if vista and (i % 30 == 0 or any(abs(t - (t0 + 0.2)) < 0.5 / FPS for (_, t0, _, _) in SALTOS)):
            hojas.append(cv2.resize(np.clip(img, 0, 255).astype(np.uint8), (320, 180)))
    sal.cerrar()
    escribir_json('saltos.json', verdad)
    if vista:
        hoja('saltos', hojas)
    return sal.n


# ── Escena (c): llamada en la pantalla ────────────────────────────────────────────────────────────
#  Una persona de medio cuerpo (Zidane) "en la pantalla" detrás, grande, que se mueve un poco; dos
#  performers parados que saltan. La persona de la pantalla no tiene que contar como alguien del
#  escenario (no tiene piernas a la vista).

def llamada(p, vista):
    tamano(1280, 720)
    fondo = Fondo(5)
    dur = 8.0
    n = int(dur * FPS)
    sal = Y4M(os.path.join(MEDIOS, 'llamada.y4m'))
    alto = {'A': 0.58 * H, 'B': 0.60 * H}
    pies = {'A': 0.90 * H, 'B': 0.91 * H}
    xs = {'A': 0.22, 'B': 0.78}
    lista = [('A', 2.5, 0.15, 0.45), ('B', 4.0, 0.15, 0.45), ('A', 5.5, 0.14, 0.44), ('B', 6.6, 0.16, 0.45)]
    porP = {k: [(t0, h, T) for (q, t0, h, T) in lista if q == k] for k in 'AB'}
    verdad = {'video': 'llamada.y4m', 'fps': FPS, 'cuadros': n, 'ancho': W, 'alto': H,
              'descripcion': 'Persona de medio cuerpo en la pantalla (no cuenta) + A y B saltando.',
              'saltos': [{'persona': q, 'lado': 'bombo' if xs[q] < 0.5 else 'snare', 'despegue': t0, 'aterrizaje': t0 + T,
                          'cuadroDespegue': int(math.ceil(t0 * FPS - 1e-9)), 'altura': h} for (q, t0, h, T) in lista],
              'personas': []}
    hojas = []
    c = p['C']
    for i in range(n):
        t = i / FPS
        img = fondo.cuadro(t)
        # Ventana de la llamada: rectángulo oscuro con la persona de medio cuerpo, centrado arriba.
        vx0, vy0, vx1, vy1 = int(0.33 * W), int(0.06 * H), int(0.67 * W), int(0.62 * H)
        img[vy0:vy1, vx0:vx1] = img[vy0:vy1, vx0:vx1] * 0.25 + np.array([60, 50, 45], np.float32)
        cv2.rectangle(img, (vx0, vy0), (vx1, vy1), (255, 255, 255), 2)
        hc = (vy1 - vy0) * 0.95
        cxp = (vx0 + vx1) / 2 + 0.02 * W * math.sin(1.3 * t)
        # Recortada abajo por la ventana: se pega más alta y se corta en vy1.
        sub = img[vy0:vy1, vx0:vx1].copy()
        tmp = np.zeros_like(img)
        tmp[vy0:vy1, vx0:vx1] = sub
        pegar(tmp, c, cxp, vy1 + 0.03 * H + 0.01 * H * math.sin(2.1 * t), hc)
        img[vy0:vy1, vx0:vx1] = tmp[vy0:vy1, vx0:vx1]
        reg = {'cuadro': i, 't': round(t, 4)}
        for k in 'AB':
            e, es = perfil_salto(t, porP[k])
            x = xs[k] + 0.004 * math.sin(2 * math.pi * 0.35 * t + (0 if k == 'A' else 2))
            sube = e * alto[k]
            sombra(img, x * W, pies[k], alto[k] * 0.36, sube)
            caja = pegar(img, p[k], x * W, pies[k] - sube, alto[k], escala_y=es)
            reg[k] = {'x': round(x, 4), 'pies': round((pies[k] - sube) / H, 4), 'elevacion': round(e, 4), 'caja': [round(c_, 4) for c_ in caja]}
        codigo(img, i)
        sal.cuadro(img)
        verdad['personas'].append(reg)
        if vista and i % 40 == 0:
            hojas.append(cv2.resize(np.clip(img, 0, 255).astype(np.uint8), (320, 180)))
    sal.cerrar()
    escribir_json('llamada.json', verdad)
    if vista:
        hoja('llamada', hojas)
    return sal.n


# ── Escaleta v3: el cuarto oscuro con la pantalla LED ─────────────────────────────────────────────
#
# La cámara mira a la pantalla desde el público: un cuarto casi negro, la pantalla LED (3:2) que
# muestra contenido de colores en movimiento (agua de un lado, fuego del otro, con un borde que va y
# viene), el piso delante, y los performers parados delante de la pantalla (sus pies quedan más abajo
# que el borde inferior de la pantalla). La pantalla cambia de brillo de golpe: el flash de cada
# aterrizaje (negativo; teñido de rojo para el snare), blancos, negros. La cámara tiene exposición
# automática: todo el cuadro (performers incluidos) se aclara y se oscurece detrás de esos cambios.

# Dónde cae la pantalla en la imagen de la cámara: la calibración que usan las pruebas. A 960×540 son
# 672×448 px: 3:2.
PANTALLA = {'xIzq': 0.15, 'xDer': 0.85, 'yArriba': 0.05, 'yAbajo': 0.88}


def x_cam(xs):
    return PANTALLA['xIzq'] + xs * (PANTALLA['xDer'] - PANTALLA['xIzq'])


def y_cam(ys):
    return PANTALLA['yArriba'] + ys * (PANTALLA['yAbajo'] - PANTALLA['yArriba'])


def tramos(t, claves):
    """Posición en t según claves [(t, x), …]: quieto entre dos claves con la misma x, y entre dos
    distintas un tramo con arranque y frenada suaves."""
    if t <= claves[0][0]:
        return claves[0][1]
    for (t0, x0), (t1, x1) in zip(claves, claves[1:]):
        if t0 <= t < t1:
            return x0 + (x1 - x0) * suave((t - t0) / (t1 - t0))
    return claves[-1][1]


def luma(c):
    return 0.114 * c[..., 0] + 0.587 * c[..., 1] + 0.299 * c[..., 2]


class Sala:
    def __init__(self, semilla, destellos):
        rng = np.random.default_rng(semilla)
        self.px0, self.py0 = int(round(x_cam(0) * W)), int(round(y_cam(0) * H))
        self.px1, self.py1 = int(round(x_cam(1) * W)), int(round(y_cam(1) * H))
        self.pw, self.ph = self.px1 - self.px0, self.py1 - self.py0
        gh, gw = 60, 90
        yy, xx = np.mgrid[0:gh, 0:gw].astype(np.float32)
        self.u, self.v = xx / gw, yy / gh
        # El cuarto: casi negro, con un poco de textura (paredes, telón) y el piso delante de la pantalla
        # un poco más claro (le llega la luz de frente del escenario).
        cuarto = np.full((H, W, 3), 12.0, np.float32)
        tex = cv2.resize(rng.standard_normal((27, 48)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
        cuarto += tex[..., None] * 3
        yp = self.py1 + 2
        grad = np.linspace(0, 1, H - yp, dtype=np.float32)[:, None, None]
        cuarto[yp:] = 18 + 22 * grad + tex[yp:, :, None] * 4
        self.cuarto = cuarto
        self.yp = yp
        self.granos = [(rng.standard_normal((H, W)) * 3.5).astype(np.float32) for _ in range(7)]
        self.destellos = destellos     # [(t0, dur, tipo, valor)]
        self.ganancia = 1.0            # la exposición automática de la cámara

    def contenido(self, t):
        """Lo que muestra la pantalla (BGR 0..1, baja resolución): agua a un lado y fuego al otro."""
        u, v = self.u, self.v
        a = np.sin(7 * u + 0.8 * t + 1.5 * np.sin(3 * v - 0.6 * t)) + np.sin(5 * v + 0.5 * t + 2 * np.sin(4 * u + 0.3 * t))
        b = np.sin(6 * (u + v) - 1.1 * t) + np.cos(8 * v - 0.7 * t + np.sin(5 * u))
        borde = 0.5 + 0.3 * np.sin(0.21 * t) + 0.06 * np.sin(9 * v + 1.3 * t)
        m = (1 / (1 + np.exp(-(u - borde) * 14)))[..., None]
        agua = np.dstack([0.55 + 0.35 * np.tanh(a), 0.30 + 0.25 * np.tanh(b), 0.05 + 0.05 * np.tanh(a - b)])
        fuego = np.dstack([0.04 + 0.04 * np.tanh(b), 0.30 + 0.25 * np.tanh(a), 0.80 + 0.2 * np.tanh(b)])
        return agua * (1 - m) + fuego * m

    def efecto(self, t):
        for (t0, dur, tipo, valor) in self.destellos:
            if t0 <= t < t0 + dur:
                return tipo, valor
        return None, None

    def pantalla(self, t, extra=None):
        """Imagen de la pantalla (BGR 0..1, tamaño real) con el efecto de ese momento. extra(img) dibuja
        encima (la ventana de la llamada) antes del efecto."""
        c = cv2.resize(self.contenido(t).astype(np.float32), (self.pw, self.ph), interpolation=cv2.INTER_LINEAR)
        if extra:
            extra(c)
        tipo, valor = self.efecto(t)
        if tipo == 'negativo':
            c = 1 - c
        elif tipo == 'rojo':
            c = luma(1 - c)[..., None] * np.array([0.16, 0.16, 1.0], np.float32)
        elif tipo == 'blanco':
            c = np.ones_like(c)
        elif tipo == 'negro':
            c = c * 0.02
        elif tipo == 'brillo':
            c = np.clip(c * valor, 0, 1)
        return np.clip(c, 0, 1), tipo

    def cuadro(self, t, personas, extra=None):
        """personas: [(rgba, cx px, pies px, alto px, escala_y, espejo, piso px)] de atrás hacia
        adelante. → (img, cajas, efecto)"""
        img = self.cuarto.copy()
        pant, tipo = self.pantalla(t, extra)
        img[self.py0:self.py1, self.px0:self.px1] = pant * 235 + 8
        # La luz de la pantalla: un reflejo en el piso y un borde de luz en los performers (los tiene
        # detrás).
        media = pant.reshape(-1, 3).mean(0)
        img[self.yp:] += (media * 55)[None, None, :] * np.linspace(1, 0.2, H - self.yp, dtype=np.float32)[:, None, None]
        cajas = []
        for (rgba, cx, pies, alto, esc_y, espejo, piso) in personas:
            sombra(img, cx, piso, alto * 0.3, piso - pies)
            cajas.append(pegar(img, rgba, cx, pies, alto, esc_y, espejo=espejo, luz=0.82, rim=media * 26))
        # Exposición automática: busca un brillo medio fijo, con ~0.35 s de retraso (como una webcam).
        lum = float(luma(cv2.resize(img, (96, 54), interpolation=cv2.INTER_AREA)).mean())
        objetivo = min(1.9, max(0.55, 70.0 / max(lum, 1.0)))
        self.ganancia += (1 - math.exp(-(1 / FPS) / 0.35)) * (objetivo - self.ganancia)
        img *= self.ganancia
        img += self.granos[int(t * FPS) % len(self.granos)][..., None]
        return img, cajas, tipo


def eventos_saltos(lista, lados, xs):
    """Saltos verdaderos para el .json y destellos de pantalla al caer (como en el show: el flash sale
    ~3 cuadros después del aterrizaje y dura 90 ms; bombo = negativo, snare = negativo rojo)."""
    salida, destellos = [], []
    for (q, t0, h, T) in lista:
        cd, ca = int(math.ceil(t0 * FPS - 1e-9)), int(math.ceil((t0 + T) * FPS - 1e-9))
        salida.append({'persona': q, 'lado': lados[q], 'x': xs[q], 'despegue': t0, 'aterrizaje': round(t0 + T, 4),
                       'cuadroDespegue': cd, 'cuadroAterrizaje': ca, 'altura': h, 'aire': T})
        destellos.append(((ca + 3) / FPS, 3 / FPS, 'negativo' if lados[q] == 'bombo' else 'rojo', None))
    return salida, destellos


# ── Escena (d): cruce (los pasos 4–11 de la escaleta) ─────────────────────────────────────────────
#  P1 (persona A, saco claro) entra por la izquierda, cruza hasta 0.85, vuelve a 0.15 y espera.
#  P2 (persona B, saco oscuro, un poco más cerca de la cámara) entra por la derecha, llega a 0.25
#  (frente a P1) y vuelve a 0.5. P1 va a 0.4: quedan enfrentados y quietos 2 s. Se cruzan (P2 pasa
#  por delante): P1 a 0.85, P2 a 0.15. Saltos: P2 (izquierda: bombo) 3, P1 (derecha: snare) 3, y
#  después alternados (un ritmo). x en coordenadas de PANTALLA.

CRUCE_P1 = [(1.0, -0.25), (4.5, 0.85), (6.0, 0.85), (8.5, 0.15), (15.0, 0.15), (16.5, 0.40), (18.5, 0.40), (21.0, 0.85)]
CRUCE_P2 = [(9.0, 1.25), (12.0, 0.25), (12.8, 0.25), (14.5, 0.50), (18.5, 0.50), (21.0, 0.15)]
CRUCE_SALTOS = [
    ('P2', 23.0, 0.15, 0.45), ('P2', 24.2, 0.13, 0.44), ('P2', 25.4, 0.17, 0.46),
    ('P1', 27.0, 0.14, 0.45), ('P1', 28.2, 0.16, 0.46), ('P1', 29.4, 0.12, 0.43),
    ('P2', 31.0, 0.14, 0.44), ('P1', 31.8, 0.15, 0.45), ('P2', 32.6, 0.13, 0.43), ('P1', 33.4, 0.16, 0.45),
    ('P2', 34.2, 0.15, 0.45), ('P1', 35.0, 0.13, 0.44), ('P2', 35.8, 0.16, 0.46), ('P1', 36.6, 0.14, 0.44),
]
CRUCE_DESTELLOS = [
    (2.6, 0.10, 'blanco', None), (5.0, 0.6, 'negro', None), (7.3, 0.09, 'negativo', None),
    (10.2, 0.5, 'brillo', 1.8), (13.0, 0.09, 'rojo', None), (14.0, 1.0, 'negro', None),
    (17.2, 0.09, 'blanco', None), (19.0, 0.09, 'negativo', None), (19.6, 0.15, 'blanco', None),
    (20.4, 0.5, 'negro', None), (22.0, 0.10, 'negativo', None),
]


def cuerpo(t, claves, base_pies, base_alto, saltos_q, frente_prev):
    """Estado de una persona en t: x (pantalla), pies y alto (px), elevación, si camina y a dónde mira."""
    x = tramos(t, claves)
    dx = (tramos(t + 0.05, claves) - tramos(t - 0.05, claves)) / 0.1
    camina = abs(dx) > 0.02 and claves[0][0] < t < claves[-1][0]
    frente = frente_prev if abs(dx) < 0.02 else (1 if dx > 0 else -1)
    e, es = perfil_salto(t, saltos_q)
    if camina:
        rebote = 0.009 * H * abs(math.sin(2 * math.pi * 1.0 * t))
    else:
        rebote = 0.0015 * H * math.sin(2 * math.pi * 0.3 * t)
        x += 0.003 * math.sin(2 * math.pi * 0.31 * t + base_pies)
    return x, base_pies - rebote - e * base_alto, base_alto, es, e, camina, frente


def cruce(p, vista):
    tamano(960, 540)
    dur = 38.5
    n = int(dur * FPS)
    lados = {'P1': 'snare', 'P2': 'bombo'}
    xs_fin = {'P1': 0.85, 'P2': 0.15}
    saltos_v, dest_saltos = eventos_saltos(CRUCE_SALTOS, lados, xs_fin)
    sala = Sala(21, sorted(CRUCE_DESTELLOS + dest_saltos))
    sal = Y4M(os.path.join(MEDIOS, 'cruce.y4m'))
    porP = {k: [(t0, h, T) for (q, t0, h, T) in CRUCE_SALTOS if q == k] for k in ('P1', 'P2')}
    verdad = {'video': 'cruce.y4m', 'fps': FPS, 'cuadros': n, 'ancho': W, 'alto': H, 'calibracion': PANTALLA,
              'descripcion': 'Pasos 4-11 de la escaleta: P1 entra por la izq (0.85, vuelve a 0.15); P2 entra por la der (0.25, vuelve a 0.5); '
                             'P1 a 0.4: enfrentados 2 s; se cruzan (P1 → 0.85, P2 → 0.15, P2 pasa por delante); saltos. x en pantalla.',
              'fases': {'p1Entra': [1.0, 4.5], 'p2FrenteP1': [12.0, 12.8], 'enfrentados': [16.5, 18.5], 'cruce': [18.5, 21.0], 'saltos': [22.5, dur]},
              'saltos': saltos_v,
              'destellos': [{'t': round(a, 4), 'dur': round(b, 4), 'tipo': c} for (a, b, c, _) in sala.destellos],
              'personas': []}
    hojas = []
    frente = {'P1': 1, 'P2': -1}
    rg = {'P1': p['A'], 'P2': p['B']}
    for i in range(n):
        t = i / FPS
        estado = {}
        # P2 da un paso hacia la cámara para pasar por delante en el cruce (y P1 uno hacia atrás).
        u = (t - 18.5) / 2.5
        paso = math.sin(math.pi * u) ** 2 if 0 <= u <= 1 else 0.0
        for k, claves, pies0, alto0 in (('P1', CRUCE_P1, (0.930 - 0.008 * paso) * H, (0.70 - 0.015 * paso) * H),
                                        ('P2', CRUCE_P2, (0.945 + 0.020 * paso) * H, (0.72 + 0.040 * paso) * H)):
            if t < claves[0][0]:
                continue
            x, pies, alto, es, e, camina, frente[k] = cuerpo(t, claves, pies0, alto0, porP[k], frente[k])
            estado[k] = (x, pies, alto, es, e, camina, frente[k], pies0)
        orden = sorted(estado, key=lambda k: estado[k][7])     # el de los pies más arriba, atrás
        pers = [(rg[k], x_cam(estado[k][0]) * W, estado[k][1], estado[k][2], estado[k][3], estado[k][6] < 0, estado[k][7]) for k in orden]
        img, cajas, efecto = sala.cuadro(t, pers)
        reg = {'cuadro': i, 't': round(t, 4), 'efecto': efecto}
        for k, caja in zip(orden, cajas):
            x, pies, alto, es, e, camina, fr, pies0 = estado[k]
            if caja:
                reg[k] = {'xs': round(x, 4), 'x': round(x_cam(x), 4), 'pies': round(pies / H, 4), 'piso': round(pies0 / H, 4),
                          'alto': round(alto / H, 4), 'elevacion': round(e, 4), 'camina': camina, 'caja': [round(c, 4) for c in caja]}
        codigo(img, i)
        sal.cuadro(img)
        verdad['personas'].append(reg)
        if vista and (i % 60 == 0 or 16.5 * FPS <= i <= 21 * FPS and i % 10 == 0):
            hojas.append(cv2.resize(np.clip(img, 0, 255).astype(np.uint8), (320, 180)))
    sal.cerrar()
    escribir_json('cruce.json', verdad)
    if vista:
        hoja('cruce', hojas, filas_max=10)
    return sal.n


# ── Escena (e): la llamada vista EN la pantalla ───────────────────────────────────────────────────
#  La ventana de la llamada como la dibuja Render (centrada, alto 0.78, cy 0.45, video 16:9: en una
#  pantalla 3:2 ocupa casi todo el ancho) con alguien adentro: de cuerpo entero (se mueve un poco),
#  después se acerca a su cámara hasta quedar cortado por el borde de abajo de la ventana. Delante,
#  los performers reales: P2 en 0.15 y P1 en 0.85 saltan (los dos están delante de la ventana); P1
#  además camina hasta el medio, se queda delante de la persona de la llamada (salta una vez ahí) y
#  vuelve.

VENTANA_ALTO, VENTANA_CY, VENTANA_ASPECTO = 0.78, 0.45, 16 / 9
PANT_P1 = [(0.0, 0.85), (10.0, 0.85), (13.0, 0.55), (16.5, 0.55), (19.0, 0.85)]
PANT_P2 = [(0.0, 0.15), (22.0, 0.15)]
PANT_SALTOS = [('P2', 3.0, 0.15, 0.45), ('P1', 4.5, 0.14, 0.45), ('P2', 6.0, 0.13, 0.44), ('P1', 7.5, 0.16, 0.46),
               ('P2', 9.0, 0.15, 0.45), ('P1', 15.0, 0.15, 0.45), ('P2', 17.0, 0.14, 0.44), ('P2', 20.0, 0.16, 0.45),
               ('P1', 20.8, 0.14, 0.44)]
PANT_DESTELLOS = [(1.5, 0.09, 'blanco', None), (11.0, 0.5, 'brillo', 1.6), (14.0, 0.09, 'negativo', None)]


def ventana_pantalla():
    """Rectángulo de la llamada en norm de pantalla (como Render._rectLlamada)."""
    aspecto = (x_cam(1) - x_cam(0)) * W / ((y_cam(1) - y_cam(0)) * H)
    an, al = VENTANA_ALTO * VENTANA_ASPECTO / aspecto, VENTANA_ALTO
    if an > 0.96:
        k = 0.96 / an
        an, al = an * k, al * k
    return [0.5 - an / 2, VENTANA_CY - al / 2, 0.5 + an / 2, VENTANA_CY + al / 2]


def recolorear(rgba, giro):
    """La misma persona con otra ropa (tono corrido): la de la llamada no es ninguno de los performers."""
    hsv = cv2.cvtColor(np.ascontiguousarray(rgba[..., :3]), cv2.COLOR_BGR2HSV)
    sat = hsv[..., 1] > 25
    hsv[..., 0] = np.where(sat, (hsv[..., 0].astype(np.int32) + giro) % 180, hsv[..., 0]).astype(np.uint8)
    return np.dstack([cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR), rgba[..., 3]])


def pantalla(p, vista):
    tamano(960, 540)
    dur = 22.0
    n = int(dur * FPS)
    lados = {'P1': 'snare', 'P2': 'bombo'}
    xs_q = {'P1': 0.85, 'P2': 0.15}
    saltos_v, dest_saltos = eventos_saltos(PANT_SALTOS, lados, xs_q)
    for s_ in saltos_v:
        if s_['persona'] == 'P1' and s_['despegue'] == 15.0:
            s_['x'] = 0.55    # el que salta delante de la persona de la llamada
    sala = Sala(33, sorted(PANT_DESTELLOS + dest_saltos))
    sal = Y4M(os.path.join(MEDIOS, 'pantalla.y4m'))
    porP = {k: [(t0, h, T) for (q, t0, h, T) in PANT_SALTOS if q == k] for k in ('P1', 'P2')}
    vp = ventana_pantalla()
    # La ventana en píxeles de la imagen de la pantalla (la de Sala.pantalla).
    wx0, wy0 = int(round(vp[0] * sala.pw)), int(round(vp[1] * sala.ph))
    wx1, wy1 = int(round(vp[2] * sala.pw)), int(round(vp[3] * sala.ph))
    ww, wh = wx1 - wx0, wy1 - wy0
    llamante = recolorear(p['A'], 60)
    rng = np.random.default_rng(5)
    # El cuarto de quien llama (lo que ve su webcam): una pared, una puerta, una planta.
    yy, xx = np.mgrid[0:wh, 0:ww].astype(np.float32)
    cuarto = np.dstack([0.42 + 0.08 * yy / wh, 0.50 + 0.05 * yy / wh, 0.58 - 0.06 * yy / wh]).astype(np.float32)
    cuarto[int(0.78 * wh):] *= 0.7
    cv2.rectangle(cuarto, (int(0.07 * ww), int(0.12 * wh)), (int(0.24 * ww), int(0.78 * wh)), (0.25, 0.32, 0.40), -1)
    cv2.circle(cuarto, (int(0.86 * ww), int(0.62 * wh)), int(0.07 * ww), (0.18, 0.42, 0.22), -1)
    cuarto += cv2.resize(rng.standard_normal((12, 20)).astype(np.float32), (ww, wh))[..., None] * 0.02
    verdad = {'video': 'pantalla.y4m', 'fps': FPS, 'cuadros': n, 'ancho': W, 'alto': H, 'calibracion': PANTALLA,
              'descripcion': 'La llamada EN la pantalla (alguien de cuerpo entero que después se acerca a su cámara) y los performers delante: '
                             'P2 en 0.15 y P1 en 0.85 saltan; P1 camina al medio (delante de la ventana) y vuelve.',
              'ventana': {'pantalla': [round(c, 4) for c in vp],
                          'camara': [round(x_cam(vp[0]), 4), round(y_cam(vp[1]), 4), round(x_cam(vp[2]), 4), round(y_cam(vp[3]), 4)]},
              'saltos': saltos_v,
              'destellos': [{'t': round(a, 4), 'dur': round(b, 4), 'tipo': c} for (a, b, c, _) in sala.destellos],
              'personas': []}
    hojas = []
    frente = {'P1': -1, 'P2': 1}
    for i in range(n):
        t = i / FPS
        # Quien llama: cuerpo entero hasta 12 s, se acerca a su cámara hasta 16 s y queda cortado abajo.
        u = suave((t - 12.0) / 4.0)
        alto_ll = (0.62 + 0.63 * u) * wh
        pies_ll = (0.93 + 0.30 * u) * wh + 0.006 * wh * math.sin(2 * math.pi * 0.9 * t)
        cx_ll = ww * (0.5 + 0.07 * math.sin(2 * math.pi * 0.23 * t) + 0.02 * math.sin(2 * math.pi * 0.71 * t))
        caja_ll = []

        def ventana(img_p):
            buf = cuarto * 255
            c = pegar(buf, llamante, cx_ll, pies_ll, alto_ll, espejo=(i // 150) % 2 == 1, recorte=(0, 0, ww, wh))
            img_p[wy0:wy1, wx0:wx1] = np.clip(buf / 255, 0, 1)
            # Los bordes de la ventana: dos líneas verticales blancas y finas (las costuras del show).
            img_p[wy0:wy1, max(0, wx0 - 1):wx0 + 1] = 1.0
            img_p[wy0:wy1, wx1 - 1:min(sala.pw, wx1 + 1)] = 1.0
            if c:
                # pegar devuelve norm de W×H (la imagen entera): a px de la ventana y de ahí a la cámara.
                bx0, by0, bx1, by1 = c[0] * W, c[1] * H, c[2] * W, c[3] * H
                caja_ll[:] = [round((sala.px0 + wx0 + bx0) / W, 4), round((sala.py0 + wy0 + by0) / H, 4),
                              round((sala.px0 + wx0 + bx1) / W, 4), round((sala.py0 + wy0 + by1) / H, 4)]

        estado = {}
        for k, claves, pies0, alto0 in (('P1', PANT_P1, 0.930 * H, 0.70 * H), ('P2', PANT_P2, 0.945 * H, 0.72 * H)):
            x, pies, alto, es, e, camina, frente[k] = cuerpo(t, claves, pies0, alto0, porP[k], frente[k])
            estado[k] = (x, pies, alto, es, e, camina, frente[k], pies0)
        orden = sorted(estado, key=lambda k: estado[k][7])
        rg = {'P1': p['A'], 'P2': p['B']}
        pers = [(rg[k], x_cam(estado[k][0]) * W, estado[k][1], estado[k][2], estado[k][3], estado[k][6] < 0, estado[k][7]) for k in orden]
        img, cajas, efecto = sala.cuadro(t, pers, extra=ventana)
        reg = {'cuadro': i, 't': round(t, 4), 'efecto': efecto, 'llamante': {'caja': caja_ll, 'cortado': bool(pies_ll > wh)}}
        for k, caja in zip(orden, cajas):
            x, pies, alto, es, e, camina, fr, pies0 = estado[k]
            if caja:
                reg[k] = {'xs': round(x, 4), 'x': round(x_cam(x), 4), 'pies': round(pies / H, 4), 'piso': round(pies0 / H, 4),
                          'alto': round(alto / H, 4), 'elevacion': round(e, 4), 'camina': camina, 'caja': [round(c, 4) for c in caja]}
        codigo(img, i)
        sal.cuadro(img)
        verdad['personas'].append(reg)
        if vista and i % 30 == 0:
            hojas.append(cv2.resize(np.clip(img, 0, 255).astype(np.uint8), (320, 180)))
    sal.cerrar()
    escribir_json('pantalla.json', verdad)
    if vista:
        hoja('pantalla', hojas, filas_max=6)
    return sal.n


def escribir_json(nombre, datos):
    with open(os.path.join(MEDIOS, nombre), 'w') as f:
        json.dump(datos, f, ensure_ascii=False, separators=(',', ':'))


def hoja(nombre, imgs, filas_max=6):
    filas = []
    for k in range(0, len(imgs), 4):
        fila = imgs[k:k + 4]
        while len(fila) < 4:
            fila.append(np.zeros_like(imgs[0]))
        filas.append(np.hstack(fila))
    destino = os.path.join(AQUI, '..', 'capturas', 'escenario')
    os.makedirs(destino, exist_ok=True)
    cv2.imwrite(os.path.join(destino, f'medios-{nombre}.png'), np.vstack(filas[:filas_max]))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--solo', choices=['caminata', 'saltos', 'llamada', 'cruce', 'pantalla'])
    ap.add_argument('--vista', action='store_true', help='guarda una hoja de contacto en capturas/escenario/')
    ap.add_argument('--seg', default=os.path.join(VENV, '..', 'esc', 'yolo11n-seg.pt'))
    a = ap.parse_args()
    os.makedirs(MEDIOS, exist_ok=True)
    p = recortes(a.seg)
    for nombre, f in (('caminata', caminata), ('saltos', saltos), ('llamada', llamada), ('cruce', cruce), ('pantalla', pantalla)):
        if a.solo and a.solo != nombre:
            continue
        n = f(p, a.vista)
        print(f'{nombre}: {n} cuadros → {os.path.join(MEDIOS, nombre + ".y4m")}', file=sys.stderr)
