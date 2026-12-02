"""把 素材/expressions/cXX-<表情>.webp（4×2 共 8 格）轉成遊戲用的橫向精靈圖。

輸出：public/img/cats/<表情>/cXX.webp（8 格橫排，每格同樣大小、貓在格子裡的位置不變）
用法：python3 tools/build_expressions.py [c01 c02 …]（不給代號就全部重做）
"""
import glob, os, re, sys
import numpy as np
from PIL import Image
from scipy import ndimage
from orange_tiles import recolor

SRC = '素材/expressions'
OUT = 'public/img/cats'
COLS, ROWS = 4, 2
FRAME = 240  # 每格輸出成 240×240 正方形（貓等比縮放、置中靠下）
FIT_HEIGHT = {'c02', 'c14'}  # 這些貓依高度填滿格子
TILE_CATS = {'c01', 'c15', 'c24'}  # 手拿綠底麻將牌的貓：輸出後把牌的綠底改成橘色（tools/orange_tiles.py）


def drop_edge_bits(cell):
    """鄰格的蒸氣、符號畫超過格線時，會在這格邊緣留下小碎片：碰到邊緣又很小的區塊直接清掉"""
    a = np.array(cell.getchannel('A'))
    lab, n = ndimage.label(a > 16)
    if n < 2:
        return cell
    sizes = ndimage.sum(np.ones_like(a), lab, range(1, n + 1))
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    kill = [i for i in edge if sizes[i - 1] < a.size * 0.004]
    if kill:
        a[np.isin(lab, kill)] = 0
        cell.putalpha(Image.fromarray(a))
    return cell


def body_box(cell):
    """貓本體（最大的一塊不透明區域）的範圍，不含旁邊飄的符號、蒸氣"""
    lab, n = ndimage.label(np.array(cell.getchannel('A')) > 128)
    if n == 0:
        return None
    big = 1 + int(np.argmax(ndimage.sum(np.ones(lab.shape), lab, range(1, n + 1))))
    ys, xs = np.nonzero(lab == big)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def match_first(cells):
    """第 1 格常是直接貼上的頭像，大小和其他格不同：縮放對齊到第 8 格（循環時接回第 1 格才不會縮一下）"""
    a, b = body_box(cells[0]), body_box(cells[-1])
    if not a or not b:
        return cells
    s = (b[3] - b[1]) / (a[3] - a[1])
    if abs(s - 1) < 0.02:
        return cells
    c = cells[0]
    t = c.resize((round(c.width * s), round(c.height * s)), Image.LANCZOS)
    # 本體底部、水平中心對齊第 8 格
    dx = round((b[0] + b[2]) / 2 - (a[0] + a[2]) / 2 * s)
    dy = round(b[3] - a[3] * s)
    out = Image.new('RGBA', c.size, (0, 0, 0, 0))
    out.paste(t, (dx, dy), t)
    return [out] + cells[1:]


done = {}
for path in sorted(glob.glob(os.path.join(SRC, 'c??-*.webp'))):
    m = re.match(r'(c\d\d)-(\w+)\.webp$', os.path.basename(path))
    if not m:
        continue
    cat, expr = m.groups()
    if sys.argv[1:] and cat not in sys.argv[1:]:
        continue
    im = Image.open(path).convert('RGBA')
    cw, ch = im.width / COLS, im.height / ROWS
    cells = [drop_edge_bits(im.crop((round(c * cw), round(r * ch), round((c + 1) * cw), round((r + 1) * ch))))
             for r in range(ROWS) for c in range(COLS)]
    if expr != 'happy':  # 開心是舊做法（每格都在跳），不是從頭像開始的循環
        cells = match_first(cells)
    # 所有格子的不透明範圍取聯集，裁切時共用同一個框，貓才不會亂跳
    boxes = [c.getchannel('A').point(lambda v: 255 if v > 16 else 0).getbbox() for c in cells]
    x0 = min(b[0] for b in boxes); y0 = min(b[1] for b in boxes)
    x1 = max(b[2] for b in boxes); y1 = max(b[3] for b in boxes)
    # 畫面偏寬的貓（旁邊的符號、蒸氣把框撐寬）改用高度填滿，兩側超出的裝飾裁掉，貓才和其他隻一樣大
    k = FRAME / ((y1 - y0) if cat in FIT_HEIGHT else max(x1 - x0, y1 - y0))
    fw, fh = round((x1 - x0) * k), round((y1 - y0) * k)
    strip = Image.new('RGBA', (FRAME * len(cells), FRAME), (0, 0, 0, 0))
    for i, c in enumerate(cells):
        t = c.crop((x0, y0, x1, y1)).resize((fw, fh), Image.LANCZOS)
        if fw > FRAME:
            t = t.crop(((fw - FRAME) // 2, 0, (fw - FRAME) // 2 + FRAME, fh))
        strip.paste(t, (i * FRAME + (FRAME - t.width) // 2, FRAME - fh))
    os.makedirs(os.path.join(OUT, expr), exist_ok=True)
    out = os.path.join(OUT, expr, cat + '.webp')
    strip.save(out, quality=88, method=6)
    if cat in TILE_CATS:
        recolor(out, True)
    done.setdefault(expr, []).append((cat, fw, fh))

for expr, items in done.items():
    print(expr, ' '.join(f'{c}:{w}x{h}' for c, w, h in items))
