// 一個房間的邏輯：成員、房主、開局、轉發動作、斷線重連。
// Node 伺服器（server.js）與 Cloudflare Durable Object（worker/index.js）共用。
const Table = require('../public/shared/table');

const AI_NAMES = ['阿福', '小美', '老王', '阿珠'];
const TURN_TIMEOUT = 25000;
const CLAIM_TIMEOUT = 12000;

function cleanName(n) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
  return n || '玩家';
}

function send(ws, msg) {
  try {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  } catch (e) { /* 連線已關閉 */ }
}

class Room {
  /**
   * @param {string} code 房號
   * @param {() => void} onEmpty 所有人都離開時呼叫
   */
  constructor(code, onEmpty) {
    this.code = code;
    this.onEmpty = onEmpty || (() => {});
    this.members = []; // { id, name, ws, seat }
    this.hostId = null;
    this.table = null;
    this.aiLevel = 'normal';
    this.socks = new Map(); // ws -> member id
    this.closed = false;
    this.lastActive = Date.now();
  }

  hasConnected() {
    return this.members.some((m) => m.ws);
  }

  info(m) {
    return {
      t: 'room', code: this.code, started: !!this.table, level: this.aiLevel, you: m.id, isHost: m.id === this.hostId,
      members: this.members.map((x) => ({ name: x.name, host: x.id === this.hostId, connected: !!x.ws, seat: x.seat })),
    };
  }

  broadcastRoom() {
    for (const m of this.members) send(m.ws, this.info(m));
  }

  broadcastState() {
    if (!this.table) return;
    for (const m of this.members) if (m.ws && m.seat != null) send(m.ws, { t: 'state', view: this.table.view(m.seat) });
  }

  reassignHost() {
    const host = this.members.find((x) => x.id === this.hostId);
    if (host && host.ws) return;
    const next = this.members.find((x) => x.ws) || this.members[0];
    this.hostId = next ? next.id : null;
  }

  onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    this.lastActive = Date.now();
    if (msg.t === 'ping') return;
    if (this.closed) { send(ws, { t: 'lobby' }); return; }
    if (msg.t === 'hello') { this.hello(ws, msg); return; }

    const id = this.socks.get(ws);
    const m = id && this.members.find((x) => x.id === id);
    if (!m) return;
    const err = (text) => send(ws, { t: 'error', msg: text });

    switch (msg.t) {
      case 'start':
        if (this.hostId !== m.id) return err('只有房主可以開始');
        if (!this.table) this.startGame();
        break;
      case 'level':
        if (this.hostId !== m.id || this.table) return;
        if (!['easy', 'normal', 'hard'].includes(msg.level)) return;
        this.aiLevel = msg.level;
        this.broadcastRoom();
        break;
      case 'action': {
        if (!this.table || m.seat == null) return;
        const r = this.table.handleAction(m.seat, msg.action);
        if (!r.ok) err(r.error);
        break;
      }
      case 'ready':
        if (this.table && m.seat != null) this.table.ready(m.seat);
        break;
      case 'chat': {
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
        if (text) for (const x of this.members) send(x.ws, { t: 'chat', name: m.name, text });
        break;
      }
      case 'leave':
        this.leave(m);
        send(ws, { t: 'lobby' });
        break;
      default:
        break;
    }
  }

  hello(ws, msg) {
    const id = String(msg.id || '').slice(0, 40);
    if (!id) { send(ws, { t: 'lobby' }); return; }
    const name = cleanName(msg.name);
    let m = this.members.find((x) => x.id === id);
    if (m) {
      // 斷線重連 / 重新整理
      if (m.ws && m.ws !== ws) {
        const old = m.ws;
        this.socks.delete(old);
        try { old.close(4000, 'replaced'); } catch (e) { /* ignore */ }
      }
      m.ws = ws;
      this.socks.set(ws, id);
      if (this.table && m.seat != null) this.table.setAI(m.seat, false, m.name);
      this.reassignHost();
      this.broadcastRoom();
      this.broadcastState();
      return;
    }
    if (this.table) { send(ws, { t: 'error', msg: '這個房間已經開始遊戲了' }); send(ws, { t: 'lobby' }); return; }
    if (this.members.length >= 4) { send(ws, { t: 'error', msg: '房間已滿（最多 4 人）' }); send(ws, { t: 'lobby' }); return; }
    m = { id, name, ws, seat: null };
    this.members.push(m);
    this.socks.set(ws, id);
    if (!this.hostId) this.hostId = id;
    this.reassignHost();
    this.broadcastRoom();
  }

  onClose(ws) {
    const id = this.socks.get(ws);
    this.socks.delete(ws);
    if (!id) return;
    const m = this.members.find((x) => x.id === id);
    if (!m || m.ws !== ws) return;
    m.ws = null;
    if (this.table && m.seat != null) this.table.setAI(m.seat, true);
    this.reassignHost();
    this.broadcastRoom();
  }

  leave(m) {
    this.members = this.members.filter((x) => x !== m);
    if (m.ws) this.socks.delete(m.ws);
    if (this.table && m.seat != null) this.table.setAI(m.seat, true, `${m.name}(電腦)`);
    if (this.members.length === 0) {
      this.destroy();
      return;
    }
    this.reassignHost();
    this.broadcastRoom();
  }

  startGame() {
    const humans = this.members.slice(0, 4);
    const players = [];
    humans.forEach((m, i) => { m.seat = i; players.push({ name: m.name, ai: false }); });
    let k = 0;
    while (players.length < 4) players.push({ name: `${AI_NAMES[k++]}(電腦)`, ai: true });
    this.table = new Table({
      players, aiDelay: 700, aiLevel: this.aiLevel, turnTimeout: TURN_TIMEOUT, claimTimeout: CLAIM_TIMEOUT,
      onUpdate: () => this.broadcastState(),
    });
    humans.forEach((m) => { if (!m.ws) this.table.seats[m.seat].ai = true; });
    this.broadcastRoom();
    this.table.startHand();
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    if (this.table) this.table.destroy();
    this.table = null;
    this.onEmpty();
  }
}

module.exports = Room;
