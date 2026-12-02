// 一個房間的邏輯：成員、房主、開局、轉發動作、斷線重連。
// Node 伺服器（server.js）與 Cloudflare Durable Object（worker/index.js）共用。
const Table = require('../public/shared/table');
const { cleanName } = require('./stats');

const Shop = require('../public/shared/shop');

const AI_NAMES = ['阿福', '小美', '老王', '阿珠'];
const FX_ITEMS = Shop.FX_ITEMS; // 煙火不在這裡：胡牌時由伺服器自動施放
const TURN_TIMEOUT = 25000;
const CLAIM_TIMEOUT = 12000;
const END_TIMEOUT = 20000; // 結算畫面最多停 20 秒就自動開下一局
const LOBBY_GRACE = 60000; // 開局前斷線超過 60 秒就移出房間，空出位置

/** 簡單的滑動視窗計數：windowMs 內最多 max 次 */
function allowRate(m, key, max, windowMs) {
  const now = Date.now();
  m.rate = m.rate || {};
  const list = (m.rate[key] || []).filter((t) => now - t < windowMs);
  if (list.length >= max) { m.rate[key] = list; return false; }
  list.push(now);
  m.rate[key] = list;
  return true;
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
   * @param {{ onRecord?: (records: object[], level: string) => void, account?: object }} [opts]
   *   onRecord：每局結束的真人成績
   *   account：伺服器錢包（都回傳 Promise）resolve(token)→sub、award(sub, win)、use(sub, id)、grant(sub, id)
   */
  constructor(code, onEmpty, opts) {
    this.code = code;
    this.onEmpty = onEmpty || (() => {});
    this.onRecord = (opts && opts.onRecord) || null;
    this.account = (opts && opts.account) || null;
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
      members: this.members.map((x) => ({ name: x.name, avatar: x.avatar, host: x.id === this.hostId, connected: !!x.ws, seat: x.seat })),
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
    const text = typeof raw === 'string' ? raw : String(raw);
    if (text.length > 16384) return; // Node 版 ws 已有 maxPayload；Workers 版沒有，這裡統一擋
    // 每條連線整體限流（10 秒 100 則）：避免用 hello 等小訊息換來大量廣播
    this.sockRate = this.sockRate || new WeakMap();
    const sr = this.sockRate.get(ws) || {};
    this.sockRate.set(ws, sr);
    if (!allowRate(sr, 'all', 100, 10000)) return;
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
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
      case 'item': // 道具：加時卡（庫存在伺服器，先確認能用再扣）
        if (msg.item === 'time' && this.table && m.seat != null) this.useTime(m, ws);
        break;
      case 'fx': { // 互動特效：扣掉道具後廣播給房間裡所有人
        if (!FX_ITEMS.includes(msg.item) || m.seat == null) return;
        if (!this.account || !m.sub) return err('登入 Google 帳號後才能使用道具');
        const now = Date.now();
        if (m.lastFx && now - m.lastFx < 700) return;
        m.lastFx = now;
        this.useFx(m, ws, msg.item);
        break;
      }
      case 'chat': {
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
        if (!text) return;
        if (!allowRate(m, 'chat', 5, 10000)) return err('訊息傳太快了，請稍等一下');
        for (const x of this.members) send(x.ws, { t: 'chat', name: m.name, avatar: m.avatar, seat: m.seat, mine: x === m, ts: Date.now(), text });
        break;
      }
      case 'rtc': { // 視訊握手（WebRTC offer／answer／ICE／鏡頭狀態）：只轉給指定座位的真人，影像本身不經過伺服器
        if (!this.table || m.seat == null || !msg.d || typeof msg.d !== 'object') return;
        const to = this.members.find((x) => x !== m && x.ws && x.seat === msg.to);
        if (!to) return;
        if (JSON.stringify(msg.d).length > 12000) return;
        if (!allowRate(m, 'rtc', 300, 10000)) return; // 握手時 ICE 候選會一次來一批，上限放寬
        send(to.ws, { t: 'rtc', from: m.seat, d: msg.d });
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

  async useFx(m, ws, item) {
    let r;
    try { r = await this.account.use(m.sub, item); } catch (e) { r = null; }
    if (this.closed) return;
    if (!r || !r.ok) { send(ws, { t: 'error', msg: '道具不足' }); if (r && r.wallet) send(ws, { t: 'wallet', wallet: r.wallet }); return; }
    send(ws, { t: 'wallet', wallet: r.wallet });
    for (const x of this.members) send(x.ws, { t: 'fx', item, from: m.seat });
  }

  async useTime(m, ws) {
    const fail = (wallet) => send(ws, { t: 'itemResult', item: 'time', ok: false, wallet });
    if (!this.account || !m.sub) { send(ws, { t: 'error', msg: '登入 Google 帳號後才能使用道具' }); return; }
    if (!this.table.canExtendTime(m.seat)) { fail(); return; }
    let r;
    try { r = await this.account.use(m.sub, 'time'); } catch (e) { r = null; }
    if (!r || !r.ok) { fail(r && r.wallet); return; }
    // 扣完道具後牌局可能已經往下走：加不上就退還
    if (!this.closed && this.table && this.table.extendTime(m.seat, 15000)) { send(ws, { t: 'itemResult', item: 'time', ok: true, wallet: r.wallet }); return; }
    let back = null;
    try { back = await this.account.grant(m.sub, 'time'); } catch (e) { /* ignore */ }
    fail(back && back.wallet);
  }

  /** 每局結束：發金幣給在線上的登入玩家；贏家持有煙火就自動施放 */
  async rewardHand(records) {
    if (!this.account) return;
    for (const r of records) {
      const m = this.members.find((x) => x.seat === r.seat && x.ws && x.sub);
      if (!m) continue;
      const ws = m.ws;
      try {
        const a = await this.account.award(m.sub, r.win);
        send(ws, { t: 'wallet', wallet: a.wallet, gain: a.gain, win: r.win });
        if (r.win && a.wallet.items.firework > 0) {
          const u = await this.account.use(m.sub, 'firework');
          if (u && u.ok) {
            send(ws, { t: 'wallet', wallet: u.wallet });
            for (const x of this.members) send(x.ws, { t: 'fx', item: 'firework', from: m.seat });
          }
        }
      } catch (e) { /* 錢包失敗不影響遊戲 */ }
    }
  }

  /** 用登入憑證查出帳號（不把憑證留在房間裡） */
  async bindAccount(m, token) {
    if (!this.account || typeof token !== 'string' || !token) { m.sub = null; return; }
    let sub = null;
    try { sub = await this.account.resolve(token); } catch (e) { sub = null; }
    m.sub = sub || null;
  }

  hello(ws, msg) {
    const id = String(msg.id || '').slice(0, 40);
    if (!id) { send(ws, { t: 'lobby' }); return; }
    const name = cleanName(msg.name);
    const avatar = Table.validAvatar(msg.avatar) ? msg.avatar : null;
    let m = this.members.find((x) => x.id === id);
    if (m) {
      // 斷線重連 / 重新整理
      if (m.ws && m.ws !== ws) {
        const old = m.ws;
        this.socks.delete(old);
        try { old.close(4000, 'replaced'); } catch (e) { /* ignore */ }
      }
      m.ws = ws;
      this.bindAccount(m, msg.token);
      if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
      this.socks.set(ws, id);
      if (!this.table && avatar) m.avatar = avatar;
      if (this.table && m.seat != null) this.table.setAI(m.seat, false, m.name);
      this.reassignHost();
      this.broadcastRoom();
      this.broadcastState();
      return;
    }
    if (this.table) { send(ws, { t: 'error', msg: '這個房間已經開始遊戲了' }); send(ws, { t: 'lobby' }); return; }
    if (this.members.length >= 4) { send(ws, { t: 'error', msg: '房間已滿（最多 4 人）' }); send(ws, { t: 'lobby' }); return; }
    m = { id, name, avatar, ws, seat: null, sub: null };
    this.members.push(m);
    this.bindAccount(m, msg.token);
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
    if (!this.table) {
      // 還沒開局：先保留位置等重連（重新整理很快就回來），太久沒回來就移出房間
      clearTimeout(m.dropTimer);
      m.dropTimer = setTimeout(() => {
        m.dropTimer = null;
        if (!m.ws && !this.table && !this.closed && this.members.includes(m)) this.leave(m);
      }, LOBBY_GRACE);
    }
    this.reassignHost();
    this.broadcastRoom();
  }

  leave(m) {
    if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
    this.members = this.members.filter((x) => x !== m);
    if (m.ws) this.socks.delete(m.ws);
    if (this.table && m.seat != null) this.table.setAI(m.seat, true, `${m.name}(電腦)`, true);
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
    // 沒選角色或撞角色的真人，自動換一隻
    const used = [];
    humans.forEach((m) => {
      if (!m.avatar || used.includes(m.avatar)) m.avatar = Table.pickAvatars(used, 1)[0];
      used.push(m.avatar);
    });
    humans.forEach((m, i) => { m.seat = i; players.push({ name: m.name, avatar: m.avatar, ai: false }); });
    const aiCats = Table.pickAvatars(used, 4 - players.length);
    let k = 0;
    while (players.length < 4) players.push({ name: `${AI_NAMES[k]}(電腦)`, avatar: aiCats[k++], ai: true });
    this.table = new Table({
      players, aiDelay: 700, claimHold: 350, aiLevel: this.aiLevel, turnTimeout: TURN_TIMEOUT, claimTimeout: CLAIM_TIMEOUT, endTimeout: END_TIMEOUT,
      introDelay: { first: 4800, next: 2000 },
      onUpdate: () => this.broadcastState(),
      onHandEnd: (records) => {
        if (this.onRecord) this.onRecord(records, this.aiLevel);
        this.rewardHand(records);
      },
    });
    humans.forEach((m) => {
      if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
      // 開局時已經斷線的人：由電腦代打，並標成離線（重連時 hello 會換回真人）
      if (!m.ws) { const seat = this.table.seats[m.seat]; seat.ai = true; seat.connected = false; }
    });
    this.broadcastRoom();
    this.table.startHand();
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    for (const m of this.members) if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
    if (this.table) this.table.destroy();
    this.table = null;
    this.onEmpty();
  }
}

module.exports = Room;
