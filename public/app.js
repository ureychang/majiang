/* 台灣麻將 Online — 前端 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const WINDS = MJ.WINDS;
  const CALL_WORDS = [['自摸', '自摸'], ['胡了', '胡'], ['加槓', '槓'], ['暗槓', '槓'], [' 槓 ', '槓'], [' 碰 ', '碰'], [' 吃 ', '吃'], ['流局', '流局']];

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無痕模式 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  const S = {
    mode: null,          // 'solo' | 'online'
    ws: null, queue: [],
    view: null, room: null, table: null,
    selected: -1, selKey: '',
    feed: [], logHand: -1, logCount: 0,
    clockOffset: 0,
    hideResult: false, resultHand: -1,
    id: null,
    level: 'normal',
    avatar: null,
    hints: true,
  };
  const LEVEL_NAMES = { easy: '簡單', normal: '普通', hard: '困難' };
  if (LEVEL_NAMES[store.get('mj_level')]) S.level = store.get('mj_level');
  S.hints = store.get('mj_hints') !== '0';
  S.auto = store.get('mj_auto') === '1'; // 聽牌後：true＝電腦自動出牌（摸什麼打什麼、能胡就胡），false＝人工出牌
  S.avatar = store.get('mj_avatar');
  if (!MJTable.validAvatar(S.avatar)) { S.avatar = MJTable.pickAvatars([], 1)[0]; store.set('mj_avatar', S.avatar); }
  // 玩家 ID 以分頁為單位（重新整理仍可接回原座位）
  try { S.id = sessionStorage.getItem('mj_id'); } catch { /* ignore */ }
  if (!S.id) S.id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  try { sessionStorage.setItem('mj_id', S.id); } catch { /* ignore */ }

  // ---------- 共用 ----------
  function show(id) {
    document.querySelectorAll('.screen').forEach((el) => el.classList.toggle('active', el.id === id));
  }
  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }
  // 暱稱：登入後就是帳號名稱（不能另外改，牌桌、房間、排行榜都一致）；沒登入時用自己輸入的暱稱
  function loggedName() { return S.acct && S.acct.token && S.acct.username ? S.acct.username : ''; }
  function myName() {
    const acct = loggedName();
    const n = acct || $('#nameInput').value.trim().slice(0, 12) || '玩家';
    if (!acct) store.set('mj_name', n); // 訪客暱稱另外存，登出後換回來
    $('#meName').textContent = n;
    return n;
  }
  /** 依登入狀態切換暱稱欄：登入後顯示帳號名稱、不能修改 */
  function syncName() {
    const input = $('#nameInput');
    if (!input) return;
    const acct = loggedName();
    input.readOnly = !!acct;
    input.value = acct || store.get('mj_name') || '';
    input.title = acct ? '登入後暱稱就是帳號名稱' : '';
    $('#nameNote').classList.toggle('hidden', !acct);
    myName();
  }
  // 貓咪角色
  const AVATARS = MJTable.AVATARS;
  const catSrc = (a) => `/img/cats/${AVATARS.includes(a) ? a : 'c01'}.webp`;
  const catImg = (a, cls) => `<img class="${cls || 'avatar'}" src="${catSrc(a)}" alt="">`;
  // 表情動畫（8 格精靈圖，tools/build_expressions.py 產生）：有圖的貓在這些反應時改播動畫
  // 十五種表情 24 隻貓都畫好了（yum、love、win、dealin、tenpai、call 在下面補上）；之後若新增只畫了部分貓的表情，在這裡改成列出有圖的貓
  const EXPR = Object.fromEntries(['happy', 'angry', 'sad', 'slam', 'think', 'nervous', 'scared', 'sleepy', 'play'].map((k) => [k, AVATARS]));
  EXPR.yum = AVATARS;
  EXPR.win = AVATARS; // 胡牌：驚喜→舉手歡呼噴紙花→落回，圖裡畫了紙花、閃光、星星
  EXPR.call = AVATARS; // 吃碰槓：驚喜「！」→得意指向前方→眨眼比讚，圖裡畫了驚嘆號和星星閃光
  EXPR.tenpai = AVATARS; // 聽牌：斜眼得意笑→摀嘴偷笑（音符、閃光）；「聽」泡泡保留，比較好認
  EXPR.dealin = AVATARS; // 放槍：僵住→臉發青→石化→靈魂飄出→吸回→嘆氣，圖裡畫了裂痕、靈魂、小烏雲
  EXPR.love = AVATARS;
  // 放槍（shock）播放槍動畫；自己打出的牌被吃碰槓（mad）時播生氣動畫；一局結束沒胡的人（slump）播難過動畫；聽牌（tenpai）播聽牌動畫
  const EXPR_OF = { win: 'win', chi: 'call', pong: 'call', kong: 'call', yum: 'yum', love: 'love', tenpai: 'tenpai', shock: 'dealin', mad: 'angry', slump: 'sad', slam: 'slam', think: 'think', hurry: 'nervous', flinch: 'scared', sleep: 'sleepy', off: 'sleepy', play: 'play' };
  // 表情精靈圖自己畫了特效（生氣的💢、難過的淚滴、思考泡泡、毛線球……），不再疊程式特效；只有吃碰槓、聽牌、胡牌還有程式畫的特效
  const seatCat = (a, kind) => {
    const ex = EXPR_OF[kind];
    if (ex && EXPR[ex].includes(a)) return `<i class="pcat-img pcat-spr spr-${kind} sx-${ex}" style="background-image:url(/img/cats/${ex}/${a}.webp)"></i>`;
    return catImg(a, 'pcat-img');
  };
  // 排行榜頭像：有開心表情的貓播 8 格連續動畫，沒有的用靜態圖
  const rankCat = (a) => (EXPR.happy.includes(a)
    ? `<i class="rk-spr" style="background-image:url(/img/cats/happy/${a}.webp)"></i>`
    : `<img src="${catSrc(a)}" alt="">`);
  function openPanel(id) { document.querySelectorAll('.modal.panel').forEach((m) => m.classList.add('hidden')); $(id).classList.remove('hidden'); }
  function closePanels() { document.querySelectorAll('.modal.panel').forEach((m) => m.classList.add('hidden')); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // 棄牌太多、河的框放不下時，把這一家的河牌逐步縮小，免得溢出蓋到名牌上（只在設計稿版面 body.wide）
  function fitRiver(river) {
    river.style.removeProperty('--rw');
    river.style.removeProperty('top');
    river.style.removeProperty('height');
    if (!document.body.classList.contains('wide')) return;
    // 直式版面：左右兩家的副露、花牌排在河的正上方，排成好幾行時把河往下推，不要疊在一起
    const rel = river.dataset.rel;
    const opp = document.body.classList.contains('tall') && (rel === '1' || rel === '3') && document.querySelector(`.opp[data-rel="${rel}"]`);
    if (opp && opp.children.length) {
      const rr = river.getBoundingClientRect();
      const k = rr.height ? river.offsetHeight / rr.height : 1; // 螢幕 px → 設計稿 px
      let bottom = -Infinity;
      opp.querySelectorAll('.tile').forEach((t) => { bottom = Math.max(bottom, t.getBoundingClientRect().bottom); });
      const push = Math.ceil((bottom - rr.top) * k) + 6;
      if (push > 0) {
        river.style.top = `${river.offsetTop + push}px`;
        river.style.height = `${Math.max(60, river.offsetHeight - push)}px`;
      }
    }
    if (!river.children.length) return;
    const span = () => {
      let top = Infinity, bottom = -Infinity;
      for (const c of river.children) { top = Math.min(top, c.offsetTop); bottom = Math.max(bottom, c.offsetTop + c.offsetHeight); }
      return bottom - top;
    };
    const max = parseFloat(getComputedStyle(river).getPropertyValue('--rw')) || 0;
    const fits = () => span() <= river.clientHeight + 1;
    if (max <= 16 || fits()) return;
    // 二分搜尋放得下的最大牌寬（每次量高度都會重排，一次縮 1px 太慢）
    let lo = 16, hi = max - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      river.style.setProperty('--rw', `${mid}px`);
      if (fits()) lo = mid; else hi = mid - 1;
    }
    river.style.setProperty('--rw', `${lo}px`);
  }

  function tileEl(t, cls) {
    const d = document.createElement('div');
    d.className = 'tile' + (cls ? ' ' + cls : '');
    if (t == null || t < 0) { d.classList.add('back'); return d; }
    if (t < 27) {
      const s = (t / 9) | 0;
      d.classList.add(['man', 'pin', 'sou'][s]);
      d.innerHTML = s === 0 ? `<span class="n">${MJ.NUMS[t % 9]}</span><span class="s">${MJ.SUITS[s]}</span>` : suitSVG(s, (t % 9) + 1);
    } else if (t < 34) {
      d.classList.add('honor', t >= 31 ? ['zhong', 'fa', 'bai'][t - 31] : 'wind');
      d.innerHTML = `<span class="h">${t === 33 ? '' : MJ.HONORS[t - 27]}</span>`;
    } else {
      d.classList.add('flower');
      d.innerHTML = `<span class="h">${MJ.FLOWERS[t - 34]}</span>`;
    }
    d.title = MJ.tileName(t);
    return d;
  }
  // 筒子、條子用圖案畫（viewBox 100×130）
  const PIN_C = { b: '#1f4fa8', g: '#1e8a4c', r: '#d22b2b' };
  const PIN_LAYOUT = {
    1: [[50, 65, 'g', 36]],
    2: [[50, 36, 'g'], [50, 94, 'b']],
    3: [[24, 24, 'b'], [50, 65, 'r'], [76, 106, 'g']],
    4: [[28, 36, 'b'], [72, 36, 'g'], [28, 94, 'g'], [72, 94, 'b']],
    5: [[26, 28, 'b'], [74, 28, 'g'], [50, 65, 'r'], [26, 102, 'g'], [74, 102, 'b']],
    6: [[30, 24, 'g'], [70, 24, 'g'], [30, 70, 'r'], [70, 70, 'r'], [30, 106, 'r'], [70, 106, 'r']],
    7: [[22, 16, 'g'], [50, 30, 'g'], [78, 44, 'g'], [30, 78, 'r'], [70, 78, 'r'], [30, 110, 'r'], [70, 110, 'r']],
    8: [[30, 17, 'b'], [70, 17, 'b'], [30, 49, 'b'], [70, 49, 'b'], [30, 81, 'b'], [70, 81, 'b'], [30, 113, 'b'], [70, 113, 'b']],
    9: [[20, 22, 'b'], [50, 22, 'b'], [80, 22, 'b'], [20, 65, 'r'], [50, 65, 'r'], [80, 65, 'r'], [20, 108, 'g'], [50, 108, 'g'], [80, 108, 'g']],
  };
  const SOU_LAYOUT = { // [x, y, color] 每根竹子高 34
    2: [[50, 32, 'g'], [50, 98, 'g']],
    3: [[50, 32, 'g'], [28, 98, 'g'], [72, 98, 'g']],
    4: [[30, 32, 'g'], [70, 32, 'g'], [30, 98, 'g'], [70, 98, 'g']],
    5: [[24, 32, 'g'], [76, 32, 'g'], [50, 65, 'r'], [24, 98, 'g'], [76, 98, 'g']],
    6: [[20, 32, 'g'], [50, 32, 'g'], [80, 32, 'g'], [20, 98, 'g'], [50, 98, 'g'], [80, 98, 'g']],
    7: [[50, 22, 'r'], [20, 65, 'g'], [50, 65, 'g'], [80, 65, 'g'], [20, 108, 'g'], [50, 108, 'g'], [80, 108, 'g']],
    8: [[14, 32, 'g'], [38, 32, 'g'], [62, 32, 'g'], [86, 32, 'g'], [14, 98, 'g'], [38, 98, 'g'], [62, 98, 'g'], [86, 98, 'g']],
    9: [[20, 22, 'g'], [50, 22, 'r'], [80, 22, 'g'], [20, 65, 'g'], [50, 65, 'r'], [80, 65, 'g'], [20, 108, 'g'], [50, 108, 'r'], [80, 108, 'g']],
  };
  function suitSVG(s, n) {
    let g = '';
    if (s === 1) {
      for (const [x, y, c, big] of PIN_LAYOUT[n]) {
        const r = big || (n >= 7 ? 14 : n >= 5 ? 17 : n >= 3 ? 19 : 22);
        const col = PIN_C[c];
        g += `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="${col}" stroke-width="${r * .28}"/>` +
          `<circle cx="${x}" cy="${y}" r="${r * .52}" fill="none" stroke="${col}" stroke-width="${r * .16}"/>` +
          `<circle cx="${x}" cy="${y}" r="${r * .2}" fill="${n === 1 ? PIN_C.r : col}"/>`;
        if (n === 1) { // 一筒：中間放貓爪
          g += `<g fill="${PIN_C.r}"><ellipse cx="50" cy="71" rx="9" ry="7.5"/><circle cx="39" cy="61" r="3.6"/><circle cx="46" cy="55" r="3.6"/><circle cx="54" cy="55" r="3.6"/><circle cx="61" cy="61" r="3.6"/></g>`;
        }
      }
    } else if (n === 1) { // 一條：大貓爪
      g = `<g fill="#1e8a4c"><ellipse cx="50" cy="80" rx="24" ry="20"/><circle cx="22" cy="52" r="10"/><circle cx="40" cy="36" r="10"/><circle cx="60" cy="36" r="10"/><circle cx="78" cy="52" r="10"/></g>` +
        `<ellipse cx="50" cy="80" rx="12" ry="9" fill="#d22b2b"/>`;
    } else {
      const narrow = n >= 8 ? 8.5 : n >= 6 ? 10 : 11.5;
      for (const [x, y, c] of SOU_LAYOUT[n]) {
        const col = c === 'r' ? '#d22b2b' : '#1e8a4c', dark = c === 'r' ? '#8f1717' : '#0f5c30';
        const hh = n === 7 || n === 9 || n === 5 ? 19 : 26;
        g += `<rect x="${x - narrow}" y="${y - hh}" width="${narrow * 2}" height="${hh * 2}" rx="${narrow * .8}" fill="${col}"/>` +
          `<rect x="${x - narrow}" y="${y - 2.5}" width="${narrow * 2}" height="5" fill="${dark}"/>` +
          `<rect x="${x - narrow * .35}" y="${y - hh + 4}" width="${narrow * .5}" height="${hh * .55}" rx="2" fill="#fff" opacity=".45"/>`;
      }
    }
    return `<svg class="suit" viewBox="0 0 100 130" aria-hidden="true">${g}</svg>`;
  }
  function tilesHTML(tiles, cls) {
    const wrap = document.createElement('div');
    tiles.forEach((t) => wrap.appendChild(tileEl(t, cls)));
    return wrap.innerHTML;
  }
  function meldEl(m, cls, mine) {
    const d = document.createElement('div');
    d.className = 'meld';
    let tiles = m.tiles;
    if (m.type === 'ankong') tiles = mine || tiles[0] < 0 ? [-1, tiles[1], tiles[2], -1] : tiles;
    tiles.forEach((t) => d.appendChild(tileEl(t, cls)));
    return d;
  }

  // ---------- 寬螢幕：照設計圖（1672×941）等比例縮放 ----------
  const STAGE_W = 1672, STAGE_H = 941;
  // 直向畫面另一張設計畫布（750×1500）
  const TALL_W = 750, TALL_H = 1500;
  function fitStage() {
    // 牌桌一律用設計畫布；橫向用 1672×941，直向用 750×1500
    const tall = !(innerWidth / innerHeight >= 1.2 && innerWidth >= 560);
    document.body.classList.add('wide');
    document.body.classList.toggle('tall', tall);
    const k = tall ? Math.min(innerWidth / TALL_W, innerHeight / TALL_H) : Math.min(innerWidth / STAGE_W, innerHeight / STAGE_H);
    document.documentElement.style.setProperty('--k', k);
    // 首頁：比設計稿寬的螢幕改成填滿寬度（不留左右模糊），多出來的高度主要從下方裁掉，保留上方 logo 與設定鈕
    let lk = k, ly = 0;
    if (!tall && innerWidth / innerHeight > STAGE_W / STAGE_H) {
      lk = innerWidth / STAGE_W;
      const crop = STAGE_H - innerHeight / lk; // 被裁掉的設計稿高度
      const top = Math.min(crop * 0.35, 24);
      ly = (crop / 2 - top) * lk;
    }
    document.documentElement.style.setProperty('--lk', lk);
    document.documentElement.style.setProperty('--ly', ly + 'px');
    document.documentElement.style.setProperty('--pk', Math.min(innerWidth * 0.97 / 1536, innerHeight * 0.97 / 1024));
    document.documentElement.style.setProperty('--sk', Math.min(innerWidth * 0.97 / 1672, innerHeight * 0.97 / 941));
    const mode = tall ? 'tall' : 'wide';
    if (S.layout !== mode) { S.layout = mode; S.wide = true; S.tall = tall; if (S.view) render(); }
  }
  addEventListener('resize', fitStage);
  fitStage();

  // ---------- 提示：聽牌、手牌組成 ----------
  const tname = (t) => MJ.tileName(t);
  /** 桌面上看得到的牌（自己手牌、所有河、所有副露） */
  function seenCounts(v) {
    const u = new Array(34).fill(0);
    v.players.forEach((p) => {
      p.discards.forEach((t) => { if (t < 34) u[t]++; });
      p.melds.forEach((m) => m.tiles.forEach((t) => { if (t >= 0 && t < 34) u[t]++; }));
    });
    (v.players[v.mySeat].hand || []).forEach((t) => { if (t < 34) u[t]++; });
    return u;
  }
  /** 這副手牌（3n+1 張）聽哪些牌，附上還剩幾張 */
  function waitsInfo(hand, seen) {
    const c = MJ.countsOf(hand.filter((t) => t < 34));
    return MJ.waitsOf(c).map((t) => ({ t, left: Math.max(0, 4 - seen[t]) }));
  }
  const waitsText = (ws) => ws.map((w) => `${tname(w.t)}<small>(${w.left})</small>`).join('・');
  /**
   * 把手牌拆成：順子／刻子（面子）、對子、搭子（差一張）、單張
   * 用窮舉找分數最高的拆法：面子 10、第一組對子 5、其他對子 3、搭子 3
   */
  // 牌的種類：0 萬、1 筒、2 條、3 字牌
  const suitOf = (t) => (t < 27 ? Math.floor(t / 9) : 3);
  function analyzeHand(tiles) {
    const c = new Array(34).fill(0);
    tiles.forEach((t) => { if (t < 34) c[t]++; });
    const memo = new Map();
    function best(hasPair, groups) {
      const key = c.join('') + (hasPair ? 1 : 0) + ':' + Math.min(groups, 6);
      if (memo.has(key)) return memo.get(key);
      let i = 0;
      while (i < 34 && !c[i]) i++;
      if (i >= 34) return { score: 0, list: [] };
      let res = null;
      const tryIt = (kind, ts, sc, pairNow) => {
        if (groups >= 6 && kind !== 'single') return;
        ts.forEach((t) => c[t]--);
        const r = best(hasPair || pairNow, groups + (kind === 'single' ? 0 : 1));
        ts.forEach((t) => c[t]++);
        const total = r.score + sc;
        if (!res || total > res.score) res = { score: total, list: [{ kind, tiles: ts }, ...r.list] };
      };
      const num = i < 27;
      if (c[i] >= 3) tryIt('pung', [i, i, i], 10, false);
      if (num && i % 9 <= 6 && c[i + 1] && c[i + 2]) tryIt('chow', [i, i + 1, i + 2], 10, false);
      if (c[i] >= 2) tryIt('pair', [i, i], hasPair ? 3 : 5, true);
      if (num && i % 9 <= 7 && c[i + 1]) tryIt('part', [i, i + 1], 3, false);
      if (num && i % 9 <= 6 && c[i + 2]) tryIt('part', [i, i + 2], 2.5, false);
      tryIt('single', [i], 0, false);
      memo.set(key, res);
      return res;
    }
    // 依牌的種類分類：萬 → 筒 → 條 → 字，同一種裡照數字排
    return best(false, 0).list.sort((a, b) => suitOf(a.tiles[0]) - suitOf(b.tiles[0]) || a.tiles[0] - b.tiles[0]);
  }
  /**
   * 玩家自己排過順序時用：只把「相鄰」的牌切成一組，完全照玩家擺的位置，
   * 這樣同一張牌拖到一起就會待在一起（分數規則同 analyzeHand）
   */
  function analyzeOrdered(seq) {
    const n = seq.length, memo = new Map();
    const kindOf = (ts) => {
      const s = ts.slice().sort((x, y) => x - y);
      const num = s.every((t) => t < 27 && Math.floor(t / 9) === Math.floor(s[0] / 9));
      if (s.length === 1) return ['single', 0];
      if (s.length === 2) {
        if (s[0] === s[1]) return ['pair', -1];
        if (num && s[1] - s[0] === 1) return ['part', 3];
        if (num && s[1] - s[0] === 2) return ['part', 2.5];
        return null;
      }
      if (s[0] === s[1] && s[1] === s[2]) return ['pung', 10];
      if (num && s[1] - s[0] === 1 && s[2] - s[1] === 1) return ['chow', 10];
      return null;
    };
    function best(i, hasPair) {
      if (i >= n) return { score: 0, list: [] };
      const key = i * 2 + (hasPair ? 1 : 0);
      if (memo.has(key)) return memo.get(key);
      let res = null;
      for (let len = 1; len <= 3 && i + len <= n; len++) {
        const ts = seq.slice(i, i + len), k = kindOf(ts);
        if (!k) continue;
        const sc = k[1] < 0 ? (hasPair ? 3.5 : 6.5) : k[1]; // 玩家把同樣的牌擺在一起，多半就是要當對子
        const r = best(i + len, hasPair || k[0] === 'pair');
        if (!res || r.score + sc > res.score) res = { score: r.score + sc, list: [{ kind: k[0], tiles: ts }, ...r.list] };
      }
      memo.set(key, res);
      return res;
    }
    return best(0, false).list;
  }
  const GROUP_NAMES = { chow: '順子', pung: '刻子', pair: '對子', part: '搭子', single: '單張' };

  // ---------- 控制器 ----------
  // S.table 只在「離線休閒場」才有（牌局在瀏覽器裡跑）；其他情況都在伺服器上打，動作走 WebSocket
  function act(a) {
    if (S.table) {
      const r = S.table.handleAction(0, a);
      if (!r.ok) toast(r.error);
    } else {
      // 附上畫面序號與操作編號：網路重送不會重複打牌，從舊畫面點的操作伺服器會擋掉
      S.aidN = (S.aidN || 0) + 1;
      sendWS({ t: 'action', action: a, seq: S.view && S.view.seq, aid: `${Date.now().toString(36)}-${S.aidN}` });
    }
  }
  function ready() {
    if (S.table) S.table.ready(0);
    else sendWS({ t: 'ready' });
  }

  // 休閒場：牌局在瀏覽器裡跑（不佔伺服器），是練習模式：不記戰績、不發金幣
  // 每次狀態改變都存進 sessionStorage，重新整理後接回同一局
  const tableName = () => (S.acct.token && S.acct.username ? S.acct.username : myName()); // 登入後牌桌顯示帳號名稱，和排行榜一致
  function soloOpts() {
    return {
      aiDelay: 650,
      aiLevel: S.level,
      // 休閒場平常不限時；聽牌之後才開始倒數（出牌 15 秒、吃碰胡 10 秒，逾時自動摸打／略過，能胡就胡）
      turnTimeout: 15000, claimTimeout: 10000, tenpaiOnly: true,
      introDelay: { first: 4800, next: 2000 }, // 第一局隨機定莊（擲骰動畫），之後照規則輪莊
      onUpdate: () => {
        if (S.mode !== 'solo' || !S.table) return;
        try { ss.set('mj_solo', JSON.stringify(S.table.snapshot())); } catch { /* 存不了就算了 */ }
        onView(S.table.view(0));
      },
    };
  }
  function enterSolo() {
    closeSocket();
    S.roomCode = null;
    S.mode = 'solo';
    closePanels();
    resetGameUI();
    show('game');
    $('#chatForm').classList.add('hidden');
  }
  function startSolo() {
    myName();
    const name = tableName();
    stopSolo();
    enterSolo();
    if (!S.soloNoted) { S.soloNoted = true; toast('休閒場是練習模式：不記戰績、不發金幣'); }
    const cats = MJTable.pickAvatars([S.avatar], 3);
    S.table = new MJTable({
      ...soloOpts(),
      players: [{ name, avatar: S.avatar }, ...cats.map((a) => ({ name: `${MJTable.catName(a)}(電腦)`, avatar: a, ai: true }))],
    });
    S.table.startHand();
  }
  function resumeSolo(raw) {
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    const t = MJTable.restore(soloOpts(), data);
    if (!t) { ss.del('mj_solo'); return false; }
    enterSolo();
    S.level = t.aiLevel;
    S.table = t;
    t.resume();
    return true;
  }
  function stopSolo() {
    if (S.table) { S.table.destroy(); S.table = null; }
    ss.del('mj_solo');
  }
  // 牌局特效的延遲動作都經過 later()：離開牌局時一次取消，不會在大廳或下一場冒出上一場的特效
  S.fxTimers = new Set();
  function later(fn, ms) {
    const id = setTimeout(() => { S.fxTimers.delete(id); fn(); }, ms);
    S.fxTimers.add(id);
    return id;
  }
  // ---------- 小動畫工具 ----------
  // 一次性特效、閃一下的 class、WAAPI 動畫都經過這裡：
  //  · 同一個元素同一個欄位（slot）的新動畫會取代舊的，不會疊兩層或被舊計時器提早收掉
  //  · 播完自動移除／收回 class；離開牌局時 Anim.clear() 一次收乾淨
  const EASE = { out: 'cubic-bezier(.22,1,.36,1)', in: 'cubic-bezier(.55,0,1,.45)', inOut: 'cubic-bezier(.65,0,.35,1)', back: 'cubic-bezier(.3,1.7,.5,1)' };
  const Anim = {
    slots: new WeakMap(),   // element -> { slot: { stop() } }
    live: new Set(),        // 還在播的 { stop() }
    take(el, slot, job) {
      let m = this.slots.get(el);
      if (!m) this.slots.set(el, (m = {}));
      if (m[slot]) m[slot].stop();
      m[slot] = job;
      this.live.add(job);
      const done = () => { this.live.delete(job); if (m[slot] === job) delete m[slot]; };
      return done;
    },
    // 等元素（含子元素）上有限長度的動畫播完；ms 是上限
    whenDone(el, ms, fn, skip) {
      let over = false, t = 0;
      const end = () => { if (over) return; over = true; clearTimeout(t); fn(); };
      t = setTimeout(end, ms);
      requestAnimationFrame(() => {
        if (over) return;
        const list = el.getAnimations ? el.getAnimations({ subtree: true }).filter((a) => {
          const e = a.effect && a.effect.getComputedTiming();
          return e && Number.isFinite(e.endTime) && !(skip && skip.has(a)) && !(typeof CSSTransition !== 'undefined' && a instanceof CSSTransition);
        }) : [];
        if (list.length) Promise.all(list.map((a) => a.finished)).then(end, end);
      });
      return () => { over = true; clearTimeout(t); };
    },
    /** 一次性特效元素：放進 parent，CSS 動畫播完（最多 ms）就移除 */
    spawn(el, parent, ms) {
      (parent || document.body).appendChild(el);
      let cancel = null;
      const job = { stop: () => { if (cancel) cancel(); el.remove(); done(); } };
      const done = this.take(el, 'spawn', job);
      cancel = this.whenDone(el, ms || 4000, () => { el.remove(); done(); });
      return el;
    },
    /** 讓 class 重新播一次，ms 後（或動畫播完）拿掉；同元素同 class 再叫一次會從頭播 */
    flash(el, cls, ms) {
      if (!el) return;
      let cancel = null;
      const job = { stop: () => { if (cancel) cancel(); el.classList.remove(cls); done(); } };
      const done = this.take(el, 'class:' + cls, job);
      el.classList.remove(cls); void el.offsetWidth;
      // 只等這個 class 帶出來的動畫，元素上原本就在跑的不算
      const before = new Set(el.getAnimations ? el.getAnimations({ subtree: true }) : []);
      el.classList.add(cls);
      cancel = this.whenDone(el, ms, () => { el.classList.remove(cls); done(); }, before);
    },
    /** WAAPI 動畫；opts.slot 指定欄位（預設 main），opts.remove 播完移除元素 */
    play(el, frames, opts) {
      const o = { duration: 300, easing: EASE.out, ...opts };
      const slot = o.slot || 'main', remove = o.remove;
      delete o.slot; delete o.remove;
      const a = el.animate(frames, o);
      const job = { stop: () => a.cancel() };
      const done = this.take(el, slot, job);
      const end = () => { done(); if (remove) el.remove(); };
      a.onfinish = end; a.oncancel = end;
      return a;
    },
    clear() { for (const job of [...this.live]) job.stop(); this.live.clear(); },
  };
  function clearFx() {
    for (const id of S.fxTimers) clearTimeout(id);
    S.fxTimers.clear();
    Anim.clear();
    PFX.parts = [];
    S.react = {};
    const layer = document.getElementById('fxLayer');
    if (layer) layer.innerHTML = '';
  }
  function resetGameUI() {
    clearFx();
    S.view = null; S.feed = []; S.logHand = -1; S.logCount = 0; S.selected = -1; S.recent = null;
    S.hideResult = false; S.resultHand = -1; S.resultKey = null;
    // 每張新牌桌的 handNo 都從 1 重算：上一場留下的局號記錄要清掉，不然擲骰動畫、手牌排序、紙花會被當成已經做過
    S.diceHand = undefined; S.myOrder = null; S.myOrderHand = undefined; S.confettiKey = null; S.huKey = null;
    S.suggest = null; S.prevDealer = undefined; S.slamKey = undefined; S.drawKey = undefined;
    $('#result').classList.add('hidden');
    $('#logPanel').classList.add('hidden');
    $('#logList').innerHTML = '';
  }

  function exitGame() {
    if (S.mode === 'solo') {
      if (!confirm('確定要離開這場遊戲嗎？')) return;
      stopSolo();
      S.mode = null; S.view = null;
      clearFx();
      show('lobby');
    } else if (S.mode === 'online') {
      if (!confirm('確定要離開？由電腦接手你的位置，牌局中離開會記一次逃跑。')) return;
      leaveOnline();
    }
  }

  // ---------- 連線（每個房間一條 WebSocket） ----------
  const ss = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
    del(k) { try { sessionStorage.removeItem(k); } catch { /* ignore */ } },
  };
  function setConn(text) { $('#connStatus').textContent = text; }
  let retry = 0;

  function openRoom(code) {
    if (location.protocol === 'file:') { toast('多人模式需要透過網址開啟（伺服器）'); return; }
    stopSolo();
    closeSocket();
    S.roomCode = code;
    ss.set('mj_room', code);
    S.mode = 'online';
    closePanels();
    resetGameUI();
    setConn('連線中…');
    connect();
  }

  function closeSocket() {
    const ws = S.ws;
    S.ws = null;
    S.queue = [];
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
  }

  function leaveOnline() {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'leave' }));
    backToLobby();
  }

  function backToLobby() {
    MJVideo.stop();
    closeSocket();
    S.roomCode = null;
    ss.del('mj_room');
    S.mode = null; S.room = null; S.view = null;
    clearFx();
    setConn('');
    history.replaceState(null, '', location.pathname);
    show('lobby');
  }

  function connect() {
    if (!S.roomCode) return;
    if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
    let ws;
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?room=${encodeURIComponent(S.roomCode)}`);
    } catch {
      toast('無法連線伺服器');
      return;
    }
    S.ws = ws;
    ws.onopen = () => {
      retry = 0;
      setConn('');
      ws.send(JSON.stringify({ t: 'hello', id: S.id, name: myName(), avatar: S.avatar, token: S.acct.token || undefined }));
      const q = S.queue; S.queue = [];
      q.forEach((m) => ws.send(JSON.stringify(m)));
    };
    ws.onclose = () => {
      if (S.ws !== ws) return;
      S.ws = null;
      if (!S.roomCode || (S.mode !== 'online' && S.mode !== 'solo')) return;
      retry++;
      if (retry === 2) toast('連線中斷，重新連線中…');
      if (retry > 12) { toast('無法連線伺服器，請稍後再試'); backToLobby(); return; }
      setTimeout(connect, Math.min(1000 * retry, 8000));
    };
    ws.onmessage = (e) => {
      if (S.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      onMessage(msg);
    };
  }
  MJVideo.init({ send: (m) => sendWS(m), toast: (t) => toast(t) });
  function sendWS(msg) {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg));
    else { S.queue.push(msg); connect(); }
  }
  // 心跳，避免閒置連線被中斷
  setInterval(() => { if (S.ws && S.ws.readyState === 1) S.ws.send('{"t":"ping"}'); }, 25000);

  function onMessage(msg) {
    switch (msg.t) {
      case 'lobby':
        if (S.roomCode) backToLobby();
        break;
      case 'room':
        if (S.mode !== 'online') return; // 休閒場不用房間畫面
        S.room = msg;
        // 房主剛進房時，把大廳選的難度帶進房間
        if (msg.isHost && !msg.started && S.levelSynced !== msg.code) {
          S.levelSynced = msg.code;
          if (msg.level !== S.level) { msg.level = S.level; sendWS({ t: 'level', level: S.level }); }
        }
        history.replaceState(null, '', `?room=${msg.code}`);
        if (!msg.started) { renderRoom(); show('room'); }
        else { show('game'); $('#chatForm').classList.remove('hidden'); }
        break;
      case 'state':
        if (!S.roomCode) return;
        show('game');
        if (S.mode === 'online') MJVideo.sync(msg.view);
        onView(msg.view);
        break;
      case 'fx':
        if (S.view) playFx(msg.item, msg.from);
        break;
      case 'rtc':
        if (S.mode === 'online') MJVideo.signal(msg.from, msg.d);
        break;
      case 'itemResult':
        if (msg.wallet) setWallet(msg.wallet);
        if (msg.item === 'time') {
          if (msg.ok) { closePanels(); timeFx(); toast('⏰ 已延長 15 秒！'); }
          else toast('現在不能加時（每次限一張、每局最多 3 張），沒有扣卡');
        }
        break;
      case 'wallet': // 伺服器錢包更新：每局金幣、用掉的道具
        if (S.acct.token) setWallet(msg.wallet);
        if (msg.gain) {
          const k = MJShop.levelRate(msg.level);
          const pts = typeof msg.pts === 'number' ? `・戰績 ${signed(msg.pts)} 分` : '';
          const rate = k !== 1 && LEVEL_NAMES[msg.level] ? `（電腦${LEVEL_NAMES[msg.level]} ×${k}）` : '';
          setTimeout(() => toast(`🪙 獲得 ${msg.gain} 金幣${msg.win ? '（含胡牌獎勵）' : ''}${pts}${rate}`), 1200);
        }
        break;
      case 'chat':
        addChat(msg);
        if ($('#logPanel').classList.contains('hidden')) toast(`${msg.name}：${msg.text}`);
        break;
      case 'match': // 打完一圈：名次積分
        toast(`這一圈第 ${msg.place} 名，積分 ${signed(msg.points)}`);
        addFeed(`<i>🏅 打完一圈：你是第 ${msg.place} 名，名次積分 ${signed(msg.points)}</i>`);
        break;
      case 'ack': // 伺服器收到操作：過期的畫面不提示（新畫面已經送來），其他失敗顯示原因
        if (!msg.ok && !msg.stale && msg.error) toast(msg.error);
        if (!msg.ok && S.sentView) { S.sentView = null; render(); } // 沒打成：收掉的牌放回來
        break;
      case 'error':
        toast(msg.msg);
        break;
      default: break;
    }
  }

  // ---------- 房間畫面 ----------
  function renderRoom() {
    const r = S.room;
    $('#roomCode').textContent = r.code;
    const ul = $('#memberList');
    ul.innerHTML = '';
    for (let i = 0; i < 4; i++) {
      const m = r.members[i];
      const li = document.createElement('li');
      if (m) {
        li.innerHTML = `${catImg(m.avatar, 'mini-cat')}<span class="mname">${esc(m.name)}</span>${m.connected ? '' : '<span class="off">（離線）</span>'}<span class="tag ${m.host ? 'host' : ''}">${m.host ? '房主' : '玩家'}</span>`;
      } else {
        li.className = 'empty';
        li.innerHTML = `${catImg(AVATARS[i], 'mini-cat ghost')}<span class="mname">空位（電腦補位）</span>`;
      }
      ul.appendChild(li);
    }
    $('#btnStart').classList.toggle('hidden', !r.isHost);
    $('#waitHost').classList.toggle('hidden', !!r.isHost);
    setSeg('#levelRoom', r.level || 'normal');
    $('#levelRoom').classList.toggle('locked', !r.isHost);
    $('#levelNote').textContent = r.isHost ? '' : '（由房主設定）';
  }

  // ---------- 角色選擇 ----------
  function renderAvatarPicker() {
    $('#avatarGrid').innerHTML = AVATARS.map((a) => `<button data-av="${a}" class="${a === S.avatar ? 'on' : ''}" aria-label="貓咪 ${Number(a.slice(1))}" aria-pressed="${a === S.avatar}"><img src="${catSrc(a)}" alt="" loading="lazy"></button>`).join('');
    $('#meCat').src = catSrc(S.avatar);
  }
  $('#avatarGrid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-av]');
    if (!b) return;
    S.avatar = b.dataset.av;
    store.set('mj_avatar', S.avatar);
    renderAvatarPicker();
  });
  renderAvatarPicker();

  // ---------- 難度選單 ----------
  function setSeg(sel, level) {
    for (const b of document.querySelectorAll(`${sel} button`)) b.classList.toggle('on', b.dataset.level === level);
  }
  function setLevel(level) {
    if (!LEVEL_NAMES[level]) return;
    S.level = level;
    store.set('mj_level', level);
    setSeg('#levelLobby', level);
    $('#meLevel').textContent = LEVEL_NAMES[level];
  }
  setLevel(S.level);
  $('#levelLobby').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-level]');
    if (b) setLevel(b.dataset.level);
  });
  $('#levelRoom').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-level]');
    if (!b || !S.room || !S.room.isHost) return;
    setLevel(b.dataset.level);
    setSeg('#levelRoom', b.dataset.level);
    sendWS({ t: 'level', level: b.dataset.level });
  });

  // ---------- 排行榜／戰績 ----------
  S.rankMode = 'points'; // points：每局得分累計；rating：名次積分
  const catFor = (name) => { if (name === myName()) return S.avatar; let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0; return AVATARS[h % AVATARS.length]; };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

  function openStats(tab) {
    if (tab === 'rank') { openPanel('#rankPanel'); loadRank(S.rankMode); }
    else { openPanel('#statsPanel'); loadMe(); }
  }
  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }
  // 排行榜：頒獎台前三名 + 前五列（自己不在前五時，第五列換成自己）
  const PODIUM = [[768, 247, 48], [578, 269, 44], [958, 269, 44]];
  const ROW_Y = [451, 553, 655, 757, 859];
  async function loadRank(mode) {
    S.rankMode = mode;
    for (const b of document.querySelectorAll('#rankMode button')) b.classList.toggle('on', b.dataset.mode === mode);
    $('#podium').innerHTML = ''; $('#rankRows').innerHTML = '';
    $('#rankEmpty').classList.add('hidden');
    let d;
    try { d = await getJSON(`/api/leaderboard?mode=${mode}`); } catch { $('#rankEmpty').textContent = '讀取失敗，請稍後再試'; $('#rankEmpty').classList.remove('hidden'); return; }
    if (S.rankMode !== mode) return;
    const me = S.acct.token ? S.acct.username : null; // 排行榜依帳號累計，顯示帳號名稱
    // 積分榜：rating 是名次積分總和，games 是打完的圈數，firsts 是拿第一的次數
    const rows = d.rows.map((r, i) => ({ ...r, rank: i + 1 }));
    const rated = mode === 'rating';
    if (!rows.length) { $('#rankEmpty').textContent = rated ? '好友場打完一圈就上榜' : '還沒有人上榜，快來打一局！'; $('#rankEmpty').classList.remove('hidden'); return; }
    $('#podium').innerHTML = rows.slice(0, 3).map((r, i) => {
      const [x, y, rad] = PODIUM[i];
      return `<div class="pod p${i + 1}" style="left:${x - rad}px;top:${y - rad}px;width:${rad * 2}px;height:${rad * 2}px" title="${esc(r.name)}">${rankCat(catFor(r.name))}</div>
        <div class="pod-name" style="left:${x - 80}px;top:${y + rad + 48}px">${esc(r.name)}</div>`;
    }).join('');
    const show = rows.slice(0, 5);
    const mine = rows.find((r) => r.name === me);
    if (mine && mine.rank > 5) show[4] = mine;
    $('#rankRows').innerHTML = show.map((r, i) => {
      const y = ROW_Y[i];
      return `<div class="rrow ${r.name === me ? 'me' : ''}" style="top:${y - 40}px">
        <span class="rr-num ${i < 3 ? 'baked' : ''}">${r.rank}</span>
        <span class="rr-cat">${rankCat(catFor(r.name))}</span>
        <span class="rr-name">${esc(r.name)}</span>
        <span class="rr-pts ${(rated ? r.rating : r.points) < 0 ? 'neg' : ''}">${signed(rated ? r.rating : r.points)}</span>
        <span class="rr-win">${rated ? `${r.games} 圈・一位 ${r.firsts}` : `胡 ${r.wins}・${pct(r.wins, r.hands)}%`}</span>
      </div>`;
    }).join('');
  }
  // 戰績
  S.spTab = 'recent';
  async function loadMe() {
    $('#spCat').src = catSrc(S.avatar);
    $('#spName').textContent = S.acct.token ? S.acct.username || myName() : myName();
    for (const b of document.querySelectorAll('.sp-tab')) b.classList.toggle('on', b.dataset.tab === S.spTab);
    // 快速切換分頁時，較慢回來的舊請求不能蓋掉新分頁的內容
    const req = S.meReq = (S.meReq || 0) + 1;
    const tab = S.spTab;
    const clear = () => { for (const k of ['#spHands', '#spWins', '#spRate', '#spPoints', '#spBest']) $(k).textContent = '—'; $('#spPoints').classList.remove('neg'); };
    if (!S.acct.token) {
      clear();
      $('#spList').innerHTML = '<p class="sp-empty">登入後，好友對戰的每一局都會記在這裡，也會上排行榜（休閒場不記）。<br><button class="btn small primary" type="button" id="spLogin">登入／註冊</button></p>';
      $('#spLogin').onclick = () => { openPanel('#settingsPanel'); setTimeout(() => { const i = $('#acctForm [name=username]'); if (i) i.focus(); }, 50); };
      return;
    }
    $('#spList').innerHTML = '<p class="sp-empty">讀取中…</p>';
    let d;
    try {
      const r = await api('/api/player');
      if (!r.ok) throw new Error(String(r.status));
      d = r.data;
    } catch { if (req === S.meReq) { if (!S.acct.token) loadMe(); else $('#spList').innerHTML = '<p class="sp-empty">讀取失敗，請稍後再試</p>'; } return; }
    if (req !== S.meReq || tab !== S.spTab) return;
    if (d.name) $('#spName').textContent = d.name;
    const sum = { hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, best_tai: 0 };
    for (const m of d.levels) {
      for (const k of ['hands', 'wins', 'tsumo', 'dealin', 'points']) sum[k] += m[k];
      sum.best_tai = Math.max(sum.best_tai, m.best_tai);
    }
    $('#spHands').textContent = `${sum.hands} 局`;
    $('#spWins').textContent = `${sum.wins} 次`;
    $('#spRate').textContent = `${pct(sum.wins, sum.hands)}%`;
    $('#spPoints').textContent = signed(sum.points);
    $('#spPoints').classList.toggle('neg', sum.points < 0);
    $('#spBest').textContent = `${sum.best_tai} 台`;
    if (S.spTab === 'overview') {
      // 戰績不分難度合在一起；難度只影響每局拿到的積分和金幣（簡單減半、困難加倍）
      const m = d.levels.length ? d.levels.reduce((x, y) => {
        for (const k of ['hands', 'wins', 'tsumo', 'dealin', 'points', 'coins']) x[k] += y[k];
        return x;
      }, { hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, coins: 0 }) : null;
      const rt = d.ratings.length ? d.ratings.reduce((x, y) => ({ rating: x.rating + y.rating, games: x.games + y.games, firsts: x.firsts + y.firsts }), { rating: 0, games: 0, firsts: 0 }) : null;
      const line = `<div class="sp-row"><img class="sp-ico" src="/img/panel/icon-win.webp" alt=""><b class="sp-mode">好友對戰</b>
        ${m ? `<span>${m.hands} 局</span><span>胡 ${m.wins}（自摸 ${m.tsumo}）</span><span>放槍 ${m.dealin}</span><span>🪙 ${fmt(m.coins)}</span><span class="sp-delta ${m.points < 0 ? 'neg' : 'pos'}">${signed(m.points)}</span>` : '<span>尚無紀錄</span>'}</div>`;
      const rline = `<div class="sp-row"><img class="sp-ico" src="/img/panel/icon-win.webp" alt=""><b class="sp-mode">名次積分</b>
        ${rt ? `<span>${rt.games} 圈</span><span>一位 ${rt.firsts} 次</span><span class="sp-delta ${rt.rating < 0 ? 'neg' : 'pos'}">${signed(rt.rating)}</span>` : '<span>尚無紀錄（好友場打完一圈才算）</span>'}</div>`;
      const g = (lv, w) => MJShop.coinGain(lv, w);
      $('#spList').innerHTML = line + rline + `<p class="sp-empty">好友場的得分、積分和金幣照房間的電腦難度：簡單減半、困難加倍（每局金幣 ${g('easy', false)}／${g('normal', false)}／${g('hard', false)}，胡牌再 +${g('easy', true) - g('easy', false)}／+${g('normal', true) - g('normal', false)}／+${g('hard', true) - g('hard', false)}）。休閒場不記戰績。</p>`;
      return;
    }
    if (!d.recent.length) { $('#spList').innerHTML = '<p class="sp-empty">還沒有紀錄，打完一局就會出現在這裡。</p>'; return; }
    $('#spList').innerHTML = d.recent.map((r) => {
      const t = new Date(r.ts);
      const when = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      const res = r.win ? (r.tsumo ? `自摸 ${r.tai} 台` : `胡牌 ${r.tai} 台`) : r.dealin ? '放槍' : (r.delta ? '被自摸' : '流局／沒胡');
      return `<div class="sp-row"><img class="sp-ico" src="/img/panel/icon-${r.win ? 'win' : 'lose'}.webp" alt="">
        <span class="sp-when">${when}</span><span class="sp-tag lv-${r.level}">${LEVEL_NAMES[r.level] || '普通'}</span>
        <span class="sp-res">${res}</span><span class="sp-delta ${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${signed(r.delta)}</span></div>`;
    }).join('');
  }
  $('#rankMode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) loadRank(b.dataset.mode);
  });
  $('#rankToMe').onclick = () => openStats('me');
  document.querySelectorAll('.sp-tab').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.tab;
    if (t === 'rank') return openStats('rank');
    if (t === 'badge') return toast('成就系統即將推出，敬請期待！');
    S.spTab = t; loadMe();
  }));
  document.querySelector('.sp-up').onclick = () => $('#spList').scrollBy({ top: -260, behavior: 'smooth' });
  document.querySelector('.sp-down').onclick = () => $('#spList').scrollBy({ top: 260, behavior: 'smooth' });
  // 清單短到不用捲時，藏起上下捲動鈕
  {
    const list = $('#spList');
    const syncScroll = () => list.closest('.stats-dp').classList.toggle('no-scroll', list.scrollHeight <= list.clientHeight + 4);
    new MutationObserver(syncScroll).observe(list, { childList: true, subtree: true });
    new ResizeObserver(syncScroll).observe(list);
  }
  $('#btnRank').onclick = () => openStats('rank');
  $('#btnStats').onclick = () => openStats('me');
  $('#btnBagG').onclick = openShop;
  $('#btnRankG').onclick = () => openStats('rank');
  $('#btnRankL').onclick = () => openStats('rank');
  $('#btnRankS').onclick = () => openStats('rank');
  document.querySelectorAll('#autoSeg button').forEach((x) => {
    x.classList.toggle('on', (x.dataset.auto === 'on') === S.auto);
    x.onclick = () => setAuto(x.dataset.auto === 'on');
  });
  $('#hintToggle').checked = S.hints;
  $('#hintToggle').addEventListener('change', (e) => {
    S.hints = e.target.checked;
    store.set('mj_hints', S.hints ? '1' : '0');
    if (S.view) render();
  });

  // ---------- 音效音量 ----------
  const sfx = window.MJSfx || { play() {}, setVolume() {}, getVolume: () => 0, setMuted() {}, isMuted: () => true };
  function showVol() {
    const v = Math.round(sfx.getVolume() * 100);
    const off = sfx.isMuted();
    $('#volRange').value = v;
    $('#volRange').disabled = off;
    $('#volVal').textContent = v;
    for (const b of document.querySelectorAll('#sfxSeg button')) {
      const on = b.dataset.sfx === (off ? 'off' : 'on');
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  showVol();
  $('#sfxSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sfx]');
    if (!b) return;
    sfx.setMuted(b.dataset.sfx === 'off');
    // 打開時音量是 0 就給個預設值，不然打開了還是沒聲音
    if (!sfx.isMuted() && sfx.getVolume() === 0) sfx.setVolume(0.7);
    showVol();
  });
  // 調完音量放開時響一聲，聽得出大小
  $('#volRange').addEventListener('input', (e) => { sfx.setVolume(e.target.value / 100); showVol(); });
  $('#volRange').addEventListener('change', () => sfx.play('discard'));

  // ---------- 特效強度：full 完整／lite 精簡／off 關閉（系統要求減少動態效果時預設精簡） ----------
  const reduceMQ = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  function fxDefault() { return reduceMQ && reduceMQ.matches ? 'lite' : 'full'; }
  function setFxLevel(level, save) {
    if (!['full', 'lite', 'off'].includes(level)) level = fxDefault();
    S.fx = level;
    if (save) store.set('mj_fx', level);
    document.body.classList.toggle('fx-lite', level === 'lite');
    document.body.classList.toggle('fx-off', level === 'off');
    for (const b of document.querySelectorAll('#fxLevel button')) b.classList.toggle('on', b.dataset.fx === level);
  }
  setFxLevel(store.get('mj_fx'), false);
  if (reduceMQ && reduceMQ.addEventListener) reduceMQ.addEventListener('change', () => { if (!store.get('mj_fx')) setFxLevel(null, false); });
  $('#fxLevel').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-fx]');
    if (b) setFxLevel(b.dataset.fx, true);
  });
  // ---------- 按壓回彈：按下縮一點，放開時彈過頭再回來（WAAPI 動 scale，不影響原本的 transform／transition） ----------
  const PRESS_SEL = 'button, .btn, .tile, .mode-card, .act, .hot';
  let pressed = null;
  function pressTarget(e) {
    const el = e.target.closest && e.target.closest(PRESS_SEL);
    if (!el || el.disabled || el.classList.contains('disabled') || S.fx === 'off' || !el.animate) return null;
    return el;
  }
  function pressRelease() {
    const el = pressed;
    pressed = null;
    if (!el || !el.isConnected) return;
    Anim.play(el, [{ scale: .93 }, { scale: 1.04, offset: .45 }, { scale: 1 }], { duration: 340, easing: 'linear', slot: 'press' });
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const el = pressTarget(e);
    if (!el) return;
    pressed = el;
    Anim.play(el, [{ scale: 1 }, { scale: .93 }], { duration: 90, easing: EASE.out, fill: 'forwards', slot: 'press' });
  }, true);
  document.addEventListener('pointerup', pressRelease, true);
  document.addEventListener('pointercancel', pressRelease, true);
  document.addEventListener('keydown', (e) => {
    if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
    const el = pressTarget(e);
    if (el) { pressed = el; pressRelease(); }
  }, true);

  /** 依特效強度調整數量：完整 1、精簡約 1/3、關閉 0 */
  function fxScale(n) { return S.fx === 'off' ? 0 : S.fx === 'lite' ? Math.max(1, Math.round(n * 0.35)) : n; }

  // ---------- 背包商城 ----------
  const ITEMS = {
    hint: { name: '提示卡', price: MJShop.PRICES.hint, cat: 'assist', quick: true, desc: '提供建議出牌一次。', long: '提示這一手建議打哪張！' },
    time: { name: '加時卡', price: MJShop.PRICES.time, cat: 'assist', quick: true, desc: '延長出牌思考時間 15 秒。', long: '倒數計時中使用，這次多 15 秒思考（休閒場聽牌後才有倒數）！' },
    paw: { name: '貓掌拍擊', price: MJShop.PRICES.paw, cat: 'fx', quick: true, desc: '對其他玩家播放貓掌特效。', long: '對其他玩家拍一下貓掌，大家都看得到！' },
    fish: { name: '小魚乾', price: MJShop.PRICES.fish, cat: 'fx', quick: true, desc: '贈送其他玩家小魚乾。', long: '送其他玩家一包小魚乾，表達友好！' },
    firework: { name: '慶祝煙火', price: MJShop.PRICES.firework, cat: 'fx', quick: false, desc: '胡牌時播放專屬煙火特效。', long: '持有時，你胡牌會自動施放專屬煙火（用掉一個）！' },
    yarn: { name: '毛線球', price: MJShop.PRICES.yarn, cat: 'fx', quick: true, desc: '丟一顆毛線球給其他玩家玩。', long: '丟一顆毛線球給其他玩家玩！' },
    heart: { name: '愛心', price: MJShop.PRICES.heart, cat: 'fx', quick: true, desc: '送其他玩家一顆愛心。', long: '送其他玩家一顆愛心！' },
    can: { name: '貓咪罐頭', price: MJShop.PRICES.can, cat: 'fx', quick: true, desc: '請其他玩家吃貓咪罐頭。', long: '請其他玩家吃貓咪罐頭！' },
  };
  const BAG_ORDER = ['hint', 'time', 'paw', 'yarn', 'fish', 'heart', 'firework', 'can'];
  const SHOP_CATS = { rec: ['hint', 'time', 'paw', 'fish', 'firework'], fx: ['paw', 'fish', 'yarn', 'heart', 'can', 'firework'], assist: ['hint', 'time'], boost: [] };
  // 錢包存在伺服器、跟著帳號走（瀏覽器改不到）；沒登入就沒有金幣和道具
  store.del('mj_wallet'); // 舊版存在瀏覽器裡的錢包作廢
  S.wallet = null;
  S.acct = { token: store.get('mj_token') || null, username: '', mode: 'login', recovery: null, busy: false, edit: null };
  const owned = (id) => (S.wallet && S.wallet.items[id]) || 0;
  async function api(path, body) {
    const opt = { method: body ? 'POST' : 'GET', cache: 'no-store', headers: {} };
    if (S.acct.token) opt.headers.Authorization = `Bearer ${S.acct.token}`;
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(path, opt);
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && S.acct.token && !['/api/login', '/api/register', '/api/reset'].includes(path)) signedOut();
    if (d && d.wallet) setWallet(d.wallet);
    if (d && d.username && d.username !== S.acct.username) { S.acct.username = d.username; syncName(); }
    if (d && 'admin' in d) S.acct.admin = !!d.admin;
    return { ok: r.ok, status: r.status, data: d };
  }
  function setWallet(w) {
    S.wallet = w;
    if (!$('#shopPanel').classList.contains('hidden')) renderShop();
  }
  function signedOut() {
    S.acct.token = null; S.acct.username = ''; S.acct.mode = 'login'; S.acct.edit = null; S.acct.admin = false; store.del('mj_token');
    S.wallet = null;
    syncName();
    renderAcct();
    if (!$('#shopPanel').classList.contains('hidden')) renderShop();
  }
  // 設定裡的帳號區塊：登入／註冊／忘記密碼，或登入後的狀態
  const ACCT_MODES = { login: '登入', register: '註冊', reset: '忘記密碼' };
  function renderAcct() {
    syncName(); // 登入、登出、帳號名稱讀回來時都會重畫帳號區：暱稱欄跟著同步
    const box = $('#acctBox');
    const rc = S.acct.recovery
      ? `<div class="acct-rc" role="alert"><p><b>你的救援碼</b>（只會顯示這一次）</p><code id="rcCode">${esc(S.acct.recovery)}</code>
        <p class="acct-note">請截圖或抄下來。忘記密碼時要用它重設密碼；遊戲沒有 Email，弄丟了就找不回帳號。</p>
        <div class="acct-row"><button class="btn small" id="btnRcCopy" type="button">複製</button><button class="btn small primary" id="btnRcDone" type="button">我已保存</button></div></div>`
      : '';
    if (S.acct.token && S.acct.edit === 'admin') { renderAdmin(box); return; }
    if (S.acct.token) {
      const ed = S.acct.edit; // 'password' | 'recovery' | 'delete' | null：登入中修改密碼／產生新救援碼／刪除帳號
      const form = ed ? `<form class="acct-form" id="acctEdit" novalidate>
          <input name="old" type="password" maxlength="64" placeholder="目前的密碼" autocomplete="current-password" aria-label="目前的密碼">
          ${ed === 'password' ? `<input name="password" type="password" maxlength="64" placeholder="新密碼（至少 6 字）" autocomplete="new-password" aria-label="新密碼">
          <input name="password2" type="password" maxlength="64" placeholder="再輸入一次新密碼" autocomplete="new-password" aria-label="再輸入一次新密碼">`
          : ed === 'delete' ? `<p class="acct-note acct-warn">帳號、金幣、道具和戰績會全部刪除，<b>無法復原</b>；所有裝置都會登出。之後這個帳號名稱可以被重新註冊。</p>
          <label class="acct-check"><input type="checkbox" name="sure" value="1"> 我確定要刪除帳號 ${esc(S.acct.username || '')}</label>`
          : '<p class="acct-note">產生後舊的救援碼立刻失效。</p>'}
          <div class="acct-row"><button class="btn small" type="button" id="btnEditCancel">取消</button><button class="btn small ${ed === 'delete' ? 'danger' : 'primary'}" type="submit">${{ password: '修改密碼', recovery: '產生新救援碼', delete: '永久刪除帳號' }[ed]}</button></div>
          <p class="acct-err" id="acctErr" aria-live="polite"></p></form>` : '';
      box.innerHTML = `${rc}<p class="acct-note">已登入：<b>${esc(S.acct.username || '')}</b>${S.wallet ? `・持有 ${fmt(S.wallet.coins)} 金幣` : ''}</p>
        ${form || `<div class="acct-row"><button class="btn small" id="btnPw" type="button">修改密碼</button><button class="btn small" id="btnNewRc" type="button">產生新救援碼</button><button class="btn small" id="btnLogout" type="button">登出</button></div>
          ${S.acct.admin ? '<button class="btn small" id="btnAdmin" type="button">🛠 管理帳號（管理員）</button>' : '<button class="acct-link" id="btnDelAcct" type="button">刪除帳號</button>'}`}`;
      if (form) {
        $('#btnEditCancel').onclick = () => { S.acct.edit = null; renderAcct(); };
        $('#acctEdit').addEventListener('submit', (e) => { e.preventDefault(); submitEdit(e.target); });
        $('#acctEdit [name=old]').focus();
      } else {
        $('#btnLogout').onclick = logout;
        $('#btnPw').onclick = () => { S.acct.edit = 'password'; renderAcct(); };
        $('#btnNewRc').onclick = () => { S.acct.edit = 'recovery'; renderAcct(); };
        if ($('#btnDelAcct')) $('#btnDelAcct').onclick = () => { S.acct.edit = 'delete'; renderAcct(); };
        if ($('#btnAdmin')) $('#btnAdmin').onclick = () => { S.acct.edit = 'admin'; S.acct.users = null; renderAcct(); loadAdminUsers(); };
      }
      if (rc) {
        $('#btnRcCopy').onclick = () => { navigator.clipboard && navigator.clipboard.writeText(S.acct.recovery).then(() => toast('已複製救援碼'), () => toast('無法複製，請自己抄下來')); };
        $('#btnRcDone').onclick = () => { S.acct.recovery = null; renderAcct(); };
      }
      return;
    }
    const m = S.acct.mode;
    box.innerHTML = `<p class="acct-note">登入後才能領金幣、買道具、記錄戰績和上排行榜（都來自好友對戰），牌桌上也會顯示帳號名稱；這些都存在帳號裡，換裝置登入也還在。登入後暱稱會自動換成帳號名稱。</p>
      <div class="seg acct-tabs">${Object.entries(ACCT_MODES).map(([k, t]) => `<button type="button" data-am="${k}" class="${k === m ? 'on' : ''}">${t}</button>`).join('')}</div>
      <form class="acct-form" id="acctForm" novalidate>
        <input name="username" maxlength="16" placeholder="帳號（3～16 字：中英文、數字、底線）" autocomplete="username" aria-label="帳號">
        ${m === 'reset' ? '<input name="recovery" maxlength="24" placeholder="救援碼（例：ABCD-EFGH-JKLM-NPQR）" autocomplete="off" aria-label="救援碼">' : ''}
        <input name="password" type="password" maxlength="64" placeholder="${m === 'login' ? '密碼' : '新密碼（至少 6 字）'}" autocomplete="${m === 'login' ? 'current-password' : 'new-password'}" aria-label="密碼">
        ${m !== 'login' ? '<input name="password2" type="password" maxlength="64" placeholder="再輸入一次密碼" autocomplete="new-password" aria-label="再輸入一次密碼">' : ''}
        <button class="btn primary" type="submit">${{ login: '登入', register: '註冊', reset: '重設密碼並登入' }[m]}</button>
        <p class="acct-err" id="acctErr" aria-live="polite"></p>
      </form>`;
    box.querySelectorAll('[data-am]').forEach((b) => { b.onclick = () => { S.acct.mode = b.dataset.am; renderAcct(); }; });
    $('#acctForm').addEventListener('submit', (e) => { e.preventDefault(); submitAcct(e.target); });
  }
  async function submitAcct(form) {
    if (S.acct.busy) return;
    const f = Object.fromEntries(new FormData(form));
    const err = (t) => { $('#acctErr').textContent = t; };
    const m = S.acct.mode;
    if (!f.username || !f.password) return err('請輸入帳號和密碼');
    if (m !== 'login' && f.password !== f.password2) return err('兩次輸入的密碼不一樣');
    if (m === 'reset' && !f.recovery) return err('請輸入救援碼');
    S.acct.busy = true;
    err(m === 'login' ? '登入中…' : '處理中…');
    let r = null;
    try { r = await api(`/api/${m}`, { username: f.username, password: f.password, recovery: f.recovery }); } catch { r = null; }
    S.acct.busy = false;
    if (!r || !r.ok) return err((r && r.data && r.data.error) || '連線失敗，請稍後再試');
    S.acct.token = r.data.token;
    store.set('mj_token', S.acct.token);
    S.acct.admin = !!r.data.admin;
    S.acct.recovery = r.data.recovery || null;
    toast(m === 'register' ? '註冊成功！請保存救援碼' : m === 'reset' ? '密碼已重設，請保存新的救援碼' : '已登入');
    renderAcct();
    if (!$('#shopPanel').classList.contains('hidden')) renderShop();
    // 好友對戰中登入：重新打招呼，讓房間認得這個帳號（之後的每局金幣、道具都算進帳號）
    if (S.roomCode && S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'hello', id: S.id, name: myName(), avatar: S.avatar, token: S.acct.token }));
  }
  // 管理員：帳號列表，可以刪除其他帳號（管理員帳號不能刪）
  async function loadAdminUsers() {
    let r = null;
    try { r = await api('/api/admin/users'); } catch { r = null; }
    if (S.acct.edit !== 'admin') return;
    S.acct.users = r && r.ok ? r.data.users : { error: (r && r.data && r.data.error) || '讀取失敗，請稍後再試' };
    let l = null;
    try { l = await api('/api/admin/log'); } catch { l = null; }
    if (S.acct.edit !== 'admin') return;
    S.acct.logs = l && l.ok ? l.data.logs : [];
    renderAcct();
  }
  const ADMIN_ACTS = { delete: '刪除帳號', unban: '清除逃跑紀錄' };
  const hhmm = (ts) => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function renderAdmin(box) {
    const list = S.acct.users;
    const q = (S.acct.userFilter || '').toLowerCase();
    const rows = !list ? '<p class="acct-note">讀取中…</p>'
      : list.error ? `<p class="acct-err">${esc(list.error)}</p>`
      : list.filter((u) => !q || u.username.toLowerCase().includes(q)).slice(0, 100).map((u) => {
        const d = new Date(u.created);
        const ban = u.banUntil ? `<span class="admin-ban" title="24 小時內中途離開 ${u.strikes} 次">冷卻到 ${hhmm(u.banUntil)}</span>`
          : u.strikes ? `<span class="admin-strike">逃跑 ${u.strikes}</span>` : '';
        return `<div class="admin-row"><b>${esc(u.username)}</b><span>${fmt(u.coins)} 金幣</span><span>${u.created ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}` : ''}</span>${ban}
          ${u.strikes ? `<button class="btn small" type="button" data-unban="${esc(u.username)}">清除逃跑</button>` : ''}
          ${u.admin ? '<span class="admin-tag">管理員</span>' : `<button class="btn small danger" type="button" data-del="${esc(u.username)}">刪除</button>`}</div>`;
      }).join('') || '<p class="acct-note">沒有符合的帳號</p>';
    box.innerHTML = `<p class="acct-note">管理員：${esc(S.acct.username)}・共 ${Array.isArray(list) ? list.length : '…'} 個帳號。刪除會連同金幣、道具、戰績一起刪掉，無法復原。</p>
      <input class="admin-filter" id="adminFilter" placeholder="搜尋帳號" value="${esc(S.acct.userFilter || '')}" aria-label="搜尋帳號">
      <div class="admin-list">${rows}</div>
      <details class="admin-log"><summary>管理操作紀錄</summary>${(S.acct.logs || []).map((x) => {
        const d = new Date(x.ts);
        return `<div class="admin-row"><span>${d.getMonth() + 1}/${d.getDate()} ${hhmm(x.ts)}</span><b>${esc(x.admin)}</b><span>${esc(ADMIN_ACTS[x.action] || x.action)}</span><span>${esc(x.target)}</span></div>`;
      }).join('') || '<p class="acct-note">還沒有紀錄</p>'}</details>
      <p class="acct-err" id="acctErr" aria-live="polite"></p>
      <div class="acct-row"><button class="btn small" type="button" id="btnAdminBack">返回</button></div>`;
    $('#btnAdminBack').onclick = () => { S.acct.edit = null; S.acct.users = null; renderAcct(); };
    const f = $('#adminFilter');
    f.oninput = () => { S.acct.userFilter = f.value; renderAcct(); const g = $('#adminFilter'); g.focus(); g.setSelectionRange(g.value.length, g.value.length); };
    box.querySelectorAll('[data-unban]').forEach((b) => {
      b.onclick = async () => {
        const name = b.dataset.unban;
        b.disabled = true;
        let r = null;
        try { r = await api('/api/admin/unban', { username: name }); } catch { r = null; }
        if (!r || !r.ok) { b.disabled = false; $('#acctErr').textContent = (r && r.data && r.data.error) || '操作失敗，請稍後再試'; return; }
        toast(`已清除 ${name} 的逃跑紀錄`);
        loadAdminUsers();
      };
    });
    box.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        const name = b.dataset.del;
        if (!confirm(`確定要刪除帳號「${name}」？金幣、道具、戰績會一起刪掉，無法復原。`)) return;
        b.disabled = true;
        let r = null;
        try { r = await api('/api/admin/delete', { username: name }); } catch { r = null; }
        if (!r || !r.ok) { b.disabled = false; $('#acctErr').textContent = (r && r.data && r.data.error) || '刪除失敗，請稍後再試'; return; }
        toast(`已刪除帳號 ${name}`);
        S.acct.users = S.acct.users.filter((u) => u.username !== name);
        loadAdminUsers();
      };
    });
  }
  async function submitEdit(form) {
    if (S.acct.busy) return;
    const f = Object.fromEntries(new FormData(form));
    const err = (t) => { $('#acctErr').textContent = t; };
    const ed = S.acct.edit;
    if (!f.old) return err('請輸入目前的密碼');
    if (ed === 'password') {
      if (!f.password) return err('請輸入新密碼');
      if (f.password !== f.password2) return err('兩次輸入的新密碼不一樣');
    }
    if (ed === 'delete' && !f.sure) return err('請勾選確認');
    S.acct.busy = true;
    err('處理中…');
    let r = null;
    const req = { password: ['/api/password', { old: f.old, password: f.password }], recovery: ['/api/recovery', { password: f.old }], delete: ['/api/delete-account', { password: f.old }] }[ed];
    try { r = await api(req[0], req[1]); } catch { r = null; }
    S.acct.busy = false;
    if (!r || !r.ok) { if (S.acct.token) err((r && r.data && r.data.error) || '連線失敗，請稍後再試'); return; }
    S.acct.edit = null;
    if (ed === 'delete') {
      S.acct.recovery = null;
      signedOut();
      toast('帳號已刪除');
      return;
    }
    if (ed === 'password') {
      // 改密碼後其他裝置都被登出，這台換用新的登入憑證
      S.acct.token = r.data.token;
      store.set('mj_token', S.acct.token);
      toast('密碼已修改，其他裝置需要重新登入');
    } else {
      S.acct.recovery = r.data.recovery;
      toast('已產生新的救援碼，請保存');
    }
    renderAcct();
  }
  async function logout() {
    await api('/api/logout', {}).catch(() => {});
    S.acct.recovery = null;
    signedOut();
    toast('已登出');
  }
  async function initAccount() {
    if (S.acct.token && location.protocol !== 'file:') await api('/api/wallet').catch(() => {});
    renderAcct();
  }
  const fmt = (n) => n.toLocaleString('en-US');
  S.shop = { cat: 'rec', tab: 'bag', view: 'shop', sel: 'hint', qty: 1 };
  const SHOP_CAT_NAMES = { rec: '推薦', fx: '互動特效', assist: '輔助道具', boost: '加成道具' };

  function openShop() {
    S.shop.qty = 1;
    // 牌局中打開時，直接切到快捷道具；平常打開商品
    if (inGame()) { S.shop.view = 'bag'; S.shop.tab = 'quick'; } else { S.shop.view = 'shop'; }
    openPanel('#shopPanel');
    renderShop();
  }
  const inGame = () => !!(S.view && S.view.phase === 'play' && $('#game').classList.contains('active'));
  function renderShop() {
    const sh = S.shop;
    const bagView = sh.view === 'bag';
    $('.shop-dp').classList.toggle('view-bag', bagView);
    $('.shop-dp').classList.toggle('sx-nodetail', !bagView && !SHOP_CATS[sh.cat].length);
    for (const b of document.querySelectorAll('.sx-tab[data-cat]')) b.classList.toggle('on', !bagView && b.dataset.cat === sh.cat);
    for (const b of document.querySelectorAll('.sx-tab[data-tab]')) b.classList.toggle('on', bagView && b.dataset.tab === sh.tab);
    $('#shopViewTitle').textContent = bagView ? (sh.tab === 'quick' ? '快捷道具' : '我的背包') : SHOP_CAT_NAMES[sh.cat];
    // 商品列表
    const list = SHOP_CATS[sh.cat];
    $('#shopList').innerHTML = list.length ? list.map((id, i) => {
      const it = ITEMS[id];
      return `<div class="sx-row ${sh.sel === id ? 'sel' : ''}" data-id="${id}" style="--row:${i}">
        <span class="sx-r-icon"><img src="/img/shop/${id}.webp" alt=""></span>
        <span class="sx-r-text"><b>${it.name}</b><small>${it.desc}</small></span>
        <span class="sx-r-side"><span class="sx-r-price"><img src="/img/shop/coin.webp" alt="">${fmt(it.price)}</span>
        <button class="sx-r-buy" data-buy="${id}">購買</button></span>
      </div>`;
    }).join('') : '<p class="sx-empty">這個分類的道具即將推出，敬請期待！</p>';
    // 背包格子
    const ids = BAG_ORDER.filter((id) => owned(id) > 0 && (sh.tab === 'bag' || ITEMS[id].quick));
    const cells = ids.map((id) => `<button class="sx-cell ${sh.sel === id ? 'sel' : ''}" data-id="${id}"><img src="/img/shop/${id}.webp" alt="${ITEMS[id].name}"><b>x${owned(id)}</b></button>`);
    while (cells.length < 15) cells.push('<span class="sx-cell empty"></span>');
    $('#bagGrid').innerHTML = cells.join('') + (ids.length ? '' : `<p class="sx-empty">${sh.tab === 'quick' ? '沒有可以在牌局中使用的道具' : '背包是空的，去商品頁逛逛吧！'}</p>`);
    // 右側詳細
    const it = ITEMS[sh.sel];
    $('#sdTitle').textContent = it.name;
    $('#sdIcon').src = `/img/shop/${sh.sel}.webp`;
    $('#sdDesc').textContent = it.long;
    $('#sdQty').textContent = sh.qty;
    $('#sdOwn').textContent = `持有 ${owned(sh.sel)} 個`;
    const canBuy = !!it.price;
    $('#sdBuy').classList.toggle('disabled', !canBuy);
    $('#sdBuyText').textContent = canBuy ? `${fmt(it.price * sh.qty)} 購買` : '非賣品';
    $('#sdQtyRow').classList.toggle('hidden', bagView);
    $('#sdOwn').classList.toggle('hidden', !bagView);
    $('#sdBuy').classList.toggle('hidden', bagView);
    $('#sdUse').classList.toggle('hidden', !bagView);
    $('#sdUse').disabled = !(it.quick && owned(sh.sel) > 0);
    $('#sdUse').textContent = it.quick ? (inGame() ? `使用（剩 ${owned(sh.sel)}）` : '進入牌局後可使用') : '胡牌時自動施放';
    if (!inGame() && it.quick) $('#sdUse').disabled = true;
    $('#sdCoins').innerHTML = S.wallet ? `<img src="/img/shop/coin.webp" alt=""><b>${fmt(S.wallet.coins)}</b>` : '';
    // 沒登入：蓋一層登入提示
    const lg = $('#shopLogin');
    lg.classList.toggle('hidden', !!S.wallet);
    if (!S.wallet) {
      $('#shopLoginText').textContent = S.acct.token ? '讀取錢包中…' : '登入帳號後，就能領金幣、買道具';
      $('#shopLoginBtn').classList.toggle('hidden', !!S.acct.token);
    }
  }
  async function buy(id, qty) {
    const it = ITEMS[id];
    if (!it.price) return;
    if (!S.wallet) { toast('請先登入帳號（設定 → 帳號）'); return; }
    const cost = it.price * qty;
    if (S.wallet.coins < cost) { toast(`金幣不足（需要 ${fmt(cost)}，持有 ${fmt(S.wallet.coins)}）`); return; }
    if (S.buying) return;
    S.buying = true;
    try {
      const r = await api('/api/buy', { id, qty });
      toast(r.ok ? `購買成功：${it.name} ×${qty}` : (r.data.error || '購買失敗，請稍後再試'));
    } catch { toast('購買失敗，請檢查網路'); } finally { S.buying = false; }
    renderShop();
  }
  $('#shopCats').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { S.shop.cat = b.dataset.cat; S.shop.view = 'shop'; const l = SHOP_CATS[S.shop.cat]; if (l.length && !l.includes(S.shop.sel)) { S.shop.sel = l[0]; S.shop.qty = 1; } renderShop(); } });
  $('#shopBags').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { S.shop.tab = b.dataset.tab; S.shop.view = 'bag'; renderShop(); } });
  $('#shopList').addEventListener('click', (e) => {
    const bb = e.target.closest('[data-buy]');
    if (bb) { S.shop.sel = bb.dataset.buy; buy(bb.dataset.buy, 1); return; }
    const r = e.target.closest('.sx-row');
    if (r) { S.shop.sel = r.dataset.id; S.shop.qty = 1; renderShop(); }
  });
  $('#bagGrid').addEventListener('click', (e) => { const c = e.target.closest('.sx-cell[data-id]'); if (c) { S.shop.sel = c.dataset.id; S.shop.qty = 1; renderShop(); } });
  $('#sdMinus').onclick = () => { S.shop.qty = Math.max(1, S.shop.qty - 1); renderShop(); };
  $('#sdPlus').onclick = () => { S.shop.qty = Math.min(99, S.shop.qty + 1); renderShop(); };
  $('#sdBuy').onclick = () => buy(S.shop.sel, S.shop.qty);
  $('#sdUse').onclick = () => useItem(S.shop.sel);
  $('#shopLoginBtn').onclick = () => {
    openPanel('#settingsPanel');
    const u = document.querySelector('#acctForm input[name="username"]');
    if (u) { u.scrollIntoView({ block: 'center' }); u.focus(); }
  };

  // ---------- 道具效果 ----------
  // 道具數量以伺服器為準：先請伺服器扣掉，成功了才產生效果
  const spend = async (id) => {
    try { const r = await api('/api/use', { id }); if (!r.ok) toast(r.data.error || '道具不足'); return r.ok; } catch { toast('無法使用道具，請檢查網路'); return false; }
  };
  async function useItem(id) {
    const v = S.view;
    if (!S.wallet) { toast('請先登入帳號（設定 → 帳號）'); return; }
    if (!inGame() || owned(id) <= 0 || S.usingItem) return;
    S.usingItem = true;
    try { await useItemNow(id, v); } finally { S.usingItem = false; }
  }
  async function useItemNow(id, v) {
    if (id === 'hint') {
      if (!(v.options && v.options.kind === 'turn')) { toast('輪到你出牌時才能用提示卡'); return; }
      const t = suggestDiscard(v);
      if (t == null || !(await spend('hint'))) return;
      S.suggest = { key: S.selKey, tile: t };
      closePanels(); if (S.view) render();
      hintFx();
      toast(`💡 建議打出：${tname(t)}`);
      return;
    }
    if (id === 'time') {
      if (!v.deadline || !v.options) { toast(S.mode === 'online' ? '輪到你做決定時才能用加時卡' : '休閒場聽牌後才有倒數，倒數中才能用加時卡'); return; }
      if (!S.table) { sendWS({ t: 'item', item: 'time' }); return; } // 伺服器確認能加時才扣
      if (!S.table.canExtendTime(0)) { toast('現在不能加時（每次限一張、每局最多 3 張），沒有扣卡'); return; }
      if (!(await spend('time'))) return;
      if (S.table && S.table.extendTime(0, 15000)) { closePanels(); timeFx(); toast('⏰ 已延長 15 秒！'); }
      return;
    }
    if (!ITEMS[id].quick) return;
    closePanels();
    if (!S.table) { sendWS({ t: 'fx', item: id }); return; } // 伺服器扣道具後廣播
    if (await spend(id)) playFx(id, v.mySeat);
  }
  /** 建議出牌：打出後向聽數最少、進張最多的那張 */
  function suggestDiscard(v) {
    const p = v.players[v.mySeat];
    const hand = (p.hand || []).filter((t) => t < 34);
    const m = p.melds.length;
    const seen = seenCounts(v);
    let best = null;
    for (const t of new Set(hand)) {
      const rest = hand.slice(); rest.splice(rest.indexOf(t), 1);
      const c = MJ.countsOf(rest);
      const sh = MJ.shanten(c, m);
      let uke = 0;
      for (let y = 0; y < 34; y++) {
        if (c[y] >= 4 || seen[y] >= 4) continue;
        c[y]++;
        if (MJ.shanten(c, m) < sh) uke += 4 - seen[y];
        c[y]--;
      }
      const score = -sh * 1000 + uke;
      if (!best || score > best.score) best = { t, score };
    }
    return best && best.t;
  }
  /** 互動特效動畫：從送出者的名牌飛到其他玩家的名牌 */
  function plateOf(seat) {
    const v = S.view;
    if (!v) return null;
    const rel = (seat - v.mySeat + 4) % 4;
    const el = document.querySelector(`.seat[data-rel="${rel}"] .pplate`) || document.querySelector(`.seat[data-rel="${rel}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }
  function flyer(src, cls, size) {
    const img = document.createElement('img');
    img.src = src; img.className = 'fx-fly ' + (cls || '');
    img.style.width = img.style.height = `${size}px`;
    document.body.appendChild(img);
    return img;
  }
  // 加時卡：倒數旁冒出「+15 秒」，倒數框閃一下綠光、外圈擴散
  function timeFx() {
    const cd = $('#countdown');
    const r = cd && cd.getBoundingClientRect();
    const x = r && r.width ? r.left + r.width / 2 : innerWidth / 2;
    const y = r && r.width ? r.top + r.height / 2 : innerHeight * .4;
    const ring = document.createElement('i');
    ring.className = 'fx-time-ring';
    ring.style.left = `${x}px`; ring.style.top = `${y}px`;
    const tag = document.createElement('b');
    tag.className = 'fx-time-tag';
    tag.innerHTML = `${SVG.alarm}<span>+15 秒</span>`;
    tag.style.left = `${x}px`; tag.style.top = `${y}px`;
    if (S.fx !== 'off') { Anim.spawn(ring, null, 1700); Anim.spawn(tag, null, 1700); }
    if (cd) Anim.flash(cd, 'cd-boost', 1300);
  }
  // 提示卡：建議的那張牌上方亮起燈泡，四周放光
  function hintFx() {
    const te = document.querySelector('#hand .tile.suggest');
    if (!te) return;
    const r = te.getBoundingClientRect();
    const el = document.createElement('i');
    el.className = 'fx-bulb';
    el.style.left = `${r.left + r.width / 2}px`; el.style.top = `${r.top}px`;
    el.style.setProperty('--s', `${Math.max(64, Math.min(120, r.width * 2))}px`);
    el.innerHTML = '<svg viewBox="0 0 64 64"><g class="rays"><path d="M32 2v8M8 12l6 6M56 12l-6 6M2 34h8M62 34h-8"/></g>'
      + '<path class="glass" d="M32 14a16 16 0 0 0-9 29c2 1.6 3 3.6 3 6h12c0-2.4 1-4.4 3-6a16 16 0 0 0-9-29z"/>'
      + '<path class="base" d="M26 52h12M27 57h10"/><path class="shine" d="M25 26a8 8 0 0 1 6-5"/></svg>';
    Anim.spawn(el, null, 1900);
  }
  function plateElOf(seat) {
    const v = S.view;
    if (!v) return null;
    return document.querySelector(`.seat[data-rel="${(seat - v.mySeat + 4) % 4}"] .pplate`);
  }
  // ---------- 互動道具：每種道具有自己的飛法 ----------
  // path(t) 回傳 t（0→1）時的位置 x,y、旋轉 r（度）、縮放 sx/sy、透明度 o；取樣成 WAAPI 關鍵影格。hit：命中那一刻佔整段的比例
  const lerp = (p, q, k) => p + (q - p) * k;
  const easeIO = (k) => (k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  const easeO = (k) => 1 - Math.pow(1 - k, 3);
  const easeI = (k) => k * k * k;
  const ITEM_FLY = {
    // 貓掌：不轉圈，飛到目標頭上 → 舉高蓄力 → 「啪」往下拍 → 壓一下淡出
    paw: { ms: 1050, hit: .74, path(t, a, b, s) {
      const top = b.y - s * 1.05;
      if (t < .5) { const k = easeO(t / .5); return { x: lerp(a.x, b.x, k), y: lerp(a.y, top, k) - Math.sin(k * Math.PI) * 50, sx: .6 + .45 * k }; }
      if (t < .66) { const k = Math.sin(((t - .5) / .16) * Math.PI / 2); return { x: b.x, y: top - 18 * k, sx: 1.05 + .1 * k, r: -14 * k }; }
      if (t < .74) { const k = easeI((t - .66) / .08); return { x: b.x, y: lerp(top - 18, b.y - s * .2, k), sx: 1.15, r: lerp(-14, 0, k) }; }
      const k = (t - .74) / .26;
      return { x: b.x, y: b.y - s * .2 + (k < .25 ? s * .06 : 0), sx: k < .25 ? 1.3 : 1.15, sy: k < .25 ? .8 : 1.15, o: k < .5 ? 1 : 1 - (k - .5) * 2 };
    } },
    // 小魚乾：左右搖擺、小幅起伏地游過去
    fish: { ms: 1250, hit: .84, path(t, a, b, s, h) {
      if (t < .84) {
        const k = easeIO(t / .84), w = Math.sin(k * Math.PI * 6);
        return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) - Math.sin(k * Math.PI) * h * .55 + w * 7, r: w * 20, sx: .7 + .3 * k };
      }
      const k = (t - .84) / .16;
      return { x: b.x, y: b.y, sx: 1 + .35 * k, o: 1 - k };
    } },
    // 毛線球：滾著前進（拖一條毛線）→ 落地彈兩下
    yarn: { ms: 1500, hit: .58, path(t, a, b, s, h) {
      const dir = b.x >= a.x ? 1 : -1;
      const roll = (k) => dir * k * Math.hypot(b.x - a.x, b.y - a.y) / (s / 2) * 57.3;
      if (t < .58) { const k = t / .58; return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) - Math.sin(k * Math.PI) * h * .45, r: roll(k), sx: .7 + .3 * k }; }
      const r = roll(1);
      if (t < .76) { const k = (t - .58) / .18; return { x: b.x + dir * s * .25 * k, y: b.y - Math.sin(k * Math.PI) * s * .55, r: r + dir * 90 * k, sy: k < .12 ? .8 : 1, sx: k < .12 ? 1.15 : 1 }; }
      if (t < .9) { const k = (t - .76) / .14; return { x: b.x + dir * s * (.25 + .12 * k), y: b.y - Math.sin(k * Math.PI) * s * .22, r: r + dir * (90 + 50 * k), sy: k < .15 ? .88 : 1, sx: k < .15 ? 1.08 : 1 }; }
      const k = (t - .9) / .1;
      return { x: b.x + dir * s * .37, y: b.y, r: r + dir * 140, o: 1 - k };
    } },
    // 愛心：不轉圈，輕飄飄上下浮動飛過去（沿路留下小愛心）
    heart: { ms: 1600, hit: .84, path(t, a, b, s, h) {
      if (t < .84) {
        const k = easeIO(t / .84);
        return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) - Math.sin(k * Math.PI) * h * .5 + Math.sin(k * Math.PI * 4) * 12, r: Math.sin(k * Math.PI * 4) * 6, sx: .7 + .3 * k };
      }
      const k = (t - .84) / .16;
      return { x: b.x, y: b.y - 8 * k, sx: 1 + .5 * k, o: 1 - k };
    } },
    // 罐頭：高高拋過去落下 → 著地壓扁 → 彈回來
    can: { ms: 1250, hit: .66, path(t, a, b, s, h) {
      if (t < .66) { const k = t / .66; return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) - 4 * h * 1.15 * k * (1 - k), r: lerp(-25, 0, k), sx: .7 + .3 * k }; }
      if (t < .74) { const k = (t - .66) / .08; const sy = lerp(1, .55, k); return { x: b.x, y: b.y + s * (1 - sy) / 2, sx: lerp(1, 1.35, k), sy }; }
      if (t < .86) { const k = (t - .74) / .12; const sy = lerp(.55, 1.15, easeO(k)); return { x: b.x, y: b.y - 12 * Math.sin(k * Math.PI / 2) + s * (1 - sy) / 2, sx: lerp(1.35, .9, easeO(k)), sy }; }
      const k = (t - .86) / .14;
      return { x: b.x, y: b.y - 12 * (1 - k), sx: lerp(.9, 1, k), sy: lerp(1.15, 1, k), o: k < .5 ? 1 : 1 - (k - .5) * 2 };
    } },
  };
  const ITEM_SFX = { paw: 'paw', fish: 'bite', can: 'bite', yarn: 'boing', heart: 'ding' };
  function flyItem(id, a, b, size, delay, onHit) {
    const def = ITEM_FLY[id] || ITEM_FLY.fish;
    const h = Math.max(80, Math.abs(b.x - a.x) * .35), half = size / 2, N = 40;
    const at = (t) => ({ r: 0, sx: 1, o: 1, ...def.path(t, a, b, size, h) });
    const frames = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N, p = at(t);
      const sy = p.sy == null ? p.sx : p.sy;
      frames.push({ offset: t, opacity: t < .06 ? t / .06 : p.o, transform: `translate(${(p.x - half).toFixed(1)}px, ${(p.y - half).toFixed(1)}px) rotate(${p.r.toFixed(1)}deg) scale(${p.sx.toFixed(3)}, ${sy.toFixed(3)})` });
    }
    const img = flyer(`/img/shop/${id}.webp`, '', size);
    img.style.opacity = '0';
    Anim.play(img, frames, { duration: def.ms, delay, easing: 'linear', fill: 'backwards', remove: true });
    if (id === 'yarn') yarnThread(at, def, size, delay);
    if (id === 'heart') heartTrail(at, def, size, delay);
    later(onHit, delay + def.ms * def.hit);
  }
  // 毛線球後面拖的毛線：沿飛行軌跡畫出來，跟著球一起延伸，落地後慢慢淡掉
  function yarnThread(at, def, size, delay) {
    const pts = [];
    for (let i = 0; i <= 30; i++) { const t = (i / 30) * def.hit, p = at(t); pts.push([p.x + Math.sin(i * .9) * 4, p.y + size * .3]); }
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'fx-yarn-thread');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M' + pts.map((q) => q.map((n) => n.toFixed(1)).join(' ')).join('L'));
    svg.appendChild(path);
    Anim.spawn(svg, null, delay + def.ms + 900);
    const len = path.getTotalLength ? path.getTotalLength() : 1000;
    path.style.strokeDasharray = `${len}`;
    path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: def.ms * def.hit, delay, easing: 'linear', fill: 'both' });
    svg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, delay: delay + def.ms * .8, fill: 'both' });
  }
  // 愛心沿路掉下的小愛心
  function heartTrail(at, def, size, delay) {
    const n = S.fx === 'lite' ? 2 : 5;
    for (let i = 1; i <= n; i++) {
      const t = (i / (n + 1)) * def.hit;
      later(() => {
        const p = at(t);
        const el = document.createElement('i');
        el.className = 'fx-hit fx-mini-heart';
        el.innerHTML = SVG.heart;
        el.style.cssText = `left:${p.x + (Math.random() - .5) * 16}px;top:${p.y + size * .2}px;--s:${Math.round(size * (.22 + Math.random() * .1))}px`;
        Anim.spawn(el, null, 1200);
      }, delay + def.ms * t);
    }
  }
  // 命中效果：依道具小爆開（canvas 粒子＋一點 DOM 特效）
  function itemHit(id, b, seat, size) {
    sfx.play(ITEM_SFX[id] || 'paw');
    if (S.fx === 'off' || document.hidden) return;
    const ring = (n, sp, make) => {
      const c = fxScale(n), list = [];
      for (let i = 0; i < c; i++) { const ang = (i / c) * Math.PI * 2 + Math.random() * .6, v = sp * (.6 + Math.random() * .7); list.push(make(Math.cos(ang) * v, Math.sin(ang) * v)); }
      if (list.length) pfxAdd(list);
    };
    if (id === 'paw') {
      const el = document.createElement('i');
      el.className = 'fx-hit fx-hitlines';
      el.style.cssText = `left:${b.x}px;top:${b.y - size * .1}px;--s:${Math.round(size * 2)}px`;
      el.innerHTML = '<svg viewBox="-50 -50 100 100">' + Array.from({ length: 8 }, (_, i) => {
        const g = (i / 8) * Math.PI * 2 + .2, c = Math.cos(g), s = Math.sin(g);
        return `<path d="M${(c * 30).toFixed(1)} ${(s * 30).toFixed(1)}L${(c * 46).toFixed(1)} ${(s * 46).toFixed(1)}"/>`;
      }).join('') + '</svg>';
      Anim.spawn(el, null, 700);
      Anim.flash(plateElOf(seat), 'plate-hit', 500);
      ring(9, 3.4, (vx, vy) => ({ type: 'shape', shape: 'star', x: b.x, y: b.y - size * .1, vx, vy, g: .06, drag: .94, rot: Math.random() * 6, vr: (Math.random() - .5) * .3, life: 42, max: 42, size: 5 + Math.random() * 3, color: Math.random() < .3 ? '#fff6c8' : '#ffd24a' }));
    } else if (id === 'heart') {
      const el = document.createElement('i');
      el.className = 'fx-hit fx-hitflash';
      el.style.cssText = `left:${b.x}px;top:${b.y}px;--s:${Math.round(size * 1.8)}px`;
      Anim.spawn(el, null, 700);
      ring(7, 2.6, (vx, vy) => ({ type: 'shape', shape: 'heart', x: b.x, y: b.y, vx, vy: vy - 1.2, g: -.01, drag: .95, rot: (Math.random() - .5) * .5, life: 50, max: 50, size: 4 + Math.random() * 3, color: Math.random() < .4 ? '#ffb3cf' : '#ff5f93' }));
    } else if (id === 'yarn') {
      const cols = ['#ff8fbf', '#e8578f', '#ffc0da'];
      ring(10, 3, (vx, vy) => ({ type: 'shape', shape: 'fluff', x: b.x, y: b.y + size * .3, vx, vy: vy - 1.5, g: .12, drag: .95, rot: Math.random() * 6, vr: (Math.random() - .5) * .4, life: 45, max: 45, size: 4 + Math.random() * 3, color: cols[i3()] }));
    } else {
      ring(12, 2.8, (vx, vy) => ({ type: Math.random() < .4 ? 'shape' : 'spark', shape: 'star', x: b.x, y: b.y, vx, vy: vy - .8, g: .05, drag: .95, rot: Math.random() * 6, vr: .1, life: 44, max: 44, size: 2 + Math.random() * 2.5, color: Math.random() < .3 ? '#fff3b0' : '#ffc93c' }));
    }
  }
  const i3 = () => (Math.random() * 3) | 0;
  function playFx(id, from) {
    const v = S.view;
    if (!v) return;
    const size = Math.max(48, Math.min(110, innerWidth / 12));
    const name = seatName(v, from);
    if (id === 'firework') { fireworks(); addFeed(`🎆 ${esc(name)} 施放了慶祝煙火！`); return; }
    const a = plateOf(from);
    if (!a) return;
    const targetSeats = [0, 1, 2, 3].filter((s) => s !== from && plateOf(s));
    const rxKind = { paw: 'flinch', fish: 'yum', can: 'yum', heart: 'love', yarn: 'play' }[id] || 'flinch';
    const rxMs = rxKind === 'play' ? 2100 : 1500;
    const def = ITEM_FLY[id] || ITEM_FLY.fish;
    if (targetSeats.length) sfx.play('toss');
    targetSeats.forEach((seat, i) => {
      const b = plateOf(seat), delay = i * 120;
      const hit = () => { react(seat, rxKind, rxMs); itemHit(id, plateOf(seat) || b, seat, size); };
      if (S.fx === 'off' || !document.body.animate) later(hit, delay + def.ms * def.hit); // 關閉特效：不播飛行動畫，聲音和表情照常
      else flyItem(id, a, b, size, delay, hit);
    });
    const verb = { paw: '拍了大家一下貓掌', fish: '送大家小魚乾', yarn: '丟出毛線球', heart: '送大家愛心', can: '請大家吃貓罐頭' }[id] || '使用了道具';
    addFeed(`🐾 ${esc(name)} ${verb}！`);
  }
  // ---------- 粒子特效（Canvas）：紙花、煙火 ----------
  const PFX = { cv: null, ctx: null, parts: [], running: false, dpr: 1 };
  const PCOLORS = ['#ff6f97', '#ffd24a', '#5bb0ff', '#8ddc6c', '#b48cf0', '#ffa95c', '#ffffff'];
  function pfxCanvas() {
    if (!PFX.cv) {
      PFX.cv = document.createElement('canvas');
      PFX.cv.className = 'fx-canvas';
      document.body.appendChild(PFX.cv);
      PFX.ctx = PFX.cv.getContext('2d');
    }
    PFX.dpr = Math.min(2, devicePixelRatio || 1);
    const w = innerWidth * PFX.dpr, h = innerHeight * PFX.dpr;
    if (PFX.cv.width !== w || PFX.cv.height !== h) { PFX.cv.width = w; PFX.cv.height = h; }
    return PFX.ctx;
  }
  function pfxAdd(list) {
    pfxCanvas();
    PFX.parts.push(...list);
    if (!PFX.running) { PFX.running = true; requestAnimationFrame(pfxLoop); }
  }
  function pfxLoop() {
    const ctx = PFX.ctx, d = PFX.dpr;
    ctx.clearRect(0, 0, PFX.cv.width, PFX.cv.height);
    const born = [];
    PFX.parts = PFX.parts.filter((p) => {
      p.life--;
      if (p.type === 'rocket') {
        p.x += p.vx; p.y += p.vy; p.vy += 0.12;
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath(); ctx.arc(p.x * d, p.y * d, 3 * d, 0, 7); ctx.fill();
        born.push({ type: 'spark', x: p.x, y: p.y, vx: (Math.random() - .5) * .6, vy: 1, g: .02, life: 18, max: 18, size: 2, color: '#ffd9a0' });
        if (p.vy >= -0.5 || p.life <= 0) { born.push(...burst(p.x, p.y, p.color)); return false; }
        return true;
      }
      p.vx *= p.drag || 1; p.vy = p.vy * (p.drag || 1) + p.g;
      p.x += p.vx; p.y += p.vy;
      const a = Math.max(0, Math.min(1, p.life / (p.max * .35)));
      ctx.globalAlpha = a;
      if (p.type === 'confetti') {
        p.rot += p.vr;
        ctx.save(); ctx.translate(p.x * d, p.y * d); ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w * d / 2, -p.h * d / 2 * Math.abs(Math.cos(p.rot * 1.7)), p.w * d, p.h * d * Math.abs(Math.cos(p.rot * 1.7)) + d);
        ctx.restore();
      } else if (p.type === 'shape') {
        p.rot += p.vr || 0;
        pfxShape(ctx, p, d);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x * d, p.y * d, p.size * d, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
      return p.life > 0 && p.y < innerHeight + 40;
    });
    PFX.parts.push(...born);
    if (PFX.parts.length) requestAnimationFrame(pfxLoop);
    else { PFX.running = false; ctx.clearRect(0, 0, PFX.cv.width, PFX.cv.height); }
  }
  // 道具命中的小圖形：星星、愛心、毛線屑
  function pfxShape(ctx, p, d) {
    const s = p.size * d;
    ctx.save(); ctx.translate(p.x * d, p.y * d); ctx.rotate(p.rot || 0);
    ctx.fillStyle = ctx.strokeStyle = p.color;
    ctx.beginPath();
    if (p.shape === 'star') {
      for (let i = 0; i < 10; i++) { const r = i % 2 ? s * .45 : s, g = i * Math.PI / 5 - Math.PI / 2; ctx.lineTo(Math.cos(g) * r, Math.sin(g) * r); }
      ctx.closePath(); ctx.fill();
    } else if (p.shape === 'heart') {
      ctx.moveTo(0, s * .9);
      ctx.bezierCurveTo(-s * 1.3, 0, -s * .6, -s * 1.1, 0, -s * .35);
      ctx.bezierCurveTo(s * .6, -s * 1.1, s * 1.3, 0, 0, s * .9);
      ctx.fill();
    } else {
      ctx.lineWidth = 2.2 * d; ctx.lineCap = 'round';
      ctx.moveTo(-s, 0); ctx.quadraticCurveTo(0, -s * .9, s, 0); ctx.stroke();
    }
    ctx.restore();
  }
  function burst(x, y, color) {
    const n = S.fx === 'lite' ? 30 : 70, out = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2, sp = 2.2 + Math.random() * 3.2;
      out.push({ type: 'spark', x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, g: .045, drag: .975, life: 70 + Math.random() * 30, max: 100, size: 2.6, color: Math.random() < .25 ? '#fff' : color });
    }
    return out;
  }
  function confetti(x, y, n) {
    const list = [];
    const count = fxScale(n || 110);
    if (!count) return;
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI / 2 + (Math.random() - .5) * 2.2, sp = 5 + Math.random() * 9;
      list.push({ type: 'confetti', x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, g: .22, drag: .985, rot: Math.random() * 6, vr: (Math.random() - .5) * .4,
        w: 6 + Math.random() * 6, h: 9 + Math.random() * 8, life: 150 + Math.random() * 60, max: 210, color: PCOLORS[(Math.random() * 6) | 0] });
    }
    pfxAdd(list);
  }
  function fireworks() {
    const W = innerWidth, H = innerHeight;
    for (let i = 0; i < fxScale(7); i++) {
      later(() => {
        const tx = W * (.15 + Math.random() * .7), ty = H * (.12 + Math.random() * .35);
        const sx = tx + (Math.random() - .5) * 120;
        const vy = -Math.sqrt(2 * .12 * (H - ty));
        pfxAdd([{ type: 'rocket', x: sx, y: H + 10, vx: (tx - sx) / (-vy / .12), vy, life: 200, color: PCOLORS[(Math.random() * 6) | 0] }]);
      }, i * 380);
    }
  }
  /** 胡牌時從贏家的名牌噴出紙花（每局一次） */
  function winConfetti(v) {
    const key = `${S.mode}-${v.handNo}-${v.result.winner}`;
    if (S.confettiKey === key) return;
    S.confettiKey = key;
    later(() => {
      const a = plateOf(v.result.winner);
      if (a) confetti(a.x, a.y, 120);
      confetti(innerWidth / 2, innerHeight * .25, 80);
    }, 250);
  }

  // ---------- 遊戲畫面 ----------
  function onView(v) {
    S.clockOffset = v.now ? v.now - Date.now() : 0;
    // 新的紀錄
    if (v.handNo !== S.logHand) { S.logHand = v.handNo; S.logCount = 0; addFeed(`<i>— 第 ${v.handNo} 局 —</i>`); }
    const n = (v.logCount || 0) - S.logCount;
    if (n > 0) {
      const fresh = v.log.slice(-Math.min(n, v.log.length));
      fresh.forEach((line) => {
        addFeed(fmtLog(line, v), /胡了|自摸/.test(line) ? 'lg-win' : /\s(碰|吃|槓|暗槓|加槓)(\s|$)/.test(line) ? 'lg-call' : '');
        for (const [k, word] of CALL_WORDS) if (line.includes(k)) { bigCall(word); break; }
      });
      S.logCount = v.logCount;
    }
    if (v.handNo !== S.resultHand && v.phase !== 'end') S.hideResult = false;
    // 吃碰槓：哪一家的副露變多，那隻貓就跳一下
    const meldKey = v.players.map((p) => p.melds.length);
    if (S.prevMelds && S.prevMeldHand === v.handNo) {
      meldKey.forEach((n, seat) => {
        if (n > S.prevMelds[seat]) {
          const m = v.players[seat].melds[n - 1];
          const kind = m.type === 'chi' ? 'chi' : m.type === 'pong' ? 'pong' : 'kong';
          later(() => { react(seat, kind, 1300); spawnCallout(seat, kind); }, 0);
          sfx.play(kind);
          // 被吃碰槓的那一家（打出那張牌的人）氣噗噗
          if (m.from != null && m.from !== seat) later(() => react(m.from, 'mad', 1400), 150);
        }
      });
    }
    S.prevMelds = meldKey; S.prevMeldHand = v.handNo;
    // 開局擲骰子、出牌時播拍牌動畫（沒有拍牌動畫的貓才用貓掌；疊在牌桌上的一次性特效，不受重繪影響）
    // 胡牌：贏家那一側的桌面跳出「胡」字卡（每局一次）
    if (v.phase === 'end' && v.result && v.result.type !== 'draw') {
      const wk = `${v.handNo}-${v.scores.join()}`;
      if (S.huKey !== wk) { S.huKey = wk; later(() => spawnCallout(v.result.winner, 'hu'), 0); sfx.play('hu'); }
    }
    if (v.phase === 'play' && v.handNo !== S.diceHand) {
      const fresh = S.diceHand !== undefined || v.players.every((p) => !p.discards.length);
      S.diceHand = v.handNo;
      if (fresh) later(() => handIntro(v), 60);
      else S.prevDealer = v.dealer;
    }
    if (v.lastDiscard) {
      const dk = `${v.handNo}-${v.lastDiscard.seat}-${v.players[v.lastDiscard.seat].discards.length}`;
      if (S.slamKey !== undefined && dk !== S.slamKey) { later(() => pawSlam(v.lastDiscard.seat), 0); sfx.play('discard'); }
      S.slamKey = dk;
    } else if (S.slamKey === undefined) S.slamKey = '';
    // 自己摸牌：輕輕的摸牌聲（重新整理接回時不響）
    const mine = v.players[v.mySeat];
    const drawK = mine && mine.hasDrawn && v.phase === 'play' ? `${v.handNo}-${mine.hand.length}-${mine.melds.length}-${(mine.flowers || []).length}-${v.wallLeft != null ? v.wallLeft : ''}` : '';
    if (drawK && S.drawKey !== undefined && drawK !== S.drawKey) sfx.play('draw');
    S.drawKey = drawK;
    // 記住最近一張打出的牌（摸牌後引擎會清掉，但畫面要繼續顯示到下一張打出）
    if (!S.recent || S.recent.hand !== v.handNo) S.recent = null;
    if (v.lastDiscard) S.recent = { ...v.lastDiscard, hand: v.handNo };
    S.view = v;
    render();
  }

  // 牌局紀錄一行：開頭的玩家名字加粗，其餘動作文字用淡色
  function fmtLog(line, v) {
    const names = (v.seats || []).map((x) => x && x.name).filter(Boolean).sort((a, b) => b.length - a.length);
    const who = names.find((n) => line.startsWith(`${n} `));
    if (!who) return `<span class="lg-act">${esc(line)}</span>`;
    return `<b>${esc(who)}</b> <span class="lg-act">${esc(line.slice(who.length + 1))}</span>`;
  }
  function addFeed(html, cls) {
    S.feed.push(html);
    if (S.feed.length > 150) S.feed.shift();
    const list = $('#logList');
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.innerHTML = html;
    list.appendChild(div);
    while (list.children.length > 150) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }

  // 聊天泡泡：別人的在左邊（頭像＋名字＋時間），自己的在右邊（黃色泡泡）
  function addChat(msg) {
    const d = new Date(msg.ts || Date.now());
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const av = `<img class="cm-av" src="${catSrc(msg.avatar)}" alt="">`;
    const bubble = `<div class="cm-bubble">${esc(msg.text)}</div>`;
    addFeed(msg.mine
      ? `<div class="cm-body"><div class="cm-line"><span class="cm-time">${time}</span>${bubble}</div></div>${av}`
      : `${av}<div class="cm-body"><div class="cm-head"><b>${esc(msg.name)}</b><span class="cm-time">${time}</span></div>${bubble}</div>`,
    msg.mine ? 'cm cm-me' : 'cm');
  }

  function bigCall(word) {
    const el = document.createElement('div');
    el.className = 'big-call';
    el.textContent = word;
    Anim.spawn(el, null, 950);
  }

  function seatName(v, s) { return v.seats[s] ? v.seats[s].name : `玩家${s + 1}`; }

  function render() {
    const v = S.view;
    if (!v || !v.players || !v.players.length) return;
    const me = v.mySeat;
    const myScore = v.scores[me];
    const rank = 1 + v.scores.filter((x) => x > myScore).length;
    const handIdx = (((v.dealer - (v.firstDealer || 0)) % 4) + 4) % 4;
    const roundName = `${WINDS[v.roundWind]}${'一二三四'[handIdx]}局`;
    $('#roundInfo').innerHTML = `<span>我的分數：<b>${myScore > 0 ? '+' : ''}${myScore}</b></span><span class="sep"></span>` +
      `<span>排名：<b>${rank}</b> / 4</span><span class="sep ri-x"></span>` +
      `<span class="ri-x">${S.mode === 'online' ? `好友對戰・房號 ${esc(S.roomCode || '')}` : `休閒場・電腦${LEVEL_NAMES[v.aiLevel] || ''}`}${v.lian ? `・連 ${v.lian}` : ''}</span>`;

    for (let rel = 0; rel < 4; rel++) {
      const seat = (me + rel) % 4;
      renderSeat(v, rel, seat);
      if (S.mode === 'online') MJVideo.place(rel, seat);
      const river = document.querySelector(`.river[data-rel="${rel}"]`);
      river.innerHTML = '';
      const ds = v.players[seat].discards;
      ds.forEach((t, i) => {
        const isLast = S.recent && S.recent.seat === seat && i === ds.length - 1 && t === S.recent.tile;
        river.appendChild(tileEl(t, 'rv' + (isLast ? ' last' : '')));
      });
      fitRiver(river);
      // 直式：自己剛打出的牌不在第一排時往上放大，免得蓋到下面的提示條
      const lastT = rel === 0 && river.querySelector('.tile.last');
      if (lastT) lastT.classList.toggle('up', lastT.offsetTop > river.firstElementChild.offsetTop + 2);
      // 左右兩家：最新那張在第一排時，上方就是名牌，箭頭改到牌的下方往上指（直式才用得到）
      const sideT = (rel === 1 || rel === 3) && river.querySelector('.tile.last');
      if (sideT) sideT.classList.toggle('row1', sideT.offsetTop <= river.firstElementChild.offsetTop + 2);
    }

    // 中央資訊：局數、剩餘張數，四周是各家的風位
    const badges = [0, 1, 2, 3].map((rel) => {
      const seat = (me + rel) % 4;
      const on = v.phase === 'play' && v.turn === seat;
      return `<span class="cw cw-r${rel} ${on ? 'on' : ''}">${WINDS[v.players[seat].wind]}</span>`;
    }).join('');
    const ld = v.phase === 'play' && S.recent;
    // 剩幾張一直留在框裡；最新打出的牌掛在框的下緣，不蓋住框內資訊
    const lastChip = ld
      ? `<div class="ci-last">${tileEl(ld.tile, 'ci-tile').outerHTML}<span><b>${esc(seatName(v, ld.seat))}</b> 打出 ${tname(ld.tile)}</span></div>`
      : '';
    $('#centerInfo').innerHTML = `<div class="ci-box"><div class="ci-round">${roundName}</div><div class="ci-left">剩 <b>${v.wallLeft}</b> 張</div></div>${lastChip}${badges}`;

    renderHand(v);
    renderActions(v);
    autoPlay(v);
    if (S.wide && !S.tall) fitWideHand(document.querySelector('.felt-bottom')); // 按鈕畫上去之後再量一次
    renderResult(v);
  }

  // ---------- 角色反應動畫 ----------
  // 暫時性的反應（吃碰槓、收到道具…）記在 S.react；重繪時用負的 animation-delay 接續，動畫不會重來
  S.react = {};
  // 自繪向量特效（粗咖啡色描邊的可愛風格）
  const OUT = '#5b3520';
  const SVG = {
    heart: `<svg viewBox="0 0 40 38"><path d="M20 34C5 23 3 13 9 8c5-4 9-1 11 3 2-4 6-7 11-3 6 5 4 15-11 26Z" fill="#ff7aa8" stroke="#a8204f" stroke-width="3" stroke-linejoin="round"/><ellipse cx="12" cy="14" rx="3" ry="4" fill="#fff" opacity=".75"/></svg>`,
    alarm: `<svg viewBox="0 0 64 64"><path d="M10 18a9 9 0 0 1 14-10M54 18a9 9 0 0 0-14-10" fill="#ffd24a" stroke="${OUT}" stroke-width="4"/><circle cx="32" cy="36" r="22" fill="#ff6b6b" stroke="${OUT}" stroke-width="4"/><circle cx="32" cy="36" r="15" fill="#fff8ee" stroke="${OUT}" stroke-width="3"/><path d="M32 36V25M32 36l8 5" stroke="${OUT}" stroke-width="4" stroke-linecap="round"/><path d="M18 58l5-6M46 58l-5-6" stroke="${OUT}" stroke-width="4" stroke-linecap="round"/></svg>`,
  };
  // 特效精靈圖（public/img/fx；骰子由 tools/cut_sheets.py 切出）：[影格數, 寬, 高]
  const SPR = { 'dice': [5, 216, 208] };
  const FX_HTML = {
    tenpai: '<b class="tenpai-bubble">聽</b><i class="fx-ring"></i>',
  };
  // 疊在貓咪後面的特效
  // 槓：紫色閃電從上往下劈到貓咪身後
  const BOLT = '<svg viewBox="-40 0 140 200" preserveAspectRatio="none"><defs><linearGradient id="boltGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3e6ff"/><stop offset=".5" stop-color="#c08bff"/><stop offset="1" stop-color="#8a4dff"/></linearGradient></defs><g class="b1"><path class="b-out" d="M29.5 -3.2 18.8 41.6 36.4 62.7 16.3 109.4 34.1 121.5 20.0 200.0 41.9 118.5 27.7 106.6 51.6 61.3 37.2 38.4 50.5 3.2ZM40.3 64.5 53.4 80.4 52.0 94.0 58.6 79.6 47.7 59.5ZM18.4 105.2 5.4 125.5 12.0 140.0 10.6 126.5 25.6 110.8Z"/><path class="b-fill" d="M29.5 -3.2 18.8 41.6 36.4 62.7 16.3 109.4 34.1 121.5 20.0 200.0 41.9 118.5 27.7 106.6 51.6 61.3 37.2 38.4 50.5 3.2ZM40.3 64.5 53.4 80.4 52.0 94.0 58.6 79.6 47.7 59.5ZM18.4 105.2 5.4 125.5 12.0 140.0 10.6 126.5 25.6 110.8Z"/><path class="b-core" d="M36.2 -1.1 24.7 40.6 41.3 62.2 20.0 108.5 36.7 120.5 20.0 200.0 39.3 119.5 24.0 107.5 46.7 61.8 31.3 39.4 43.8 1.1ZM42.8 62.8 55.1 80.1 52.0 94.0 56.9 79.9 45.2 61.2ZM20.8 107.1 7.1 125.8 12.0 140.0 8.9 126.2 23.2 108.9Z"/></g><g class="b2"><path class="b-out" d="M17.5 3.3 32.8 42.6 16.5 69.1 34.3 110.6 18.1 126.5 30.0 200.0 25.9 129.5 45.7 113.4 31.5 70.9 51.2 45.4 38.5 -3.3ZM38.4 46.7 51.4 60.6 51.0 74.0 56.6 59.4 45.6 41.3ZM36.3 114.5 49.4 130.4 48.0 144.0 54.6 129.6 43.7 109.5Z"/><path class="b-fill" d="M17.5 3.3 32.8 42.6 16.5 69.1 34.3 110.6 18.1 126.5 30.0 200.0 25.9 129.5 45.7 113.4 31.5 70.9 51.2 45.4 38.5 -3.3ZM38.4 46.7 51.4 60.6 51.0 74.0 56.6 59.4 45.6 41.3ZM36.3 114.5 49.4 130.4 48.0 144.0 54.6 129.6 43.7 109.5Z"/><path class="b-core" d="M24.2 1.2 38.7 43.5 21.3 69.7 38.0 111.5 20.7 127.5 30.0 200.0 23.3 128.5 42.0 112.5 26.7 70.3 45.3 44.5 31.8 -1.2ZM40.8 44.9 53.1 60.2 51.0 74.0 54.9 59.8 43.2 43.1ZM38.8 112.8 51.1 130.1 48.0 144.0 52.9 129.9 41.2 111.2Z"/></g></svg>';
  const FX_BACK = { kong: `<i class="fx-zap"></i><i class="fx-bolt">${BOLT}</i>` };
  // 牌桌上的一次性特效層：骰子、貓掌拍牌
  function fxLayer() {
    let el = $('#fxLayer');
    if (!el) { el = document.createElement('div'); el.id = 'fxLayer'; $('#gameStage').appendChild(el); }
    return el;
  }
  // 把畫面上某個元素的位置換算成特效層（設計畫布）座標
  function layerRect(target) {
    const layer = fxLayer(), lr = layer.getBoundingClientRect(), r = target.getBoundingClientRect();
    const k = lr.width / (layer.offsetWidth || 1) || 1;
    return { x: (r.left - lr.left) / k, y: (r.top - lr.top) / k, w: r.width / k, h: r.height / k };
  }
  function spawnSprite(name, cls, box, ms) {
    const [n, w, h] = SPR[name];
    const el = document.createElement('i');
    el.className = `fxs-once ${cls}`;
    el.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;aspect-ratio:${w}/${h};--n:${n};--sx:${(n / (n - 1) * 100).toFixed(3)}%;background-image:url(/img/fx/${name}.webp)`;
    Anim.spawn(el, fxLayer(), ms);
  }
  function rollDice() {
    const c = $('#centerInfo');
    if (!c || !c.offsetWidth || document.hidden || S.fx === 'off') return;
    const r = layerRect(c), w = Math.min(r.w * .7, 220), h = w * SPR.dice[2] / SPR.dice[1];
    spawnSprite('dice', 'fx-dice', { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w }, 1900);
  }
  // 開局：擲骰子；第一局依點數從起骰的人開始逆時針數，數到的人坐莊；之後每局提示換莊或連莊
  function handIntro(v) {
    rollDice();
    const prev = S.prevDealer;
    S.prevDealer = v.dealer;
    const nameOf = (seat) => (v.seats[seat] && v.seats[seat].name) || '';
    if (v.handNo === 1 || prev == null) pickDealer(v, nameOf);
    else if (prev !== v.dealer) later(() => { seatFlash(v, v.dealer, 'pick-final', 1600); fxBanner(`換莊！${nameOf(v.dealer)} 坐莊`); }, 1100);
    else if (v.lian) later(() => { seatFlash(v, v.dealer, 'pick-final', 1600); fxBanner(`${nameOf(v.dealer)} 連莊 ×${v.lian}`); }, 1100);
  }
  function pickDealer(v, nameOf) {
    const roller = 0;
    // 骰子點數：同一桌每台裝置算出來一樣（用局數、莊家、玩家名當種子）
    let h = v.dealer * 31 + v.handNo;
    for (const c of v.seats.map((x) => (x && x.name) || '').join('|')) h = (h * 33 + c.charCodeAt(0)) >>> 0;
    const off = (v.dealer - roller + 4) % 4;
    const sums = [];
    for (let s = 2; s <= 12; s++) if ((s - 1) % 4 === off) sums.push(s);
    const sum = sums[h % sums.length];
    const a = Math.max(1, sum - 6), b = Math.min(6, sum - 1);
    const x = a + ((h >> 4) % (b - a + 1)), y = sum - x;
    later(() => fxLabel(`🎲 ${x} ＋ ${y} ＝ ${sum} 點`, 2600), 1000);
    const step = 170, t0 = 1700;
    for (let k = 0; k < sum; k++) {
      later(() => {
        const seat = (roller + k) % 4;
        seatFlash(v, seat, 'pick', step + 40);
        seatCount(v, seat, k + 1, step + 120);
      }, t0 + k * step);
    }
    later(() => { seatFlash(v, v.dealer, 'pick-final', 1800); fxBanner(`${nameOf(v.dealer)} 坐莊！`); }, t0 + sum * step + 120);
  }
  function seatEl(v, seat) { return document.querySelector(`.seat[data-rel="${(seat - v.mySeat + 4) % 4}"]`); }
  function seatFlash(v, seat, cls, ms) {
    Anim.flash(seatEl(v, seat), cls, ms);
  }
  function seatCount(v, seat, n, ms) {
    const plate = seatEl(v, seat)?.querySelector('.pplate');
    if (!plate || !plate.offsetWidth) return;
    const r = layerRect(plate);
    const b = document.createElement('div');
    b.className = 'fx-count';
    b.textContent = n;
    b.style.cssText = `left:${r.x + r.w / 2}px;top:${r.y}px`;
    Anim.spawn(b, fxLayer(), ms);
  }
  function fxLabel(text, ms) {
    const c = $('#centerInfo');
    if (!c || !c.offsetWidth || document.hidden) return;
    const r = layerRect(c);
    const b = document.createElement('div');
    b.className = 'fx-label';
    b.textContent = text;
    b.style.cssText = `left:${r.x + r.w / 2}px;top:${r.y + r.h + 6}px`;
    Anim.spawn(b, fxLayer(), ms);
  }
  function fxBanner(text) {
    const c = $('#centerInfo');
    if (!c || !c.offsetWidth || document.hidden) return;
    const r = layerRect(c);
    const b = document.createElement('div');
    b.className = 'fx-banner';
    b.textContent = text;
    b.style.cssText = `left:${r.x + r.w / 2}px;top:${r.y + r.h / 2}px`;
    Anim.spawn(b, fxLayer(), 1900);
  }
  // 吃、碰、槓、胡的字卡（動作按鈕的圖）：跳在那一家的牌河上，不蓋到貓咪
  function spawnCallout(seat, kind) {
    if (!S.view || document.hidden) return;
    const name = { chi: 'chi', pong: 'pong', kong: 'kong', hu: 'hu' }[kind];
    const river = document.querySelector(`.river[data-rel="${(seat - S.view.mySeat + 4) % 4}"]`);
    if (!name || !river || !river.offsetWidth) return;
    const rel = (seat - S.view.mySeat + 4) % 4;
    const r = layerRect(river);
    const img = document.createElement('img');
    img.className = 'fx-callout';
    img.src = `/img/ui/act-${name}.webp`;
    img.alt = '';
    fxLayer().appendChild(img);
    // 從牌河中間出發，但要避開中央框（含四周的風位牌）：往那一家的方向推到框外
    const w = img.offsetWidth || 150, h = w * .56, gap = 10;
    let x = r.x + r.w / 2, y = r.y + r.h / 2;
    const ci = $('#centerInfo');
    if (ci && ci.offsetWidth) {
      let b = layerRect(ci);
      ci.querySelectorAll('*').forEach((el) => {
        if (!el.offsetWidth) return;
        const e = layerRect(el);
        const x0 = Math.min(b.x, e.x), y0 = Math.min(b.y, e.y);
        b = { x: x0, y: y0, w: Math.max(b.x + b.w, e.x + e.w) - x0, h: Math.max(b.y + b.h, e.y + e.h) - y0 };
      });
      if (rel === 2) y = Math.min(y, b.y - h / 2 - gap);
      else if (rel === 0) y = Math.max(y, b.y + b.h + h / 2 + gap + h * .25);
      else if (rel === 3) x = Math.min(x, b.x - w / 2 - gap);
      else x = Math.max(x, b.x + b.w + w / 2 + gap);
    }
    img.style.cssText = `left:${x}px;top:${y}px`;
    Anim.spawn(img, fxLayer(), kind === 'hu' ? 2000 : 1400);
  }
  // 出牌：貓自己把牌拍下去（8 格從頭像開始、拍完回到頭像）
  function pawSlam(seat) {
    if (!S.view || document.hidden || S.fx === 'off') return;
    react(seat, 'slam', 950);
  }
  function react(seat, kind, ms) {
    const start = performance.now();
    S.react[seat] = { kind, start, until: start + ms };
    refreshSeatCard(seat);
    later(() => { if (S.react[seat] && performance.now() >= S.react[seat].until) { delete S.react[seat]; refreshSeatCard(seat); } }, ms + 30);
  }
  function reactionOf(v, seat, info) {
    const now = performance.now();
    const r = S.react[seat];
    let kind = null, delay = 0;
    if (r && now < r.until) { kind = r.kind; delay = now - r.start; }
    // 持續性的狀態（優先順序：結算 > 暫時反應 > 倒數／聽牌／離線）
    if (v.phase === 'end' && v.result) {
      const res = v.result;
      if (res.type === 'draw') kind = 'sleep';
      else if (res.winner === seat) kind = 'win';
      else if (!res.selfDraw && res.from === seat) kind = 'shock';
      else kind = 'slump';
      // 從這局結束那一刻起算，畫面重畫時動畫接著播、字卡不會重跳
      const ek = `${v.handNo}-${v.scores.join()}`;
      if (S.endKey !== ek) { S.endKey = ek; S.endStart = now; }
      delay = now - S.endStart;
    } else if (!kind && v.phase === 'play') {
      if (info.human && !info.connected) kind = 'off';
      else if (seat === v.mySeat && v.options && v.deadline && (v.deadline - (Date.now() + S.clockOffset)) < 5500) kind = 'hurry';
      else if (seat === v.mySeat && S.hints && isTenpai(v)) kind = 'tenpai';
      // 電腦思考中：頭上冒對話泡泡
      else if (info.ai && v.pendingKind === 'turn' && v.turn === seat) kind = 'think';
    }
    if (!kind) return { kind: '', cls: '', style: '', fx: '', back: '' };
    return { kind, cls: `rx rx-${kind}`, style: `--rxd:-${Math.round(delay)}ms`, fx: FX_HTML[kind] || '', back: FX_BACK[kind] || '' };
  }
  // 打牌：好友房要等伺服器來回（從台灣可能繞到美國），先在畫面上把牌收掉、鎖住手牌，不必乾等
  function sendDiscard(t, te) {
    if (!S.table) {
      S.sentView = S.view; // 每次伺服器送來的都是新的畫面物件：同一個物件＝還沒回應
      if (te) te.classList.add('sending');
      const h = $('#hand'); if (h) h.classList.remove('can-play');
    }
    act({ type: 'discard', tile: t });
  }
  // 聽牌了沒（輪到自己時不算剛摸進來那張）
  function tenpaiNow(v) {
    const me = v.players[v.mySeat];
    const h = me.hand || [];
    if (h.length % 3 === 1) return isTenpai(v);
    if (h.length % 3 === 2 && me.hasDrawn) {
      const rest = h.slice(0, -1).filter((t) => t < 34);
      return MJ.waitsOf(MJ.countsOf(rest)).length > 0;
    }
    return false;
  }
  // 聽牌自動出牌：每個畫面只排一次，700ms 後畫面沒變、模式還是自動才動手
  function autoPlay(v) {
    if (!S.auto || v.phase !== 'play' || !v.options || S.sentView === v || !tenpaiNow(v)) return;
    if (S.autoView === v) return;
    S.autoView = v;
    later(() => {
      const cur = S.view;
      if (!S.auto || !cur || cur !== v || !cur.options) return;
      const opt = cur.options;
      if (opt.kind === 'turn') {
        const tsumo = opt.actions.find((a) => a.type === 'tsumo');
        if (tsumo) return act(tsumo);
        const me = cur.players[cur.mySeat];
        if (!me.hasDrawn) return;
        const t = me.hand[me.hand.length - 1];
        const te = document.querySelector('#hand .tile.drawn');
        S.selected = -1;
        sendDiscard(t, te);
      } else {
        const hu = opt.actions.find((a) => a.type === 'hu');
        act(hu || { type: 'pass' });
      }
    }, 700);
  }
  function autoChip(v) {
    const b = document.createElement('button');
    b.className = `auto-chip${S.auto ? ' on' : ''}`;
    b.type = 'button';
    b.innerHTML = S.auto ? '聽牌：<b>電腦自動出牌</b>' : '聽牌：<b>人工出牌</b>';
    b.title = '點一下切換';
    b.onclick = () => setAuto(!S.auto);
    return b;
  }
  function setAuto(on) {
    S.auto = on;
    store.set('mj_auto', on ? '1' : '0');
    document.querySelectorAll('#autoSeg button').forEach((x) => x.classList.toggle('on', (x.dataset.auto === 'on') === on));
    S.autoView = null;
    if (S.view) render();
  }
  function isTenpai(v) {
    const h = v.players[v.mySeat].hand || [];
    if (h.length % 3 !== 1) return false;
    return MJ.waitsOf(MJ.countsOf(h.filter((t) => t < 34))).length > 0;
  }

  // 表情反應只換那一家的名牌卡，不必整個牌桌重畫
  function refreshSeatCard(seat) {
    const v = S.view;
    if (!v || !v.players || !v.players[seat]) return;
    const rel = (seat - v.mySeat + 4) % 4;
    renderSeatCard(v, rel, seat);
    if (S.mode === 'online') MJVideo.place(rel, seat);
  }
  function renderSeatCard(v, rel, seat) {
    const p = v.players[seat];
    const info = v.seats[seat] || {};
    const active = v.phase === 'play' && v.turn === seat && v.pendingKind === 'turn';
    const score = v.scores[seat];
    const rx = reactionOf(v, seat, info);
    document.querySelector(`.seat[data-rel="${rel}"]`).innerHTML = `<div class="pcard ${active ? 'active' : ''} ${rx.cls}" style="${rx.style}">
      <div class="pcat">${rx.back ? `<span class="pfx pfx-back">${rx.back}</span>` : ''}${seatCat(info.avatar, rx.kind)}${rx.fx ? `<span class="pfx">${rx.fx}</span>` : ''}</div>
      <div class="pplate">
        <div class="pname">${nameHtml(info.name)}${rel === 0 ? '<span class="you">你</span>' : ''}</div>
        <div class="pscore"><i class="coin"></i>${score > 0 ? '+' : ''}${score}</div>
        ${info.human && !info.connected ? '<div class="off">離線・電腦代打</div>' : ''}
        <span class="wind w${p.wind}">${WINDS[p.wind]}</span><img class="wimg" src="/img/ui/wind-${p.wind}.webp" alt="${WINDS[p.wind]}">
        ${v.dealer === seat ? `<span class="dealer">莊${v.lian ? v.lian : ''}</span>` : ''}
      </div>
    </div>`;
    fitName(document.querySelector(`.seat[data-rel="${rel}"] .pname`));
  }
  // 名牌上的名字：結尾的「(電腦)」改成小標籤
  function nameHtml(name) {
    const n = String(name || '');
    return n.endsWith('(電腦)') ? `${esc(n.slice(0, -4))}<span class="ai-tag">電腦</span>` : esc(n);
  }
  // 名字太長放不下時把字縮小（最小到原本的 6 成），還是放不下才出現「…」
  function fitName(el) {
    if (!el) return;
    el.style.fontSize = ''; el.style.maxWidth = '';
    const w = el.clientWidth;
    if (!w || el.scrollWidth <= w + 1) return;
    if (getComputedStyle(el).maxWidth !== 'none') el.style.maxWidth = `${w}px`;
    const base = parseFloat(getComputedStyle(el).fontSize);
    let fs = base;
    while (el.scrollWidth > el.clientWidth + 1 && fs > base * 0.6) { fs -= 0.5; el.style.fontSize = `${fs}px`; }
  }
  function renderSeat(v, rel, seat) {
    const p = v.players[seat];
    renderSeatCard(v, rel, seat);

    const el = rel === 0 ? document.querySelector('.me-bar') : document.querySelector(`.opp[data-rel="${rel}"]`);
    el.innerHTML = '';
    if (rel !== 0) {
      const hand = document.createElement('div');
      if (p.hand) {
        hand.className = 'row';
        p.hand.forEach((t) => hand.appendChild(tileEl(t, 'sm')));
      } else {
        hand.className = 'backs' + (rel === 2 ? '' : ' vert');
        for (let i = 0; i < p.handCount; i++) hand.appendChild(tileEl(-1));
      }
      el.appendChild(hand);
    }
    if (p.melds.length) {
      const ms = document.createElement('div'); ms.className = 'melds';
      p.melds.forEach((m) => ms.appendChild(meldEl(m, 'sm', rel === 0)));
      el.appendChild(ms);
    }
    if (p.flowers.length) {
      const fl = document.createElement('div'); fl.className = 'row flowers';
      p.flowers.forEach((f) => fl.appendChild(tileEl(f, 'sm')));
      el.appendChild(fl);
    }
  }

  function renderHand(v) {
    if (S.handDragging) return; // 拖曳中先不重畫，放開後再畫
    const me = v.mySeat;
    const p = v.players[me];
    const el = $('#hand');
    el.innerHTML = '';
    const opt = v.options;
    const canPlay = !!(opt && opt.kind === 'turn' && v.phase === 'play') && S.sentView !== v; // 好友房：牌已送出、伺服器還沒回新畫面前不能再點
    const key = `${v.handNo}-${v.turn}-${p.hand.length}-${v.pendingKind}-${p.melds.length}`;
    if (!canPlay || key !== S.selKey) S.selected = -1;
    S.selKey = key;
    el.classList.toggle('can-play', canPlay);
    const tiles = p.hand || [];
    const fb = document.querySelector('.felt-bottom');
    if (S.tall) {
      // 直向：手牌排兩排，牌放大
      // 牌的大小只看副露組數（休閒場、好友場一樣大，摸牌、打牌之間也不會一大一小跳動），不看分組；
      // 排不下兩排時 fitTallHand 先收間距、最後才縮牌
      const perRow = Math.ceil((17 - 3 * p.melds.length) / 2);
      const tw = Math.min(100, 680 / perRow);
      fb.style.setProperty('--tw', `${tw.toFixed(1)}px`);
      el.classList.remove('tight');
    } else if (S.wide) {
      const extra = p.melds.reduce((n, m) => n + m.tiles.length, 0) + p.flowers.length;
      // 用固定張數（17 減副露）算，摸牌、打牌之間牌的大小不跳動
      const tw = Math.min(80, (1250 - 12 * (p.melds.length + 1) - (S.hints ? 70 : 0)) / (17 - 3 * p.melds.length + 0.4 + 0.62 * extra));
      fb.style.setProperty('--tw', `${tw.toFixed(1)}px`);
    } else fb.style.removeProperty('--tw');
    // 同一局、同樣副露數時，沿用之前排不下而縮過的大小，免得摸牌那張進來時縮、打出去又放大
    const fitKey = `${S.tall ? 't' : 'w'}-${v.handNo}-${p.melds.length}-${p.flowers.length}-${S.hints ? 1 : 0}`;
    if ((S.tall || S.wide) && S.twFit && S.twFit.key === fitKey) {
      const cur = parseFloat(fb.style.getPropertyValue('--tw'));
      if (S.twFit.tw < cur) fb.style.setProperty('--tw', `${S.twFit.tw.toFixed(1)}px`);
      if (S.twFit.tight) el.classList.add('tight');
    }

    // 提示：打哪張能聽牌
    const seen = seenCounts(v);
    S.tingMap = {};
    if (S.hints && canPlay) {
      for (const t of new Set(tiles)) {
        const rest = tiles.slice(); rest.splice(rest.indexOf(t), 1);
        const ws = waitsInfo(rest, seen);
        if (ws.length) S.tingMap[t] = ws;
      }
    }
    S.suggestShown = false;
    let drawnTile = p.hasDrawn ? tiles[tiles.length - 1] : null;
    let base = p.hasDrawn ? tiles.slice(0, -1) : tiles.slice();
    // 玩家自己拖曳排過的順序（同一局內有效）：照記下的順序擺，新摸進來的牌插到數字順序的位置
    const manual = S.myOrder && S.myOrderHand === v.handNo;
    if (manual) {
      const pool = {};
      tiles.forEach((t) => { pool[t] = (pool[t] || 0) + 1; });
      const list = [];
      for (const t of S.myOrder) if (pool[t] > 0) { list.push(t); pool[t]--; }
      if (drawnTile != null && pool[drawnTile] > 0) pool[drawnTile]--; else drawnTile = null;
      for (const t of Object.keys(pool).map(Number)) {
        for (let n = 0; n < pool[t]; n++) {
          const at = list.findIndex((x) => x > t);
          list.splice(at < 0 ? list.length : at, 0, t);
        }
      }
      base = list;
      S.myOrder = list.slice();
    }
    let idx = 0;
    const makeTile = (t, extraCls) => {
      const i = idx++;
      const te = tileEl(t, (extraCls || '') + (i === S.selected ? ' sel' : ''));
      if (S.tingMap[t]) { const b = document.createElement('i'); b.className = 'ting-b'; b.textContent = '聽'; te.appendChild(b); }
      if (S.suggest && S.suggest.key === S.selKey && S.suggest.tile === t && !S.suggestShown) {
        S.suggestShown = true;
        te.classList.add('suggest');
        const b = document.createElement('i'); b.className = 'sug-b'; b.textContent = '建議'; te.appendChild(b);
      }
      te.dataset.t = t;
      // 鍵盤與讀屏：輪到出牌時每張牌都能 Tab 到；Enter／空白鍵選牌，再按一次打出；左右方向鍵換牌
      te.setAttribute('role', 'button');
      te.setAttribute('aria-label', `${tname(t)}${i === S.selected ? '（已選，再按一次打出）' : ''}`);
      if (canPlay) {
        te.tabIndex = 0;
        if (S.kbFocus === i) setTimeout(() => { if (te.isConnected) te.focus(); }, 0);
      } else te.setAttribute('aria-disabled', 'true');
      te.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); S.kbFocus = i; te.click(); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const all = [...document.querySelectorAll('#hand .tile[tabindex="0"]')];
          const n = all[all.indexOf(te) + (e.key === 'ArrowLeft' ? -1 : 1)];
          if (n) n.focus();
        }
      });
      te.addEventListener('blur', () => { if (te.isConnected && S.kbFocus === i) S.kbFocus = null; });
      te.addEventListener('click', () => {
        if (S.justDragged) return;
        if (!canPlay) return;
        if (S.selected === i) {
          S.selected = -1;
          sendDiscard(t, te);
        } else {
          S.selected = i;
          S.selTile = t;
          render();
        }
      });
      return te;
    };
    if (S.hints) {
      // 玩家排過：完全照玩家的順序，只把相鄰的牌標成一組；沒排過：自動找最好的拆法
      const groups = manual ? analyzeOrdered(base) : analyzeHand(base);
      for (const [gi, g] of groups.entries()) {
        const box = document.createElement('div');
        box.className = `hgroup g-${g.kind}`;
        // 換到另一種牌時多留一點空隙，萬、筒、條、字一眼分得開
        if (gi > 0 && suitOf(g.tiles[0]) !== suitOf(groups[gi - 1].tiles[0])) box.classList.add('suit-gap');
        g.tiles.forEach((t) => { const te = makeTile(t); te.dataset.g = gi; box.appendChild(te); });
        const tag = document.createElement('span');
        tag.className = 'gtag';
        tag.textContent = GROUP_NAMES[g.kind];
        box.appendChild(tag);
        el.appendChild(box);
      }
    } else {
      base.forEach((t, i) => {
        const te = makeTile(t);
        if (!manual && i > 0 && suitOf(t) !== suitOf(base[i - 1])) te.classList.add('suit-gap');
        el.appendChild(te);
      });
    }
    if (drawnTile != null) el.appendChild(makeTile(drawnTile, 'drawn'));
    el.classList.toggle('grouped', S.hints);
    bindHandDrag(el, v);
    if (S.tall) fitTallHand(fb, el);
    else if (S.wide) fitWideHand(fb);
    if (S.tall || S.wide) S.twFit = { key: fitKey, tw: parseFloat(fb.style.getPropertyValue('--tw')), tight: el.classList.contains('tight') };
  }
  // 直向：手牌盡量大，但最多兩排（超過就一點點縮小）
  // 手牌拖曳：按住一張牌拖到別的位置放開，就照玩家的意思重新排（點一下仍是選牌／出牌）
  function bindHandDrag(el, v) {
    if (el.dataset.dragBound) return;
    el.dataset.dragBound = '1';
    let d = null;
    el.addEventListener('pointerdown', (e) => {
      const tile = e.target.closest('.tile');
      if (!tile || !el.contains(tile) || e.button > 0) return;
      d = { tile, x: e.clientX, y: e.clientY, on: false, pid: e.pointerId };
    });
    el.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.pid) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.on) {
        if (Math.hypot(dx, dy) < 10) return;
        d.on = true;
        d.k = d.tile.getBoundingClientRect().width / (d.tile.offsetWidth || 1) || 1;
        d.tile.classList.add('dragging');
        S.handDragging = true;
        try { el.setPointerCapture(e.pointerId); } catch (_) {}
      }
      d.tile.style.transform = `translate(${dx / d.k}px, ${dy / d.k}px) scale(1.08)`;
      const tgt = dropTarget(e.clientX, e.clientY);
      el.querySelectorAll('.tile.drop-before, .tile.drop-after').forEach((t) => t.classList.remove('drop-before', 'drop-after'));
      if (tgt) tgt.tile.classList.add(tgt.after ? 'drop-after' : 'drop-before');
    });
    const end = (e) => {
      if (!d || (e && e.pointerId !== d.pid)) return;
      const cur = d; d = null;
      if (!cur.on) return;
      S.handDragging = false;
      if (!el.contains(cur.tile)) { render(); return; }
      const tgt = e && e.type === 'pointerup' ? dropTarget(e.clientX, e.clientY) : null;
      const all = [...el.querySelectorAll('.tile')];
      let order;
      const cg = cur.tile.dataset.g, tg = tgt && tgt.tile.dataset.g;
      const sameTile = tgt && tgt.tile.dataset.t === cur.tile.dataset.t;
      const alone = cg != null && all.filter((t) => t.dataset.g === cg).length === 1;
      if (tgt && cg != null && tg != null && cg !== tg && !sameTile && !alone) {
        // 有分組時：拖到別組 → 整組一起搬到那一組的前面或後面，標籤跟著走
        // （拖到同一張牌旁邊、或拖的是單張時，只搬那一張，讓同樣的牌能放在一起）
        const mine = all.filter((t) => t.dataset.g === cg);
        order = all.filter((t) => t.dataset.g !== cg);
        const theirs = order.filter((t) => t.dataset.g === tg);
        const at = tgt.after ? order.indexOf(theirs[theirs.length - 1]) + 1 : order.indexOf(theirs[0]);
        order.splice(at, 0, ...mine);
      } else {
        order = all.filter((t) => t !== cur.tile);
        if (tgt) order.splice(order.indexOf(tgt.tile) + (tgt.after ? 1 : 0), 0, cur.tile);
        else order.splice(all.indexOf(cur.tile), 0, cur.tile);
      }
      // 沒拖剛摸的牌時，它維持在最右邊（不寫進順序）；拖了它才算排進手牌
      const keep = cur.tile.classList.contains('drawn') ? order : order.filter((t) => !t.classList.contains('drawn'));
      S.myOrder = keep.map((t) => Number(t.dataset.t));
      S.myOrderHand = S.view.handNo;
      S.selected = -1;
      S.justDragged = true;
      setTimeout(() => { S.justDragged = false; }, 0);
      render();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    function dropTarget(x, y) {
      let best = null, bd = 1e9;
      for (const t of el.querySelectorAll('.tile')) {
        if (t.classList.contains('dragging')) continue;
        const r = t.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const dist = Math.abs(x - cx) + Math.abs(y - cy) * 2;
        if (dist < bd) { bd = dist; best = { tile: t, after: x > cx }; }
      }
      return best;
    }
  }
  // 橫向：手牌分組的間距、標籤算不準，畫完量一次；整列（副露＋手牌＋按鈕）超出底部那一列就等比例縮小
  function fitWideHand(fb) {
    const span = () => {
      let l = Infinity, r = -Infinity;
      fb.querySelectorAll(':scope > *, :scope > .actions > *').forEach((c) => {
        const b = c.getBoundingClientRect();
        if (!b.width || getComputedStyle(c).display === 'contents') return;
        l = Math.min(l, b.left); r = Math.max(r, b.right);
      });
      return r - l;
    };
    const box = fb.getBoundingClientRect().width;
    let tw = parseFloat(fb.style.getPropertyValue('--tw')) || 60;
    for (let i = 0; i < 3; i++) {
      const w = span();
      if (!(w > box)) break;
      tw = Math.max(30, tw * (box / w) * 0.99);
      fb.style.setProperty('--tw', `${tw.toFixed(1)}px`);
    }
  }
  function fitTallHand(fb, el) {
    const topOf = (t) => { let y = 0; while (t && t !== el && t !== fb) { y += t.offsetTop; t = t.offsetParent; } return Math.round(y / 10); };
    const rows = () => new Set([...el.querySelectorAll('.tile')].map(topOf)).size;
    if (rows() > 2) el.classList.add('tight'); // 先把分組、花色之間的空隙收掉
    let tw = parseFloat(fb.style.getPropertyValue('--tw')) || 70;
    for (let i = 0; i < 20 && tw > 48 && rows() > 2; i++) { tw -= 2; fb.style.setProperty('--tw', `${tw.toFixed(1)}px`); }
  }

  /** 動作按鈕；tiles 是按下去會組成的牌，claim 是要拿的那張（加金框） */
  function actBtn(cls, label, tiles, onClick, claim) {
    const b = document.createElement('button');
    b.className = 'act ' + cls;
    b.setAttribute('aria-label', label);
    // 底圖（/img/kit/btn-*.webp）不帶字，貓掌和字都由程式疊上去，字體跟全遊戲一致
    b.innerHTML = `<span class="pawi">🐾</span><span class="act-label">${label}</span>`;
    if (tiles && tiles.length) {
      const tray = document.createElement('span');
      tray.className = 'act-tiles';
      let marked = claim == null;
      tiles.forEach((t) => {
        const isClaim = !marked && t === claim;
        if (isClaim) marked = true;
        tray.appendChild(tileEl(t, 'sm' + (isClaim ? ' claim' : '')));
      });
      b.appendChild(tray);
    }
    b.addEventListener('click', onClick);
    return b;
  }
  /** 同一種動作有好幾個選項時（多種吃法、多種槓法），排成一排讓玩家選 */
  function spreadChoices(el, cls) {
    const list = [...el.querySelectorAll(`.act.${cls}`)];
    list.forEach((b, i) => {
      b.style.setProperty('--i', i);
      b.style.setProperty('--n', list.length);
      if (list.length > 1) b.classList.add('multi', i ? 'alt' : 'first');
    });
    return list.length;
  }

  function renderActions(v) {
    const el = $('#actions');
    el.innerHTML = '';
    const opt = v.options;
    if (v.phase !== 'play') {
      if (v.phase === 'end' && S.hideResult) showPeekBar();
      return;
    }
    if (!opt) {
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      const waiting = v.pendingKind === 'claim' ? '等待其他玩家…' : `等待 ${esc(seatName(v, v.turn))} 出牌…`;
      const myHand = v.players[v.mySeat].hand || [];
      const ws = S.hints && myHand.length % 3 === 1 ? waitsInfo(myHand, seenCounts(v)) : [];
      hint.innerHTML = ws.length ? `${waiting}<span class="ting-now">聽牌中：<b>${waitsText(ws)}</b></span>` : waiting;
      el.appendChild(hint);
      if (tenpaiNow(v)) el.appendChild(autoChip(v));
      return;
    }
    if (opt.kind === 'turn') {
      const myHand = v.players[v.mySeat].hand || [];
      const drawn = v.players[v.mySeat].hasDrawn ? myHand[myHand.length - 1] : null;
      for (const a of opt.actions) {
        if (a.type === 'tsumo') el.appendChild(actBtn('hu', '自摸', drawn != null ? [drawn] : null, () => act(a)));
        if (a.type === 'ankong') el.appendChild(actBtn('kong', '暗槓', [a.tile, a.tile, a.tile, a.tile], () => act(a)));
        if (a.type === 'addkong') el.appendChild(actBtn('kong', '加槓', [a.tile, a.tile, a.tile, a.tile], () => act(a)));
      }
      spreadChoices(el, 'kong');
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      if (S.selected >= 0 && S.hints) {
        const ws = S.tingMap && S.tingMap[S.selTile];
        hint.innerHTML = ws ? `打出 ${tname(S.selTile)} 後聽：<b>${waitsText(ws)}</b>・再點一次打出` : `再點一次打出 ${tname(S.selTile)}`;
      } else if (S.hints && S.tingMap && Object.keys(S.tingMap).length) {
        hint.innerHTML = '打出標著 <b class="ting-mark">聽</b> 的牌就能聽牌';
      } else {
        hint.textContent = S.selected >= 0 ? '再點一次打出' : '輪到你了，點選一張牌打出';
      }
      el.appendChild(hint);
    } else {
      const t = opt.tile;
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      hint.innerHTML = `${esc(seatName(v, opt.from))} ${opt.rob ? '加槓' : '打出'} `;
      hint.appendChild(tileEl(t, 'sm'));
      el.appendChild(hint);
      for (const a of opt.actions) {
        if (a.type === 'hu') el.appendChild(actBtn('hu', '胡', [t], () => act(a), t));
        if (a.type === 'pong') el.appendChild(actBtn('pong', '碰', [t, t, t], () => act(a), t));
        if (a.type === 'kong') el.appendChild(actBtn('kong', '槓', [t, t, t, t], () => act(a), t));
        if (a.type === 'chi') el.appendChild(actBtn('chi', '吃', [a.tiles[0], t, a.tiles[1]].sort((x, y) => x - y), () => act(a), t));
      }
      el.appendChild(actBtn('pass', '過', [t], () => act({ type: 'pass' })));
      if (spreadChoices(el, 'chi') > 1) hint.innerHTML += '・<b>點橘色牌組選擇吃法</b>';
    }
    if (tenpaiNow(v)) el.appendChild(autoChip(v));
    if (v.deadline) {
      const cd = document.createElement('span');
      cd.className = 'countdown';
      cd.id = 'countdown';
      el.appendChild(cd);
      tickCountdown();
    }
  }

  function tickCountdown() {
    const cd = $('#countdown');
    if (!cd || !S.view || !S.view.deadline) return;
    const left = Math.max(0, Math.ceil((S.view.deadline - (Date.now() + S.clockOffset)) / 1000));
    cd.textContent = `⏱ ${left}`;
    const hk = `${S.view.handNo}-${S.view.deadline}`;
    if (left <= 5 && S.hurryKey !== hk) { S.hurryKey = hk; render(); }
  }
  setInterval(tickCountdown, 250);

  function renderResult(v) {
    const box = $('#result');
    if (v.phase === 'end' && v.result) {
      if (v.result.type === 'win') winConfetti(v);
    }
    if (v.phase !== 'end' || !v.result || S.hideResult) { box.classList.add('hidden'); S.resultKey = null; return; }
    // 結算內容沒變（同一局、同樣的分數和準備狀態）就不重建：避免每次重畫都重做整個結算框
    const rkey = `${S.mode}-${v.handNo}-${v.mySeat}-${v.scores.join()}-${v.seats.map((x) => `${x.name}:${x.ready ? 1 : 0}:${x.ai ? 1 : 0}`).join()}-${v.endDeadline || ''}`;
    if (S.resultKey === rkey && !box.classList.contains('hidden')) return;
    S.resultKey = rkey;
    if (S.resultHand !== v.handNo) box.classList.toggle('delay', v.result.type === 'win');
    S.resultHand = v.handNo;
    const r = v.result;
    let html = '<div class="modal-card">';
    if (r.type === 'draw') {
      html += '<h2>流局</h2><p class="sub">牌摸完了，沒有人胡牌。莊家連莊。</p>';
    } else {
      const w = v.players[r.winner];
      html = html.replace('<div class="modal-card">', '<div class="modal-card has-cat">');
      // 贏家的貓：播胡牌表情（8 格循環），沒有圖的用靜態圖
      const wa = (v.seats[r.winner] || {}).avatar;
      html += EXPR.win.includes(wa)
        ? `<i class="win-cat win-spr" style="background-image:url(/img/cats/win/${wa}.webp)"></i>`
        : `<img class="win-cat" src="${catSrc(wa)}" alt="">`;
      html += `<h2>${esc(seatName(v, r.winner))} ${r.special ? `${r.special}！` : r.selfDraw ? '自摸！' : '胡牌！'}</h2>`;
      html += `<p class="sub">${r.selfDraw ? '三家各付' : `${esc(seatName(v, r.from))} ${r.special === '七搶一' ? '補到第 8 張花' : r.robKong ? '被搶槓' : '放槍'}`}</p>`;
      // 胡牌手牌
      const hand = document.createElement('div');
      hand.className = 'win-hand';
      w.melds.forEach((m) => hand.appendChild(meldEl(m, '', false)));
      const row = document.createElement('div'); row.className = 'row';
      let marked = false;
      const tiles = w.hand.slice();
      // 把胡的那張放到最後
      const wi = tiles.lastIndexOf(r.winTile);
      if (wi >= 0) { tiles.splice(wi, 1); tiles.push(r.winTile); }
      tiles.forEach((t, i) => {
        const isWin = !marked && i === tiles.length - 1 && t === r.winTile;
        if (isWin) marked = true;
        row.appendChild(tileEl(t, isWin ? 'win' : ''));
      });
      hand.appendChild(row);
      if (w.flowers.length) {
        const fl = document.createElement('div'); fl.className = 'row';
        w.flowers.forEach((f) => fl.appendChild(tileEl(f, 'sm')));
        hand.appendChild(fl);
      }
      html += hand.outerHTML;
      html += '<div class="tai-list">';
      r.items.forEach(([n, t]) => { html += `<span>${esc(n)} <b>${t}</b></span>`; });
      if (!r.items.length) html += '<span>無台（屁胡）</span>';
      html += `<span>牌型共 <b>${r.tai}</b> 台</span></div>`;
      html += '<p class="sub">';
      // 付款台數＝牌型台數＋莊家／連莊加台，寫清楚加法，免得和上面的「牌型共 N 台」對不起來
      html += r.payments.map((p) => {
        const parts = [`牌型 ${r.tai}`, ...p.extra.map((e) => `${e[0]} ${e[1]}`)];
        const sum = p.extra.length ? `${parts.join(' + ')} = ${p.tai} 台` : `${p.tai} 台`;
        return `${esc(seatName(v, p.seat))} 付 ${p.amount}（${sum}；底 ${MJ.BASE_POINTS} + ${p.tai}×${MJ.TAI_POINTS}）`;
      }).join('<br>');
      html += '</p>';
    }
    html += '<table class="score-table">';
    for (let s = 0; s < 4; s++) {
      const d = r.delta[s];
      html += `<tr><td>${esc(seatName(v, s))}${s === v.mySeat ? '（你）' : ''}</td>
        <td class="${d > 0 ? 'plus' : d < 0 ? 'minus' : ''}">${d > 0 ? '+' : ''}${d}</td>
        <td>總分 ${v.scores[s]}</td></tr>`;
    }
    html += '</table>';
    // 休閒場只顯示、不計入：同樣這局換到好友場（有電腦、同樣難度）能拿多少積分和金幣
    if (S.mode === 'solo' && LEVEL_NAMES[v.aiLevel]) {
      const win = r.type === 'win' && r.winner === v.mySeat;
      const pts = Math.round(r.delta[v.mySeat] * MJShop.levelRate(v.aiLevel));
      html += `<p class="solo-gain"><span>電腦${LEVEL_NAMES[v.aiLevel]}：</span><span>這局在好友場可得</span> <span><b class="${pts < 0 ? 'minus' : pts > 0 ? 'plus' : ''}">${pts > 0 ? '+' : ''}${pts}</b> 分、</span><span>🪙 <b>${MJShop.coinGain(v.aiLevel, win)}</b> 金幣</span><small>休閒場是練習模式，不計入</small></p>`;
    }
    html += '<div class="modal-actions">';
    const meReady = v.seats[v.mySeat].ready;
    html += `<div class="res-row"><button class="btn gold-main" id="btnNext" ${meReady ? 'disabled' : ''}>${meReady ? '已準備' : '下一局'}</button>`;
    html += '<button class="btn res-leave" id="btnResLeave">離開</button></div>';
    const waiting = v.seats.filter((s) => !s.ai && !s.ready).map((s) => s.name);
    html += `<p class="hint" id="resWait">${meReady && waiting.length ? `等待：${waiting.map(esc).join('、')}` : ''}</p>`;
    html += '<button class="btn ghost small" id="btnPeek">查看牌桌</button></div></div>';
    box.innerHTML = html;
    box.classList.remove('hidden');
    $('#btnNext').onclick = () => ready();
    // 好友對戰：結算畫面有時限（伺服器 endDeadline），按鈕下方顯示幾秒後自動開下一局（按鈕只放短字，兩顆按鈕才排得下一列）
    clearInterval(S.endTick);
    if (v.endDeadline) {
      const base = meReady && waiting.length ? `等待：${waiting.map(esc).join('、')}・` : '';
      const tick = () => {
        const el = $('#resWait');
        if (!el || !S.view || S.view.endDeadline !== v.endDeadline) { clearInterval(S.endTick); return; }
        const left = Math.max(0, Math.ceil((v.endDeadline - (Date.now() + S.clockOffset)) / 1000));
        el.innerHTML = `${base}${left} 秒後自動開始下一局`;
      };
      tick();
      S.endTick = setInterval(tick, 1000);
    }
    $('#btnPeek').onclick = () => { S.hideResult = true; render(); showPeekBar(); };
    $('#btnResLeave').onclick = () => exitGame(); // 局與局之間離開：好友對戰不記逃跑（伺服器只在牌局進行中記）
  }

  function showPeekBar() {
    const el = $('#actions');
    el.innerHTML = '';
    el.appendChild(actBtn('text', '回到結算', null, () => { S.hideResult = false; render(); }));
  }

  // ---------- 事件 ----------
  initAccount();
  // Esc：關掉最上層的面板（設定、排行榜、商店…），其次是聊天視窗
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.modal.panel')].filter((m) => !m.classList.contains('hidden'));
    if (open.length) { open.forEach((m) => m.classList.add('hidden')); e.preventDefault(); return; }
    const log = $('#logPanel');
    if (log && !log.classList.contains('hidden')) { log.classList.add('hidden'); e.preventDefault(); }
  });
  syncName();
  $('#nameInput').addEventListener('input', myName);
  const params = new URLSearchParams(location.search);
  if (params.get('room')) {
    $('#codeInput').value = params.get('room').toUpperCase().slice(0, 4);
    openPanel('#friendsPanel');
  }
  $('#btnFriends').onclick = () => openPanel('#friendsPanel');
  document.querySelector('.lobby-stage').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    ({ solo: () => $('#btnSolo').click(), friends: () => openPanel('#friendsPanel'),
      settings: () => openPanel('#settingsPanel') })[b.dataset.go]();
  });
  $('#btnSettings').onclick = () => openPanel('#settingsPanel');
  $('#btnMe').onclick = () => openPanel('#settingsPanel');
  document.querySelectorAll('.modal.panel').forEach((m) => {
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden'); });
  });

  $('#btnSolo').onclick = startSolo;
  $('#btnCreate').onclick = async () => {
    myName();
    const btn = $('#btnCreate');
    btn.disabled = true;
    try {
      const r = await fetch('/api/create', { method: 'POST' });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.code) throw new Error(data.error || '');
      openRoom(data.code);
    } catch (e) {
      toast((e && e.message) || '無法建立房間，請稍後再試'); // 伺服器有說原因（例如開房太頻繁）就顯示原因
    } finally {
      btn.disabled = false;
    }
  };
  $('#btnJoin').onclick = () => {
    const code = $('#codeInput').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) return toast('請輸入 4 碼房號');
    myName();
    openRoom(code);
  };
  $('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnJoin').click(); });
  $('#btnStart').onclick = () => sendWS({ t: 'start' });
  $('#btnLeaveRoom').onclick = leaveOnline;
  $('#btnCopy').onclick = async () => {
    const link = `${location.origin}${location.pathname}?room=${S.room.code}`;
    try { await navigator.clipboard.writeText(link); toast('已複製邀請連結，傳給朋友吧！'); }
    catch { prompt('複製這個連結傳給朋友：', link); }
  };
  $('#btnExit').onclick = exitGame;
  $('#btnLog').onclick = () => {
    const p = $('#logPanel');
    p.classList.toggle('hidden');
    $('#logList').scrollTop = 1e9;
  };
  $('#logClose').onclick = () => $('#logPanel').classList.add('hidden');
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#chatInput').value.trim();
    if (!text) return;
    sendWS({ t: 'chat', text });
    $('#chatInput').value = '';
  });
  // 語音輸入：用瀏覽器內建的語音辨識（Web Speech API，免費、不需金鑰），說完的字放進聊天框，可以修改後再送出。
  // Firefox 等不支援的瀏覽器不顯示麥克風鈕。
  (function setupVoiceChat() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const btn = $('#chatMic');
    if (!SR || !btn) return;
    btn.classList.remove('hidden');
    let rec = null;
    let base = '';
    const setOn = (on) => { btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on)); btn.title = on ? '停止語音輸入' : '語音輸入（說話轉文字）'; };
    btn.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'zh-TW';
      rec.interimResults = true;
      rec.continuous = false;
      base = $('#chatInput').value;
      rec.onresult = (e) => {
        let said = '';
        for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
        $('#chatInput').value = (base + said).slice(0, 80);
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('無法使用麥克風：請確認瀏覽器已允許使用麥克風');
        else if (e.error === 'no-speech') toast('沒有聽到聲音，再試一次');
        else if (e.error !== 'aborted') toast('語音辨識失敗，請再試一次');
      };
      rec.onend = () => { rec = null; setOn(false); $('#chatInput').focus(); };
      try { rec.start(); setOn(true); } catch { rec = null; setOn(false); }
    };
  })();

  // 重新整理後自動回到原本的房間
  const savedRoom = ss.get('mj_room');
  if (savedRoom) openRoom(savedRoom);
  else if (ss.get('mj_solo')) resumeSolo(ss.get('mj_solo')); // 休閒場重新整理：接回同一局
})();
