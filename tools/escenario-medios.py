#!/usr/bin/env python3
# Videos de prueba para la visión del escenario (src/vision/Escenario.js): escenas sintéticas a
# 1280×720 y 30 fps que Chrome usa como cámara falsa (.y4m, tools/cdp.mjs abrirChrome({ camara })).
#
#   python tools/escenario-medios.py            → tools/medios/{caminata,saltos,llamada}.y4m + .json
#   python tools/escenario-medios.py --solo saltos --vista   (además una hoja de contacto PNG)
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

# Código de cuadro: 16 bits, de más a menos significativo, en la esquina superior derecha.
BITS, BLOQUE, CODIGO_Y = 16, 14, 4
CODIGO_X = W - 8 - BITS * BLOQUE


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


def pegar(img, rgba, cx, pies, alto, escala_y=1.0):
    """Pega una persona (rgba) con los pies en (cx, pies) [px] y alto `alto` [px]. Devuelve la caja."""
    h0, w0 = rgba.shape[:2]
    s = alto / h0
    w = max(1, int(round(w0 * s)))
    h = max(1, int(round(h0 * s * escala_y)))
    spr = cv2.resize(rgba, (w, h), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR)
    x0 = int(round(cx - w / 2))
    y1 = int(round(pies))
    y0 = y1 - h
    ix0, iy0, ix1, iy1 = max(0, x0), max(0, y0), min(W, x0 + w), min(H, y1)
    if ix1 <= ix0 or iy1 <= iy0:
        return None
    sp = spr[iy0 - y0: iy1 - y0, ix0 - x0: ix1 - x0].astype(np.float32)
    al = sp[..., 3:4] / 255
    img[iy0:iy1, ix0:ix1] = img[iy0:iy1, ix0:ix1] * (1 - al) + sp[..., :3] * al
    return [ix0 / W, iy0 / H, ix1 / W, iy1 / H]


def sombra(img, cx, pies_piso, ancho, elevacion_px):
    """Sombra en el piso (se achica y aclara cuando la persona está en el aire)."""
    k = max(0.25, 1 - elevacion_px / 120)
    capa = np.zeros((H, W), np.float32)
    cv2.ellipse(capa, (int(cx), int(pies_piso + 3)), (max(2, int(ancho * 0.42 * k)), max(2, int(ancho * 0.07 * k))),
                0, 0, 360, 1.0, -1, lineType=cv2.LINE_AA)
    capa = cv2.GaussianBlur(capa, (0, 0), 6) * 0.55 * k
    img *= (1 - capa[..., None])


def codigo(img, n):
    cv2.rectangle(img, (CODIGO_X - 4, CODIGO_Y - 3), (W - 4, CODIGO_Y + BLOQUE + 3), (0, 0, 0), -1)
    for i in range(BITS):
        if (n >> (BITS - 1 - i)) & 1:
            x = CODIGO_X + i * BLOQUE
            img[CODIGO_Y: CODIGO_Y + BLOQUE, x + 1: x + BLOQUE - 1] = 255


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


def escribir_json(nombre, datos):
    with open(os.path.join(MEDIOS, nombre), 'w') as f:
        json.dump(datos, f, ensure_ascii=False, separators=(',', ':'))


def hoja(nombre, imgs):
    filas = []
    for k in range(0, len(imgs), 4):
        fila = imgs[k:k + 4]
        while len(fila) < 4:
            fila.append(np.zeros_like(imgs[0]))
        filas.append(np.hstack(fila))
    destino = os.path.join(AQUI, '..', 'capturas', 'escenario')
    os.makedirs(destino, exist_ok=True)
    cv2.imwrite(os.path.join(destino, f'medios-{nombre}.png'), np.vstack(filas[:6]))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--solo', choices=['caminata', 'saltos', 'llamada'])
    ap.add_argument('--vista', action='store_true', help='guarda una hoja de contacto en capturas/escenario/')
    ap.add_argument('--seg', default=os.path.join(VENV, '..', 'esc', 'yolo11n-seg.pt'))
    a = ap.parse_args()
    os.makedirs(MEDIOS, exist_ok=True)
    p = recortes(a.seg)
    for nombre, f in (('caminata', caminata), ('saltos', saltos), ('llamada', llamada)):
        if a.solo and a.solo != nombre:
            continue
        n = f(p, a.vista)
        print(f'{nombre}: {n} cuadros → {os.path.join(MEDIOS, nombre + ".y4m")}', file=sys.stderr)
