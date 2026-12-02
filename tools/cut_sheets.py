# 把 素材/ 裡的橫向動畫圖（透明底，一格一格左右排開）切成影格圖 public/img/fx/<name>.webp
# 用法：python3 tools/cut_sheets.py   （會更新 public/img/fx/fx.json）
#   dice      ← 素材/dice-sheet.webp      開局擲骰子（原圖第 1 格是落地的兩顆骰子，移到最後）
#   paw-slam  ← 素材/paw-slam-sheet.webp  出牌時貓掌拍牌
import json
import numpy as np
from PIL import Image

OUT = 'public/img/fx'
SHEETS = {
    'dice': ('素材/dice-sheet.webp', 5, lambda r: r[1:] + r[:1]),
    'paw-slam': ('素材/paw-slam-sheet.webp', 4, lambda r: r),
}
H = 200  # 輸出影格高度


def cut(name, src, n, order):
    im = Image.open(src).convert('RGBA')
    al = np.asarray(im)[:, :, 3] > 20
    cols = al.any(axis=0)
    # 依空白欄分格（連續空白 > 20px 才算格與格之間）
    runs, x, W = [], 0, len(cols)
    while x < W:
        if not cols[x]:
            x += 1
            continue
        s, gap = x, 0
        while x < W and gap <= 20:
            gap = 0 if cols[x] else gap + 1
            x += 1
        runs.append((s, x - gap))
    assert len(runs) == n, (name, runs)
    runs = order(runs)
    rows = np.where(al.any(axis=1))[0]
    y0, y1 = rows[0], rows[-1] + 1
    k = H / (y1 - y0)
    frames = [im.crop((s, y0, e, y1)) for s, e in runs]
    frames = [f.resize((round(f.width * k), H), Image.LANCZOS) for f in frames]
    cw, ch = max(f.width for f in frames) + 8, H + 8
    strip = Image.new('RGBA', (cw * n, ch), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        strip.alpha_composite(f, (i * cw + (cw - f.width) // 2, 4))
    strip.save(f'{OUT}/{name}.webp', 'WEBP', quality=90, method=6)
    return {'n': n, 'w': cw, 'h': ch}


meta = json.load(open(f'{OUT}/fx.json'))  # 保留其他特效（驚嘆號、汗滴、愛心、泡泡）的資料
meta.update({name: cut(name, *cfg) for name, cfg in SHEETS.items()})
json.dump(meta, open(f'{OUT}/fx.json', 'w'), indent=0)
print(meta)
