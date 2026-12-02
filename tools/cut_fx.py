# 把 素材/fx-sheet.png（特效精靈表）切成一條條橫向影格圖 public/img/fx/<name>.webp
# 用法：python3 tools/cut_fx.py   （會順便輸出 public/img/fx/fx.json：每個特效的影格數與長寬）
import json, os
import numpy as np
from PIL import Image

SRC = '素材/fx-sheet.png'
OUT = 'public/img/fx'
C1, C2, C3 = (8, 480), (500, 985), (1005, 1525)
R8, R9 = (798, 897), (900, 1002)
# 名稱: (x 範圍, y 範圍, 影格數)
FX = {
    'tile-zhong': (C1, (8, 124), 4), 'tile-fa': (C2, (2, 126), 4), 'tile-paw': (C3, (6, 124), 4),
    'tile-circle': (C1, (128, 240), 4), 'tile-bamboo': (C2, (134, 236), 4), 'sakura': (C3, (130, 232), 4),
    'dice': (C1, (252, 354), 5), 'paw-slam': (C2, (236, 356), 4), 'paw-push': (C3, (238, 357), 4),
    'tile-glow': (C1, (364, 472), 4), 'tile-stack': (C2, (360, 466), 4), 'tile-fan': (C3, (355, 461), 3),
    'swirl-gold': (C1, (484, 578), 4), 'swirl-blue': (C2, (478, 570), 4), 'swirl-pink': (C3, (476, 578), 4),
    'swirl-purple': (C1, (578, 688), 4), 'swirl-green': (C2, (578, 680), 4), 'cloud-blue': (C3, (576, 682), 4),
    'burst-gold': (C1, (694, 794), 4), 'beam-purple': (C2, (690, 793), 4), 'beam-pink': (C3, (692, 793), 4),
    'puff': ((8, 410), R8, 4), 'excl-yellow': ((440, 720), R8, 3), 'excl-red': ((750, 1062), R8, 3), 'question': ((1110, 1490), R8, 4),
    'hearts': ((8, 380), R9, 4), 'anger': ((400, 700), R9, 3), 'drops': ((740, 1062), R9, 4), 'bubble': ((1095, 1470), R9, 4),
}

im = Image.open(SRC).convert('RGBA')
a = np.asarray(im).astype(np.float32)
# 去掉整張圖淡淡的半透明底（alpha < 28 視為透明）
al = np.clip((a[:, :, 3] - 28) / (255 - 28), 0, 1)
a[:, :, 3] = al * 255
clean = Image.fromarray(a.astype(np.uint8))
os.makedirs(OUT, exist_ok=True)
meta = {}
for name, ((x0, x1), (y0, y1), n) in FX.items():
    blk = al[y0:y1, x0:x1]
    cols = np.where(blk.max(axis=0) > 0.08)[0]
    rows = np.where(blk.max(axis=1) > 0.08)[0]
    bx0, bx1 = x0 + cols[0], x0 + cols[-1] + 1
    by0, by1 = y0 + rows[0], y0 + rows[-1] + 1
    prof = al[by0:by1, bx0:bx1].sum(axis=0)
    w = bx1 - bx0
    cuts = [0]
    for k in range(1, n):
        c = int(w * k / n)
        lo, hi = max(cuts[-1] + 10, c - 30), min(w - 10, c + 30)
        cuts.append(lo + int(np.argmin(prof[lo:hi])))
    cuts.append(w)
    frames = []
    for i in range(n):
        fx0, fx1 = bx0 + cuts[i], bx0 + cuts[i + 1]
        sub = al[by0:by1, fx0:fx1]
        cc = np.where(sub.max(axis=0) > 0.08)[0]
        fx0, fx1 = fx0 + cc[0], fx0 + cc[-1] + 1
        frames.append(clean.crop((fx0, by0, fx1, by1)))
    cw = max(f.width for f in frames) + 8
    ch = (by1 - by0) + 8
    strip = Image.new('RGBA', (cw * n, ch), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        strip.alpha_composite(f, (i * cw + (cw - f.width) // 2, 4))
    strip.save(f'{OUT}/{name}.webp', 'WEBP', quality=88, method=6)
    meta[name] = {'n': n, 'w': int(cw), 'h': int(ch)}
# 骰子：相鄰兩格的煙霧在原圖裡左右重疊，直線切會切到別格的碎片。
# 改成依連通塊分格：每塊看它中心的 x 落在哪一格（splits 為格與格的分界 x）。
from scipy import ndimage
def cut_by_blobs(name, xr, yr, splits):
    (x0, x1), (y0, y1) = xr, yr
    blk = al[y0:y1, x0:x1]
    # 外光暈會把相鄰的塊黏在一起：先用不透明的核心分塊，半透明的光暈再歸給最近的核心
    core, cnt = ndimage.label(blk > 0.6)
    _, (iy, ix) = ndimage.distance_transform_edt(core == 0, return_indices=True)
    owner = np.where(blk > 0.03, core[iy, ix], 0)
    n = len(splits) + 1
    masks = [np.zeros_like(blk, bool) for _ in range(n)]
    for i, sl in enumerate(ndimage.find_objects(core)):
        if sl is None or (core[sl] == i + 1).sum() < 12: continue
        cx = x0 + (sl[1].start + sl[1].stop) / 2
        masks[sum(cx > s for s in splits)] |= owner == i + 1
    frames = []
    src = np.asarray(clean)[y0:y1, x0:x1]
    for m in masks:
        ys, xs = np.where(m)
        rgba = src.copy(); rgba[..., 3] = np.where(m, rgba[..., 3], 0)
        frames.append(Image.fromarray(rgba).crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)))
    cw = max(f.width for f in frames) + 8
    ch = max(f.height for f in frames) + 8
    strip = Image.new('RGBA', (cw * n, ch), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        strip.alpha_composite(f, (i * cw + (cw - f.width) // 2, ch - 4 - f.height))
    strip.save(f'{OUT}/{name}.webp', 'WEBP', quality=88, method=6)
    meta[name] = {'n': n, 'w': int(cw), 'h': int(ch)}
cut_by_blobs('dice', (8, 480), (246, 362), [106, 205, 295, 385])
json.dump(meta, open(f'{OUT}/fx.json', 'w'), indent=0)
print(json.dumps(meta))
