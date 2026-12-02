// 戰績與排行榜：只記登入的玩家，以帳號（sub）為單位累計成績，顯示帳號名稱。
// 成績全部由伺服器上的好友對戰產生，瀏覽器無法回報或冒名；休閒場在瀏覽器裡跑，不記戰績。
// Cloudflare 版存在 Durable Object 的 SQLite（worker/index.js 的 StatsDO），
// Node 版用這裡的 MemoryStats（重開伺服器就清空）。
const MODES = ['online']; // 只有好友對戰記戰績（休閒場在瀏覽器裡跑，是練習模式）
const LEVELS = ['easy', 'normal', 'hard'];
const RECENT_KEEP = 30;

function cleanName(n) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
  return n || '玩家';
}

/** 檢查並整理一筆成績，不合理就回傳 null（沒有帳號的訪客不記錄） */
function sanitizeRecord(r) {
  if (!r || typeof r !== 'object') return null;
  if (typeof r.sub !== 'string' || !r.sub || r.sub.length > 64) return null;
  const delta = Math.round(Number(r.delta));
  const tai = Math.round(Number(r.tai) || 0);
  if (!Number.isFinite(delta) || Math.abs(delta) > 20000) return null;
  if (!Number.isFinite(tai) || tai < 0 || tai > 200) return null;
  const win = !!r.win;
  return {
    sub: r.sub, name: String(r.name || r.sub).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || r.sub, delta, win, tsumo: win && !!r.tsumo,
    dealin: !win && !!r.dealin, tai: win ? tai : 0,
  };
}

function sanitizeBatch(mode, level, records) {
  if (!MODES.includes(mode)) return null;
  const lv = LEVELS.includes(level) ? level : 'normal';
  const list = (Array.isArray(records) ? records : []).slice(0, 4).map(sanitizeRecord).filter(Boolean);
  return list.length ? { mode, level: lv, records: list } : null;
}

/** 頻率限制（依 IP 等鍵值）：兩次至少隔 MIN_GAP，每小時最多 PER_HOUR 次 */
class RateLimiter {
  constructor({ minGap = 15000, perHour = 40 } = {}) {
    this.minGap = minGap; this.perHour = perHour;
    this.hits = new Map(); // key -> [ts...]
  }
  allow(key, now = Date.now()) {
    key = String(key || '?');
    const list = (this.hits.get(key) || []).filter((t) => now - t < 3600000);
    if ((list.length && now - list[list.length - 1] < this.minGap) || list.length >= this.perHour) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) { // 定期清掉過期的 IP
      for (const [k, v] of this.hits) if (!v.length || now - v[v.length - 1] > 3600000) this.hits.delete(k);
    }
    return true;
  }
}

const normMode = (m) => (MODES.includes(m) ? m : 'all');

// 名次積分：打完一圈（四家都當過莊）依這一圈的得分排名次，1～4 名固定給分（總和為 0）。
// 這一圈開始時四位都是登入真人才算；中途烙跑或被電腦代打的人那圈不算，其他人照算（lib/room.js 判斷）
const PLACE_POINTS = [30, 10, -10, -30];

/** 依得分排名次；同分平分那幾個名次的積分。回傳每個座位 { place, points } */
function placements(scores) {
  const order = scores.map((v, seat) => ({ v, seat })).sort((a, b) => b.v - a.v);
  const out = new Array(scores.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j++;
    let sum = 0;
    for (let k = i; k <= j; k++) sum += PLACE_POINTS[k];
    for (let k = i; k <= j; k++) out[order[k].seat] = { place: i + 1, points: Math.round(sum / (j - i + 1)) };
    i = j + 1;
  }
  return out;
}

/** 檢查一圈的名次結果（1～4 位不同的帳號） */
function sanitizeRating(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 4) return null;
  const out = [];
  for (const r of list) {
    if (!r || typeof r.sub !== 'string' || !r.sub || r.sub.length > 64) return null;
    const place = Math.round(Number(r.place)), points = Math.round(Number(r.points));
    if (!(place >= 1 && place <= 4) || !Number.isFinite(points) || Math.abs(points) > 30) return null;
    out.push({ sub: r.sub, name: String(r.name || r.sub).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || r.sub, place, points });
  }
  return new Set(out.map((r) => r.sub)).size === out.length ? out : null;
}

class MemoryStats {
  constructor() {
    this.rows = new Map(); // `${sub}\n${mode}` -> row
    this.recent = new Map(); // sub -> [entry]
    this.ratings = new Map(); // sub -> { name, rating, games, firsts }
  }

  /** 一圈結束的名次積分 */
  recordRating(list) {
    const rows = sanitizeRating(list);
    if (!rows) return false;
    for (const r of rows) {
      const x = this.ratings.get(r.sub) || { name: r.name, rating: 0, games: 0, firsts: 0 };
      x.name = r.name; x.rating += r.points; x.games++; if (r.place === 1) x.firsts++;
      this.ratings.set(r.sub, x);
    }
    return true;
  }

  topRating() {
    return [...this.ratings.values()].sort((a, b) => b.rating - a.rating || b.firsts - a.firsts || a.games - b.games).slice(0, 50);
  }

  record(mode, level, records) {
    const b = sanitizeBatch(mode, level, records);
    if (!b) return false;
    const ts = Date.now();
    for (const r of b.records) {
      const key = `${r.sub}\n${b.mode}`;
      const row = this.rows.get(key) || { sub: r.sub, name: r.name, mode: b.mode, hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, best_tai: 0 };
      row.name = r.name; row.hands++; row.wins += r.win; row.tsumo += r.tsumo; row.dealin += r.dealin;
      row.points += r.delta; row.best_tai = Math.max(row.best_tai, r.tai); row.updated = ts;
      this.rows.set(key, row);
      const list = this.recent.get(r.sub) || [];
      list.unshift({ ts, mode: b.mode, level: b.level, delta: r.delta, win: r.win, tsumo: r.tsumo, dealin: r.dealin, tai: r.tai });
      list.length = Math.min(list.length, RECENT_KEEP);
      this.recent.set(r.sub, list);
    }
    return true;
  }

  top(mode) {
    mode = normMode(mode);
    const agg = new Map();
    for (const row of this.rows.values()) {
      if (mode !== 'all' && row.mode !== mode) continue;
      const a = agg.get(row.sub) || { name: row.name, hands: 0, wins: 0, points: 0, best_tai: 0 };
      a.hands += row.hands; a.wins += row.wins; a.points += row.points; a.best_tai = Math.max(a.best_tai, row.best_tai);
      agg.set(row.sub, a);
    }
    return [...agg.values()].sort((x, y) => y.points - x.points || y.wins - x.wins).slice(0, 50);
  }

  /** 刪除帳號時：清掉這個帳號的所有戰績 */
  remove(sub) {
    for (const [k, r] of this.rows) if (r.sub === sub) this.rows.delete(k);
    this.recent.delete(sub);
    this.ratings.delete(sub);
  }

  /** 某個帳號自己的戰績 */
  player(sub, name) {
    const modes = [...this.rows.values()].filter((r) => r.sub === sub).map(({ sub: _s, ...r }) => r);
    const rt = this.ratings.get(sub);
    return { name, modes, recent: (this.recent.get(sub) || []).slice(0, 20), rating: rt ? { rating: rt.rating, games: rt.games, firsts: rt.firsts } : null };
  }
}

module.exports = { cleanName, sanitizeBatch, sanitizeRating, placements, PLACE_POINTS, RateLimiter, normMode, MemoryStats, RECENT_KEEP };
