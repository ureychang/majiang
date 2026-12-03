/*
 * 台灣十六張麻將 — 規則引擎與電腦 AI
 * 同時可在瀏覽器（window.MJ）與 Node.js（require）使用。
 *
 * 牌的編碼：
 *   0-8   一萬~九萬
 *   9-17  一筒~九筒
 *   18-26 一條~九條
 *   27-30 東南西北
 *   31-33 中發白
 *   34-41 春夏秋冬梅蘭竹菊（花牌）
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else root.MJ = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WALL_KEEP = 16;      // 留牌（海底）張數，摸到剩這麼多就流局
  const BASE_POINTS = 50;    // 底
  const TAI_POINTS = 20;     // 每台

  const WINDS = ['東', '南', '西', '北'];
  const FLOWERS = ['春', '夏', '秋', '冬', '梅', '蘭', '竹', '菊'];
  const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const SUITS = ['萬', '筒', '條'];
  const HONORS = ['東', '南', '西', '北', '中', '發', '白'];

  function tileName(t) {
    if (t == null || t < 0) return '？';
    if (t < 27) return NUMS[t % 9] + SUITS[(t / 9) | 0];
    if (t < 31) return WINDS[t - 27] + '風';
    if (t < 34) return ['紅中', '青發', '白板'][t - 31];
    return FLOWERS[t - 34];
  }
  const isFlower = (t) => t >= 34;

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const x = arr[i]; arr[i] = arr[j]; arr[j] = x;
    }
    return arr;
  }

  function newWall(rng) {
    const w = [];
    for (let t = 0; t < 34; t++) for (let k = 0; k < 4; k++) w.push(t);
    for (let f = 34; f < 42; f++) w.push(f);
    return shuffle(w, rng);
  }

  function countsOf(tiles) {
    const c = new Array(34).fill(0);
    for (const t of tiles) if (t >= 0 && t < 34) c[t]++;
    return c;
  }

  // ---------- 胡牌判定 ----------
  function canSets(c, i) {
    while (i < 34 && c[i] === 0) i++;
    if (i >= 34) return true;
    if (c[i] >= 3) {
      c[i] -= 3; const ok = canSets(c, i); c[i] += 3;
      if (ok) return true;
    }
    if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
      c[i]--; c[i + 1]--; c[i + 2]--;
      const ok = canSets(c, i);
      c[i]++; c[i + 1]++; c[i + 2]++;
      if (ok) return true;
    }
    return false;
  }

  /** 手牌（計數陣列）是否為 n 組 + 1 對 */
  function isComplete(c) {
    let total = 0;
    for (let i = 0; i < 34; i++) total += c[i];
    if (total % 3 !== 2) return false;
    for (let i = 0; i < 34; i++) {
      if (c[i] >= 2) {
        c[i] -= 2; const ok = canSets(c, 0); c[i] += 2;
        if (ok) return true;
      }
    }
    return false;
  }

  /** 聽哪些牌（c 為 3n+1 張） */
  function waitsOf(c) {
    const res = [];
    for (let t = 0; t < 34; t++) {
      if (c[t] >= 4) continue;
      c[t]++;
      if (isComplete(c)) res.push(t);
      c[t]--;
    }
    return res;
  }

  /** 列出所有拆法：{pair, sets:[{k:'pung'|'chow', t}]} */
  function decompose(c) {
    const res = [];
    for (let p = 0; p < 34; p++) {
      if (c[p] >= 2) {
        c[p] -= 2;
        decRec(c, 0, [], res, p);
        c[p] += 2;
      }
    }
    return res;
  }
  function decRec(c, i, sets, res, pair) {
    while (i < 34 && c[i] === 0) i++;
    if (i >= 34) { res.push({ pair, sets: sets.slice() }); return; }
    if (c[i] >= 3) {
      c[i] -= 3; sets.push({ k: 'pung', t: i });
      decRec(c, i, sets, res, pair);
      sets.pop(); c[i] += 3;
    }
    if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
      c[i]--; c[i + 1]--; c[i + 2]--; sets.push({ k: 'chow', t: i });
      decRec(c, i, sets, res, pair);
      sets.pop(); c[i]++; c[i + 1]++; c[i + 2]++;
    }
  }

  // ---------- 向聽數（AI 用） ----------
  const groupCache = new Map();

  function pareto(list) {
    const res = [];
    for (const e of list) {
      let dominated = false;
      for (const f of list) {
        if (f === e || f[2] !== e[2]) continue;
        if (f[0] >= e[0] && f[0] + f[1] >= e[0] + e[1] && (f[0] > e[0] || f[0] + f[1] > e[0] + e[1])) {
          dominated = true; break;
        }
      }
      if (!dominated && !res.some((r) => r[0] === e[0] && r[1] === e[1] && r[2] === e[2])) res.push(e);
    }
    return res;
  }

  function dfsGroup(a, i, n, honor, s, p, h, out) {
    while (i < n && a[i] === 0) i++;
    if (i >= n) { out.add(s * 1000 + p * 10 + h); return; }
    if (a[i] >= 3) { a[i] -= 3; dfsGroup(a, i, n, honor, s + 1, p, h, out); a[i] += 3; }
    if (!honor && i + 2 < n && a[i + 1] > 0 && a[i + 2] > 0) {
      a[i]--; a[i + 1]--; a[i + 2]--;
      dfsGroup(a, i, n, honor, s + 1, p, h, out);
      a[i]++; a[i + 1]++; a[i + 2]++;
    }
    if (a[i] >= 2) {
      a[i] -= 2;
      if (!h) dfsGroup(a, i, n, honor, s, p, 1, out);
      dfsGroup(a, i, n, honor, s, p + 1, h, out);
      a[i] += 2;
    }
    if (!honor && i + 1 < n && a[i + 1] > 0) {
      a[i]--; a[i + 1]--; dfsGroup(a, i, n, honor, s, p + 1, h, out); a[i]++; a[i + 1]++;
    }
    if (!honor && i + 2 < n && a[i + 2] > 0) {
      a[i]--; a[i + 2]--; dfsGroup(a, i, n, honor, s, p + 1, h, out); a[i]++; a[i + 2]++;
    }
    a[i]--; dfsGroup(a, i, n, honor, s, p, h, out); a[i]++;
  }

  function groupCombos(c, start, n, honor) {
    let key = honor ? 'z' : 's';
    for (let i = 0; i < n; i++) key += c[start + i];
    let r = groupCache.get(key);
    if (r) return r;
    const out = new Set();
    dfsGroup(c.slice(start, start + n), 0, n, honor, 0, 0, 0, out);
    r = pareto([...out].map((v) => [Math.floor(v / 1000), Math.floor((v % 1000) / 10), v % 10]));
    if (groupCache.size > 200000) groupCache.clear();
    groupCache.set(key, r);
    return r;
  }

  /** 向聽數：-1 = 已胡，0 = 聽牌 */
  function shanten(c, meldCount) {
    const need = 5 - meldCount;
    let acc = [[0, 0, 0]];
    const groups = [
      groupCombos(c, 0, 9, false), groupCombos(c, 9, 9, false),
      groupCombos(c, 18, 9, false), groupCombos(c, 27, 7, true),
    ];
    for (const g of groups) {
      const next = [];
      for (const a of acc) for (const b of g) {
        const h = a[2] + b[2];
        if (h > 1) continue;
        next.push([a[0] + b[0], a[1] + b[1], h]);
      }
      acc = pareto(next);
    }
    let best = 99;
    for (const [s, p, h] of acc) {
      const S = Math.min(s, need);
      const P = Math.min(p, need - S);
      const v = 2 * (need - S) - P - h;
      if (v < best) best = v;
    }
    return best;
  }

  // ---------- 台數計算 ----------
  function scoreHand(ctx) {
    const c = countsOf(ctx.hand);
    const decs = decompose(c);
    const wc = countsOf(ctx.hand); wc[ctx.winTile]--;
    const waits = waitsOf(wc);
    let best = null;
    for (const d of decs) {
      const items = evalDecomp(d, ctx, waits);
      const tai = items.reduce((a, b) => a + b[1], 0);
      if (!best || tai > best.tai) best = { items, tai };
    }
    return best || { items: [], tai: 0 };
  }

  function evalDecomp(d, ctx, waits) {
    const items = [];
    const add = (n, t) => items.push([n, t]);
    const open = ctx.melds.filter((m) => m.type !== 'ankong');
    const menqing = open.length === 0;
    const sets = [];
    for (const m of ctx.melds) {
      if (m.type === 'chi') sets.push({ k: 'chow', t: Math.min(...m.tiles), concealed: false });
      else sets.push({ k: 'pung', t: m.tiles[0], concealed: m.type === 'ankong' });
    }
    const winInChow = d.sets.some((s) => s.k === 'chow' && ctx.winTile >= s.t && ctx.winTile <= s.t + 2);
    for (const s of d.sets) {
      let concealed = true;
      if (s.k === 'pung' && !ctx.selfDraw && s.t === ctx.winTile && d.pair !== ctx.winTile && !winInChow) concealed = false;
      sets.push({ k: s.k, t: s.t, concealed });
    }

    // 平胡要聽兩面：胡的那張在順子的一端，而且另一端也能胡（單吊、嵌張、邊張都不算）
    const twoSided = d.sets.some((s) => s.k === 'chow' && ((ctx.winTile === s.t && s.t % 9 <= 5) || (ctx.winTile === s.t + 2 && s.t % 9 >= 1)));
    if (ctx.selfDraw && menqing) add('門清自摸', 3);
    else if (ctx.selfDraw) add('自摸', 1);
    else if (menqing) add('門清', 1);

    const pungs = sets.filter((s) => s.k === 'pung');
    const windP = pungs.filter((s) => s.t >= 27 && s.t <= 30).length;
    const dragonP = pungs.filter((s) => s.t >= 31).length;
    const pairWind = d.pair >= 27 && d.pair <= 30;
    const pairDragon = d.pair >= 31;

    if (windP === 4) add('大四喜', 16);
    else if (windP === 3 && pairWind) add('小四喜', 8);
    else {
      for (const s of pungs) {
        if (s.t === 27 + ctx.roundWind) add('圈風 ' + WINDS[ctx.roundWind], 1);
        if (s.t === 27 + ctx.seatWind) add('門風 ' + WINDS[ctx.seatWind], 1);
      }
    }
    if (dragonP === 3) add('大三元', 8);
    else if (dragonP === 2 && pairDragon) add('小三元', 4);
    else for (const s of pungs) if (s.t >= 31) add('三元牌 ' + tileName(s.t), 1);

    if (pungs.length === 5) add('碰碰胡', 4);
    const conc = pungs.filter((s) => s.concealed).length;
    if (conc >= 5) add('五暗刻', 8);
    else if (conc === 4) add('四暗刻', 5);
    else if (conc === 3) add('三暗刻', 2);

    const all = ctx.hand.concat(...ctx.melds.map((m) => m.tiles));
    const suits = new Set(all.filter((t) => t < 27).map((t) => (t / 9) | 0));
    const honors = all.some((t) => t >= 27 && t < 34);
    if (suits.size === 0) add('字一色', 16);
    else if (suits.size === 1 && !honors) add('清一色', 8);
    else if (suits.size === 1) add('混一色', 4);

    if (pungs.length === 0 && !honors && ctx.flowers.length === 0 && !ctx.selfDraw && twoSided) add('平胡', 2);
    if (open.length === 5 && !ctx.selfDraw) add('全求人', 2);
    else if (open.length === 5) add('半求人', 1); // 5 組都吃碰明槓來的，單吊自摸（另計自摸）
    else if (waits.length === 1) add('獨聽', 1); // 全求人／半求人本來就是單吊，不另加獨聽

    for (const f of ctx.flowers) {
      if (f - 34 === ctx.seatWind || f - 38 === ctx.seatWind) add('正花 ' + tileName(f), 1);
    }
    if ([34, 35, 36, 37].every((f) => ctx.flowers.includes(f))) add('春夏秋冬', 2);
    if ([38, 39, 40, 41].every((f) => ctx.flowers.includes(f))) add('梅蘭竹菊', 2);
    if (ctx.lastTile) add(ctx.selfDraw ? '海底撈月' : '河底撈魚', 1);
    if (ctx.kongDraw && ctx.selfDraw) add('槓上開花', 1);
    if (ctx.robKong) add('搶槓', 1);
    return items;
  }

  // ---------- 一局遊戲 ----------
  class Game {
    constructor(opts = {}) {
      this.dealer = opts.dealer || 0;
      this.roundWind = opts.roundWind || 0;
      this.lian = opts.lian || 0;
      this.names = opts.names || ['玩家1', '玩家2', '玩家3', '玩家4'];
      this.rng = opts.rng || Math.random;
      // claimWindow：每張打出的牌都先進入等吃碰階段（沒人能吃碰也一樣），由外部呼叫 closeClaimWindow 結束。
      // 好友對戰用，讓別人沒辦法從「有沒有停頓」看出有人能吃碰胡
      this.claimWindow = !!opts.claimWindow;
      this.wall = newWall(this.rng);
      this.players = [0, 1, 2, 3].map(() => ({ hand: [], melds: [], flowers: [], discards: [], drawn: null }));
      this.turn = this.dealer;
      this.phase = 'init';
      this.pending = null;
      this.lastDiscard = null;
      this.result = null;
      this.log = [];
      this.kongDraw = false;
      this.seq = 0;
    }

    seatWind(s) { return (s - this.dealer + 4) % 4; }
    emit(msg) { this.logCount = (this.logCount || 0) + 1; this.log.push(msg); if (this.log.length > 40) this.log.shift(); }

    start() {
      for (let r = 0; r < 16; r++) {
        for (let i = 0; i < 4; i++) this.players[(this.dealer + i) % 4].hand.push(this.wall.shift());
      }
      this.phase = 'play';
      this.emit(`開局：${WINDS[this.roundWind]}風圈，${this.names[this.dealer]} 坐莊${this.lian ? `（連${this.lian}）` : ''}`);
      for (let i = 0; i < 4; i++) if (this.replaceFlowers((this.dealer + i) % 4)) return; // 補花時就八仙過海／七搶一
      this.drawTile(this.dealer, false);
    }

    replaceFlowers(s) {
      const p = this.players[s];
      let idx;
      while ((idx = p.hand.findIndex(isFlower)) >= 0) {
        const f = p.hand.splice(idx, 1)[0];
        p.flowers.push(f);
        if (this.flowerWin(s)) return true;
        p.hand.push(this.wall.pop());
      }
      return false;
    }

    /** 拿到花之後檢查：自己湊滿 8 張＝八仙過海（三家付）；別人手上已有 7 張＝七搶一（補到花的人付）。胡了回傳 true */
    flowerWin(s) {
      const p = this.players[s];
      const sc = (name) => ({ items: [[name, 8]], tai: 8 });
      if (p.flowers.length === 8) {
        this.finishWin(s, sc('八仙過海'), { selfDraw: true, special: '八仙過海' });
        return true;
      }
      for (let i = 1; i < 4; i++) {
        const o = (s + i) % 4;
        if (this.players[o].flowers.length === 7) {
          this.players[o].flowers.push(p.flowers.pop()); // 第 8 張花被搶走
          this.finishWin(o, sc('七搶一'), { from: s, special: '七搶一' });
          return true;
        }
      }
      return false;
    }

    drawTile(s, fromBack) {
      const p = this.players[s];
      for (;;) {
        if (this.wall.length <= WALL_KEEP) { this.endDraw(); return false; }
        const t = fromBack ? this.wall.pop() : this.wall.shift();
        if (isFlower(t)) {
          p.flowers.push(t);
          this.emit(`${this.names[s]} 補花 ${tileName(t)}`);
          if (this.flowerWin(s)) return false;
          fromBack = true;
          continue;
        }
        p.hand.push(t);
        p.drawn = t;
        break;
      }
      this.turn = s;
      this.pending = { kind: 'turn', seat: s, afterClaim: false };
      this.seq++;
      return true;
    }

    turnActions(s) {
      const p = this.players[s];
      const pd = this.pending;
      const acts = [];
      if (pd.afterClaim) return acts;
      const c = countsOf(p.hand);
      if (isComplete(c)) acts.push({ type: 'tsumo' });
      if (this.wall.length > WALL_KEEP) {
        for (let t = 0; t < 34; t++) if (c[t] === 4) acts.push({ type: 'ankong', tile: t });
        for (const m of p.melds) if (m.type === 'pong' && c[m.tiles[0]] >= 1) acts.push({ type: 'addkong', tile: m.tiles[0] });
      }
      return acts;
    }

    claimOptions(o, t, from, robOnly) {
      const p = this.players[o];
      const c = countsOf(p.hand);
      const opts = [];
      c[t]++;
      if (isComplete(c)) opts.push({ type: 'hu' });
      c[t]--;
      if (robOnly || this.wall.length <= WALL_KEEP) return opts; // 海底那張打出後只能胡，不能吃碰槓
      if (c[t] >= 2) opts.push({ type: 'pong' });
      if (c[t] >= 3 && this.wall.length > WALL_KEEP) opts.push({ type: 'kong' });
      if (o === (from + 1) % 4 && t < 27) {
        const r = t % 9;
        if (r >= 2 && c[t - 2] && c[t - 1]) opts.push({ type: 'chi', tiles: [t - 2, t - 1] });
        if (r >= 1 && r <= 7 && c[t - 1] && c[t + 1]) opts.push({ type: 'chi', tiles: [t - 1, t + 1] });
        if (r <= 6 && c[t + 1] && c[t + 2]) opts.push({ type: 'chi', tiles: [t + 1, t + 2] });
      }
      return opts;
    }

    /** 這個座位目前可做的決定；沒有則回傳 null */
    optionsFor(s) {
      if (this.phase !== 'play' || !this.pending) return null;
      const pd = this.pending;
      if (pd.kind === 'turn') {
        if (pd.seat !== s) return null;
        return { kind: 'turn', actions: this.turnActions(s) };
      }
      if (pd.kind === 'claim') {
        if (!pd.options[s] || pd.responses[s]) return null;
        return { kind: 'claim', tile: pd.tile, from: pd.from, rob: pd.rob, actions: pd.options[s] };
      }
      return null;
    }

    act(s, a) {
      if (this.phase !== 'play') return { ok: false, error: '這局已經結束' };
      if (!a || !a.type) return { ok: false, error: '無效的動作' };
      const pd = this.pending;
      const p = this.players[s];
      if (pd.kind === 'turn') {
        if (pd.seat !== s) return { ok: false, error: '還沒輪到你' };
        const acts = this.turnActions(s);
        switch (a.type) {
          case 'discard': {
            const t = a.tile;
            if (!p.hand.includes(t)) return { ok: false, error: '手上沒有這張牌' };
            return this.doDiscard(s, t);
          }
          case 'tsumo':
            if (!acts.some((x) => x.type === 'tsumo')) return { ok: false, error: '還不能胡' };
            return this.win(s, p.drawn, true, {});
          case 'ankong':
            if (!acts.some((x) => x.type === 'ankong' && x.tile === a.tile)) return { ok: false, error: '不能暗槓' };
            return this.doAnKong(s, a.tile);
          case 'addkong':
            if (!acts.some((x) => x.type === 'addkong' && x.tile === a.tile)) return { ok: false, error: '不能加槓' };
            return this.doAddKong(s, a.tile);
          default:
            return { ok: false, error: '現在只能打牌' };
        }
      }
      if (pd.kind === 'claim') {
        if (!pd.options[s]) return { ok: false, error: '你沒有可以做的動作' };
        if (pd.responses[s]) return { ok: false, error: '已經回應過了' };
        if (a.type !== 'pass') {
          const okOpt = pd.options[s].some((o) => o.type === a.type &&
            (o.type !== 'chi' || (a.tiles && o.tiles[0] === a.tiles[0] && o.tiles[1] === a.tiles[1])));
          if (!okOpt) return { ok: false, error: '不能這樣做' };
        }
        pd.responses[s] = a.type === 'chi' ? { type: 'chi', tiles: a.tiles.slice() } : { type: a.type };
        return this.tryResolve();
      }
      return { ok: false, error: '狀態錯誤' };
    }

    doDiscard(s, t) {
      const p = this.players[s];
      p.hand.splice(p.hand.indexOf(t), 1);
      p.drawn = null;
      p.discards.push(t);
      this.lastDiscard = { tile: t, seat: s };
      this.kongDraw = false;
      this.emit(`${this.names[s]} 打出 ${tileName(t)}`);
      const options = {};
      for (let i = 1; i < 4; i++) {
        const o = (s + i) % 4;
        const op = this.claimOptions(o, t, s, false);
        if (op.length) options[o] = op;
      }
      if (Object.keys(options).length === 0 && !this.claimWindow) {
        this.drawTile((s + 1) % 4, false);
      } else {
        this.pending = { kind: 'claim', tile: t, from: s, options, responses: {}, rob: false };
        this.seq++;
      }
      return { ok: true };
    }

    /** 結束沒有人能吃碰的等待（claimWindow 模式） */
    closeClaimWindow() {
      const pd = this.pending;
      if (this.phase !== 'play' || !pd || pd.kind !== 'claim' || Object.keys(pd.options).length) return false;
      this.tryResolve();
      return true;
    }

    tryResolve() {
      const pd = this.pending;
      const order = [1, 2, 3].map((i) => (pd.from + i) % 4).filter((o) => pd.options[o]);
      if (!order.every((o) => pd.responses[o])) return { ok: true };
      for (const o of order) if (pd.responses[o].type === 'hu') return this.win(o, pd.tile, false, { rob: pd.rob, from: pd.from });
      if (pd.rob) return this.finishAddKong(pd.from, pd.tile);
      for (const o of order) {
        const r = pd.responses[o];
        if (r.type === 'pong' || r.type === 'kong') return this.doClaimPung(o, r.type);
      }
      for (const o of order) {
        const r = pd.responses[o];
        if (r.type === 'chi') return this.doChi(o, r.tiles);
      }
      this.drawTile((pd.from + 1) % 4, false);
      return { ok: true };
    }

    takeLastDiscard() {
      const pd = this.pending;
      const d = this.players[pd.from].discards;
      if (d.length && d[d.length - 1] === pd.tile) d.pop();
      this.lastDiscard = null;
    }

    removeFromHand(s, t, n) {
      const h = this.players[s].hand;
      for (let i = 0; i < n; i++) h.splice(h.indexOf(t), 1);
    }

    doClaimPung(o, type) {
      const pd = this.pending;
      const t = pd.tile;
      const p = this.players[o];
      this.takeLastDiscard();
      if (type === 'kong') {
        this.removeFromHand(o, t, 3);
        p.melds.push({ type: 'kong', tiles: [t, t, t, t], from: pd.from });
        this.emit(`${this.names[o]} 槓 ${tileName(t)}`);
        this.kongDraw = true;
        this.drawTile(o, true);
        if (this.phase === 'play') this.kongDraw = true;
        return { ok: true, claimed: 'kong', seat: o };
      }
      this.removeFromHand(o, t, 2);
      p.melds.push({ type: 'pong', tiles: [t, t, t], from: pd.from });
      this.emit(`${this.names[o]} 碰 ${tileName(t)}`);
      this.turn = o;
      this.pending = { kind: 'turn', seat: o, afterClaim: true };
      this.seq++;
      return { ok: true, claimed: 'pong', seat: o };
    }

    doChi(o, tiles) {
      const pd = this.pending;
      const t = pd.tile;
      const p = this.players[o];
      this.takeLastDiscard();
      this.removeFromHand(o, tiles[0], 1);
      this.removeFromHand(o, tiles[1], 1);
      const meld = [tiles[0], tiles[1], t].sort((a, b) => a - b);
      p.melds.push({ type: 'chi', tiles: meld, claimed: t, from: pd.from });
      this.emit(`${this.names[o]} 吃 ${tileName(t)}`);
      this.turn = o;
      this.pending = { kind: 'turn', seat: o, afterClaim: true };
      this.seq++;
      return { ok: true, claimed: 'chi', seat: o };
    }

    doAnKong(s, t) {
      const p = this.players[s];
      this.removeFromHand(s, t, 4);
      p.drawn = null;
      p.melds.push({ type: 'ankong', tiles: [t, t, t, t] });
      this.emit(`${this.names[s]} 暗槓`);
      this.drawTile(s, true);
      if (this.phase === 'play') this.kongDraw = true;
      return { ok: true };
    }

    doAddKong(s, t) {
      const p = this.players[s];
      this.removeFromHand(s, t, 1);
      p.drawn = null;
      const options = {};
      for (let i = 1; i < 4; i++) {
        const o = (s + i) % 4;
        const op = this.claimOptions(o, t, s, true);
        if (op.length) options[o] = op;
      }
      if (Object.keys(options).length) {
        this.emit(`${this.names[s]} 加槓 ${tileName(t)}…`);
        this.pending = { kind: 'claim', tile: t, from: s, options, responses: {}, rob: true };
        this.seq++;
        return { ok: true };
      }
      return this.finishAddKong(s, t);
    }

    finishAddKong(s, t) {
      const p = this.players[s];
      const m = p.melds.find((x) => x.type === 'pong' && x.tiles[0] === t);
      m.type = 'kong';
      m.tiles.push(t);
      this.emit(`${this.names[s]} 加槓 ${tileName(t)}`);
      this.drawTile(s, true);
      if (this.phase === 'play') this.kongDraw = true;
      return { ok: true };
    }

    win(s, tile, selfDraw, extra) {
      const p = this.players[s];
      let from = null;
      if (!selfDraw) {
        from = extra.from;
        if (!extra.rob) this.takeLastDiscard();
        p.hand.push(tile);
      }
      const winTile = tile;
      const ctx = {
        hand: p.hand.slice(), melds: p.melds, flowers: p.flowers, winTile, selfDraw,
        seatWind: this.seatWind(s), roundWind: this.roundWind,
        lastTile: this.wall.length <= WALL_KEEP,
        kongDraw: selfDraw && this.kongDraw,
        robKong: !!extra.rob,
      };
      const sc = scoreHand(ctx);
      // 第一輪的特殊胡：沒有人吃碰槓過（暗槓也算），補花不影響
      const noCalls = this.players.every((x) => x.melds.length === 0);
      let first = null;
      if (noCalls && p.discards.length === 0) {
        if (selfDraw && s === this.dealer && this.players.every((x) => x.discards.length === 0)) first = ['天胡', 24]; // 莊家起手就胡
        else if (selfDraw && s !== this.dealer) first = ['地胡', 16]; // 閒家第一次摸牌就自摸
        else if (!selfDraw && !extra.rob) first = ['人胡', 16]; // 閒家還沒打過牌就胡別人打的牌（第一巡）
      }
      if (first) {
        const drop = selfDraw ? ['門清自摸', '自摸'] : ['門清'];
        sc.items = [first, ...sc.items.filter(([n]) => !drop.includes(n))];
        sc.tai = sc.items.reduce((a, b) => a + b[1], 0);
      }
      return this.finishWin(s, sc, { from, selfDraw, winTile, robKong: !!extra.rob });
    }

    /** 結算一次胡牌：sc = { items, tai }；自摸三家付、否則 from 一家付；莊家、連莊台加在有莊家的那筆 */
    finishWin(s, sc, { from = null, selfDraw = false, winTile = null, robKong = false, special = null } = {}) {
      const payers = selfDraw ? [1, 2, 3].map((i) => (s + i) % 4) : [from];
      const payments = [];
      const delta = [0, 0, 0, 0];
      for (const q of payers) {
        let tai = sc.tai;
        const extraItems = [];
        if (s === this.dealer || q === this.dealer) {
          extraItems.push(['莊家', 1]);
          tai += 1;
          if (this.lian > 0) { extraItems.push([`連${this.lian}拉${this.lian}`, this.lian * 2]); tai += this.lian * 2; }
        }
        const amount = BASE_POINTS + tai * TAI_POINTS;
        payments.push({ seat: q, tai, amount, extra: extraItems });
        delta[q] -= amount;
        delta[s] += amount;
      }
      this.phase = 'end';
      this.pending = null;
      this.result = {
        type: 'win', winner: s, from, selfDraw, winTile, robKong, special,
        items: sc.items, tai: sc.tai, payments, delta,
      };
      if (special) this.emit(`${this.names[s]} ${special}！`);
      else this.emit(selfDraw ? `${this.names[s]} 自摸 ${tileName(winTile)}！` : `${this.names[s]} 胡了 ${this.names[from]} 的 ${tileName(winTile)}！`);
      this.seq++;
      return { ok: true };
    }

    endDraw() {
      this.phase = 'end';
      this.pending = null;
      this.result = { type: 'draw', delta: [0, 0, 0, 0] };
      this.emit('流局');
      this.seq++;
    }

    /** 尚未見到的牌數（給 AI 用） */
    unseenFor(s) {
      const u = new Array(34).fill(4);
      for (const t of this.players[s].hand) if (t < 34) u[t]--;
      this.players.forEach((p, i) => {
        for (const t of p.discards) u[t]--;
        for (const m of p.melds) if (m.type !== 'ankong' || i === s) for (const t of m.tiles) u[t]--;
      });
      return u.map((x) => Math.max(0, x));
    }

    handView(i) {
      const p = this.players[i];
      const h = p.hand.slice();
      let d = null;
      if (p.drawn != null) {
        const k = h.indexOf(p.drawn);
        if (k >= 0) { h.splice(k, 1); d = p.drawn; }
      }
      h.sort((a, b) => a - b);
      return { tiles: d != null ? h.concat([d]) : h, hasDrawn: d != null };
    }

    view(s) {
      const ended = this.phase === 'end';
      return {
        phase: this.phase,
        dealer: this.dealer,
        roundWind: this.roundWind,
        lian: this.lian,
        turn: this.turn,
        wallLeft: Math.max(0, this.wall.length - WALL_KEEP),
        lastDiscard: this.lastDiscard,
        pendingKind: this.pending ? this.pending.kind : null,
        claimTile: this.pending && this.pending.kind === 'claim' ? { tile: this.pending.tile, from: this.pending.from } : null,
        players: this.players.map((p, i) => {
          const showHand = i === s || ended;
          const hv = showHand ? this.handView(i) : null;
          return {
            wind: this.seatWind(i),
            handCount: p.hand.length,
            hand: hv ? hv.tiles : null,
            hasDrawn: hv ? hv.hasDrawn : false,
            melds: p.melds.map((m) => (m.type === 'ankong' && i !== s && !ended ? { type: 'ankong', tiles: [-1, -1, -1, -1] } : m)),
            flowers: p.flowers.slice(),
            discards: p.discards.slice(),
          };
        }),
        options: s >= 0 ? this.optionsFor(s) : null,
        result: this.result,
        log: this.log.slice(-12),
        logCount: this.logCount || 0,
      };
    }
  }

  // ---------- AI ----------
  function bestDiscardShanten(c, m) {
    let best = 99;
    for (let t = 0; t < 34; t++) {
      if (!c[t]) continue;
      c[t]--;
      const v = shanten(c, m);
      c[t]++;
      if (v < best) best = v;
    }
    return best;
  }

  function tileValue(t) {
    // 越低越先打：字牌孤張 < 么九 < 中張
    if (t >= 27) return 0;
    const r = t % 9;
    if (r === 0 || r === 8) return 1;
    if (r === 1 || r === 7) return 2;
    return 3;
  }

  // 電腦難度：每張候選牌先算分數，再依分數做機率抽樣（softmax）。
  //   temp = 溫度：越高越常選到分數較低的牌（0 = 一定選最高分）
  //   ukeire = 是否計算進張數；defense = 防守權重（0 = 不看危險度）；claim = 可以吃碰時實際出手的機率
  const AI_LEVELS = {
    easy: { temp: 60, claim: 0.4, ukeire: false, defense: 0 }, // 2026-12 調弱：原本 temp 40 幾乎每次都打出最佳向聽，對新手太強
    normal: { temp: 14, ukeire: false, defense: 30, claim: 0.75 },
    hard: { temp: 3, ukeire: true, defense: 60, claim: 1 },
  };
  const levelOf = (level) => AI_LEVELS[level] || AI_LEVELS.hard;
  const SH_W = 200;  // 每差一向聽扣的分數（進張最多約加 120，不會蓋過向聽數）
  const UKE_W = 2;   // 每張有效進張加的分數

  /** 依分數機率抽樣：p ∝ exp((score - max) / temp) */
  function softmaxPick(list, temp, rng) {
    let best = list[0];
    for (const x of list) if (x.score > best.score) best = x;
    if (!temp || list.length === 1) return best;
    const w = list.map((x) => Math.exp((x.score - best.score) / temp));
    let r = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
    return best;
  }

  /**
   * 對手 o 的威脅程度（0～1）：副露越多、牌局越後面，越可能已經聽牌
   */
  function threatOf(game, o) {
    const p = game.players[o];
    const m = p.melds.length;
    const left = game.wall.length - WALL_KEEP;
    let t = m >= 4 ? 1 : m === 3 ? 0.7 : m === 2 ? 0.35 : m === 1 ? 0.1 : 0;
    if (m && left < 30) t += 0.15;   // 有副露又到後半局
    if (left < 12) t += 0.15;        // 快流局：誰都可能聽了
    return Math.min(1, t);
  }

  // 數牌各位置的基本危險度（中張最容易被等）
  const NUM_DANGER = [0.45, 0.6, 0.75, 0.85, 0.9, 0.85, 0.75, 0.6, 0.45];
  /**
   * 打出 t 時放槍給 o 的危險度（0～1，粗估）
   * unseen：從自己角度看不到的張數（含別人手上、牌牆裡）
   */
  function dangerOf(game, o, t, unseen) {
    const p = game.players[o];
    let d = t >= 27 ? 0.35 : NUM_DANGER[t % 9];
    const u = unseen[t];
    if (u === 0) return 0.02;                    // 剩下的都看得到：只可能單吊已經不存在的牌
    if (t >= 27) d *= u === 1 ? 0.3 : u === 2 ? 0.7 : 1; // 字牌看得到越多張越安全
    if (p.discards.includes(t)) d *= 0.3;        // 自己打過的牌通常不要
    const last = game.lastDiscard;
    if (last && last.tile === t && last.seat !== o) d *= 0.6; // 剛有人打過、他沒胡
    // 副露都是同一門（做清一色／混一色）：那一門特別危險，別門比較安全
    // 暗槓是蓋著的，別人看不到是什麼牌：不拿來推測（和 unseenFor 一樣）
    const suits = p.melds.filter((m) => m.type !== 'ankong').map((m) => m.tiles[0]).filter((x) => x >= 0).map((x) => (x >= 27 ? 3 : Math.floor(x / 9)));
    if (suits.length >= 2) {
      const num = suits.filter((x) => x < 3);
      if (num.length && num.every((x) => x === num[0])) {
        if (t < 27 && Math.floor(t / 9) === num[0]) d *= 1.5;
        else if (t < 27) d *= 0.4;
      }
    }
    return Math.min(1, d);
  }

  /** 每張候選牌的分數（越高越該打）；回傳 [{ t, sh, uke, danger, score }] */
  function scoreDiscards(game, s, L) {
    const p = game.players[s];
    const c = countsOf(p.hand);
    const m = p.melds.length;
    const cands = [...new Set(p.hand)].filter((t) => t < 34);
    const unseen = game.unseenFor(s);
    const threats = [0, 1, 2, 3].filter((o) => o !== s).map((o) => ({ o, w: threatOf(game, o) })).filter((x) => x.w > 0);
    const list = cands.map((t) => {
      c[t]--;
      const sh = shanten(c, m);
      let uke = 0;
      if (L.ukeire) {
        for (let y = 0; y < 34; y++) {
          if (!unseen[y] || c[y] >= 4) continue;
          c[y]++;
          if (shanten(c, m) < sh) uke += unseen[y];
          c[y]--;
        }
      }
      c[t]++;
      let danger = 0;
      if (L.defense) for (const x of threats) danger += x.w * dangerOf(game, x.o, t, unseen);
      return { t, sh, uke, danger };
    });
    const minSh = Math.min(...list.map((x) => x.sh));
    // 自己離聽牌越遠越該防守（tools/ai-eval.js 實測：困難加防守後放槍率 18.5% → 16.8%，胡牌率不變）
    const f = L.defBy || [0, 0.5, 1.5, 2.5]; // 依自己打完的向聽數（0、1、2、3 以上）調整防守比重：聽牌了幾乎只管進攻
    const defW = L.defense * f[Math.min(f.length - 1, Math.max(0, minSh))];
    for (const x of list) {
      // 孤張字牌、么九優先打；手上成對的牌稍微留著
      x.score = -x.sh * SH_W + x.uke * UKE_W - tileValue(x.t) * 3 - (c[x.t] >= 2 ? 2 : 0) - x.danger * defW;
    }
    return list;
  }

  function aiChooseDiscard(game, s, level) {
    const L = levelOf(level);
    return softmaxPick(scoreDiscards(game, s, L), L.temp, game.rng).t;
  }

  function aiDecide(game, s, level) {
    const L = levelOf(level);
    const opt = game.optionsFor(s);
    if (!opt) return null;
    const p = game.players[s];
    if (opt.kind === 'turn') {
      if (opt.actions.some((a) => a.type === 'tsumo')) return { type: 'tsumo' };
      const c = countsOf(p.hand);
      const m = p.melds.length;
      const now = bestDiscardShanten(c, m);
      for (const a of opt.actions) {
        if (a.type === 'ankong' || a.type === 'addkong') {
          const n = a.type === 'ankong' ? 4 : 1;
          c[a.tile] -= n;
          const after = shanten(c, m + (a.type === 'ankong' ? 1 : 0));
          c[a.tile] += n;
          if (after <= now && game.rng() < L.claim) return a;
        }
      }
      return { type: 'discard', tile: aiChooseDiscard(game, s, level) };
    }
    // 吃碰槓胡
    if (opt.actions.some((a) => a.type === 'hu')) return { type: 'hu' };
    if (game.rng() >= L.claim) return { type: 'pass' };
    const c = countsOf(p.hand);
    const m = p.melds.length;
    const base = shanten(c, m);
    const t = opt.tile;
    let best = null;
    let bestSh = base;
    for (const a of opt.actions) {
      if (a.type === 'kong') {
        c[t] -= 3;
        const sh = shanten(c, m + 1);
        c[t] += 3;
        if (sh <= base && (!best || sh < bestSh)) { best = a; bestSh = sh; }
      } else if (a.type === 'pong') {
        c[t] -= 2;
        const sh = bestDiscardShanten(c, m + 1);
        c[t] += 2;
        if (sh < bestSh) { best = a; bestSh = sh; }
      } else if (a.type === 'chi') {
        c[a.tiles[0]]--; c[a.tiles[1]]--;
        const sh = bestDiscardShanten(c, m + 1);
        c[a.tiles[0]]++; c[a.tiles[1]]++;
        if (sh < bestSh) { best = a; bestSh = sh; }
      }
    }
    return best || { type: 'pass' };
  }

  return {
    WALL_KEEP, BASE_POINTS, TAI_POINTS, WINDS, FLOWERS, NUMS, SUITS, HONORS,
    tileName, isFlower, countsOf, isComplete, waitsOf, decompose, shanten, scoreHand,
    Game, aiDecide, aiChooseDiscard, AI_LEVELS, scoreDiscards, dangerOf, threatOf, softmaxPick,
  };
});
