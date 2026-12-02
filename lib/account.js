// 帳號與錢包：Google 帳號登入，金幣和道具存在伺服器（瀏覽器改不到）。
// Node 伺服器（server.js，記憶體）與 Cloudflare 的 StatsDO（SQLite）共用這裡的邏輯，只有儲存層不同。
// 只存 Google 帳號的 sub（不重複的編號），不存 Email、姓名或頭像。
const Shop = require('../public/shared/shop');
const { RateLimiter } = require('./stats');

const SESSION_MS = 30 * 24 * 3600 * 1000; // 登入狀態保留 30 天
const SOLO_MIN_GAP = 25000; // 休閒場兩次領金幣至少隔 25 秒（一局正常要打好幾分鐘）
const SOLO_PER_DAY = 150; // 休閒場每天最多領 150 局
const SOLO_WINS_PER_DAY = 40; // 其中胡牌獎勵每天最多 40 次（單機成績由瀏覽器回報，無法驗證，只能限量）
const GOOGLE_ISS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();

function b64urlBytes(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJSON = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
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

// Google 的公開金鑰：照回應的 max-age 快取
const certCache = { keys: null, until: 0 };
async function googleKeys(fetchFn, force) {
  if (!force && certCache.keys && Date.now() < certCache.until) return certCache.keys;
  const r = await fetchFn(GOOGLE_CERTS);
  if (!r.ok) throw new Error('certs');
  const data = await r.json();
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  certCache.keys = data.keys || [];
  certCache.until = Date.now() + (m ? Number(m[1]) * 1000 : 3600000);
  return certCache.keys;
}

/**
 * 驗證 Google 登入按鈕給的 ID token（JWT，RS256）。
 * 通過回傳 { sub }，否則丟出錯誤。
 */
async function verifyGoogleToken(idToken, clientId, { fetchFn = fetch, now = Date.now() } = {}) {
  if (!clientId) throw new Error('not configured');
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3 || idToken.length > 4096) throw new Error('format');
  const header = b64urlJSON(parts[0]);
  const payload = b64urlJSON(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('alg');
  let keys = await googleKeys(fetchFn, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await googleKeys(fetchFn, true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) throw new Error('kid');
  const key = await subtle().importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await subtle().verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error('signature');
  if (!GOOGLE_ISS.includes(payload.iss)) throw new Error('iss');
  if (payload.aud !== clientId) throw new Error('aud');
  const t = now / 1000;
  if (!(payload.exp > t - 60)) throw new Error('expired');
  if (payload.iat && payload.iat > t + 300) throw new Error('iat');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('sub');
  return { sub: payload.sub };
}

const num = (v) => Math.max(0, Math.floor(Number(v)) || 0);
const dayOf = (ts) => Math.floor((ts + 8 * 3600000) / 86400000); // 台灣時間的日期

function newUser(sub, now) {
  return { sub, coins: Shop.START.coins, items: { ...Shop.START.items }, solo: { day: 0, count: 0, wins: 0, last: 0 }, created: now };
}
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
   * @param {{ clientId?: string, verify?: Function, now?: () => number }} opts
   */
  constructor(store, opts = {}) {
    this.store = store;
    this.clientId = opts.clientId || '';
    this.verify = opts.verify || ((cred) => verifyGoogleToken(cred, this.clientId));
    this.now = opts.now || (() => Date.now());
    this.loginLimit = new RateLimiter({ minGap: 1000, perHour: 60 });
  }

  user(sub) {
    let u = this.store.getUser(sub);
    if (!u) { u = newUser(sub, this.now()); this.store.putUser(u); }
    return u;
  }

  async login(credential, ip) {
    if (!this.clientId) return { status: 503, body: { error: '登入功能尚未設定' } };
    if (!this.loginLimit.allow(ip || '?')) return { status: 429, body: { error: '登入太頻繁，請稍後再試' } };
    let id;
    try { id = await this.verify(credential); } catch (e) { return { status: 401, body: { error: '登入驗證失敗，請再試一次' } }; }
    const u = this.user(id.sub);
    const token = newToken();
    this.store.putSession(await sha256Hex(token), u.sub, this.now() + SESSION_MS);
    return { status: 200, body: { token, wallet: publicWallet(u) } };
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
  if (path === '/api/login' && method === 'POST') return accounts.login(parse(body).credential, ip);
  if (path === '/api/logout' && method === 'POST') { await accounts.logout(bearer(auth)); return { status: 200, body: { ok: true } }; }
  const routes = { '/api/wallet': 'GET', '/api/buy': 'POST', '/api/use': 'POST', '/api/solo-reward': 'POST' };
  if (routes[path] !== method) return null;
  const sub = await accounts.session(bearer(auth));
  if (!sub) return { status: 401, body: { error: '請先登入' } };
  const b = parse(body);
  let r;
  if (path === '/api/wallet') r = { ok: true, wallet: accounts.wallet(sub) };
  else if (path === '/api/buy') r = accounts.buy(sub, b.id, b.qty);
  else if (path === '/api/use') r = accounts.use(sub, b.id);
  else r = accounts.soloReward(sub, b.win);
  return { status: r.ok ? 200 : (r.error === 'rate' ? 429 : 400), body: r };
}

module.exports = { verifyGoogleToken, Accounts, MemoryAccountStore, handleAccountApi, sha256Hex, SOLO_MIN_GAP, SOLO_PER_DAY, SOLO_WINS_PER_DAY };
