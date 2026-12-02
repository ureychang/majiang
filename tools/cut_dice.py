# 把 素材/dice-sheet.webp（5 格擲骰子動畫，透明底）切成橫向影格圖 public/img/fx/dice.webp
# 用法：python3 tools/cut_dice.py   （會更新 public/img/fx/fx.json 的 dice 欄位）
import json
import numpy as np
from PIL import Image

SRC, OUT = '素材/dice-sheet.webp', 'public/img/fx'
H = 200  # 輸出影格高度
im = Image.open(SRC).convert('RGBA')
a = np.asarray(im)
al = a[:, :, 3] > 20
cols = al.any(axis=0)
# 依空白欄分格（間隔 > 20px 才算格與格之間）
runs, x, W = [], 0, len(cols)
while x < W:
    if cols[x]:
        s = x
        gap = 0
        while x < W and gap <= 20:
            gap = 0 if cols[x] else gap + 1
            x += 1
        runs.append((s, x - gap))
    else:
        x += 1
assert len(runs) == 5, runs
rows = np.where(al.any(axis=1))[0]
y0, y1 = rows[0], rows[-1] + 1
# 原圖第 1 格是落地的兩顆骰子，放到最後：先翻滾，最後停在兩顆骰子
runs = runs[1:] + runs[:1]
frames = [im.crop((s, y0, e, y1)) for s, e in runs]
k = H / (y1 - y0)
frames = [f.resize((round(f.width * k), H), Image.LANCZOS) for f in frames]
cw, ch = max(f.width for f in frames) + 8, H + 8
strip = Image.new('RGBA', (cw * 5, ch), (0, 0, 0, 0))
for i, f in enumerate(frames):
    strip.alpha_composite(f, (i * cw + (cw - f.width) // 2, 4))
strip.save(f'{OUT}/dice.webp', 'WEBP', quality=90, method=6)
meta = json.load(open(f'{OUT}/fx.json'))
meta['dice'] = {'n': 5, 'w': cw, 'h': ch}
json.dump(meta, open(f'{OUT}/fx.json', 'w'), indent=0)
print(runs, (y0, y1), meta['dice'])
