"""v0.30 造型衣橱 thumbnails: one small still per outfit, from the outfit's built idle clip.

  Resources/Sprites/<character>/<outfit>/idle/meta.json (a clip use) -> its first frame in Resources/Clips/<id>/000.<ext>
  -> Resources/OutfitThumbs/<character>/<outfit>.png  (cropped to the opaque pixels, then scaled to THUMB_H px tall,
     width capped at THUMB_MAX_W; transparent background; 256-colour PNG) + Resources/OutfitThumbs/<character>/thumbs.json
     {"<outfit>": {"w": .., "h": ..}} so a client can lay out the grid before the images arrive.

Only reads the built Resources (never the GIFs), so it runs on its own in a second:
    python3 tools/build_outfit_thumbs.py
and tools/build_sprites.py calls build() at the end. The Mac 造型衣橱 shows these at 80 pt (2x = 160 px) and falls back to
decoding the idle clip's first frame when a thumbnail is missing.
"""
import json
import os
import shutil

from PIL import Image

SPRITES = 'Resources/Sprites'
CLIPS = 'Resources/Clips'
OUT = 'Resources/OutfitThumbs'
THUMB_H = 160
THUMB_MAX_W = 200


def first_frame(character, outfit):
    use = json.load(open(f'{SPRITES}/{character}/{outfit}/idle/meta.json'))
    if 'clip' in use:
        stored = json.load(open(f'{CLIPS}/{use["clip"]}/meta.json'))
        return Image.open(f'{CLIPS}/{use["clip"]}/000.{stored.get("ext", "png")}')
    return Image.open(f'{SPRITES}/{character}/{outfit}/idle/000.png')   # older layout: frames next to meta.json


def thumb(img):
    img = img.convert('RGBA')
    box = img.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    if box:
        img = img.crop(box)
    scale = min(THUMB_H / img.height, THUMB_MAX_W / img.width)
    return img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)


def build():
    shutil.rmtree(OUT, ignore_errors=True)
    total = 0
    for character in sorted(os.listdir(SPRITES)):
        base = f'{SPRITES}/{character}'
        if not os.path.isdir(base):
            continue
        outfits = sorted(o for o in os.listdir(base) if os.path.exists(f'{base}/{o}/idle/meta.json'))
        if not outfits:
            continue
        os.makedirs(f'{OUT}/{character}')
        index = {}
        for outfit in outfits:
            t = thumb(first_frame(character, outfit))
            path = f'{OUT}/{character}/{outfit}.png'
            # 256-colour palette (FASTOCTREE keeps alpha): ~4x smaller than RGBA, no visible change at card size
            t.quantize(256, method=Image.Quantize.FASTOCTREE).save(path, optimize=True)
            index[outfit] = {'w': t.width, 'h': t.height}
            total += os.path.getsize(path)
        json.dump(index, open(f'{OUT}/{character}/thumbs.json', 'w'), ensure_ascii=False, indent=1, sort_keys=True)
        print(f'thumbs {character}: {len(outfits)} outfits')
    print(f'thumbs: {total // 1024} KB in {OUT}')


if __name__ == '__main__':
    build()
