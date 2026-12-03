"""把「源泉圓體 TW」切成網頁字體（public/fonts/），全遊戲（含玩家暱稱）統一用這套字。

- core：遊戲介面、貓咪名字用到的字，開頁就載。
- 其餘所有字（含罕見字）按 Unicode 順序切成小片，各自宣告 unicode-range，
  瀏覽器只下載畫面上實際出現的字所在的那幾片，所以玩家暱稱用任何字都是同一套字體。
- 產出 public/fonts/fonts.css（index.html 已引用），不用手改。

新增介面文字、貓咪名字之後跑一次：python3 tools/build_font.py
需要本機裝好 GenSenMaruGothicTW-Bold.ttf / -Heavy.ttf（~/Library/Fonts）和 fonttools（pyftsubset）。
"""
import glob, os, re, shutil, subprocess, tempfile
from concurrent.futures import ThreadPoolExecutor
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_DIR = os.path.expanduser('~/Library/Fonts')
OUT = os.path.join(ROOT, 'public/fonts')
SRC = ['public/**/*.html', 'public/**/*.js', 'public/**/*.css', 'lib/**/*.js', 'worker/**/*.js', 'server.js']
EXTRA = '，。、！？：；「」『』（）《》〈〉…—～．·・％＋－×÷０１２３４５６７８９／｜'
CHUNK = 160  # 每片字數：一片約 40KB
WEIGHTS = {'bold': ('Bold', '100 799'), 'heavy': ('Heavy', '800 1000')}

def ranges(cps):
    cps = sorted(cps); out = []; s = p = cps[0]
    for c in cps[1:]:
        if c == p + 1: p = c; continue
        out.append((s, p)); s = p = c
    out.append((s, p))
    return ', '.join(f'U+{a:X}' if a == b else f'U+{a:X}-{b:X}' for a, b in out)

def subset(src, cps, out):
    with tempfile.NamedTemporaryFile('w', suffix='.txt', delete=False) as tf:
        tf.write(','.join(f'{c:X}' for c in cps))
    subprocess.run(['pyftsubset', src, f'--unicodes-file={tf.name}', '--flavor=woff', '--layout-features=*',
                    '--no-hinting', '--desubroutinize', f'--output-file={out}'],
                   check=True, stderr=subprocess.DEVNULL)
    os.unlink(tf.name)

core = set(range(0x20, 0x7f)) | {ord(c) for c in EXTRA}
for pat in SRC:
    for f in glob.glob(os.path.join(ROOT, pat), recursive=True):
        with open(f, encoding='utf-8') as fh:
            text = fh.read()
            core |= {ord(c) for c in text if ord(c) > 0x7f}
            # JS 裡用 \uXXXX 寫的字也算
            core |= {int(h, 16) for h in re.findall(r'\\u([0-9a-fA-F]{4})', text) if int(h, 16) > 0x7f}

shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT)
css = ['/* 由 tools/build_font.py 產生，請勿手改。源泉圓體 TW（SIL OFL 1.1，見 LICENSE.txt） */']
jobs = []
for key, (name, wrange) in WEIGHTS.items():
    src = os.path.join(FONT_DIR, f'GenSenMaruGothicTW-{name}.ttf')
    allcps = set(TTFont(src, lazy=True).getBestCmap())
    core_w = sorted(core & allcps)
    # 小片照 Unicode 連續切（不扣掉 core 的字，unicode-range 才會短）；core 宣告在最後，
    # 依 CSS 規則最後宣告的先被採用，所以遊戲用字一律走 core，不會為它多下載小片
    rest = sorted(allcps)
    parts = [(f'{i:03d}', rest[j:j + CHUNK]) for i, j in enumerate(range(0, len(rest), CHUNK))] + [('core', core_w)]
    for tag, cps in parts:
        fn = f'{key}-{tag}.woff'
        jobs.append((src, cps, os.path.join(OUT, fn)))
        css.append(f'@font-face {{ font-family: "MiaoMaru"; src: url("/fonts/{fn}") format("woff"); '
                   f'font-weight: {wrange}; font-display: swap; unicode-range: {ranges(cps) if tag == "core" else ranges([cps[0], cps[-1]]) if cps[0] == cps[-1] else f"U+{cps[0]:X}-{cps[-1]:X}"}; }}')
with ThreadPoolExecutor(max_workers=os.cpu_count() or 4) as ex:
    list(ex.map(lambda j: subset(*j), jobs))
with open(os.path.join(OUT, 'fonts.css'), 'w', encoding='utf-8') as fh:
    fh.write('\n'.join(css) + '\n')
with open(os.path.join(OUT, 'LICENSE.txt'), 'w', encoding='utf-8') as fh:
    fh.write("""These files are subsets of GenSen Maru Gothic TW (源泉圓體) by ButTaiwan,
a modified font of Source Han Sans (Copyright 2014-2017 Adobe, with Reserved Font Name 'Source').
https://github.com/ButTaiwan/gensen-font

This Font Software is licensed under the SIL Open Font License, Version 1.1.
Full license text: https://openfontlicense.org/open-font-license-official-text/
""")
sizes = [os.path.getsize(j[2]) for j in jobs]
print(f'{len(jobs)} files, core {len(core)} chars, total {sum(sizes)//1024} KB, '
      f'core files {[os.path.getsize(os.path.join(OUT, k + "-core.woff"))//1024 for k in WEIGHTS]} KB, '
      f'largest chunk {max(sizes)//1024} KB')
