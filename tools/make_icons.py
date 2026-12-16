#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Иконки «Крыжополя» на Pillow.

Знак — гранёный стакан: золотой контур-трапеция, красная жидкость на две
трети высоты, кремовый ободок. На крупных размерах добавляются рёбра.
Квадрат, RGB без альфы; maskable — знак внутри круга r=0.4 холста.
"""
import os
from PIL import Image, ImageDraw

BG_TOP = (36, 23, 18)
BG_BOT = (14, 10, 9)
CREAM = (250, 241, 227)
RED = (198, 38, 42)
RED_HI = (231, 84, 71)
GOLD = (219, 168, 72)
DARK = (28, 18, 15)


def gradient(size, top, bottom):
    img = Image.new('RGB', (size, size), bottom)
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / max(1, size - 1)
        d.line([(0, y), (size, y)], fill=tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img


def trap(cx, top, bottom, w_top, w_bot):
    return [(cx - w_top / 2, top), (cx + w_top / 2, top),
            (cx + w_bot / 2, bottom), (cx - w_bot / 2, bottom)]


def draw_glass(d, size, cx, cy, h, w, ribs):
    top, bot = cy - h / 2, cy + h / 2
    w_bot = w * 0.78
    lw = max(2, int(size * 0.026))       # толщина золотого контура
    lvl = top + h * 0.30                  # уровень жидкости

    # стекло — тёмное тело
    d.polygon(trap(cx, top, bot, w, w_bot), fill=DARK)

    # жидкость: трапеция от уровня до дна, с отступом внутрь
    pad = lw * 0.9
    wl_t = w - pad * 2
    wl_b = w_bot - pad * 2
    d.polygon(trap(cx, lvl, bot - pad, wl_t, wl_b), fill=RED)

    # рёбра (только на крупных)
    if ribs:
        for frac in (-0.34, 0.34):
            x1 = cx + (wl_t / 2) * frac
            x2 = cx + (wl_b / 2) * frac
            d.line([(x1, lvl), (x2, bot - pad)], fill=RED_HI, width=max(1, int(size * 0.007)))

    # золотой контур стакана
    d.line([(cx - w / 2, top), (cx + w / 2, top)], fill=GOLD, width=lw)
    d.line([(cx - w / 2, top), (cx - w_bot / 2, bot)], fill=GOLD, width=lw)
    d.line([(cx + w / 2, top), (cx + w_bot / 2, bot)], fill=GOLD, width=lw)
    d.line([(cx - w_bot / 2, bot), (cx + w_bot / 2, bot)], fill=GOLD, width=lw)

    # светлый блик на ободке
    d.line([(cx - w / 2 + lw, top + lw * 0.6), (cx + w / 2 - lw, top + lw * 0.6)], fill=CREAM,
           width=max(1, int(size * 0.008)))


def make(size, maskable=False):
    img = gradient(size, BG_TOP, BG_BOT)
    d = ImageDraw.Draw(img)
    s = size
    r = s * 0.40
    d.ellipse([s / 2 - r, s / 2 - r, s / 2 + r, s / 2 + r], fill=(24, 16, 13))
    d.ellipse([s / 2 - r, s / 2 - r, s / 2 + r, s / 2 + r],
              outline=GOLD if maskable else (62, 45, 33), width=max(1, int(s * 0.010)))
    if maskable:
        draw_glass(d, s, s / 2, s / 2, s * 0.42, s * 0.26, ribs=size >= 192)
    else:
        draw_glass(d, s, s / 2, s / 2, s * 0.54, s * 0.34, ribs=size >= 192)
    return img


def main():
    out = os.path.join(os.path.dirname(__file__), '..', 'static', 'icons')
    os.makedirs(out, exist_ok=True)
    for size, mask in [(48, False), (96, False), (180, False), (192, False), (512, False),
                       (192, True), (512, True)]:
        img = make(size, mask)
        assert img.mode == 'RGB'
        name = f"icon-{'maskable-' if mask else ''}{size}.png"
        img.save(os.path.join(out, name), 'PNG', optimize=True)
        print(name, img.size, img.mode)


if __name__ == '__main__':
    main()
