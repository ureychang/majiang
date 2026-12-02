# 把首頁背景右上角原本畫好的「設定」圓鈕擦掉，改由 public/img/ui/btn-settings.webp 疊上去。
# 背景是失焦的直向窗框（左：窗外櫻花、右：木柱），所以圓內每一直行
# 都用圓上緣與下緣外面的顏色上下漸變補起來，直向的窗框線條會自然接上。
import cv2
import numpy as np
SRC, OUT = '素材/lobby-bg-orig.jpg', 'public/img/lobby-bg.jpg'
im = cv2.imread(SRC).astype(np.float32)
H, W = im.shape[:2]
cx, cy, R = 1595, 94, 60  # 舊圓鈕中心、半徑（含陰影）
out = im.copy()
for x in range(cx - R, cx + R + 1):
    h = int(np.sqrt(max(R * R - (x - cx) ** 2, 0)))
    y0, y1 = max(cy - h - 3, 0), min(cy + h + 3, H - 1)
    top = im[max(y0 - 4, 0):y0 + 1, x].mean(axis=0)
    bot = im[y1:y1 + 5, x].mean(axis=0)
    t = np.linspace(0, 1, y1 - y0 + 1)[:, None]
    out[y0:y1 + 1, x] = top * (1 - t) + bot * t
# 補好的區域稍微柔化，邊緣羽化接回原圖
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
d = np.hypot(xx - cx, yy - cy)
soft = cv2.GaussianBlur(out, (0, 0), 2.5)
m = np.clip((R + 2 - d) / 6, 0, 1)[..., None]
out = im * (1 - m) + soft * m
cv2.imwrite(OUT, np.clip(out, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 92])
print('ok')
