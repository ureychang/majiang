// 一個房間的邏輯：成員、房主、開局、轉發動作、斷線重連。
// Node 伺服器（server.js）與 Cloudflare Durable Object（worker/index.js）共用。
const Table = require('../public/shared/table');
const { cleanName, placements } = require('./stats');

const Shop = require('../public/shared/shop');

const FX_ITEMS = Shop.FX_ITEMS; // 煙火不在這裡：胡牌時由伺服器自動施放
const TURN_TIMEOUT = 25000;
const CLAIM_TIMEOUT = 12000;
const END_TIMEOUT = 20000; // 結算畫面最多停 20 秒就自動開下一局
const LOBBY_GRACE = 60000; // 開局前斷線超過 60 秒就移出房間，空出位置
const IDLE_MS = 10 * 60 * 1000; // 房間裡 10 分鐘沒有任何真人操作（掛網、分頁丟在背景）：關房送回大廳，不讓連線一直佔著伺服器
const ABANDON_MS = 120000; // 開局後所有真人都斷線超過 2 分鐘：收掉房間（不讓 4 隻電腦一直打下去）
const OFFLINE_STRIKE_MS = 60000; // 牌局中斷線超過 1 分鐘、一局打完還沒回來：記一次逃跑
// 聊天洗版：30 秒內重複同一句、或傳太快都算一次違規；60 秒內違規 3 次禁言 60 秒
const CHAT_REPEAT_MS = 30000;
const CHAT_MUTE_MS = 60000;
const CHAT_RATE = 5, CHAT_RATE_MS = 10000; // 10 秒最多 5 則
const CHAT_STRIKES = 3, CHAT_STRIKE_MS = 60000; // 60 秒內違規 3 次就禁言
const CHAT_RUN = 6; // 同一個字連打只留 6 個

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
   * @param {{ onRecord?: (records: object[], level: string, mode: string) => void, onRating?: (list: object[], level: string) => void, account?: object }} [opts]
   *   onRecord：每局結束時登入玩家的成績（records 帶 sub 與帳號名稱）
   *   onRating：打完一整圈時，有登入、整圈自己打完的人的名次積分 [{ sub, name, place, points }]
   *   account：伺服器錢包（都回傳 Promise）resolve(token)→{ sub, username }、award(sub, win, level)、use(sub, id)、grant(sub, id)、
   *     strike(sub)→冷卻狀態（記一次逃跑）、ban(sub)→{ banned, until }
   */
  constructor(code, onEmpty, opts) {
    this.code = code;
    this.onEmpty = onEmpty || (() => {});
    this.onRecord = (opts && opts.onRecord) || null;
    this.onRating = (opts && opts.onRating) || null;
    this.account = (opts && opts.account) || null;
    this.members = []; // { id, name, ws, seat, sub, username }
    this.hostId = null;
    this.table = null;
    this.aiLevel = 'normal';
    this.rateLevel = 'normal';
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
    if (msg.t === 'hello') { this.hello(ws, msg); this.touch(); return; }

    const id = this.socks.get(ws);
    const m = id && this.members.find((x) => x.id === id);
    if (!m) return;
    this.touch(); // 心跳（ping）不算操作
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
        // aid：這次操作的編號（網路重送時同一個編號只處理一次）；seq：玩家點的那個畫面的序號
        const aid = typeof msg.aid === 'string' ? msg.aid.slice(0, 40) : null;
        const ack = (o) => send(ws, { t: 'ack', aid, ...o });
        if (aid) {
          m.aids = m.aids || [];
          const old = m.aids.find((x) => x.aid === aid);
          if (old) return ack({ ...old.r, dup: true });
        }
        const remember = (r) => { if (aid) { m.aids.push({ aid, r }); if (m.aids.length > 30) m.aids.shift(); } return r; };
        if (msg.seq != null && String(msg.seq) !== this.table.stateSeq()) {
          // 畫面已經過期（別人先動了、或斷線時排隊的操作）：不執行，補送最新畫面
          ack(remember({ ok: false, stale: true, seq: this.table.stateSeq() }));
          send(ws, { t: 'state', view: this.table.view(m.seat) });
          return;
        }
        const r = this.table.handleAction(m.seat, msg.action);
        if (aid) ack(remember(r.ok ? { ok: true, seq: this.table.stateSeq() } : { ok: false, error: r.error }));
        else if (!r.ok) err(r.error);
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
        if (!this.account || !m.sub) return err('登入帳號後才能使用道具');
        const now = Date.now();
        if (m.lastFx && now - m.lastFx < 700) return;
        m.lastFx = now;
        this.useFx(m, ws, msg.item);
        break;
      }
      case 'chat': {
        // 同一個字連打很多次只留 CHAT_RUN 個
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').replace(new RegExp(`(.)\\1{${CHAT_RUN},}`, 'gu'), (x, c) => c.repeat(CHAT_RUN)).trim().slice(0, 80);
        if (!text) return;
        const why = this.chatCheck(m, text);
        if (why) return err(why);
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
        if (this.midHand() && m.seat != null) this.strike(m);
        this.leave(m);
        send(ws, { t: 'lobby' });
        break;
      default:
        break;
    }
  }

  /** 聊天洗版檢查：可以發言回傳 null，不行回傳原因 */
  chatCheck(m, text) {
    const now = Date.now();
    if (m.muteUntil > now) return `發言太頻繁，${Math.ceil((m.muteUntil - now) / 1000)} 秒後才能再聊天`;
    const hist = (m.chatHist || []).filter((x) => now - x.ts < CHAT_REPEAT_MS);
    let why = null;
    if (hist.some((x) => x.text === text)) why = '請不要重複傳同樣的訊息';
    else if (!allowRate(m, 'chat', CHAT_RATE, CHAT_RATE_MS)) why = '訊息傳太快了，請稍等一下';
    if (why) {
      m.chatBad = (m.chatBad || []).filter((t) => now - t < CHAT_STRIKE_MS).concat(now);
      if (m.chatBad.length >= CHAT_STRIKES) { m.chatBad = []; m.muteUntil = now + CHAT_MUTE_MS; return `洗版太多次，禁言 ${CHAT_MUTE_MS / 1000} 秒`; }
      return why;
    }
    hist.push({ text, ts: now });
    m.chatHist = hist.slice(-20); // 30 秒內最多能發 15 則：保留夠多才擋得住輪流洗版
    return null;
  }

  /** 記一次逃跑（中途離開或斷線太久）；每段離線只記一次 */
  strike(m) {
    if (!this.account || !this.account.strike || !m.sub || m.struck) return;
    m.struck = true;
    Promise.resolve(this.account.strike(m.sub)).catch(() => {});
  }

  /** 牌局進行中（還沒結算）才算中途離開 */
  midHand() {
    return !!(this.table && this.table.game && this.table.game.phase === 'play');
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
    if (!this.account || !m.sub) { send(ws, { t: 'error', msg: '登入帳號後才能使用道具' }); return; }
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

  /** 這一局真的由本人打（在線上、有登入、沒被電腦代打）的成績，帶上帳號 */
  accountRecords(records) {
    const out = [];
    for (const r of records) {
      const m = this.members.find((x) => x.seat === r.seat && x.ws && x.sub);
      const st = this.table && this.table.seats[r.seat];
      if (!m || !st || st.ai || (this.handAi && this.handAi.has(r.seat))) continue;
      out.push({ ...r, sub: m.sub, name: m.username || m.name, member: m });
    }
    return out;
  }

  /** 每局結束：發金幣給在線上的登入玩家；贏家持有煙火就自動施放 */
  async rewardHand(list) {
    if (!this.account) return;
    for (const r of list) {
      const m = r.member;
      if (!m.ws) continue;
      const ws = m.ws;
      try {
        const a = await this.account.award(m.sub, r.win, this.rateLevel);
        // pts／level：這局記進戰績的得分（已依難度加權），讓玩家知道倍率
        send(ws, { t: 'wallet', wallet: a.wallet, gain: a.gain, win: r.win, pts: Math.round(r.delta * Shop.levelRate(this.rateLevel)), level: this.rateLevel });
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
  async bindAccount(m, token, isNew) {
    if (!this.account || typeof token !== 'string' || !token) { m.sub = null; m.username = null; return; }
    let a = null;
    try { a = await this.account.resolve(token); } catch (e) { a = null; }
    m.sub = (a && a.sub) || null;
    m.username = (a && a.username) || null;
    // 新加入房間：最近逃跑太多次、還在冷卻的帳號不能進房
    if (isNew && m.sub && this.account.ban && !this.table) {
      let b = null;
      try { b = await this.account.ban(m.sub); } catch (e) { b = null; }
      if (b && b.banned && !this.closed && this.members.includes(m) && !this.table) {
        const min = Math.max(1, Math.ceil((b.until - Date.now()) / 60000));
        const ws = m.ws;
        send(ws, { t: 'error', msg: `最近牌局中途離開太多次，請 ${min} 分鐘後再加入房間` });
        send(ws, { t: 'lobby' });
        this.leave(m);
        if (ws) { this.socks.delete(ws); try { ws.close(4003, 'cooldown'); } catch (e) { /* ignore */ } }
        return;
      }
    }
    // 登入的玩家在牌桌上顯示帳號名稱（和排行榜一致，別人也沒辦法用暱稱冒充）
    const name = m.username || m.nick || m.name;
    if (this.closed || !this.members.includes(m) || name === m.name) return;
    m.name = name;
    const seat = this.table && m.seat != null ? this.table.seats[m.seat] : null;
    if (seat && seat.human && !seat.ai) seat.name = name;
    this.broadcastRoom();
    this.broadcastState();
  }

  /** 有真人操作：重新計算閒置時間 */
  touch() {
    if (this.closed) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.idleClose(), IDLE_MS);
    if (this.idleTimer && this.idleTimer.unref) this.idleTimer.unref();
  }

  idleClose() {
    this.idleTimer = null;
    if (this.closed) return;
    for (const m of this.members) {
      send(m.ws, { t: 'error', msg: '太久沒有操作，房間已關閉' });
      send(m.ws, { t: 'lobby' });
      if (m.ws) { this.socks.delete(m.ws); try { m.ws.close(4001, 'idle'); } catch (e) { /* ignore */ } m.ws = null; }
    }
    this.destroy();
  }

  /** 開局後沒有任何真人在線：2 分鐘後收掉房間；有人回來就取消 */
  checkAbandon() {
    if (this.table && !this.closed && !this.hasConnected()) {
      if (!this.abandonTimer) this.abandonTimer = setTimeout(() => {
        this.abandonTimer = null;
        if (this.hasConnected()) return;
        if (this.midHand()) for (const m of this.members) if (m.seat != null) this.strike(m);
        this.destroy();
      }, ABANDON_MS);
    } else if (this.abandonTimer) { clearTimeout(this.abandonTimer); this.abandonTimer = null; }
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
      m.nick = name;
      this.bindAccount(m, msg.token);
      if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
      m.offAt = 0; m.struck = false;
      this.socks.set(ws, id);
      if (!this.table && avatar) m.avatar = avatar;
      if (this.table && m.seat != null) this.table.setAI(m.seat, false, m.name);
      this.checkAbandon();
      this.reassignHost();
      this.broadcastRoom();
      this.broadcastState();
      return;
    }
    if (this.table) { send(ws, { t: 'error', msg: '這個房間已經開始遊戲了' }); send(ws, { t: 'lobby' }); return; }
    if (this.members.length >= 4) { send(ws, { t: 'error', msg: '房間已滿（最多 4 人）' }); send(ws, { t: 'lobby' }); return; }
    m = { id, name, nick: name, avatar, ws, seat: null, sub: null };
    this.members.push(m);
    this.bindAccount(m, msg.token, true);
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
    m.offAt = Date.now();
    if (this.table && m.seat != null) { this.table.setAI(m.seat, true); this.markAi(m.seat); }
    this.checkAbandon();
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
    if (this.table && m.seat != null) { this.table.setAI(m.seat, true, `${m.name}(電腦)`, true); this.markAi(m.seat); }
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
    while (players.length < 4) { const a = aiCats[k++]; players.push({ name: `${Table.catName(a)}(電腦)`, avatar: a, ai: true }); }
    // 積分、金幣的難度加權：有電腦坐進來才看難度；四個真人同桌沒有電腦，照普通算（免得調成困難灌金幣）
    this.rateLevel = players.some((p) => p.ai) ? this.aiLevel : 'normal';
    this.table = new Table({
      players, aiDelay: 700, claimHold: 350, aiLevel: this.aiLevel, turnTimeout: TURN_TIMEOUT, claimTimeout: CLAIM_TIMEOUT, endTimeout: END_TIMEOUT,
      introDelay: { first: 4800, next: 2000 },
      onUpdate: () => this.broadcastState(),
      onMatchEnd: (r) => this.matchEnd(r),
      onHandEnd: (records) => {
        this.handEndChecks();
        const list = this.accountRecords(records);
        this.nextHandAi();
        // 記進戰績的得分依難度加權（簡單減半、困難加倍）；coins 是這局發給他的金幣（本人在線才發，跟 rewardHand 一致）
        if (this.onRecord && list.length) {
          const k = Shop.levelRate(this.rateLevel);
          this.onRecord(list.map(({ member: m, ...r }) => ({
            ...r, delta: Math.round(r.delta * k), coins: this.account && m.ws ? Shop.coinGain(this.rateLevel, r.win) : 0,
          })), this.rateLevel, 'online');
        }
        this.rewardHand(list);
      },
    });
    humans.forEach((m) => {
      if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
      // 開局時已經斷線的人：由電腦代打，並標成離線（重連時 hello 會換回真人）
      if (!m.ws) { const seat = this.table.seats[m.seat]; seat.ai = true; seat.connected = false; }
    });
    // 這一局被電腦代打過的座位（就算局中又連回來，這一局的戰績、金幣也不算）
    this.handAi = new Set();
    this.nextHandAi();
    // 名次積分：有登入、整圈自己打完的人才算（電腦、訪客、中途被代打的人不算）
    this.matchStart();
    this.broadcastRoom();
    this.table.startHand();
  }

  /** 這個座位被電腦代打了：這一局、這一圈都不算本人的成績 */
  markAi(seat) {
    if (this.handAi) this.handAi.add(seat);
    if (this.matchAi) this.matchAi.add(seat);
  }

  /** 換下一局：清掉代打紀錄，現在還是電腦代打的座位繼續算進去 */
  nextHandAi() {
    this.handAi = new Set();
    if (this.table) this.table.seats.forEach((st, seat) => { if (st.ai) this.handAi.add(seat); });
  }

  /** 一圈開始：記下每個座位的帳號，清掉代打紀錄 */
  matchStart() {
    this.matchSubs = [0, 1, 2, 3].map((seat) => { const m = this.members.find((x) => x.seat === seat); return (m && m.sub) || null; });
    this.matchAi = new Set(this.handAi || []);
  }

  /** 每局結束：斷線太久的人記逃跑；被電腦代打過的座位，這一圈不算名次積分 */
  handEndChecks() {
    const now = Date.now();
    for (const m of this.members) {
      if (m.seat == null) continue;
      if (!m.ws && m.offAt && now - m.offAt >= OFFLINE_STRIKE_MS) this.strike(m);
    }
    if (this.table) this.table.seats.forEach((st, seat) => { if (st.ai || !st.human) this.matchAi.add(seat); });
    if (this.handAi) for (const seat of this.handAi) this.matchAi.add(seat);
  }

  /** 打完一圈：有登入、整圈自己打完（沒烙跑、沒被代打）的人，依四家這圈得分排名次拿積分 */
  matchEnd({ scores }) {
    const subs = this.matchSubs || [], aiSeats = this.matchAi || new Set();
    this.matchStart();
    if (!this.table) return;
    const pl = placements(scores);
    const k = Shop.levelRate(this.rateLevel); // 名次積分也依難度加權
    const got = [];
    for (let seat = 0; seat < 4; seat++) {
      const m = this.members.find((x) => x.seat === seat && x.ws && x.sub);
      const st = this.table.seats[seat];
      if (!m || !subs[seat] || m.sub !== subs[seat] || aiSeats.has(seat) || !st || st.ai || !st.human) continue;
      got.push({ m, seat, row: { sub: m.sub, name: m.username || m.name, place: pl[seat].place, points: Math.round(pl[seat].points * k) } });
    }
    if (!got.length) return;
    if (this.onRating) { try { this.onRating(got.map((g) => g.row), this.rateLevel); } catch (e) { /* ignore */ } }
    got.forEach(({ m, row }) => send(m.ws, { t: 'match', place: row.place, points: row.points, scores }));
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    for (const m of this.members) if (m.dropTimer) { clearTimeout(m.dropTimer); m.dropTimer = null; }
    if (this.abandonTimer) { clearTimeout(this.abandonTimer); this.abandonTimer = null; }
    clearTimeout(this.idleTimer); this.idleTimer = null;
    if (this.table) this.table.destroy();
    this.table = null;
    this.onEmpty();
  }
}

module.exports = Room;
