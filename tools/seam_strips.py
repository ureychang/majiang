# 九宮格（border-image）接縫墊底圖
# 牌桌整個畫面有縮放，border-image 切開的幾塊會落在半個像素上，接縫透出一條細線。
# 這裡從每張框圖切出「接縫那一段」的窄條，CSS 墊在 border-image 底下：接縫處露出來的是同樣的圖，就看不到線。
#   三段式（左圓頭＋中間＋右圓頭）：按鈕 kit/btn-*.webp、狀態列、緞帶 → <名>-m.webp（中間一小段，橫向拉長用）
#   九塊式：panel-frame（金框）、panel-ring（中空金框）→ <名>-t/-b/-l/-r（四邊各一窄條）、panel-frame-c（中心）
# 用法：python3 tools/seam_strips.py   （框圖重畫後重跑一次）
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / 'public' / 'img'
W = 8  # 窄條寬度（像素）：內容是橫向／直向一致的，拉長後一樣


def save(im, path):
    im.save(path, 'WEBP', lossless=True)
    print(path.relative_to(ROOT.parent.parent), im.size)


def mid_strip(src):
    im = Image.open(src).convert('RGBA')
    w, h = im.size
    c = w // 2
    save(im.crop((c - W // 2, 0, c + W // 2, h)), src.with_name(src.stem + '-m.webp'))


def nine(src, s, center=True):
    im = Image.open(src).convert('RGBA')
    w, h = im.size
    cx, cy = w // 2, h // 2
    save(im.crop((cx - W // 2, 0, cx + W // 2, s)), src.with_name(src.stem + '-t.webp'))
    save(im.crop((cx - W // 2, h - s, cx + W // 2, h)), src.with_name(src.stem + '-b.webp'))
    save(im.crop((0, cy - W // 2, s, cy + W // 2)), src.with_name(src.stem + '-l.webp'))
    save(im.crop((w - s, cy - W // 2, w, cy + W // 2)), src.with_name(src.stem + '-r.webp'))
    if center:
        save(im.crop((s, s, w - s, h - s)).resize((32, 32), Image.LANCZOS), src.with_name(src.stem + '-c.webp'))


for f in sorted((ROOT / 'kit').glob('btn-*.webp')):
    if not f.stem.endswith('-m'):
        mid_strip(f)
mid_strip(ROOT / 'ui' / 'status-bar.webp')
mid_strip(ROOT / 'm' / 'detail-ribbon.webp')
nine(ROOT / 'm' / 'panel-frame.webp', 85)
nine(ROOT / 'm' / 'panel-ring.webp', 85, center=False)
