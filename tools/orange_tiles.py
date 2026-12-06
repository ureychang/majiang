# 把圖裡麻將牌「綠色的底層」改成橘色（和牌背 --tile-back 同色系），牌面上的綠字（發、索子）和貓的綠色衣服不動。
# 用法：
#   python3 tools/orange_tiles.py --scan  圖檔…   只列出每張圖會改幾個像素
#   python3 tools/orange_tiles.py 圖檔…           直接改寫圖檔
# 重新產生貓圖或表情精靈圖（tools/cut_cats.py、tools/build_expressions.py）之後要再跑一次。
#
# 怎麼分辨：牌的底層是深綠（色相約 122～165°、明度 < 0.62）；恐龍裝是偏黃的淺綠（色相 < 118°），不會選到。
# 選到的綠色連通塊，如果被米白牌面圍住（落在牌面範圍內），就是牌上的字 → 跳過。
# 偵測不是百分之百：綠色背帶、按鈕也可能被選到，所以只對確認有麻將牌的圖執行（先 --scan 檢查）。
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

def hsv(a):
    rgb = a[..., :3]
    mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    with np.errstate(divide='ignore', invalid='ignore'):
        h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
        s = np.where(mx > 0, d / mx, 0)
    return np.nan_to_num(h), s, mx

def hsv2rgb(h, s, v):
    i = np.floor(h / 60) % 6; f = h / 60 - np.floor(h / 60)
    p, q, t = v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))
    sel = [i == k for k in range(6)]
    r = np.select(sel, [v, q, p, p, t, v]); g = np.select(sel, [t, v, v, q, p, p]); b = np.select(sel, [p, p, t, v, v, q])
    return np.stack([r, g, b], -1)

def tile_back_mask(a):
    h, s, v = hsv(a)
    alpha = a[..., 3]
    green = (h >= 122) & (h <= 165) & (s > 0.3) & (v < 0.62) & (alpha > 0.3)
    cream = (v > 0.8) & (s < 0.25) & (alpha > 0.8)
    inside_face = ndimage.binary_fill_holes(cream)  # 牌面（含被它包住的字）
    lab, n = ndimage.label(green, structure=np.ones((3, 3)))
    keep = np.zeros_like(green)
    for i in range(1, n + 1):
        comp = lab == i
        size = comp.sum()
        if size < 6: continue
        ring = ndimage.binary_dilation(comp, iterations=2) & ~comp
        if ring.sum() and (cream & ring).sum() / ring.sum() > 0.5: continue  # 四周都是牌面：牌上的字
        if (inside_face & comp).sum() > 0.3 * size: continue  # 落在牌面範圍內：牌上的字
        near_face = (ndimage.binary_dilation(comp, iterations=6) & cream).sum()
        if near_face < 4: continue  # 附近沒有米白牌面：不是麻將牌
        keep |= comp
    return keep, h, s, v

def recolor(path, apply):
    im = Image.open(path).convert('RGBA')
    a = np.asarray(im).astype(float) / 255
    mask, h, s, v = tile_back_mask(a)
    n = int(mask.sum())
    if apply and n:
        out = a.copy()
        rgb = hsv2rgb(np.full(h.shape, 28.0), np.minimum(1, s * 0.95), np.minimum(1, v * 1.7))
        out[..., :3] = np.where(mask[..., None], rgb, a[..., :3])
        img = Image.fromarray((out * 255).round().astype('uint8'))
        if path.lower().endswith(('.jpg', '.jpeg')):
            img.convert('RGB').save(path, quality=92)  # JPEG 沒有透明度
        else:
            img.save(path, **({'quality': 92, 'method': 6} if path.endswith('.webp') else {}))
    return n

if __name__ == '__main__':
    args = sys.argv[1:]
    apply = '--scan' not in args
    for p in [x for x in args if not x.startswith('--')]:
        n = recolor(p, apply)
        if n: print(f'{n:6d}  {p}')
