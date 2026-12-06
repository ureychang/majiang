// Cloudflare Workers 版伺服器：每個房間是一個 Durable Object。
// 靜態網頁（public/）由 Workers Static Assets 直接提供。
import Room from '../lib/room.js';
import { sanitizeBatch, sanitizeRating, RateLimiter, normKind, normLevel, RECENT_KEEP } from '../lib/stats.js';
import { Accounts, handleAccountApi, ACCOUNT_PATHS, bearer } from '../lib/account.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));
const statsStub = (env) => env.STATS.get(env.STATS.idFromName('global'));
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/healthz') return new Response('ok');

    if (url.pathname === '/api/create') {
      if (request.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);
      // 開房頻率限制記在 StatsDO（全站只有一個實例，計數才準）
      const lim = await statsStub(env).fetch('https://stats/create-allow', { method: 'POST', headers: { 'x-solo-ip': request.headers.get('CF-Connecting-IP') || '?' } });
      if (!lim.ok) return json({ error: '開房太頻繁，請稍後再試' }, 429);
      for (let i = 0; i < 10; i++) {
        const code = newCode();
        const r = await roomStub(env, code).fetch(`https://room/init?code=${code}`, { method: 'POST' });
        if (r.ok) return json({ code });
      }
      return json({ error: '伺服器忙碌中' }, 503);
    }

    // 註冊、登入與錢包：全部交給 StatsDO（全站只有一個實例，金幣不會算錯）
    if (ACCOUNT_PATHS.includes(url.pathname)) {
      const body = request.method === 'POST' ? await request.text() : '';
      if (body.length > 8192) return json({ error: 'too large' }, 413);
      const headers = { 'x-solo-ip': request.headers.get('CF-Connecting-IP') || '?' };
      const auth = request.headers.get('Authorization');
      if (auth) headers.Authorization = auth;
      return statsStub(env).fetch(`https://stats${url.pathname}`, { method: request.method, headers, body: request.method === 'POST' ? body : undefined });
    }

    // 戰績／排行榜
    if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
      return statsStub(env).fetch(`https://stats/top?mode=${normKind(url.searchParams.get('mode'))}`);
    }
    if (url.pathname === '/api/player' && request.method === 'GET') { // 自己的戰績：要登入
      const auth = request.headers.get('Authorization');
      return statsStub(env).fetch('https://stats/player', { headers: auth ? { Authorization: auth } : {} });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const code = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(code)) return new Response('Bad room code', { status: 400 });
      return roomStub(env, code).fetch(request);
    }

    // 圖片和字型（共約 80MB）讓瀏覽器存著：原本每次開網頁都要跑一趟美國機房確認有沒有更新
    const res = await env.ASSETS.fetch(request);
    if (res.status === 200 && /^\/(img|fonts)\//.test(url.pathname)) {
      const out = new Response(res.body, res);
      out.headers.set('cache-control', url.pathname.startsWith('/fonts/')
        ? 'public, max-age=2592000, stale-while-revalidate=2592000'
        : 'public, max-age=3600, stale-while-revalidate=604800'); // 圖片：1 小時內直接用，之後先用舊的、背景再更新
      return out;
    }
    return res;
  },
};

export class RoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/init') {
      if (this.room && !this.room.closed) return new Response('taken', { status: 409 });
      const env = this.env;
      // 房間裡的錢包操作（發金幣、扣道具）也交給 StatsDO；這些 /internal 路徑外面連不到
      const internal = async (path, data) => {
        const r = await statsStub(env).fetch(`https://stats/internal/${path}`, { method: 'POST', body: JSON.stringify(data) });
        return r.json();
      };
      const account = {
        resolve: async (token) => { const r = await internal('resolve', { token }); return r.sub ? r : null; },
        award: (sub, win, level) => internal('award', { sub, win, level }),
        use: (sub, id) => internal('use', { sub, id }),
        grant: (sub, id) => internal('grant', { sub, id }),
        strike: (sub) => internal('strike', { sub }),
        ban: (sub) => internal('ban', { sub }),
      };
      this.room = new Room(url.searchParams.get('code'), () => { this.room = null; }, {
        account,
        onRecord: (records, level, mode) => {
          const batch = sanitizeBatch(mode, level, records);
          if (!batch) return;
          this.state.waitUntil(statsStub(env).fetch('https://stats/record', { method: 'POST', body: JSON.stringify(batch) }).catch(() => {}));
        },
        onRating: (list, level) => {
          this.state.waitUntil(statsStub(env).fetch('https://stats/rating', { method: 'POST', body: JSON.stringify({ list, level }) }).catch(() => {}));
        },
      });
      return new Response('ok');
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    const room = this.room;
    if (!room || room.closed) {
      server.send(JSON.stringify({ t: 'error', msg: '找不到這個房間，請確認房號' }));
      server.send(JSON.stringify({ t: 'lobby' }));
      server.close(4004, 'not found');
      return new Response(null, { status: 101, webSocket: client });
    }

    server.addEventListener('message', (e) => room.onMessage(server, e.data));
    const onClose = () => {
      room.onClose(server);
      try { server.close(1000, 'bye'); } catch (e) { /* 已關閉 */ }
    };
    server.addEventListener('close', onClose);
    server.addEventListener('error', onClose);
    return new Response(null, { status: 101, webSocket: client });
  }
}

// 戰績資料庫：全站只有一個（idFromName('global')），存在 SQLite
export class StatsDO {
  constructor(state) {
    this.sql = state.storage.sql;
    // 帳號：sub 是正規化後的帳號名稱；密碼雜湊、救援碼雜湊和錢包整包存成 JSON
    this.sql.exec('CREATE TABLE IF NOT EXISTS users (sub TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, sub TEXT NOT NULL, exp INTEGER NOT NULL)');
    const sql = this.sql;
    this.accounts = new Accounts({
      getUser(sub) { const r = sql.exec('SELECT data FROM users WHERE sub = ?', sub).toArray()[0]; return r ? JSON.parse(r.data) : null; },
      putUser(u) { sql.exec('INSERT INTO users (sub, data) VALUES (?, ?) ON CONFLICT (sub) DO UPDATE SET data = excluded.data', u.sub, JSON.stringify(u)); },
      getSession(hash) { return sql.exec('SELECT sub, exp FROM sessions WHERE hash = ?', hash).toArray()[0] || null; },
      putSession(hash, sub, exp) {
        sql.exec('DELETE FROM sessions WHERE exp < ?', Date.now());
        sql.exec('INSERT OR REPLACE INTO sessions (hash, sub, exp) VALUES (?, ?, ?)', hash, sub, exp);
      },
      delSession(hash) { sql.exec('DELETE FROM sessions WHERE hash = ?', hash); },
      delSessionsOf(sub) { sql.exec('DELETE FROM sessions WHERE sub = ?', sub); },
      delUser(sub) { sql.exec('DELETE FROM users WHERE sub = ?', sub); },
      listUsers() { return sql.exec('SELECT data FROM users LIMIT 5000').toArray().map((r) => JSON.parse(r.data)); },
      // 管理操作紀錄（表在下面建立）
      addLog(e) {
        sql.exec('INSERT INTO admin_log (ts, admin, action, target) VALUES (?, ?, ?, ?)', e.ts, e.admin, e.action, e.target);
        sql.exec('DELETE FROM admin_log WHERE id <= (SELECT id FROM admin_log ORDER BY id DESC LIMIT 1 OFFSET 500)');
      },
      listLogs(limit) { return sql.exec('SELECT ts, admin, action, target FROM admin_log ORDER BY id DESC LIMIT ?', limit).toArray(); },
    }, {
      onDelete(sub) { // 刪除帳號時一併刪掉戰績（表在下面建立，刪除時一定已經存在）
        sql.exec('DELETE FROM acct_stats WHERE sub = ?', sub);
        sql.exec('DELETE FROM acct_recent WHERE sub = ?', sub);
        sql.exec('DELETE FROM acct_rating WHERE sub = ?', sub);
        sql.exec('DELETE FROM acct_lv WHERE sub = ?', sub);
        sql.exec('DELETE FROM acct_rating_lv WHERE sub = ?', sub);
      },
    });
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stats (
      name TEXT NOT NULL, mode TEXT NOT NULL,
      hands INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, tsumo INTEGER NOT NULL DEFAULT 0,
      dealin INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0, best_tai INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (name, mode))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS recent (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mode TEXT NOT NULL, level TEXT NOT NULL,
      ts INTEGER NOT NULL, delta INTEGER NOT NULL, win INTEGER NOT NULL, tsumo INTEGER NOT NULL,
      dealin INTEGER NOT NULL, tai INTEGER NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS recent_name ON recent (name, id)');
    // 依帳號累計的戰績（2026-12 起）。上面舊的 stats / recent 是依暱稱累計、任何人都能冒名，保留資料但不再讀寫
    this.sql.exec(`CREATE TABLE IF NOT EXISTS acct_stats (
      sub TEXT NOT NULL, mode TEXT NOT NULL, name TEXT NOT NULL,
      hands INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, tsumo INTEGER NOT NULL DEFAULT 0,
      dealin INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0, best_tai INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sub, mode))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS acct_recent (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sub TEXT NOT NULL, mode TEXT NOT NULL, level TEXT NOT NULL,
      ts INTEGER NOT NULL, delta INTEGER NOT NULL, win INTEGER NOT NULL, tsumo INTEGER NOT NULL,
      dealin INTEGER NOT NULL, tai INTEGER NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS acct_recent_sub ON acct_recent (sub, id)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    // 名次積分（四位登入真人打完一整圈）
    this.sql.exec(`CREATE TABLE IF NOT EXISTS acct_rating (
      sub TEXT PRIMARY KEY, name TEXT NOT NULL, rating INTEGER NOT NULL DEFAULT 0,
      games INTEGER NOT NULL DEFAULT 0, firsts INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0)`);
    // 2026-12-04 起戰績和名次積分存在這兩張表（每個難度一列，讀的時候合計）；上面的 acct_stats / acct_rating 保留舊資料但不再讀寫
    this.sql.exec(`CREATE TABLE IF NOT EXISTS acct_lv (
      sub TEXT NOT NULL, level TEXT NOT NULL, name TEXT NOT NULL,
      hands INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, tsumo INTEGER NOT NULL DEFAULT 0,
      dealin INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0, coins INTEGER NOT NULL DEFAULT 0, best_tai INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sub, level))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS acct_rating_lv (
      sub TEXT NOT NULL, level TEXT NOT NULL, name TEXT NOT NULL, rating INTEGER NOT NULL DEFAULT 0,
      games INTEGER NOT NULL DEFAULT 0, firsts INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sub, level))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS admin_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, admin TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL)`);
    // 一次性清理：上線測試時留下的資料（只跑一次，之後同名的真人玩家不受影響）
    const done = this.sql.exec("SELECT value FROM meta WHERE key = 'cleanup_test_v1'").toArray();
    if (!done.length) {
      for (const n of ['測試A', '測試B', '本機檢查']) {
        this.sql.exec('DELETE FROM stats WHERE name = ?', n);
        this.sql.exec('DELETE FROM recent WHERE name = ?', n);
      }
      this.sql.exec("INSERT INTO meta (key, value) VALUES ('cleanup_test_v1', ?)", String(Date.now()));
    }
    // 一次性清理：2026-12-03 上線測試用的帳號 test_cat01（帳號、登入、戰績）。只跑一次；管理員帳號 ureychang 永遠不在清理範圍
    if (!this.sql.exec("SELECT value FROM meta WHERE key = 'cleanup_test_v2'").toArray().length) {
      for (const sub of ['test_cat01']) if (this.accounts.store.getUser(sub)) this.accounts.removeUser(sub);
      this.sql.exec("INSERT INTO meta (key, value) VALUES ('cleanup_test_v2', ?)", String(Date.now()));
    }
    this.migrateLevels();
  }

  /**
   * 一次性搬移：舊的戰績不分難度。最近紀錄（acct_recent，每人最多 30 局）有記難度，
   * 那部分照實際難度分開；更早、查不到難度的局數歸到「普通」（改版前房間預設難度）。名次積分沒有難度紀錄，全部歸到普通
   */
  migrateLevels() {
    if (this.sql.exec("SELECT value FROM meta WHERE key = 'levels_v1'").toArray().length) return;
    const COIN = { easy: [10, 50], normal: [20, 100], hard: [40, 200] };
    const olds = this.sql.exec('SELECT sub, name, hands, wins, tsumo, dealin, points, best_tai, updated FROM acct_stats').toArray();
    const bySub = new Map();
    for (const o of olds) {
      const x = bySub.get(o.sub) || { name: o.name, hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, best_tai: 0, updated: 0 };
      for (const k of ['hands', 'wins', 'tsumo', 'dealin', 'points']) x[k] += o[k];
      x.best_tai = Math.max(x.best_tai, o.best_tai); x.updated = Math.max(x.updated, o.updated);
      bySub.set(o.sub, x);
    }
    for (const [sub, tot] of bySub) {
      const rest = { ...tot, coins: 0, best_tai: 0 };
      const per = this.sql.exec(`SELECT level, COUNT(*) AS hands, SUM(win) AS wins, SUM(tsumo) AS tsumo, SUM(dealin) AS dealin,
        SUM(delta) AS points, MAX(tai) AS best_tai FROM acct_recent WHERE sub = ? GROUP BY level`, sub).toArray();
      const rows = [];
      for (const p of per) {
        const lv = normLevel(p.level), c = COIN[lv];
        rows.push({ level: lv, hands: p.hands, wins: p.wins, tsumo: p.tsumo, dealin: p.dealin, points: p.points, coins: p.hands * c[0] + p.wins * c[1], best_tai: p.best_tai });
        for (const k of ['hands', 'wins', 'tsumo', 'dealin', 'points']) rest[k] -= p[k];
      }
      if (rest.hands > 0) {
        rows.push({ level: 'normal', hands: rest.hands, wins: Math.max(0, rest.wins), tsumo: Math.max(0, rest.tsumo), dealin: Math.max(0, rest.dealin),
          points: rest.points, coins: rest.hands * 20 + Math.max(0, rest.wins) * 100, best_tai: per.some((p) => p.best_tai >= tot.best_tai) ? 0 : tot.best_tai });
      }
      for (const r of rows) {
        this.sql.exec(`INSERT INTO acct_lv (sub, level, name, hands, wins, tsumo, dealin, points, coins, best_tai, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (sub, level) DO UPDATE SET hands = hands + excluded.hands, wins = wins + excluded.wins, tsumo = tsumo + excluded.tsumo,
            dealin = dealin + excluded.dealin, points = points + excluded.points, coins = coins + excluded.coins,
            best_tai = MAX(best_tai, excluded.best_tai)`,
        sub, r.level, tot.name, r.hands, r.wins, r.tsumo, r.dealin, r.points, r.coins, r.best_tai, tot.updated);
      }
    }
    this.sql.exec(`INSERT OR IGNORE INTO acct_rating_lv (sub, level, name, rating, games, firsts, updated)
      SELECT sub, 'normal', name, rating, games, firsts, updated FROM acct_rating`);
    this.sql.exec("INSERT INTO meta (key, value) VALUES ('levels_v1', ?)", String(Date.now()));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (ACCOUNT_PATHS.includes(url.pathname)) {
      const r = await handleAccountApi(this.accounts, {
        method: request.method, path: url.pathname, auth: request.headers.get('Authorization'),
        body: request.method === 'POST' ? await request.text() : '', ip: request.headers.get('x-solo-ip'),
      });
      return r ? json(r.body, r.status) : new Response('Method Not Allowed', { status: 405 });
    }
    if (url.pathname.startsWith('/internal/') && request.method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const a = this.accounts;
      const p = url.pathname.slice(10);
      if (p === 'resolve') { const sub = await a.session(b.token); return json(sub && a.store.getUser(sub) ? { sub, username: a.username(sub) } : { sub: null }); }
      if (typeof b.sub !== 'string' || !b.sub) return json({ ok: false }, 400);
      if (p === 'award') return json(a.award(b.sub, !!b.win, normLevel(b.level)));
      if (p === 'use') return json(a.use(b.sub, b.id));
      if (p === 'grant') return json(a.grant(b.sub, b.id));
      if (p === 'strike') return json(a.strike(b.sub) || { banned: false });
      if (p === 'ban') return json(a.banInfo(b.sub));
      return new Response('Not Found', { status: 404 });
    }
    if (url.pathname === '/create-allow' && request.method === 'POST') {
      if (!this.createLimit) this.createLimit = new RateLimiter({ minGap: 2000, perHour: 60 });
      return this.createLimit.allow(request.headers.get('x-solo-ip') || '?') ? json({ ok: true }) : json({ ok: false }, 429);
    }
    if (url.pathname === '/record' && request.method === 'POST') {
      // 只有 RoomDO 會呼叫（外面連不到）：伺服器牌局產生的登入玩家成績
      const b = await request.json().catch(() => null);
      const batch = b && sanitizeBatch(b.mode, b.level, b.records);
      if (!batch) return json({ ok: false }, 400);
      const ts = Date.now();
      for (const r of batch.records) {
        if (!this.accounts.store.getUser(r.sub)) continue; // 牌局中刪掉的帳號不再記戰績
        this.sql.exec(`INSERT INTO acct_lv (sub, level, name, hands, wins, tsumo, dealin, points, coins, best_tai, updated)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (sub, level) DO UPDATE SET name = excluded.name, hands = hands + 1, wins = wins + excluded.wins,
            tsumo = tsumo + excluded.tsumo, dealin = dealin + excluded.dealin, points = points + excluded.points,
            coins = coins + excluded.coins, best_tai = MAX(best_tai, excluded.best_tai), updated = excluded.updated`,
        r.sub, batch.level, r.name, +r.win, +r.tsumo, +r.dealin, r.delta, r.coins, r.tai, ts);
        this.sql.exec('INSERT INTO acct_recent (sub, mode, level, ts, delta, win, tsumo, dealin, tai) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          r.sub, batch.mode, batch.level, ts, r.delta, +r.win, +r.tsumo, +r.dealin, r.tai);
        this.sql.exec(`DELETE FROM acct_recent WHERE sub = ? AND id <= (
          SELECT id FROM acct_recent WHERE sub = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`, r.sub, r.sub, RECENT_KEEP);
      }
      return json({ ok: true });
    }
    if (url.pathname === '/rating' && request.method === 'POST') {
      const b = await request.json().catch(() => null);
      const all = b && sanitizeRating(b.list);
      if (!all) return json({ ok: false }, 400);
      const list = all.filter((r) => this.accounts.store.getUser(r.sub)); // 牌局中刪掉的帳號略過，其他人照記
      const ts = Date.now(), level = normLevel(b.level);
      for (const r of list) {
        this.sql.exec(`INSERT INTO acct_rating_lv (sub, level, name, rating, games, firsts, updated) VALUES (?, ?, ?, ?, 1, ?, ?)
          ON CONFLICT (sub, level) DO UPDATE SET name = excluded.name, rating = rating + excluded.rating, games = games + 1,
            firsts = firsts + excluded.firsts, updated = excluded.updated`, r.sub, level, r.name, r.points, r.place === 1 ? 1 : 0, ts);
      }
      return json({ ok: true });
    }
    if (url.pathname === '/top') { // 排行榜：各難度合計（難度只影響每局拿到的分數）
      const mode = normKind(url.searchParams.get('mode'));
      const rows = mode === 'rating'
        ? this.sql.exec(`SELECT MAX(name) AS name, SUM(rating) AS rating, SUM(games) AS games, SUM(firsts) AS firsts FROM acct_rating_lv
            GROUP BY sub ORDER BY rating DESC, firsts DESC, games ASC LIMIT 50`).toArray()
        : this.sql.exec(`SELECT MAX(name) AS name, SUM(hands) AS hands, SUM(wins) AS wins, SUM(points) AS points, SUM(coins) AS coins, MAX(best_tai) AS best_tai
            FROM acct_lv GROUP BY sub ORDER BY points DESC, wins DESC LIMIT 50`).toArray();
      return json({ mode, rows });
    }
    if (url.pathname === '/player') {
      const sub = await this.accounts.session(bearer(request.headers.get('Authorization')));
      if (!sub || !this.accounts.store.getUser(sub)) return json({ error: '請先登入' }, 401);
      const levels = this.sql.exec('SELECT level, hands, wins, tsumo, dealin, points, coins, best_tai FROM acct_lv WHERE sub = ?', sub).toArray();
      const recent = this.sql.exec('SELECT ts, mode, level, delta, win, tsumo, dealin, tai FROM acct_recent WHERE sub = ? ORDER BY id DESC LIMIT 20', sub)
        .toArray().map((r) => ({ ...r, win: !!r.win, tsumo: !!r.tsumo, dealin: !!r.dealin }));
      const ratings = this.sql.exec('SELECT level, rating, games, firsts FROM acct_rating_lv WHERE sub = ?', sub).toArray();
      return json({ name: this.accounts.username(sub), levels, ratings, recent });
    }
    return new Response('Not Found', { status: 404 });
  }
}
