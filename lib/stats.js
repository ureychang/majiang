// 戰績與排行榜：以玩家暱稱為單位累計成績。
// Cloudflare 版存在 Durable Object 的 SQLite（worker/index.js 的 StatsDO），
// Node 版用這裡的 MemoryStats（重開伺服器就清空）。
const MODES = ['solo', 'online'];
const LEVELS = ['easy', 'normal', 'hard'];
const RECENT_KEEP = 30;

function cleanName(n) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
  return n || '玩家';
}

/** 檢查並整理一筆成績，不合理就回傳 null */
function sanitizeRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const delta = Math.round(Number(r.delta));
  const tai = Math.round(Number(r.tai) || 0);
  if (!Number.isFinite(delta) || Math.abs(delta) > 20000) return null;
  if (!Number.isFinite(tai) || tai < 0 || tai > 200) return null;
  const win = !!r.win;
  return {
    name: cleanName(r.name), delta, win, tsumo: win && !!r.tsumo,
    dealin: !win && !!r.dealin, tai: win ? tai : 0,
  };
}

function sanitizeBatch(mode, level, records) {
  if (!MODES.includes(mode)) return null;
  const lv = LEVELS.includes(level) ? level : 'normal';
  const list = (Array.isArray(records) ? records : []).slice(0, 4).map(sanitizeRecord).filter(Boolean);
  return list.length ? { mode, level: lv, records: list } : null;
}

const normMode = (m) => (MODES.includes(m) ? m : 'all');

class MemoryStats {
  constructor() {
    this.rows = new Map(); // `${name}\n${mode}` -> row
    this.recent = new Map(); // name -> [entry]
  }

  record(mode, level, records) {
    const b = sanitizeBatch(mode, level, records);
    if (!b) return false;
    const ts = Date.now();
    for (const r of b.records) {
      const key = `${r.name}\n${b.mode}`;
      const row = this.rows.get(key) || { name: r.name, mode: b.mode, hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, best_tai: 0 };
      row.hands++; row.wins += r.win; row.tsumo += r.tsumo; row.dealin += r.dealin;
      row.points += r.delta; row.best_tai = Math.max(row.best_tai, r.tai); row.updated = ts;
      this.rows.set(key, row);
      const list = this.recent.get(r.name) || [];
      list.unshift({ ts, mode: b.mode, level: b.level, delta: r.delta, win: r.win, tsumo: r.tsumo, dealin: r.dealin, tai: r.tai });
      list.length = Math.min(list.length, RECENT_KEEP);
      this.recent.set(r.name, list);
    }
    return true;
  }

  top(mode) {
    mode = normMode(mode);
    const agg = new Map();
    for (const row of this.rows.values()) {
      if (mode !== 'all' && row.mode !== mode) continue;
      const a = agg.get(row.name) || { name: row.name, hands: 0, wins: 0, points: 0, best_tai: 0 };
      a.hands += row.hands; a.wins += row.wins; a.points += row.points; a.best_tai = Math.max(a.best_tai, row.best_tai);
      agg.set(row.name, a);
    }
    return [...agg.values()].sort((x, y) => y.points - x.points || y.wins - x.wins).slice(0, 50);
  }

  player(name) {
    name = cleanName(name);
    const modes = [...this.rows.values()].filter((r) => r.name === name);
    return { name, modes, recent: (this.recent.get(name) || []).slice(0, 20) };
  }
}

module.exports = { cleanName, sanitizeBatch, normMode, MemoryStats, RECENT_KEEP };
