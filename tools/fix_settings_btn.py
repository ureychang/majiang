# 把首頁背景右上角原本畫好的「設定」圓鈕擦掉（用周圍背景補），
# 改由 public/img/ui/btn-settings.webp 疊上去，才不會在新按鈕周圍露出舊的圓邊。
import cv2
import numpy as np
SRC, OUT = '素材/lobby-bg-orig.jpg', 'public/img/lobby-bg.jpg'
im = cv2.imread(SRC)
H, W = im.shape[:2]
cx, cy, R = 1595, 94, 66  # 舊圓鈕中心與半徑（含陰影再放寬一點）
mask = np.zeros((H, W), np.uint8)
cv2.circle(mask, (cx, cy), R, 255, -1)
out = cv2.inpaint(im, mask, 9, cv2.INPAINT_TELEA)
# 補過的地方略為模糊，跟原本失焦的背景質感一致
blur = cv2.GaussianBlur(out, (0, 0), 6)
soft = cv2.GaussianBlur(mask, (0, 0), 6).astype(np.float32)[..., None] / 255
out = (out * (1 - soft) + blur * soft).astype(np.uint8)
cv2.imwrite(OUT, out, [cv2.IMWRITE_JPEG_QUALITY, 92])
print('ok', W, H)
