# 用設定鈕（public/img/ui/btn-settings.webp）當底，畫出大廳的圓形排行榜鈕：public/img/ui/btn-rank-round.webp
# 做法：把圓鈕裡的齒輪和「設定」字抹成背景色，放上獎盃圖示，再寫「排行榜」
# 用法：python3 tools/make_rank_btn.py
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

base = np.asarray(Image.open('public/img/ui/btn-settings.webp').convert('RGBA')).astype(float)
h, w = base.shape[:2]
cx, cy, R = 118, 120, 87          # 圓鈕中心、要抹掉的內圈半徑
out = base.copy()
for y in range(cy - R, cy + R + 1):
    dx = int((R * R - (y - cy) ** 2) ** .5)
    l, r = base[y, cx - dx - 3], base[y, cx + dx + 3]   # 內圈外緣左右兩邊的底色
    for x in range(cx - dx, cx + dx + 1):
        t = (x - (cx - dx - 3)) / (2 * dx + 6)
        out[y, x, :3] = l[:3] * (1 - t) + r[:3] * t
im = Image.fromarray(out.clip(0, 255).astype('uint8'))
# 內圈邊緣柔一點，避免看出抹過的痕跡
mask = Image.new('L', (w, h), 0)
ImageDraw.Draw(mask).ellipse((cx - R + 2, cy - R + 2, cx + R - 2, cy + R - 2), fill=255)
im = Image.composite(im, Image.fromarray(base.astype('uint8')), mask)

cup = Image.open('public/img/icon-rank.webp').convert('RGBA')
cup.thumbnail((92, 82), Image.LANCZOS)
im.alpha_composite(cup, (cx - cup.width // 2, 50))

font = ImageFont.truetype(os.path.expanduser('~/Library/Fonts/GenSenMaruGothicTW-Heavy.ttf'), 42)
d = ImageDraw.Draw(im)
text = '排行榜'
tw = d.textlength(text, font=font)
d.text((cx - tw / 2, 138), text, font=font, fill=(74, 36, 18, 255))
im.save('public/img/ui/btn-rank-round.webp', 'WEBP', quality=92, method=6)
print('saved', im.size)
