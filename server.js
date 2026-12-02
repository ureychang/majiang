// 麻將伺服器（Node.js 版）：本機開發或部署到一般 Node 主機用。
// 部署到 Cloudflare 時使用 worker/index.js，兩者共用 lib/room.js。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const Room = require('./lib/room');
const { MemoryStats, sanitizeSolo, RateLimiter } = require('./lib/stats');
const { Accounts, MemoryAccountStore, handleAccountApi } = require('./lib/account');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg',
};
const ROOM_IDLE_MS = 10 * 60 * 1000;

const rooms = new Map(); // code -> Room
const stats = new MemoryStats(); // Node 版戰績只存在記憶體
const soloLimit = new RateLimiter();
// 帳號與錢包（Node 版存在記憶體）；GOOGLE_CLIENT_ID 沒設定時登入功能關閉
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const accounts = new Accounts(new MemoryAccountStore(), { clientId: GOOGLE_CLIENT_ID });
const roomAccount = {
  resolve: (token) => accounts.session(token),
  award: async (sub, win) => accounts.award(sub, win),
  use: async (sub, id) => accounts.use(sub, id),
  grant: async (sub, id) => accounts.grant(sub, id),
};
function readBody(req, max, cb) {
  let raw = '', over = false;
  req.on('data', (c) => { raw += c; if (raw.length > max) { over = true; req.destroy(); } });
  req.on('end', () => { if (!over) cb(raw); });
}
const sendJSON = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

const createLimit = new RateLimiter({ minGap: 2000, perHour: 60 }); // 開房：每個 IP 兩次至少隔 2 秒、每小時 60 間
const MAX_ROOMS = 2000;
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 50; i++) {
    const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
    if (!rooms.has(c)) return c;
  }
  return null;
}

const server = http.createServer((req, res) => {
  let url, pathname;
  try { url = new URL(req.url, 'http://x'); pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; } // 不合法的 % 編碼不能讓整台伺服器當掉
  if (pathname === '/healthz') { res.writeHead(200); res.end('ok'); return; }
  if (pathname === '/api/create' && req.method === 'POST') {
    if (!createLimit.allow(req.socket.remoteAddress)) { sendJSON(res, { error: '開房太頻繁，請稍後再試' }, 429); return; }
    const code = rooms.size < MAX_ROOMS ? newCode() : null;
    if (!code) { sendJSON(res, { error: '伺服器忙碌中' }, 503); return; }
    rooms.set(code, new Room(code, () => rooms.delete(code), { onRecord: (records, level) => stats.record('online', level, records), account: roomAccount }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code }));
    return;
  }
  if (pathname === '/api/config') { sendJSON(res, { googleClientId: GOOGLE_CLIENT_ID }); return; }
  if (['/api/login', '/api/logout', '/api/wallet', '/api/buy', '/api/use', '/api/solo-reward'].includes(pathname)) {
    readBody(req, 8192, (body) => {
      handleAccountApi(accounts, { method: req.method, path: pathname, auth: req.headers.authorization, body, ip: req.socket.remoteAddress })
        .then((r) => (r ? sendJSON(res, r.body, r.status) : sendJSON(res, { error: 'Method Not Allowed' }, 405)))
        .catch(() => sendJSON(res, { error: '伺服器錯誤' }, 500));
    });
    return;
  }
  if (pathname === '/api/leaderboard') { sendJSON(res, { mode: url.searchParams.get('mode') || 'all', rows: stats.top(url.searchParams.get('mode')) }); return; }
  if (pathname === '/api/player') { sendJSON(res, stats.player(url.searchParams.get('name'))); return; }
  if (pathname === '/api/record' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (e) { /* ignore */ }
      const batch = sanitizeSolo(body);
      if (!batch) { sendJSON(res, { ok: false }, 400); return; }
      if (!soloLimit.allow(req.socket.remoteAddress)) { sendJSON(res, { ok: false, error: 'rate' }, 429); return; }
      const ok = stats.record(batch.mode, batch.level, batch.records);
      sendJSON(res, { ok }, ok ? 200 : 400);
    });
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('找不到頁面'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16384 }); // 視訊握手的 SDP 約 3～6 KB

wss.on('connection', (ws, req) => {
  ws.on('error', () => { /* 壞掉的封包：關掉這條連線就好，不要讓整個伺服器當掉 */ });
  const code = (new URL(req.url, 'http://x').searchParams.get('room') || '').toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    ws.send(JSON.stringify({ t: 'error', msg: '找不到這個房間，請確認房號' }));
    ws.send(JSON.stringify({ t: 'lobby' }));
    ws.close(4004, 'not found');
    return;
  }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => room.onMessage(ws, raw.toString()));
  ws.on('close', () => room.onClose(ws));
});

// 心跳：清掉沒回應的連線
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

// 沒人連線的房間 10 分鐘後刪除
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room.hasConnected() && now - room.lastActive > ROOM_IDLE_MS) room.destroy();
  }
}, 60000).unref();

server.listen(PORT, () => {
  console.log(`🀄 麻將伺服器已啟動： http://localhost:${PORT}`);
});
