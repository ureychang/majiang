// 麻將線上對戰伺服器：提供網頁 + WebSocket 房間
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const Table = require('./shared/table');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const STATIC = { '/shared/': path.join(ROOT, 'shared'), '/': path.join(ROOT, 'public') };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
const AI_NAMES = ['阿福', '小美', '老王', '阿珠'];
const TURN_TIMEOUT = 25000;
const CLAIM_TIMEOUT = 12000;
const ROOM_IDLE_MS = 10 * 60 * 1000;

// ---------- 靜態檔案 ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/healthz') { res.writeHead(200); res.end('ok'); return; }
  if (pathname === '/') pathname = '/index.html';
  const prefix = pathname.startsWith('/shared/') ? '/shared/' : '/';
  const base = STATIC[prefix];
  const file = path.normalize(path.join(base, pathname.slice(prefix.length)));
  if (!file.startsWith(base)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('找不到頁面'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------- 房間 ----------
const rooms = new Map();   // code -> room
const clients = new Map(); // ws -> { id, name, room }

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); } while (rooms.has(c));
  return c;
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function cleanName(n) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
  return n || '玩家';
}

function roomInfo(room) {
  return {
    t: 'room', code: room.code, started: !!room.table,
    members: room.members.map((m) => ({ name: m.name, host: m.id === room.hostId, connected: !!m.ws, seat: m.seat })),
  };
}

function broadcastRoom(room) {
  const info = roomInfo(room);
  for (const m of room.members) send(m.ws, { ...info, you: m.id, isHost: m.id === room.hostId });
}

function broadcastState(room) {
  if (!room.table) return;
  for (const m of room.members) if (m.ws && m.seat != null) send(m.ws, { t: 'state', view: room.table.view(m.seat) });
}

function touch(room) {
  room.lastActive = Date.now();
}

function leaveRoom(ws, explicit) {
  const c = clients.get(ws);
  if (!c || !c.room) return;
  const room = rooms.get(c.room);
  c.room = null;
  if (!room) return;
  const m = room.members.find((x) => x.id === c.id);
  if (!m) return;
  if (room.table && m.seat != null) {
    // 遊戲中：改由電腦代打
    if (explicit) {
      room.members = room.members.filter((x) => x !== m);
      room.table.setAI(m.seat, true, `${m.name}(電腦)`);
    } else {
      m.ws = null;
      room.table.setAI(m.seat, true);
    }
  } else if (explicit) {
    room.members = room.members.filter((x) => x !== m);
  } else {
    m.ws = null;
  }
  if (room.hostId === m.id && room.members.length) {
    const next = room.members.find((x) => x.ws) || room.members[0];
    room.hostId = next.id;
  }
  if (!room.members.some((x) => x.ws)) {
    touch(room);
  }
  if (room.members.length === 0) closeRoom(room);
  else broadcastRoom(room);
}

function closeRoom(room) {
  if (room.table) room.table.destroy();
  rooms.delete(room.code);
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room.members.some((m) => m.ws) && now - room.lastActive > ROOM_IDLE_MS) closeRoom(room);
  }
}, 60000).unref();

function startGame(room) {
  const humans = room.members.slice(0, 4);
  const players = [];
  humans.forEach((m, i) => { m.seat = i; players.push({ name: m.name, ai: false }); });
  let k = 0;
  while (players.length < 4) players.push({ name: `${AI_NAMES[k++]}(電腦)`, ai: true });
  room.table = new Table({
    players, aiDelay: 700, turnTimeout: TURN_TIMEOUT, claimTimeout: CLAIM_TIMEOUT,
    onUpdate: () => broadcastState(room),
  });
  // 已斷線的成員先由電腦代打
  humans.forEach((m) => { if (!m.ws) room.table.seats[m.seat].ai = true; });
  broadcastRoom(room);
  room.table.startHand();
}

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

wss.on('connection', (ws) => {
  clients.set(ws, { id: null, name: '玩家', room: null });
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const c = clients.get(ws);
    if (!c) return;
    const err = (text) => send(ws, { t: 'error', msg: text });

    if (msg.t === 'hello') {
      c.id = String(msg.id || '').slice(0, 40) || Math.random().toString(36).slice(2);
      c.name = cleanName(msg.name);
      // 斷線重連：找回原本的房間
      for (const room of rooms.values()) {
        const m = room.members.find((x) => x.id === c.id);
        if (m) {
          if (m.ws && m.ws !== ws) { const old = m.ws; clients.get(old) && (clients.get(old).room = null); old.close(); }
          m.ws = ws;
          c.room = room.code;
          touch(room);
          if (room.table && m.seat != null) room.table.setAI(m.seat, false, m.name);
          broadcastRoom(room);
          broadcastState(room);
          return;
        }
      }
      send(ws, { t: 'lobby' });
      return;
    }
    if (!c.id) return err('請重新整理頁面');

    switch (msg.t) {
      case 'create': {
        leaveRoom(ws, true);
        c.name = cleanName(msg.name || c.name);
        const room = { code: newCode(), hostId: c.id, members: [{ id: c.id, name: c.name, ws, seat: null }], table: null, lastActive: Date.now() };
        rooms.set(room.code, room);
        c.room = room.code;
        broadcastRoom(room);
        break;
      }
      case 'join': {
        const code = String(msg.code || '').toUpperCase().trim();
        const room = rooms.get(code);
        if (!room) return err('找不到這個房間，請確認房號');
        if (room.members.some((m) => m.id === c.id)) return;
        if (room.table) return err('這個房間已經開始遊戲了');
        if (room.members.length >= 4) return err('房間已滿（最多 4 人）');
        leaveRoom(ws, true);
        c.name = cleanName(msg.name || c.name);
        room.members.push({ id: c.id, name: c.name, ws, seat: null });
        c.room = room.code;
        touch(room);
        broadcastRoom(room);
        break;
      }
      case 'start': {
        const room = rooms.get(c.room);
        if (!room) return err('你不在房間裡');
        if (room.hostId !== c.id) return err('只有房主可以開始');
        if (room.table) return;
        startGame(room);
        break;
      }
      case 'action': {
        const room = rooms.get(c.room);
        if (!room || !room.table) return;
        const m = room.members.find((x) => x.id === c.id);
        if (!m || m.seat == null) return;
        const r = room.table.handleAction(m.seat, msg.action);
        if (!r.ok) err(r.error);
        touch(room);
        break;
      }
      case 'ready': {
        const room = rooms.get(c.room);
        if (!room || !room.table) return;
        const m = room.members.find((x) => x.id === c.id);
        if (m && m.seat != null) room.table.ready(m.seat);
        break;
      }
      case 'chat': {
        const room = rooms.get(c.room);
        if (!room) return;
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
        if (!text) return;
        for (const m of room.members) send(m.ws, { t: 'chat', name: c.name, text });
        break;
      }
      case 'leave':
        leaveRoom(ws, true);
        send(ws, { t: 'lobby' });
        break;
      default:
        break;
    }
  });

  ws.on('close', () => {
    leaveRoom(ws, false);
    clients.delete(ws);
  });
});

// 心跳：清掉沒回應的連線
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

server.listen(PORT, () => {
  console.log(`🀄 麻將伺服器已啟動： http://localhost:${PORT}`);
});
