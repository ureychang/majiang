# 從原始貼紙表（透明背景）重新切出 24 隻貓：public/img/cats/c01～c24.webp
# 用法：python3 tools/cut_cats.py
# 每隻貓 = 一個大連通塊，加上外框 20px 內的小星星、音符；輸出寬 220。
import numpy as np
from PIL import Image
from scipy import ndimage

SHEETS = ['~/Downloads/麻將/萌貓麻將主題貼紙圖鑑-2.png', '~/Downloads/麻將/麻將主題萌貓貼圖大集合-1.png']
OUT_W, PAD = 220, 6

n = 0
for path in SHEETS:
    im = Image.open(__import__('os').path.expanduser(path)).convert('RGBA')
    a = np.asarray(im)
    m = a[:, :, 3] > 40
    lab, cnt = ndimage.label(m)
    sl = ndimage.find_objects(lab)
    sizes = ndimage.sum(m, lab, range(1, cnt + 1))
    big = [i for i in range(cnt) if sizes[i] > 3000]
    assert len(big) == 12, len(big)
    owner = np.zeros(cnt + 1, int)
    for i in big: owner[i + 1] = i + 1
    # 小塊（星星、音符、汗滴）歸給外框 20px 內、中心最近的那隻貓
    for j in range(cnt):
        if sizes[j] > 3000 or sizes[j] < 15: continue
        cy = (sl[j][0].start + sl[j][0].stop) / 2; cx = (sl[j][1].start + sl[j][1].stop) / 2
        best, bd = 0, 1e9
        for i in big:
            y0, y1, x0, x1 = sl[i][0].start - 20, sl[i][0].stop + 20, sl[i][1].start - 20, sl[i][1].stop + 20
            if not (y0 <= cy <= y1 and x0 <= cx <= x1): continue
            d = np.hypot(cy - (y0 + y1) / 2, cx - (x0 + x1) / 2)
            if d < bd: best, bd = i + 1, d
        owner[j + 1] = best
    lab = owner[lab]
    objs = [(sl[i], i + 1) for i in big]
    objs.sort(key=lambda o: (o[0][0].start // 300, o[0][1].start))
    for s, i in objs:
        n += 1
        keep = ndimage.binary_dilation(lab == i, iterations=2) & ~np.isin(lab, [0, i], invert=True)  # 含反鋸齒半透明邊
        rgba = a.copy()
        rgba[:, :, 3] = np.where(keep, rgba[:, :, 3], 0)
        ys, xs = np.where(keep & (a[:, :, 3] > 8))
        box = (max(xs.min() - PAD, 0), max(ys.min() - PAD, 0), min(xs.max() + PAD + 1, a.shape[1]), min(ys.max() + PAD + 1, a.shape[0]))
        cat = Image.fromarray(rgba).crop(box)
        h = round(cat.height * OUT_W / cat.width)
        cat.resize((OUT_W, h), Image.LANCZOS).save(f'public/img/cats/c{n:02d}.webp', 'WEBP', quality=90, method=6)
        print(f'c{n:02d}', box, (OUT_W, h))
