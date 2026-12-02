// 帳號與錢包：帳號＋密碼註冊登入，金幣和道具存在伺服器（瀏覽器改不到）。
// Node 伺服器（server.js，記憶體）與 Cloudflare 的 StatsDO（SQLite）共用這裡的邏輯，只有儲存層不同。
// 密碼用 PBKDF2 加鹽雜湊後才存；沒有 Email，忘記密碼時用註冊時給的救援碼重設。
const Shop = require('../public/shared/shop');
const { RateLimiter } = require('./stats');

const SESSION_MS = 30 * 24 * 3600 * 1000; // 登入狀態保留 30 天
const SOLO_MIN_GAP = 25000; // 休閒場兩次領金幣至少隔 25 秒（一局正常要打好幾分鐘）
const SOLO_PER_DAY = 150; // 休閒場每天最多領 150 局
const SOLO_WINS_PER_DAY = 40; // 其中胡牌獎勵每天最多 40 次（單機成績由瀏覽器回報，無法驗證，只能限量）
const PBKDF2_ITER = 100000; // Cloudflare Workers 的上限就是 10 萬次
const FAIL_LIMIT = 5; // 同一帳號連續打錯 5 次密碼…
const LOCK_MS = 15 * 60 * 1000; // …鎖 15 分鐘
const NAME_RE = /^[\p{L}\p{N}_]{3,16}$/u; // 帳號：3～16 個字，中英文、數字、底線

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
const dayOf = (ts) => Math.floor((ts + 8 * 3600000) / 86400000); // 台灣時間的日期

function newUser(sub, now) {
  return { sub, coins: Shop.START.coins, items: { ...Shop.START.items }, solo: { day: 0, count: 0, wins: 0, last: 0 }, created: now };
}
const DUMMY_SALT = '00'.repeat(16);
const publicWallet = (u) => ({ coins: u.coins, items: { ...u.items } });

/** 記憶體儲存（Node 版；重開伺服器就清空，和戰績一樣） */
class MemoryAccountStore {
  constructor() { this.users = new Map(); this.sessions = new Map(); }
  getUser(sub) { const u = this.users.get(sub); return u ? JSON.parse(JSON.stringify(u)) : null; }
  putUser(u) { this.users.set(u.sub, JSON.parse(JSON.stringify(u))); }
  getSession(hash) { return this.sessions.get(hash) || null; }
  putSession(hash, sub, exp) {
    this.sessions.set(hash, { sub, exp });
    if (this.sessions.size > 50000) { const now = Date.now(); for (const [k, v] of this.sessions) if (v.exp < now) this.sessions.delete(k); }
  }
  delSession(hash) { this.sessions.delete(hash); }
}

class Accounts {
  /**
   * @param store 儲存層：getUser / putUser / getSession / putSession / delSession（都是同步的）
   * @param {{ now?: () => number }} opts
   */
  constructor(store, opts = {}) {
    this.store = store;
    this.now = opts.now || (() => Date.now());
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
    return { status: 200, body: { ok: true, token, username: u.username, wallet: publicWallet(u), ...extra } };
  }

  async register(username, password, ip) {
    const name = cleanUsername(username);
    if (!NAME_RE.test(name)) return { status: 400, body: { error: '帳號要 3～16 個字，只能用中英文、數字和底線' } };
    const pe = checkPassword(password);
    if (pe) return { status: 400, body: { error: pe } };
    const sub = nameKey(name);
    if (this.store.getUser(sub)) return { status: 409, body: { error: '這個帳號已經有人用了，換一個吧' } };
    if (!this.registerLimit.allow(ip || '?')) return { status: 429, body: { error: '註冊太頻繁，請稍後再試' } };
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
    if (typeof password !== 'string' || password.length > 64) password = '';
    if (!u) { await pbkdf2(password, DUMMY_SALT); return { status: 401, body: { error: '帳號或密碼錯誤' } }; } // 一樣花時間：不透露帳號存不存在
    const now = this.now();
    if (u.lockUntil > now) return { status: 429, body: { error: `密碼錯太多次，請 ${Math.ceil((u.lockUntil - now) / 60000)} 分鐘後再試，或用救援碼重設密碼` } };
    const ok = sameHash(await pbkdf2(password, u.pw.salt, u.pw.iter), u.pw.hash);
    if (!ok) {
      u.fails = (u.fails || 0) + 1;
      if (u.fails >= FAIL_LIMIT) { u.fails = 0; u.lockUntil = now + LOCK_MS; }
      this.store.putUser(u);
      return { status: 401, body: { error: '帳號或密碼錯誤' } };
    }
    if (u.fails || u.lockUntil) { u.fails = 0; u.lockUntil = 0; this.store.putUser(u); }
    return this.startSession(u);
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
    u.pw = await hashPassword(password);
    u.rc = await sha256Hex(normRecovery(next));
    u.fails = 0; u.lockUntil = 0;
    this.store.putUser(u);
    return this.startSession(u, { recovery: next });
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

  /** 好友對戰每局結束：伺服器自己知道輸贏，直接發 */
  award(sub, win) {
    const u = this.user(sub);
    const gain = Shop.COIN_PER_HAND + (win ? Shop.COIN_PER_WIN : 0);
    u.coins += gain;
    this.store.putUser(u);
    return { ok: true, gain, wallet: publicWallet(u) };
  }

  /** 休閒場每局結束：牌局在瀏覽器裡跑、無法驗證，所以限制頻率和每天的次數 */
  soloReward(sub, win) {
    const u = this.user(sub);
    const now = this.now();
    const s = u.solo || { day: 0, count: 0, wins: 0, last: 0 };
    const day = dayOf(now);
    if (s.day !== day) { s.day = day; s.count = 0; s.wins = 0; }
    if (now - s.last < SOLO_MIN_GAP) return { ok: false, error: 'rate', wallet: publicWallet(u) };
    if (s.count >= SOLO_PER_DAY) return { ok: false, error: '今天休閒場的金幣已經領完了，明天再來！', wallet: publicWallet(u) };
    const winBonus = !!win && s.wins < SOLO_WINS_PER_DAY;
    const gain = Shop.COIN_PER_HAND + (winBonus ? Shop.COIN_PER_WIN : 0);
    s.count++; if (winBonus) s.wins++; s.last = now;
    u.solo = s;
    u.coins += gain;
    this.store.putUser(u);
    return { ok: true, gain, win: winBonus, wallet: publicWallet(u) };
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
  const routes = { '/api/wallet': 'GET', '/api/buy': 'POST', '/api/use': 'POST', '/api/solo-reward': 'POST' };
  if (routes[path] !== method) return null;
  const sub = await accounts.session(bearer(auth));
  if (!sub || !accounts.store.getUser(sub)) return { status: 401, body: { error: '請先登入' } };
  const b = parse(body);
  let r;
  if (path === '/api/wallet') r = { ok: true, username: accounts.username(sub), wallet: accounts.wallet(sub) };
  else if (path === '/api/buy') r = accounts.buy(sub, b.id, b.qty);
  else if (path === '/api/use') r = accounts.use(sub, b.id);
  else r = accounts.soloReward(sub, b.win);
  return { status: r.ok ? 200 : (r.error === 'rate' ? 429 : 400), body: r };
}

const ACCOUNT_PATHS = ['/api/register', '/api/login', '/api/reset', '/api/logout', '/api/wallet', '/api/buy', '/api/use', '/api/solo-reward'];

module.exports = { ACCOUNT_PATHS, Accounts, MemoryAccountStore, handleAccountApi, sha256Hex, SOLO_MIN_GAP, SOLO_PER_DAY, SOLO_WINS_PER_DAY };
