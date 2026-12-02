# 重畫首頁右上角「設定」圓形底（原圖左側邊緣糊進背景）
import numpy as np
from PIL import Image, ImageFilter
SRC, OUT = '素材/lobby-bg-orig.jpg', 'public/img/lobby-bg.jpg'
im = Image.open(SRC).convert('RGB'); a = np.asarray(im).astype(np.float32)
H, W, _ = a.shape
cx, cy, R = 1595.0, 92.0, 50.0
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
d = np.hypot(xx - cx, yy - cy)
# 陰影（往下偏移、柔邊）
ds = np.hypot(xx - cx, yy - (cy + 5))
sh = np.clip((R + 6 - ds) / 10, 0, 1) * 0.28
a = a * (1 - sh[..., None]) + np.array([90, 50, 30]) * sh[..., None]
# 圓底：中心奶油白 → 邊緣微暖
t = np.clip(d / R, 0, 1)[..., None]
fill = np.array([255, 248, 238]) * (1 - t) + np.array([248, 226, 210]) * t
# 外圈細邊
rim = np.clip(1 - np.abs(d - (R - 1.5)) / 1.8, 0, 1)[..., None]
fill = fill * (1 - rim * .55) + np.array([214, 168, 140]) * rim * .55
cov = np.clip(R - d + .5, 0, 1)[..., None]  # 反鋸齒
a = a * (1 - cov) + fill * cov
# 內部（齒輪＋文字）用原圖，40～44 之間羽化
orig = np.asarray(im).astype(np.float32)
k = np.clip((44 - d) / 5, 0, 1)[..., None]
# 原圖內部偏暗的奶油色調亮一點以對齊新底色
a = a * (1 - k) + orig * k
Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(OUT, quality=92)
