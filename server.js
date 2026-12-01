// 麻將伺服器（Node.js 版）：本機開發或部署到一般 Node 主機用。
// 部署到 Cloudflare 時使用 worker/index.js，兩者共用 lib/room.js。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const Room = require('./lib/room');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json',
};
const ROOM_IDLE_MS = 10 * 60 * 1000;

const rooms = new Map(); // code -> Room

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); } while (rooms.has(c));
  return c;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/healthz') { res.writeHead(200); res.end('ok'); return; }
  if (pathname === '/api/create' && req.method === 'POST') {
    const code = newCode();
    rooms.set(code, new Room(code, () => rooms.delete(code)));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code }));
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('找不到頁面'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

wss.on('connection', (ws, req) => {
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
