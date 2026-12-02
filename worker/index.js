// Cloudflare Workers 版伺服器：每個房間是一個 Durable Object。
// 靜態網頁（public/）由 Workers Static Assets 直接提供。
import Room from '../lib/room.js';
import { sanitizeBatch, sanitizeSolo, RateLimiter, normMode, cleanName, RECENT_KEEP } from '../lib/stats.js';
import { Accounts, handleAccountApi } from '../lib/account.js';

const ACCOUNT_PATHS = ['/api/login', '/api/logout', '/api/wallet', '/api/buy', '/api/use', '/api/solo-reward'];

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
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      // 開房頻率限制記在 StatsDO（全站只有一個實例，計數才準）
      const lim = await statsStub(env).fetch('https://stats/create-allow', { method: 'POST', headers: { 'x-solo-ip': request.headers.get('CF-Connecting-IP') || '?' } });
      if (!lim.ok) return json({ error: '開房太頻繁，請稍後再試' }, 429);
      for (let i = 0; i < 10; i++) {
        const code = newCode();
        const r = await roomStub(env, code).fetch(`https://room/init?code=${code}`, { method: 'POST' });
        if (r.ok) return Response.json({ code });
      }
      return new Response('busy', { status: 503 });
    }

    // 登入與錢包：全部交給 StatsDO（全站只有一個實例，金幣不會算錯）
    if (url.pathname === '/api/config') return json({ googleClientId: env.GOOGLE_CLIENT_ID || '' });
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
      return statsStub(env).fetch(`https://stats/top?mode=${encodeURIComponent(url.searchParams.get('mode') || 'all')}`);
    }
    if (url.pathname === '/api/player' && request.method === 'GET') {
      return statsStub(env).fetch(`https://stats/player?name=${encodeURIComponent(url.searchParams.get('name') || '')}`);
    }
    if (url.pathname === '/api/record') {
      // 休閒場（單機）在瀏覽器裡跑，每局結束由前端回報
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      let body;
      try {
        const raw = await request.text();
        if (raw.length > 4096) return json({ ok: false }, 413);
        body = JSON.parse(raw);
      } catch (e) { return json({ ok: false }, 400); }
      const batch = sanitizeSolo(body);
      if (!batch) return json({ ok: false }, 400);
      // 頻率限制在 StatsDO 裡做（只有一個實例，計數才準）
      const ip = request.headers.get('CF-Connecting-IP') || '?';
      return statsStub(env).fetch('https://stats/record', { method: 'POST', headers: { 'x-solo-ip': ip }, body: JSON.stringify(batch) });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const code = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(code)) return new Response('Bad room code', { status: 400 });
      return roomStub(env, code).fetch(request);
    }

    return env.ASSETS.fetch(request);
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
        resolve: async (token) => (await internal('resolve', { token })).sub || null,
        award: (sub, win) => internal('award', { sub, win }),
        use: (sub, id) => internal('use', { sub, id }),
        grant: (sub, id) => internal('grant', { sub, id }),
      };
      this.room = new Room(url.searchParams.get('code'), () => { this.room = null; }, {
        account,
        onRecord: (records, level) => {
          const batch = sanitizeBatch('online', level, records);
          if (!batch) return;
          this.state.waitUntil(statsStub(env).fetch('https://stats/record', { method: 'POST', body: JSON.stringify(batch) }).catch(() => {}));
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
  constructor(state, env) {
    this.sql = state.storage.sql;
    // 帳號：只存 Google 的 sub；錢包整包存成 JSON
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
    }, { clientId: (env && env.GOOGLE_CLIENT_ID) || '' });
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
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    // 一次性清理：上線測試時留下的資料（只跑一次，之後同名的真人玩家不受影響）
    const done = this.sql.exec("SELECT value FROM meta WHERE key = 'cleanup_test_v1'").toArray();
    if (!done.length) {
      for (const n of ['測試A', '測試B', '本機檢查']) {
        this.sql.exec('DELETE FROM stats WHERE name = ?', n);
        this.sql.exec('DELETE FROM recent WHERE name = ?', n);
      }
      this.sql.exec("INSERT INTO meta (key, value) VALUES ('cleanup_test_v1', ?)", String(Date.now()));
    }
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
      if (p === 'resolve') return json({ sub: await a.session(b.token) });
      if (typeof b.sub !== 'string' || !b.sub) return json({ ok: false }, 400);
      if (p === 'award') return json(a.award(b.sub, !!b.win));
      if (p === 'use') return json(a.use(b.sub, b.id));
      if (p === 'grant') return json(a.grant(b.sub, b.id));
      return new Response('Not Found', { status: 404 });
    }
    if (url.pathname === '/create-allow' && request.method === 'POST') {
      if (!this.createLimit) this.createLimit = new RateLimiter({ minGap: 2000, perHour: 60 });
      return this.createLimit.allow(request.headers.get('x-solo-ip') || '?') ? json({ ok: true }) : json({ ok: false }, 429);
    }
    if (url.pathname === '/record' && request.method === 'POST') {
      const b = await request.json().catch(() => null);
      // 再檢查一次（資料可能來自前端）
      const batch = b && sanitizeBatch(b.mode, b.level, b.records);
      if (!batch) return json({ ok: false }, 400);
      if (batch.mode === 'solo') {
        const ip = request.headers.get('x-solo-ip');
        if (!ip || batch.records.length !== 1 || !sanitizeSolo(batch.records[0] && { ...batch.records[0], level: batch.level })) return json({ ok: false }, 400);
        if (!this.soloLimit) this.soloLimit = new RateLimiter();
        if (!this.soloLimit.allow(ip)) return json({ ok: false, error: 'rate' }, 429);
      }
      const ts = Date.now();
      for (const r of batch.records) {
        this.sql.exec(`INSERT INTO stats (name, mode, hands, wins, tsumo, dealin, points, best_tai, updated)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (name, mode) DO UPDATE SET hands = hands + 1, wins = wins + excluded.wins,
            tsumo = tsumo + excluded.tsumo, dealin = dealin + excluded.dealin, points = points + excluded.points,
            best_tai = MAX(best_tai, excluded.best_tai), updated = excluded.updated`,
        r.name, batch.mode, +r.win, +r.tsumo, +r.dealin, r.delta, r.tai, ts);
        this.sql.exec('INSERT INTO recent (name, mode, level, ts, delta, win, tsumo, dealin, tai) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          r.name, batch.mode, batch.level, ts, r.delta, +r.win, +r.tsumo, +r.dealin, r.tai);
        this.sql.exec(`DELETE FROM recent WHERE name = ? AND id <= (
          SELECT id FROM recent WHERE name = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`, r.name, r.name, RECENT_KEEP);
      }
      return json({ ok: true });
    }
    if (url.pathname === '/top') {
      const mode = normMode(url.searchParams.get('mode'));
      const where = mode === 'all' ? '' : 'WHERE mode = ?';
      const binds = mode === 'all' ? [] : [mode];
      const rows = this.sql.exec(`SELECT name, SUM(hands) AS hands, SUM(wins) AS wins, SUM(points) AS points, MAX(best_tai) AS best_tai
        FROM stats ${where} GROUP BY name ORDER BY points DESC, wins DESC LIMIT 50`, ...binds).toArray();
      return json({ mode, rows });
    }
    if (url.pathname === '/player') {
      const name = cleanName(url.searchParams.get('name'));
      const modes = this.sql.exec('SELECT name, mode, hands, wins, tsumo, dealin, points, best_tai FROM stats WHERE name = ?', name).toArray();
      const recent = this.sql.exec('SELECT ts, mode, level, delta, win, tsumo, dealin, tai FROM recent WHERE name = ? ORDER BY id DESC LIMIT 20', name)
        .toArray().map((r) => ({ ...r, win: !!r.win, tsumo: !!r.tsumo, dealin: !!r.dealin }));
      return json({ name, modes, recent });
    }
    return new Response('Not Found', { status: 404 });
  }
}
