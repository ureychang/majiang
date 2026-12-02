// 帳號與錢包：帳號＋密碼註冊登入，金幣和道具存在伺服器（瀏覽器改不到）。
// Node 伺服器（server.js，記憶體）與 Cloudflare 的 StatsDO（SQLite）共用這裡的邏輯，只有儲存層不同。
// 密碼用 PBKDF2 加鹽雜湊後才存；沒有 Email，忘記密碼時用註冊時給的救援碼重設。
const Shop = require('../public/shared/shop');
const { RateLimiter } = require('./stats');

const SESSION_MS = 30 * 24 * 3600 * 1000; // 登入狀態保留 30 天
const PBKDF2_ITER = 100000; // Cloudflare Workers 的上限就是 10 萬次
const FAIL_LIMIT = 5; // 同一帳號連續打錯 5 次密碼…
const LOCK_MS = 15 * 60 * 1000; // …鎖 15 分鐘
const NAME_RE = /^[\p{L}\p{N}_]{3,16}$/u; // 帳號：3～16 個字，中英文、數字、底線
// 管理員（依帳號名稱認定，改密碼不影響）：可以刪除其他帳號；管理員帳號本身不能被刪除
const ADMINS = ['ureychang'];
const isAdmin = (sub) => ADMINS.includes(sub);

const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();

function bytesB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256Hex(text) {
  const h = new Uint8Array(await subtle().digest('SHA-256', enc.encode(text)));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
function newToken() {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  return bytesB64url(b);
}

const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
async function pbkdf2(password, saltHex, iter = PBKDF2_ITER) {
  const key = await subtle().importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return toHex(new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256)));
}
function randomHex(n) { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return toHex(b); }
/** 比對兩個雜湊：花的時間和內容無關，避免從回應時間猜出密碼 */
function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function hashPassword(password) {
  const salt = randomHex(16);
  return { salt, iter: PBKDF2_ITER, hash: await pbkdf2(password, salt) };
}
// 救援碼：16 個字（去掉容易看錯的 0 O 1 I），分 4 段；約 80 位元的亂度，用 SHA-256 存
const RC_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRecovery() {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  const raw = Array.from(b, (x) => RC_CHARS[x % RC_CHARS.length]).join('');
  return raw.match(/.{4}/g).join('-');
}
const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** 帳號比對不分大小寫、全半形（ＡＢＣ＝abc） */
const nameKey = (n) => String(n || '').normalize('NFKC').trim().toLowerCase();
const cleanUsername = (n) => String(n || '').normalize('NFKC').trim();
function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 6) return '密碼至少要 6 個字';
  if (p.length > 64) return '密碼最多 64 個字';
  return null;
}

const num = (v) => Math.max(0, Math.floor(Number(v)) || 0);

function newUser(sub, now) {
  return { sub, coins: Shop.START.coins, items: { ...Shop.START.items }, created: now };
}
const DUMMY_SALT = '00'.repeat(16);
const publicWallet = (u) => ({ coins: u.coins, items: { ...u.items } });

/** 記憶體儲存（Node 版；重開伺服器就清空，和戰績一樣） */
class MemoryAccountStore {
  constructor() { this.users = new Map(); this.sessions = new Map(); }
  getUser(sub) { const u = this.users.get(sub); return u ? JSON.parse(JSON.stringify(u)) : null; }
  putUser(u) { this.users.set(u.sub, JSON.parse(JSON.stringify(u))); }
  delUser(sub) { this.users.delete(sub); }
  listUsers() { return [...this.users.values()].map((u) => JSON.parse(JSON.stringify(u))); }
  getSession(hash) { return this.sessions.get(hash) || null; }
  putSession(hash, sub, exp) {
    this.sessions.set(hash, { sub, exp });
    if (this.sessions.size > 50000) { const now = Date.now(); for (const [k, v] of this.sessions) if (v.exp < now) this.sessions.delete(k); }
  }
  delSession(hash) { this.sessions.delete(hash); }
  /** 登出這個帳號的所有裝置（改密碼時用） */
  delSessionsOf(sub) { for (const [k, v] of this.sessions) if (v.sub === sub) this.sessions.delete(k); }
  /** 管理操作紀錄 */
  addLog(entry) { this.logs = this.logs || []; this.logs.unshift(entry); this.logs.length = Math.min(this.logs.length, 500); }
  listLogs(limit) { return (this.logs || []).slice(0, limit); }
}

// 逃跑紀錄：24 小時內中途離開 3 次起要冷卻，第 3 次 5 分鐘、之後每次加倍，最多 4 小時
const STRIKE_WINDOW = 24 * 3600 * 1000;
const STRIKE_FREE = 2;
const BAN_BASE = 5 * 60 * 1000;
const BAN_MAX = 4 * 3600 * 1000;

class Accounts {
  /**
   * @param store 儲存層：getUser / putUser / delUser / listUsers / getSession / putSession / delSession / delSessionsOf / addLog / listLogs（都是同步的）
   * @param {{ now?: () => number, onDelete?: (sub: string) => void }} opts  onDelete：帳號刪除時一併刪掉戰績
   */
  constructor(store, opts = {}) {
    this.store = store;
    this.now = opts.now || (() => Date.now());
    this.onDelete = opts.onDelete || null;
    // 管理員帳號名稱能不能用註冊的方式建立（預設不行；Node 版只允許本機連線建立，正式站的管理員帳號早已存在）
    this.adminRegister = opts.adminRegister || (() => false);
    this.loginLimit = new RateLimiter({ minGap: 500, perHour: 60 }); // 登入、重設：每個 IP
    this.registerLimit = new RateLimiter({ minGap: 5000, perHour: 10 }); // 註冊：每個 IP
  }

  /** 已註冊的帳號（sub 是正規化後的帳號名稱）；找不到就丟錯 */
  user(sub) {
    const u = this.store.getUser(sub);
    if (!u) throw new Error('no user');
    return u;
  }

  async startSession(u, extra) {
    const token = newToken();
    this.store.putSession(await sha256Hex(token), u.sub, this.now() + SESSION_MS);
    return { status: 200, body: { ok: true, token, username: u.username, wallet: publicWallet(u), admin: isAdmin(u.sub), ...extra } };
  }

  async register(username, password, ip) {
    const name = cleanUsername(username);
    if (!NAME_RE.test(name)) return { status: 400, body: { error: '帳號要 3～16 個字，只能用中英文、數字和底線' } };
    const pe = checkPassword(password);
    if (pe) return { status: 400, body: { error: pe } };
    const sub = nameKey(name);
    // 先限流再查重複：不然可以不受限制地查哪些帳號名稱存在
    if (!this.registerLimit.allow(ip || '?')) return { status: 429, body: { error: '註冊太頻繁，請稍後再試' } };
    if (this.store.getUser(sub)) return { status: 409, body: { error: '這個帳號已經有人用了，換一個吧' } };
    if (isAdmin(sub) && !this.adminRegister(ip)) return { status: 409, body: { error: '這個帳號已經有人用了，換一個吧' } };
    const recovery = newRecovery();
    const u = newUser(sub, this.now());
    u.username = name;
    u.pw = await hashPassword(password);
    u.rc = await sha256Hex(normRecovery(recovery));
    u.fails = 0; u.lockUntil = 0;
    if (this.store.getUser(sub)) return { status: 409, body: { error: '這個帳號已經有人用了，換一個吧' } }; // 雜湊期間被搶先註冊
    this.store.putUser(u);
    return this.startSession(u, { recovery });
  }

  async login(username, password, ip) {
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '嘗試太頻繁，請稍後再試' } };
    const u = this.store.getUser(nameKey(username));
    if (!u) { await pbkdf2(typeof password === 'string' ? password.slice(0, 64) : '', DUMMY_SALT); return { status: 401, body: { error: '帳號或密碼錯誤' } }; } // 一樣花時間：不透露帳號存不存在
    const bad = await this.verify(u, password, '帳號或密碼錯誤');
    if (bad) return bad;
    return this.startSession(u);
  }

  /** 檢查密碼（含連續打錯鎖定）；正確回傳 null，錯誤回傳要給前端的 { status, body } */
  async verify(u, password, wrongMsg, wrongStatus = 401) {
    if (typeof password !== 'string' || password.length > 64) password = '';
    const now = this.now();
    if (u.lockUntil > now) return { status: 429, body: { error: `密碼錯太多次，請 ${Math.ceil((u.lockUntil - now) / 60000)} 分鐘後再試，或用救援碼重設密碼` } };
    const ok = sameHash(await pbkdf2(password, u.pw.salt, u.pw.iter), u.pw.hash);
    // 算雜湊時其他請求可能改過這個帳號（發金幣、別的登入嘗試）：重新讀一次再只改要改的欄位
    const cur = this.store.getUser(u.sub);
    if (!cur) return { status: wrongStatus, body: { error: wrongMsg } };
    if (!ok) {
      cur.fails = (cur.fails || 0) + 1;
      if (cur.fails >= FAIL_LIMIT) { cur.fails = 0; cur.lockUntil = now + LOCK_MS; }
      this.store.putUser(cur);
      return { status: wrongStatus, body: { error: wrongMsg } };
    }
    if (cur.fails || cur.lockUntil) { cur.fails = 0; cur.lockUntil = 0; this.store.putUser(cur); }
    return null;
  }

  /** 非同步處理（算雜湊）之後寫回：重新讀出帳號，只改指定欄位，不蓋掉期間別人改的金幣、道具 */
  patchUser(sub, fields) {
    const u = this.user(sub);
    Object.assign(u, fields);
    this.store.putUser(u);
    return u;
  }

  /** 登入中改密碼：要先輸入目前的密碼；改完其他裝置全部登出，這台換一個新的登入憑證 */
  async changePassword(sub, oldPassword, password, ip) {
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '嘗試太頻繁，請稍後再試' } };
    const pe = checkPassword(password);
    if (pe) return { status: 400, body: { error: pe } };
    const u = this.user(sub);
    const bad = await this.verify(u, oldPassword, '目前的密碼不對', 403); // 403：已登入但密碼錯，前端不會當成被登出
    if (bad) return bad;
    const pw = await hashPassword(password);
    const cur = this.patchUser(sub, { pw });
    this.store.delSessionsOf(sub);
    return this.startSession(cur);
  }

  /** 登入中重新產生救援碼：要先輸入目前的密碼；舊的救援碼立刻失效 */
  async newRecoveryCode(sub, password, ip) {
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '嘗試太頻繁，請稍後再試' } };
    const u = this.user(sub);
    const bad = await this.verify(u, password, '目前的密碼不對', 403);
    if (bad) return bad;
    const recovery = newRecovery();
    this.patchUser(sub, { rc: await sha256Hex(normRecovery(recovery)) });
    return { status: 200, body: { ok: true, recovery } };
  }

  /** 忘記密碼：用救援碼設新密碼；救援碼用過就換一組新的 */
  async reset(username, recovery, password, ip) {
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '嘗試太頻繁，請稍後再試' } };
    const pe = checkPassword(password);
    if (pe) return { status: 400, body: { error: pe } };
    const u = this.store.getUser(nameKey(username));
    const rc = await sha256Hex(normRecovery(recovery));
    if (!u || !sameHash(rc, u.rc)) return { status: 401, body: { error: '帳號或救援碼錯誤' } };
    const next = newRecovery();
    const pw = await hashPassword(password);
    const rcNext = await sha256Hex(normRecovery(next));
    const cur = this.patchUser(u.sub, { pw, rc: rcNext, fails: 0, lockUntil: 0 });
    return this.startSession(cur, { recovery: next });
  }

  /** 刪除帳號：要目前的密碼；帳號、金幣、道具、戰績和所有裝置的登入一起刪掉，無法復原。之後這個帳號名稱可以重新註冊 */
  async deleteAccount(sub, password, ip) {
    if (isAdmin(sub)) return { status: 403, body: { error: '管理員帳號不能刪除' } };
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '嘗試太頻繁，請稍後再試' } };
    const u = this.user(sub);
    const bad = await this.verify(u, password, '目前的密碼不對', 403);
    if (bad) return bad;
    this.removeUser(sub);
    return { status: 200, body: { ok: true } };
  }

  /** 真的刪掉一個帳號：登入、帳號資料、戰績 */
  removeUser(sub) {
    this.store.delSessionsOf(sub);
    this.store.delUser(sub);
    if (this.onDelete) { try { this.onDelete(sub); } catch (e) { /* 戰績刪不掉不影響帳號刪除 */ } }
  }

  /** 管理員：帳號列表（新註冊的在前） */
  adminUsers(adminSub) {
    if (!isAdmin(adminSub)) return { status: 403, body: { error: '只有管理員可以使用' } };
    const users = this.store.listUsers()
      .map((u) => { const b = this.banInfo(u.sub, u); return { username: u.username, coins: u.coins, created: u.created || 0, admin: isAdmin(u.sub), strikes: b.strikes, banUntil: b.banned ? b.until : 0 }; })
      .sort((a, b) => b.created - a.created);
    return { status: 200, body: { ok: true, users } };
  }

  /** 管理員：刪除別人的帳號（管理員帳號不能刪） */
  adminDelete(adminSub, username) {
    if (!isAdmin(adminSub)) return { status: 403, body: { error: '只有管理員可以使用' } };
    const sub = nameKey(username);
    if (isAdmin(sub)) return { status: 403, body: { error: '管理員帳號不能刪除' } };
    const u = this.store.getUser(sub);
    if (!u) return { status: 404, body: { error: '找不到這個帳號' } };
    this.removeUser(sub);
    this.log(adminSub, 'delete', u.username);
    return { status: 200, body: { ok: true } };
  }

  /** 管理員：清掉某帳號的逃跑紀錄（解除冷卻） */
  adminUnban(adminSub, username) {
    if (!isAdmin(adminSub)) return { status: 403, body: { error: '只有管理員可以使用' } };
    const u = this.store.getUser(nameKey(username));
    if (!u) return { status: 404, body: { error: '找不到這個帳號' } };
    u.strikes = [];
    this.store.putUser(u);
    this.log(adminSub, 'unban', u.username);
    return { status: 200, body: { ok: true } };
  }

  /** 管理員：最近的管理操作紀錄 */
  adminLog(adminSub) {
    if (!isAdmin(adminSub)) return { status: 403, body: { error: '只有管理員可以使用' } };
    return { status: 200, body: { ok: true, logs: this.store.listLogs ? this.store.listLogs(100) : [] } };
  }

  log(admin, action, target) {
    if (this.store.addLog) this.store.addLog({ ts: this.now(), admin: this.username(admin) || admin, action, target: String(target || '') });
  }

  /** 逃跑紀錄：記一次中途離開，回傳目前的冷卻狀態 */
  strike(sub) {
    const u = this.store.getUser(sub);
    if (!u) return null;
    const now = this.now();
    u.strikes = (u.strikes || []).filter((t) => now - t < STRIKE_WINDOW).concat(now).slice(-20);
    this.store.putUser(u);
    return this.banInfo(sub);
  }

  /** 冷卻狀態：{ banned, until, strikes }（strikes 是 24 小時內的次數） */
  banInfo(sub, user) {
    const u = user || this.store.getUser(sub);
    const now = this.now();
    const list = ((u && u.strikes) || []).filter((t) => now - t < STRIKE_WINDOW);
    if (list.length <= STRIKE_FREE) return { banned: false, until: 0, strikes: list.length };
    const until = list[list.length - 1] + Math.min(BAN_MAX, BAN_BASE * 2 ** (list.length - STRIKE_FREE - 1));
    return { banned: until > now, until, strikes: list.length };
  }

  /** 登入憑證 → 帳號 sub；無效或過期回傳 null */
  async session(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const hash = await sha256Hex(token);
    const s = this.store.getSession(hash);
    if (!s) return null;
    if (s.exp < this.now()) { this.store.delSession(hash); return null; }
    return s.sub;
  }

  async logout(token) {
    if (typeof token === 'string' && token.length <= 100) this.store.delSession(await sha256Hex(token));
  }

  wallet(sub) { return publicWallet(this.user(sub)); }
  username(sub) { return this.user(sub).username; }

  buy(sub, id, qty) {
    const price = Shop.PRICES[id];
    qty = Math.floor(Number(qty));
    if (!price || !Number.isFinite(qty) || qty < 1 || qty > Shop.MAX_QTY) return { ok: false, error: '無法購買' };
    const u = this.user(sub);
    const cost = price * qty;
    if (u.coins < cost) return { ok: false, error: `金幣不足（需要 ${cost}，持有 ${u.coins}）`, wallet: publicWallet(u) };
    u.coins -= cost;
    u.items[id] = num(u.items[id]) + qty;
    this.store.putUser(u);
    return { ok: true, wallet: publicWallet(u) };
  }

  /** 用掉一個道具；沒有就失敗 */
  use(sub, id) {
    if (!Shop.ITEM_IDS.includes(id)) return { ok: false, error: '沒有這個道具' };
    const u = this.user(sub);
    if (num(u.items[id]) < 1) return { ok: false, error: '道具不足', wallet: publicWallet(u) };
    u.items[id] = num(u.items[id]) - 1;
    this.store.putUser(u);
    return { ok: true, wallet: publicWallet(u) };
  }

  /** 退還一個道具（扣了道具但效果沒發生時用） */
  grant(sub, id) {
    if (!Shop.ITEM_IDS.includes(id)) return { ok: false };
    const u = this.user(sub);
    u.items[id] = num(u.items[id]) + 1;
    this.store.putUser(u);
    return { ok: true, wallet: publicWallet(u) };
  }

  /** 每局結束（只有好友對戰會呼叫，牌局在伺服器上打）：伺服器自己知道輸贏，直接發 */
  award(sub, win) {
    const u = this.user(sub);
    const gain = Shop.COIN_PER_HAND + (win ? Shop.COIN_PER_WIN : 0);
    u.coins += gain;
    this.store.putUser(u);
    return { ok: true, gain, wallet: publicWallet(u) };
  }
}

const bearer = (auth) => { const m = /^Bearer (\S+)$/.exec(auth || ''); return m ? m[1] : null; };
const parse = (text) => { try { const b = JSON.parse(text || '{}'); return b && typeof b === 'object' ? b : {}; } catch (e) { return {}; } };

/**
 * 帳號相關的 HTTP API（Node 與 Worker 共用）。
 * 回傳 { status, body }；不是帳號 API 的路徑回傳 null。
 */
async function handleAccountApi(accounts, { method, path, auth, body, ip }) {
  if (method === 'POST' && (path === '/api/register' || path === '/api/login' || path === '/api/reset')) {
    const b = parse(body);
    if (path === '/api/register') return accounts.register(b.username, b.password, ip);
    if (path === '/api/login') return accounts.login(b.username, b.password, ip);
    return accounts.reset(b.username, b.recovery, b.password, ip);
  }
  if (path === '/api/logout' && method === 'POST') { await accounts.logout(bearer(auth)); return { status: 200, body: { ok: true } }; }
  const routes = { '/api/wallet': 'GET', '/api/buy': 'POST', '/api/use': 'POST', '/api/password': 'POST', '/api/recovery': 'POST', '/api/delete-account': 'POST', '/api/admin/users': 'GET', '/api/admin/delete': 'POST', '/api/admin/unban': 'POST', '/api/admin/log': 'GET' };
  if (routes[path] !== method) return null;
  const sub = await accounts.session(bearer(auth));
  if (!sub || !accounts.store.getUser(sub)) return { status: 401, body: { error: '請先登入' } };
  const b = parse(body);
  if (path === '/api/password') return accounts.changePassword(sub, b.old, b.password, ip);
  if (path === '/api/recovery') return accounts.newRecoveryCode(sub, b.password, ip);
  if (path === '/api/delete-account') return accounts.deleteAccount(sub, b.password, ip);
  if (path === '/api/admin/users') return accounts.adminUsers(sub);
  if (path === '/api/admin/delete') return accounts.adminDelete(sub, b.username);
  if (path === '/api/admin/unban') return accounts.adminUnban(sub, b.username);
  if (path === '/api/admin/log') return accounts.adminLog(sub);
  let r;
  if (path === '/api/wallet') r = { ok: true, username: accounts.username(sub), wallet: accounts.wallet(sub), admin: isAdmin(sub) };
  else if (path === '/api/buy') r = accounts.buy(sub, b.id, b.qty);
  else r = accounts.use(sub, b.id);
  return { status: r.ok ? 200 : 400, body: r };
}

const ACCOUNT_PATHS = ['/api/register', '/api/login', '/api/reset', '/api/logout', '/api/wallet', '/api/buy', '/api/use', '/api/password', '/api/recovery', '/api/delete-account', '/api/admin/users', '/api/admin/delete', '/api/admin/unban', '/api/admin/log'];

module.exports = { ACCOUNT_PATHS, ADMINS, Accounts, MemoryAccountStore, handleAccountApi, sha256Hex, bearer };
