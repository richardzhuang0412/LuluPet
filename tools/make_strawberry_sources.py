#!/usr/bin/env python3
"""噜妹「草莓蛋糕裙」 source GIFs (v0.28) from assets/gifs/lumei_more_07.gif (one 10.1 s, 240x240 clip at 0.07 s/frame).

The clip is small and GIF-dithered, and frames 29-59 / 118-150 carry a faint watermark box at the left of her
face (source x 44-70, y 105-119). Every frame goes through, in this order:
  1. the watermark rectangle is inpainted (cv2 TELEA) on the frames that show it (it lies on her cheek / hand
     in some of them, so the cutout would keep it);
  2. the rows under her soles (y >= 232: wooden floor + her shadow, which the cutout would keep) are cropped;
  3. a 3x3 binomial blur + light colour denoising (cv2 fastNlMeans) remove the GIF's checkerboard dither;
  4. 1.5x Lanczos upscale + unsharp mask (no AI, no invented detail) — build_sprites.py then scales the cutout
     to 噜妹's body height (~0.95x), so the result is a little sharper than a straight 240 px upscale.
The segments are then written as assets/gifs/costume_lumei_strawberry_<role>_NN.gif (same delays; ping-pong
where noted) and cut out by tools/cutout as usual. Deterministic (same input -> same files).

usage: python3 tools/make_strawberry_sources.py
"""
import os
import cv2
import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets/gifs/lumei_more_07.gif')
OUT = os.path.join(ROOT, 'assets/gifs')
SCALE = 1.5
WATERMARK = (slice(105, 120), slice(44, 71))          # y, x in the 240x240 source
SOLE = 232                                            # first source row under her soles (floor + shadow below)
WATERMARK_FRAMES = set(range(29, 60)) | set(range(118, 151))
# name -> (first, last inclusive, ping-pong)
SEGMENTS = {
    'idle_01': (31, 52, True),      # calm standing, small arm sway
    'react_01': (58, 81, False),    # hands clasped under the chin, giggles
    'happy_01': (129, 150, False),  # big smile, both hands up waving
    'fidget_01': (2, 24, False),    # sway + little kick
    'fidget_02': (86, 112, False),  # sway side to side
}


def frames():
    im = Image.open(SRC)
    out = []
    for i in range(im.n_frames):
        im.seek(i)
        out.append((np.array(im.convert('RGB')), im.info.get('duration', 70) or 70))
    return out


def clean(i, rgb):
    if i in WATERMARK_FRAMES:
        mask = np.zeros(rgb.shape[:2], np.uint8)
        mask[WATERMARK] = 255
        rgb = cv2.inpaint(rgb, mask, 4, cv2.INPAINT_TELEA)
    rgb = rgb[:SOLE]   # below the soles is only the floor and her shadow, which the cutout would keep
    # a 3x3 binomial blur removes the GIF's period-2 checkerboard dither exactly, fastNlMeans the rest of the noise
    rgb = cv2.fastNlMeansDenoisingColored(cv2.GaussianBlur(rgb, (3, 3), 0), None, 5, 5, 3, 9)
    h, w = rgb.shape[:2]
    up = Image.fromarray(rgb).resize((round(w * SCALE), round(h * SCALE)), Image.LANCZOS)
    return up.filter(ImageFilter.UnsharpMask(radius=2.0, percent=110, threshold=1))


def main():
    src = frames()
    cache = {}
    for name, (a, b, pingpong) in SEGMENTS.items():
        idx = list(range(a, b + 1))
        if pingpong:
            idx += list(range(b - 1, a, -1))
        imgs, durs = [], []
        for i in idx:
            if i not in cache:
                cache[i] = clean(i, src[i][0])
            imgs.append(cache[i].quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE))
            durs.append(src[i][1])
        path = f'{OUT}/costume_lumei_strawberry_{name}.gif'
        imgs[0].save(path, save_all=True, append_images=imgs[1:], duration=durs, loop=0, disposal=1, optimize=False)
        print(f'{os.path.relpath(path, ROOT)}: frames {a}-{b}{" ping-pong" if pingpong else ""} ({len(imgs)} frames)')


if __name__ == '__main__':
    main()
