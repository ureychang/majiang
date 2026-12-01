// Cloudflare Workers 版伺服器：每個房間是一個 Durable Object。
// 靜態網頁（public/）由 Workers Static Assets 直接提供。
import Room from '../lib/room.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/healthz') return new Response('ok');

    if (url.pathname === '/api/create') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      for (let i = 0; i < 10; i++) {
        const code = newCode();
        const r = await roomStub(env, code).fetch(`https://room/init?code=${code}`, { method: 'POST' });
        if (r.ok) return Response.json({ code });
      }
      return new Response('busy', { status: 503 });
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
      this.room = new Room(url.searchParams.get('code'), () => { this.room = null; });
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
