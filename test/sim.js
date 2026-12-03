// 讓四個電腦自動打很多局，檢查引擎不會壞掉、牌數守恆
// 每次隨機產生種子並印出；失敗時用 SEED=<種子> npm test 可以重現同一組牌局
const SEED = process.env.SEED != null && process.env.SEED !== '' ? Number(process.env.SEED) >>> 0 : (Math.random() * 2 ** 32) >>> 0;
{
  let a = SEED;
  Math.random = function mulberry32() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  process.on('exit', (code) => { if (code !== 0) console.error(`\n測試失敗。重現方式：SEED=${SEED} npm test`); });
}
const MJ = require('../public/shared/mahjong');
const assert = require('assert');

// 基本判定測試
{
  const c = MJ.countsOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 18, 19, 20, 27, 27]);
  assert.strictEqual(MJ.isComplete(c), true, '應該胡');
  assert.strictEqual(MJ.shanten(c, 0), -1);
  const c2 = MJ.countsOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 18, 19, 20, 27]);
  assert.strictEqual(MJ.shanten(c2, 0), 0, '應該聽牌');
  assert.deepStrictEqual(MJ.waitsOf(c2), [27]);
  const sc = MJ.scoreHand({
    hand: [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5], melds: [], flowers: [], winTile: 5,
    selfDraw: true, seatWind: 0, roundWind: 0,
  });
  const names = sc.items.map((x) => x[0]);
  assert(names.includes('清一色') && names.includes('門清自摸'), JSON.stringify(sc));
}

const N = Number(process.argv[2] || 300);
let wins = 0, draws = 0, tsumo = 0, maxTai = 0, totalActs = 0;
const taiCount = {};
const t0 = Date.now();
for (let g = 0; g < N; g++) {
  const game = new MJ.Game({ dealer: g % 4 });
  game.start();
  let guard = 0;
  while (game.phase === 'play') {
    let acted = false;
    for (let s = 0; s < 4; s++) {
      if (game.phase !== 'play') break;
      if (game.optionsFor(s)) {
        const a = MJ.aiDecide(game, s, ['easy', 'normal', 'hard', undefined][(s + g) % 4]);
        const r = game.act(s, a);
        assert(r.ok, `動作失敗: ${JSON.stringify(a)} ${r.error}`);
        acted = true; totalActs++;
      }
    }
    assert(acted, '沒有人能行動，卡住了');
    if (++guard > 2000) throw new Error('迴圈過多');
  }
  // 牌數守恆
  let total = game.wall.length;
  for (const p of game.players) {
    total += p.hand.length + p.flowers.length + p.discards.length;
    for (const m of p.melds) total += m.tiles.length;
  }
  assert.strictEqual(total, 144, '牌數不守恆: ' + total);
  const r = game.result;
  if (r.type === 'draw') draws++;
  else {
    wins++; if (r.selfDraw) tsumo++;
    maxTai = Math.max(maxTai, r.tai);
    for (const [n] of r.items) taiCount[n.split(' ')[0]] = (taiCount[n.split(' ')[0]] || 0) + 1;
    assert.strictEqual(r.delta.reduce((a, b) => a + b, 0), 0);
    const p = game.players[r.winner];
    if (!r.special) assert(MJ.isComplete(MJ.countsOf(p.hand)), '胡牌手牌不完整'); // 八仙過海、七搶一不看手牌
  }
}
// 平胡只算兩面聽
{
  const base = { melds: [], flowers: [], selfDraw: false, seatWind: 1, roundWind: 0, lastTile: false, kongDraw: false, robKong: false };
  const h = [0, 1, 2, 3, 4, 5, 15, 16, 17, 19, 20, 21, 23, 24, 25, 13, 13];
  const has = (w) => MJ.scoreHand({ ...base, hand: h, winTile: w }).items.some(([n]) => n === '平胡');
  assert.strictEqual(has(3), true, '兩面聽應算平胡');
  assert.strictEqual(has(4), false, '嵌張不算平胡');
  assert.strictEqual(has(2), false, '邊張不算平胡');
  assert.strictEqual(has(13), false, '單吊不算平胡');
}

// 戰績依帳號累計：沒有帳號的不記；同名暱稱不會混在一起；排行榜顯示帳號名稱
{
  const { MemoryStats } = require('../lib/stats');
  const st = new MemoryStats();
  assert(!st.record('online', 'normal', [{ name: '冒名', delta: 9999, win: true, tai: 5 }]), '沒有帳號的成績不記');
  st.record('online', 'normal', [{ sub: 'kitty', name: 'Kitty', delta: 300, win: true, tai: 3 }, { sub: 'dog', name: 'Dog', delta: -300, dealin: true }]);
  assert(!st.record('solo', 'hard', [{ sub: 'kitty', name: 'Kitty', delta: 50, win: true, tai: 0 }]), '休閒場是練習模式，不記戰績');
  st.record('online', 'hard', [{ sub: 'kitty', name: 'Kitty', delta: 50, win: true, tai: 0 }]);
  assert.deepStrictEqual(st.top().map((r) => [r.name, r.hands, r.points]), [['Kitty', 2, 350], ['Dog', 1, -300]], '排行榜各難度合計');
  const me = st.player('kitty', 'Kitty');
  assert.strictEqual(me.levels.length, 2); assert.strictEqual(me.recent.length, 2);
  assert(!('sub' in me.levels[0]) && !('sub' in st.top()[0]), '戰績不外露帳號鍵值');
  assert(!st.record('online', 'normal', [{ sub: 'kitty', name: 'Kitty', delta: 0, coins: -5 }]), '金幣數字不合理不記');
  st.record('online', 'easy', [{ sub: 'kitty', name: 'Kitty', delta: 10, win: true, tai: 1, coins: 60 }]);
  assert.strictEqual(st.player('kitty', 'Kitty').levels.find((l) => l.level === 'easy').coins, 60, '依難度累計賺到的金幣');
  // 每局金幣：簡單減半、困難加倍
  const ShopL = require('../public/shared/shop');
  assert.deepStrictEqual(['easy', 'normal', 'hard'].map((lv) => [ShopL.coinGain(lv, false), ShopL.coinGain(lv, true)]), [[10, 60], [20, 120], [40, 240]]);
  assert.strictEqual(st.player('nobody', 'x').recent.length, 0);
}

// 逾時只處理逾時的那一位，不能順手幫下一位真人出牌；斷線重連不重新計時
{
  const Table = require('../public/shared/table');
  const t = new Table({ players: [{ name: 'A' }, { name: 'B', ai: true }, { name: 'C', ai: true }, { name: 'D' }], dealer: 2, turnTimeout: 25000, claimTimeout: 12000, aiDelay: 0 });
  t.startHand();
  const g = t.game;
  clearTimeout(t.aiTimer); clearTimeout(t.humanTimer);
  const tile = g.players[2].hand.find((x) => x < 27);
  g.players[0].hand = g.players[0].hand.filter((x) => x !== tile).slice(0, 14).concat([tile, tile]);
  g.players[1].hand = g.players[1].hand.filter((x) => x !== tile);
  g.players[3].hand = [27, 27, 28, 28, 29, 29, 30, 30, 31, 31, 32, 32, 33, 33, 27, 28].filter((x) => x !== tile);
  g.act(2, { type: 'discard', tile });
  assert.strictEqual(g.pending.kind, 'claim');
  t.onTimeout(g);
  assert.strictEqual(g.players[3].discards.length, 0, '下一位真人不該被自動出牌');
  assert.strictEqual(g.pending.seat, 3);
  t.holdUntil = 0; t.deadlineSeq = -1; t.changed();
  const d1 = t.deadline;
  t.setAI(3, true); t.setAI(3, false, 'D');
  assert.strictEqual(t.deadline, d1, '斷線重連不應重新計時');
  t.destroy();
}
// 天胡、地胡、人胡、八仙過海、七搶一
{
const COMPLETE = [0,1,2,3,4,5,6,7,8,9,10,11,18,19,20,27,27]; // 5 組 + 1 對
const fresh = () => { const g = new MJ.Game({ dealer: 0 }); g.start(); if (g.phase !== 'play') return fresh(); for (const p of g.players) { p.melds = []; p.discards = []; } return g; };
const names = (g) => g.result.items.map(([n, t]) => n + t).join(' ');
// 天胡
{ const g = fresh(); const p = g.players[0]; p.hand = COMPLETE.slice(); p.drawn = 27; g.pending = { kind: 'turn', seat: 0, afterClaim: false }; g.turn = 0;
  const r = g.act(0, { type: 'tsumo' }); assert(r.ok, JSON.stringify(r));  assert(/天胡24/.test(names(g)) && !/門清自摸/.test(names(g))); }
// 地胡
{ const g = fresh(); g.players[0].discards = [33]; const p = g.players[1]; p.hand = COMPLETE.slice(); p.drawn = 27; g.pending = { kind: 'turn', seat: 1, afterClaim: false }; g.turn = 1;
  g.act(1, { type: 'tsumo' });  assert(/地胡16/.test(names(g))); }
// 人胡：莊家打出的第一張被胡
{ const g = fresh(); const t = 27; g.players[2].hand = COMPLETE.slice(0, 16); // 缺一張 27
  g.players[1].hand = g.players[1].hand.filter((x) => x !== t); g.players[3].hand = g.players[3].hand.filter((x) => x !== t);
  g.players[1].hand = g.players[1].hand.concat([1]).slice(0,16); g.players[3].hand = g.players[3].hand.slice(0,16);
  const p0 = g.players[0]; p0.hand = [t, 30, 30, 31, 31, 32, 32, 33, 33, 12, 13, 14, 21, 22, 23, 24, 25]; p0.drawn = 25; g.pending = { kind: 'turn', seat: 0, afterClaim: false }; g.turn = 0;
  g.act(0, { type: 'discard', tile: t }); assert.strictEqual(g.pending.kind, 'claim', JSON.stringify(g.pending));
  for (const o of [1, 3]) if (g.pending && g.pending.options[o]) g.act(o, { type: 'pass' });
  g.act(2, { type: 'hu' });  assert(/人胡16/.test(names(g)) && !/門清1/.test(names(g))); }
// 第二巡不算
{ const g = fresh(); g.players[1].discards = [33]; g.players[0].discards = [33]; const p = g.players[1]; p.hand = COMPLETE.slice(); p.drawn = 27; g.pending = { kind: 'turn', seat: 1, afterClaim: false }; g.turn = 1;
  g.act(1, { type: 'tsumo' }); assert(!/地胡/.test(names(g)));  }
// 八仙過海
{ const g = fresh(); g.players[1].flowers = [34,35,36,37,38,39,40]; for (const i of [0,2,3]) g.players[i].flowers = []; g.wall.unshift(41);
  g.drawTile(1, false);  assert.strictEqual(g.result.special, '八仙過海'); assert(g.result.selfDraw); }
// 七搶一
{ const g = fresh(); g.players[3].flowers = [34,35,36,37,38,39,40]; for (const i of [0,1,2]) g.players[i].flowers = []; g.wall.unshift(41);
  g.drawTile(1, false); 
  assert.strictEqual(g.result.special, '七搶一'); assert.strictEqual(g.result.winner, 3); assert.strictEqual(g.result.from, 1); }
}
// 半求人：5 組都吃碰來的、單吊自摸
{
  const melds = [{ type: 'pong', tiles: [0, 0, 0] }, { type: 'pong', tiles: [9, 9, 9] }, { type: 'chi', tiles: [18, 19, 20] }, { type: 'pong', tiles: [27, 27, 27] }, { type: 'kong', tiles: [31, 31, 31, 31] }];
  const base = { hand: [5, 5], melds, flowers: [], winTile: 5, seatWind: 1, roundWind: 0, lastTile: false, kongDraw: false, robKong: false };
  const n = (sd) => MJ.scoreHand({ ...base, selfDraw: sd }).items.map(([x]) => x);
  assert(n(true).includes('半求人') && n(true).includes('自摸') && !n(true).includes('全求人'), '單吊自摸應算半求人');
  assert(n(false).includes('全求人') && !n(false).includes('半求人'), '單吊放槍應算全求人');
  assert(!n(true).includes('獨聽') && !n(false).includes('獨聽'), '全求人／半求人不另加獨聽');
}
// 聽牌判斷：4 組副露、手上握 4 張同一種牌（沒有牌可等）不算聽牌
{
  const Table = require('../public/shared/table');
  const t = new Table({ players: [{ name: 'A' }, { name: 'B', ai: true }, { name: 'C', ai: true }, { name: 'D', ai: true }], dealer: 0, aiDelay: 0 });
  t.startHand();
  const g = t.game;
  const p = g.players[0];
  p.melds = [{ type: 'pong', tiles: [27, 27, 27] }, { type: 'pong', tiles: [28, 28, 28] }, { type: 'pong', tiles: [29, 29, 29] }, { type: 'pong', tiles: [30, 30, 30] }];
  p.hand = [8, 8, 8, 8]; p.drawn = null;
  assert.strictEqual(MJ.shanten(MJ.countsOf(p.hand), 4), 0, 'shanten 會把這手算成聽牌（所以不能只靠它）');
  assert.strictEqual(t.isTenpai(0), false, '握 4 張同牌、沒有牌可等，不該算聽牌');
  p.hand = [8, 8, 8, 7];
  assert.strictEqual(t.isTenpai(0), true);
  t.destroy();
}
// 房間：開局前斷線超過 60 秒移出房間；開局時已斷線的人標成離線、電腦代打
{
  const Room = require('../lib/room');
  const realST = global.setTimeout, realCT = global.clearTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { if (ms === 60000) { const h = { fn }; timers.push(h); return h; } return realST(fn, ms); };
  global.clearTimeout = (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); else realCT(h); };
  try {
    const ws = () => ({ readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, close() {} });
    const room = new Room('ABCD', () => {});
    const a = ws(), b = ws(), c = ws();
    room.onMessage(a, JSON.stringify({ t: 'hello', id: 'a', name: '甲' }));
    room.onMessage(b, JSON.stringify({ t: 'hello', id: 'b', name: '乙' }));
    room.onMessage(c, JSON.stringify({ t: 'hello', id: 'c', name: '丙' }));
    room.onClose(b);
    assert.strictEqual(timers.length, 1);
    const b2 = ws();
    room.onMessage(b2, JSON.stringify({ t: 'hello', id: 'b', name: '乙' })); // 很快重連：計時取消
    assert.strictEqual(timers.length, 0);
    room.onClose(b2);
    timers[0].fn(); timers.length = 0; // 60 秒過去
    assert.deepStrictEqual(room.members.map((m) => m.id), ['a', 'c'], '開局前斷線太久應移出房間');
    room.onClose(c); // 開局前剛斷線，還在寬限期內
    room.onMessage(a, JSON.stringify({ t: 'start' }));
    assert.strictEqual(timers.length, 0, '開局後不再移人');
    const seat = room.table.seats[room.members.find((m) => m.id === 'c').seat];
    assert(seat.ai && !seat.connected && seat.human, '開局時已斷線：電腦代打並標示離線');
    room.destroy();
  } finally { global.setTimeout = realST; global.clearTimeout = realCT; }
}
// 休閒場在瀏覽器裡跑：存檔後接回同一局（手牌、分數、局數都一樣，還能繼續打）
{
  const Table = require('../public/shared/table');
  const t = new Table({ players: [{ name: 'A' }, { name: 'B', ai: true }, { name: 'C', ai: true }, { name: 'D', ai: true }], aiDelay: 0, dealer: 0 });
  t.startHand();
  clearTimeout(t.aiTimer);
  t.scores = [100, -50, -50, 0];
  const snap = JSON.parse(JSON.stringify(t.snapshot()));
  t.destroy();
  let updates = 0;
  const r = Table.restore({ aiDelay: 0, onUpdate: () => { updates++; } }, snap);
  assert.deepStrictEqual(r.game.view(0).players[0].hand, t.game.view(0).players[0].hand);
  assert.deepStrictEqual(r.scores, [100, -50, -50, 0]);
  assert.strictEqual(r.handNo, 1);
  r.resume();
  assert(updates >= 1);
  const opt = r.game.optionsFor(0);
  assert(opt && opt.kind === 'turn', '莊家接回後輪到自己出牌');
  const tile = r.game.players[0].hand.find((x) => x < 34);
  assert(r.handleAction(0, { type: 'discard', tile }).ok, '接回後能繼續打');
  r.destroy();
  assert.strictEqual(Table.restore({}, { v: 1, seats: [] }), null, '壞掉的存檔不接');
}

// 帳號與錢包（非同步）：註冊、登入、鎖帳號、救援碼重設、購買／使用、發金幣限制、房間扣道具
const asyncTests = (async () => {
  const { Accounts, MemoryAccountStore, handleAccountApi } = require('../lib/account');
  const Shop = require('../public/shared/shop');
  const now = Date.now();
  let clock = now;
  const store = new MemoryAccountStore();
  const acc = new Accounts(store, { now: () => clock, adminRegister: () => true });
  let ipN = 0; // 每次呼叫換一個 IP，避開每個 IP 的限流（限流另外測）
  const call = (path, body, token, method = body ? 'POST' : 'GET', ip) => handleAccountApi(acc, { method, path, auth: token ? `Bearer ${token}` : '', body: body ? JSON.stringify(body) : '', ip: ip || `10.0.0.${++ipN}` });
  assert.strictEqual((await call('/api/wallet')).status, 401, '沒登入不能看錢包');
  assert.strictEqual((await call('/api/register', { username: 'ab', password: 'secret1' })).status, 400, '帳號太短');
  assert.strictEqual((await call('/api/register', { username: 'a b<c', password: 'secret1' })).status, 400, '帳號不能有空白或符號');
  assert.strictEqual((await call('/api/register', { username: '小美貓', password: '123' })).status, 400, '密碼太短');
  const reg = await call('/api/register', { username: 'Kitty_01', password: 'secret1' });
  assert.strictEqual(reg.status, 200, JSON.stringify(reg.body));
  assert(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(reg.body.recovery), '註冊時給救援碼');
  assert.deepStrictEqual(reg.body.wallet, { coins: Shop.START.coins, items: Shop.START.items }, '新帳號拿到起始金幣和道具');
  assert.strictEqual((await call('/api/register', { username: 'ｋｉｔｔｙ_01', password: 'other12' })).status, 409, '帳號不分大小寫、全半形，不能重複');
  const saved = JSON.stringify(store.getUser('kitty_01'));
  assert(!saved.includes('secret1') && !saved.includes(reg.body.recovery.replace(/-/g, '')), '不存明碼密碼和救援碼');
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'wrong!' })).status, 401);
  assert.strictEqual((await call('/api/login', { username: 'nobody', password: 'secret1' })).body.error, '帳號或密碼錯誤', '不透露帳號存不存在');
  let lg = await call('/api/login', { username: 'KITTY_01', password: 'secret1' });
  assert.strictEqual(lg.status, 200);
  const tok = lg.body.token;
  assert.strictEqual((await call('/api/wallet', null, tok)).body.username, 'Kitty_01');
  // 連續打錯 5 次：鎖 15 分鐘，連對的密碼也不行
  for (let i = 0; i < 5; i++) await call('/api/login', { username: 'kitty_01', password: 'bad' + i });
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'secret1' })).status, 429, '打錯太多次要鎖住');
  clock += 16 * 60000;
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'secret1' })).status, 200, '時間到就解鎖');
  // 同一個 IP 連續嘗試要限流
  await call('/api/login', { username: 'x', password: 'y' }, null, 'POST', '9.9.9.9');
  assert.strictEqual((await call('/api/login', { username: 'x', password: 'y' }, null, 'POST', '9.9.9.9')).status, 429);
  // 救援碼重設密碼：舊密碼失效、救援碼換新、舊救援碼不能再用
  assert.strictEqual((await call('/api/reset', { username: 'kitty_01', recovery: 'AAAA-BBBB-CCCC-DDDD', password: 'newpass' })).status, 401);
  const rs = await call('/api/reset', { username: 'kitty_01', recovery: reg.body.recovery.toLowerCase(), password: 'newpass' });
  assert.strictEqual(rs.status, 200, '救援碼不分大小寫');
  assert(rs.body.recovery && rs.body.recovery !== reg.body.recovery, '重設後換一組新的救援碼');
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'secret1' })).status, 401, '舊密碼失效');
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'newpass' })).status, 200);
  assert.strictEqual((await call('/api/reset', { username: 'kitty_01', recovery: reg.body.recovery, password: 'again12' })).status, 401, '舊救援碼不能再用');
  // 註冊限流（同一個 IP）
  await call('/api/register', { username: 'spam_1', password: 'secret1' }, null, 'POST', '8.8.8.8');
  assert.strictEqual((await call('/api/register', { username: 'spam_2', password: 'secret1' }, null, 'POST', '8.8.8.8')).status, 429, '連續註冊要限流');

  let r = await call('/api/buy', { id: 'firework', qty: 2 }, tok);
  assert(r.body.ok && r.body.wallet.coins === Shop.START.coins - 2 * Shop.PRICES.firework && r.body.wallet.items.firework === Shop.START.items.firework + 2);
  r = await call('/api/buy', { id: 'yarn', qty: 3 }, tok);
  assert(r.body.ok && r.body.wallet.coins === Shop.START.coins - 2 * Shop.PRICES.firework - 3 * 100 && r.body.wallet.items.yarn === Shop.START.items.yarn + 3, '毛線球 100 金幣可以買');
  for (const id of ['heart', 'can']) assert.strictEqual(Shop.PRICES[id], 100, `${id} 賣 100`);
  assert(!(await call('/api/buy', { id: 'nope', qty: 1 }, tok)).body.ok, '沒有的道具不能買');
  assert(!(await call('/api/buy', { id: 'hint', qty: -5 }, tok)).body.ok, '數量不能是負的');
  assert(!(await call('/api/buy', { id: 'hint', qty: 99 }, tok)).body.ok, '金幣不夠');
  for (let i = 0; i < Shop.START.items.heart; i++) assert((await call('/api/use', { id: 'heart' }, tok)).body.ok);
  assert(!(await call('/api/use', { id: 'heart' }, tok)).body.ok, '用完就不能再用');
  assert.strictEqual((await call('/api/solo-reward', { win: true }, tok)), null, '瀏覽器自己回報領金幣的 API 已移除');
  // 登入中產生新救援碼：要目前的密碼；舊救援碼立刻失效
  assert.strictEqual((await call('/api/recovery', { password: 'wrong!!' }, tok)).status, 403, '密碼錯不能換救援碼（403，不是被登出）');
  assert.strictEqual((await call('/api/recovery', { password: 'newpass' })).status, 401, '沒登入不能換救援碼');
  const rc2 = await call('/api/recovery', { password: 'newpass' }, tok);
  assert(rc2.body.ok && rc2.body.recovery && rc2.body.recovery !== rs.body.recovery);
  assert.strictEqual((await call('/api/reset', { username: 'kitty_01', recovery: rs.body.recovery, password: 'again12' })).status, 401, '換新後舊救援碼失效');
  // 登入中改密碼：要目前的密碼；改完其他裝置登出，這台拿到新憑證
  const other = (await call('/api/login', { username: 'kitty_01', password: 'newpass' })).body.token;
  assert.strictEqual((await call('/api/password', { old: 'nope!!', password: 'brandnew' }, tok)).status, 403);
  assert.strictEqual((await call('/api/password', { old: 'newpass', password: '123' }, tok)).status, 400, '新密碼太短');
  const pw = await call('/api/password', { old: 'newpass', password: 'brandnew' }, tok);
  assert(pw.status === 200 && pw.body.token && pw.body.token !== tok);
  assert.strictEqual((await call('/api/wallet', null, other)).status, 401, '改密碼後其他裝置被登出');
  assert.strictEqual((await call('/api/wallet', null, tok)).status, 401, '舊憑證也失效');
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'newpass' })).status, 401, '舊密碼失效');
  assert.strictEqual((await call('/api/login', { username: 'kitty_01', password: 'brandnew' })).status, 200);
  const tok3 = pw.body.token;
  // 刪除帳號：要目前的密碼；帳號、登入、戰績一起刪掉，名稱可以重新註冊
  {
    const removed = [];
    const acc2 = new Accounts(new MemoryAccountStore(), { onDelete: (sub) => removed.push(sub) });
    const c2 = (path, body, token) => handleAccountApi(acc2, { method: 'POST', path, auth: token ? `Bearer ${token}` : '', body: JSON.stringify(body), ip: `10.1.0.${++ipN}` });
    const d = await c2('/api/register', { username: 'bye_cat', password: 'secret9' });
    const other2 = (await c2('/api/login', { username: 'bye_cat', password: 'secret9' })).body.token;
    assert.strictEqual((await c2('/api/delete-account', { password: 'nope!!' }, d.body.token)).status, 403, '密碼錯不能刪');
    assert.strictEqual((await c2('/api/delete-account', { password: 'secret9' })).status, 401, '沒登入不能刪');
    assert(acc2.store.getUser('bye_cat'), '還沒刪');
    assert.strictEqual((await c2('/api/delete-account', { password: 'secret9' }, d.body.token)).status, 200);
    assert(!acc2.store.getUser('bye_cat'), '帳號刪掉了');
    assert.deepStrictEqual(removed, ['bye_cat'], '戰績一起刪');
    assert.strictEqual((await handleAccountApi(acc2, { method: 'GET', path: '/api/wallet', auth: `Bearer ${other2}`, body: '', ip: 'x' })).status, 401, '所有裝置都登出');
    assert.strictEqual((await c2('/api/login', { username: 'bye_cat', password: 'secret9' })).status, 401);
    const again = await c2('/api/register', { username: 'bye_cat', password: 'secret8' });
    assert.strictEqual(again.status, 200, '名稱可以重新註冊');
    assert.strictEqual(again.body.wallet.coins, Shop.START.coins, '重新註冊是全新的帳號');
  }
  // 管理員（ureychang）：可以看帳號列表、刪除別人；管理員帳號不能被刪（自己也不行）
  {
    const removed = [];
    const acc3 = new Accounts(new MemoryAccountStore(), { onDelete: (sub) => removed.push(sub), adminRegister: (ip) => ip !== 'outside' });
    // 預設不能用註冊的方式拿到管理員帳號名稱
    assert.strictEqual((await handleAccountApi(acc3, { method: 'POST', path: '/api/register', auth: '', body: JSON.stringify({ username: 'ureychang', password: 'adminpw1' }), ip: 'outside' })).status, 409, '外部連線不能註冊管理員帳號');
    const c3 = (path, body, token, method = body ? 'POST' : 'GET') => handleAccountApi(acc3, { method, path, auth: token ? `Bearer ${token}` : '', body: body ? JSON.stringify(body) : '', ip: `10.2.0.${++ipN}` });
    const adm = await c3('/api/register', { username: 'UreyChang', password: 'adminpw1' });
    assert.strictEqual(adm.body.admin, true, '管理員帳號（不分大小寫）');
    assert.strictEqual((await c3('/api/wallet', null, adm.body.token)).body.admin, true);
    const usr = await c3('/api/register', { username: 'victim1', password: 'secret1' });
    assert.strictEqual(usr.body.admin, false);
    assert.strictEqual((await c3('/api/admin/users', null, usr.body.token)).status, 403, '一般玩家不能看列表');
    assert.strictEqual((await c3('/api/admin/delete', { username: 'ureychang' }, usr.body.token)).status, 403, '一般玩家不能刪別人');
    const list = await c3('/api/admin/users', null, adm.body.token);
    assert.deepStrictEqual(list.body.users.map((u) => u.username).sort(), ['UreyChang', 'victim1']);
    assert(!JSON.stringify(list.body).includes('salt') && !JSON.stringify(list.body).includes('"rc"'), '列表不外露密碼雜湊');
    assert.strictEqual((await c3('/api/admin/delete', { username: 'ureychang' }, adm.body.token)).status, 403, '管理員帳號不能刪');
    assert.strictEqual((await c3('/api/delete-account', { password: 'adminpw1' }, adm.body.token)).status, 403, '管理員自己也不能刪');
    assert.strictEqual((await c3('/api/admin/delete', { username: 'nobody' }, adm.body.token)).status, 404);
    assert.strictEqual((await c3('/api/admin/delete', { username: 'VICTIM1' }, adm.body.token)).status, 200);
    assert(!acc3.store.getUser('victim1') && removed.includes('victim1'), '刪掉帳號和戰績');
    assert.strictEqual((await c3('/api/wallet', null, usr.body.token)).status, 401, '被刪的人登出');
    assert(acc3.store.getUser('ureychang'), '管理員還在');
  }
  {
    const { MemoryStats } = require('../lib/stats');
    const st = new MemoryStats();
    st.record('online', 'normal', [{ sub: 'a', name: 'A', delta: 100, win: true, tai: 1 }, { sub: 'b', name: 'B', delta: -100 }]);
    st.remove('a');
    st.recordRating([{ sub: 'a', name: 'A', place: 1, points: 30 }], 'hard');
    st.remove('a');
    assert.deepStrictEqual(st.top().map((r) => r.name), ['B'], '刪除帳號後排行榜不再出現');
    assert.strictEqual(st.topRating().length, 0, '名次積分也刪掉');
    assert.strictEqual(st.player('a', 'A').recent.length, 0);
  }
  // 打錯目前的密碼也算進鎖定
  for (let i = 0; i < 5; i++) await call('/api/recovery', { password: 'bad' + i }, tok3);
  assert.strictEqual((await call('/api/recovery', { password: 'brandnew' }, tok3)).status, 429, '打錯太多次要鎖住');
  clock += 16 * 60000;
  await call('/api/logout', {}, tok3);
  assert.strictEqual((await call('/api/wallet', null, tok3)).status, 401, '登出後憑證失效');

  // 好友對戰：沒登入不能用特效；登入後伺服器扣道具、每局發金幣
  const Room = require('../lib/room');
  const lg2 = await call('/api/register', { username: 'player2', password: 'secret2' });
  const tok2 = lg2.body.token;
  const account = {
    resolve: async (t) => { const sub = await acc.session(t); return sub ? { sub, username: acc.username(sub) } : null; },
    award: async (s2, w, lv) => acc.award(s2, w, lv), use: async (s2, id) => acc.use(s2, id), grant: async (s2, id) => acc.grant(s2, id),
  };
  const recs = [];
  const room = new Room('WXYZ', () => {}, { account, onRecord: (list, level, mode) => recs.push({ list, level, mode }) });
  const ws = () => ({ readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, close() {} });
  const a = ws(), b = ws();
  room.onMessage(a, JSON.stringify({ t: 'hello', id: 'a', name: '甲', token: tok2 }));
  room.onMessage(b, JSON.stringify({ t: 'hello', id: 'b', name: '乙' }));
  await new Promise((res) => setTimeout(res, 20));
  room.onMessage(a, JSON.stringify({ t: 'start' }));
  room.onMessage(b, JSON.stringify({ t: 'fx', item: 'paw' }));
  assert(b.sent.some((m) => m.t === 'error' && /登入/.test(m.msg)), '沒登入不能用道具');
  room.onMessage(a, JSON.stringify({ t: 'fx', item: 'paw' }));
  await new Promise((res) => setTimeout(res, 20));
  assert(b.sent.some((m) => m.t === 'fx' && m.item === 'paw'), '扣完道具才廣播');
  assert.strictEqual(acc.wallet('player2').items.paw, Shop.START.items.paw - 1);
  room.members.forEach((x) => { x.lastFx = 0; }); // 跳過特效的 700ms 間隔，才測得到煙火本身被擋
  const sentBefore = b.sent.length;
  room.onMessage(a, JSON.stringify({ t: 'fx', item: 'firework' }));
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(acc.wallet('player2').items.firework, Shop.START.items.firework, '煙火不能手動施放');
  assert(!b.sent.slice(sentBefore).some((m) => m.t === 'fx' && m.item === 'firework'), '煙火不會被手動廣播');
  // 對照組：同樣跳過間隔，一般特效道具照常可用（確定上面不是因為間隔被擋）
  room.members.forEach((x) => { x.lastFx = 0; });
  room.onMessage(a, JSON.stringify({ t: 'fx', item: 'fish' }));
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(acc.wallet('player2').items.fish, Shop.START.items.fish - 1, '跳過間隔後一般道具可用');
  // 一局結束：只記、只發給本人在打的登入玩家（訪客不記）；成績用帳號名稱
  const c0 = acc.wallet('player2').coins;
  const sa = room.members[0].seat, sb = room.members[1].seat;
  room.table.onHandEnd([{ seat: sa, name: '甲', delta: -100, win: false }, { seat: sb, name: '乙', delta: 100, win: true }]);
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(acc.wallet('player2').coins, c0 + Shop.COIN_PER_HAND, '每局發金幣給登入的玩家');
  assert(a.sent.some((m) => m.t === 'wallet' && m.gain === Shop.COIN_PER_HAND));
  assert.strictEqual(recs.length, 1); assert.strictEqual(recs[0].mode, 'online');
  assert.strictEqual(recs[0].list[0].coins, Shop.COIN_PER_HAND, '戰績記下這局發的金幣');
  assert.deepStrictEqual(recs[0].list.map((x) => [x.sub, x.name, x.delta]), [['player2', 'player2', -100]], '戰績用帳號，不用暱稱');
  // 有電腦的困難桌：記進戰績的得分和金幣都加倍
  room.rateLevel = 'hard';
  room.table.onHandEnd([{ seat: sa, name: '甲', delta: 150, win: true }]);
  await new Promise((res) => setTimeout(res, 20));
  assert.deepStrictEqual([recs[1].list[0].delta, recs[1].list[0].coins, recs[1].level], [300, 240, 'hard'], '困難：得分、金幣加倍');
  assert.strictEqual(acc.wallet('player2').coins, c0 + Shop.COIN_PER_HAND + 240, '困難的金幣真的發進錢包');
  assert(a.sent.some((m) => m.t === 'wallet' && m.gain === 240 && m.pts === 300 && m.level === 'hard'), '通知玩家這局記進戰績的加權得分');
  room.rateLevel = 'easy';
  room.table.onHandEnd([{ seat: sa, name: '甲', delta: -75, win: false }]);
  await new Promise((res) => setTimeout(res, 20));
  assert.deepStrictEqual([recs[2].list[0].delta, recs[2].list[0].coins], [-37, 10], '簡單：得分、金幣減半');
  const c1 = acc.wallet('player2').coins;
  // 斷線由電腦代打的局：不記戰績、不發金幣
  room.table.seats[sa].ai = true;
  room.table.onHandEnd([{ seat: sa, name: '甲', delta: 500, win: true }]);
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(recs.length, 3, '電腦代打的局不記');
  assert.strictEqual(acc.wallet('player2').coins, c1, '電腦代打的局不發金幣');
  room.destroy();

  // 登入的玩家在牌桌上顯示帳號名稱
  const nm = new Room('NAME', () => {}, { account });
  const n1 = ws();
  nm.onMessage(n1, JSON.stringify({ t: 'hello', id: 'n1', name: '暱稱甲', token: tok2 }));
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(nm.members[0].name, 'player2', '登入後用帳號名稱');
  nm.onMessage(n1, JSON.stringify({ t: 'start' }));
  assert.strictEqual(nm.table.seats[nm.members[0].seat].name, 'player2');
  nm.destroy();
  // 休閒場的 API 已移除：開房不能再指定成單人房
  const legacy = new Room('LGCY', () => {}, { account, solo: true });
  legacy.onMessage(ws(), JSON.stringify({ t: 'hello', id: 'z', name: '甲', token: tok2 }));
  assert(!legacy.table, '房間不會自動開局（沒有伺服器休閒場了）');
  legacy.destroy();

  // 畫面序號：從舊畫面點的操作擋掉並補送畫面；同一個操作編號重送只處理一次
  {
    const sq = new Room('SEQ1', () => {}, { account });
    const p1 = ws();
    sq.onMessage(p1, JSON.stringify({ t: 'hello', id: 'q1', name: '甲' }));
    sq.onMessage(p1, JSON.stringify({ t: 'start' }));
    const seat = sq.members[0].seat;
    sq.table.holdUntil = 0;
    let g = sq.table.game;
    // 等到輪到自己出牌（電腦先打的話直接讓牌局往下走；這局先結束就開下一局）
    let guard = 0;
    while (!(g.phase === 'play' && g.optionsFor(seat) && g.optionsFor(seat).kind === 'turn') && guard++ < 2000) {
      if (g.phase !== 'play') { sq.table.startHand(); sq.table.holdUntil = 0; g = sq.table.game; continue; }
      const s2 = [0, 1, 2, 3].find((x) => g.optionsFor(x));
      if (s2 === undefined) g.closeClaimWindow(); // 好友對戰每張牌都有等吃碰的空檔
      else g.act(s2, MJ.aiDecide(g, s2, 'hard'));
    }
    assert(g.optionsFor(seat), '輪到自己');
    const tile = g.players[seat].hand.find((t) => t < 34);
    const before = g.players[seat].discards.length;
    p1.sent.length = 0;
    sq.onMessage(p1, JSON.stringify({ t: 'action', action: { type: 'discard', tile }, seq: '0.0', aid: 'x1' }));
    const st = p1.sent.find((m) => m.t === 'ack');
    assert(st && st.stale && !st.ok, '舊畫面的操作被擋下');
    assert(p1.sent.some((m) => m.t === 'state'), '補送最新畫面');
    assert.strictEqual(g.players[seat].discards.length, before, '沒有打出去');
    const cur = sq.table.stateSeq();
    p1.sent.length = 0;
    sq.onMessage(p1, JSON.stringify({ t: 'action', action: { type: 'discard', tile }, seq: cur, aid: 'x2' }));
    assert(p1.sent.find((m) => m.t === 'ack' && m.ok), '目前的畫面可以出牌');
    const after = g.players[seat].discards.length + g.players.reduce((n, p) => n + p.melds.filter((m2) => m2.from === seat).length, 0);
    p1.sent.length = 0;
    sq.onMessage(p1, JSON.stringify({ t: 'action', action: { type: 'discard', tile }, seq: cur, aid: 'x2' }));
    const dup = p1.sent.find((m) => m.t === 'ack');
    assert(dup && dup.dup && dup.ok, '重送的同一個操作只回確認');
    assert.strictEqual(g.players[seat].discards.length + g.players.reduce((n, p) => n + p.melds.filter((m2) => m2.from === seat).length, 0), after, '不會打第二次');
    sq.destroy();
  }

  // 聊天洗版：重複同一句擋掉；60 秒內違規 3 次禁言
  {
    const ch = new Room('CHAT', () => {});
    const c1 = ws(), c2 = ws();
    ch.onMessage(c1, JSON.stringify({ t: 'hello', id: 'c1', name: '甲' }));
    ch.onMessage(c2, JSON.stringify({ t: 'hello', id: 'c2', name: '乙' }));
    ch.onMessage(c1, JSON.stringify({ t: 'chat', text: '哈哈哈哈哈哈哈哈哈哈哈哈' }));
    assert(c2.sent.some((m) => m.t === 'chat' && m.text === '哈哈哈哈哈哈'), '同一個字連打只留 6 個');
    ch.onMessage(c1, JSON.stringify({ t: 'chat', text: '哈哈哈哈哈哈' }));
    assert(c1.sent.some((m) => m.t === 'error' && /重複/.test(m.msg)), '重複的訊息擋掉');
    ch.onMessage(c1, JSON.stringify({ t: 'chat', text: '哈哈哈哈哈哈' }));
    ch.onMessage(c1, JSON.stringify({ t: 'chat', text: '哈哈哈哈哈哈' }));
    assert(c1.sent.some((m) => m.t === 'error' && /禁言/.test(m.msg)), '違規 3 次禁言');
    ch.onMessage(c1, JSON.stringify({ t: 'chat', text: '新的一句' }));
    assert(!c2.sent.some((m) => m.t === 'chat' && m.text === '新的一句'), '禁言中不能發言');
    ch.destroy();
  }

  // 逃跑紀錄：24 小時內第 3 次起冷卻（5 分鐘、之後加倍），冷卻中不能進房；管理員可清除，並留下操作紀錄
  {
    const lgS = await call('/api/register', { username: 'runner', password: 'secret9' });
    assert.strictEqual(acc.strike('runner').banned, false);
    assert.strictEqual(acc.strike('runner').banned, false, '前兩次不冷卻');
    const b3 = acc.strike('runner');
    assert(b3.banned && b3.until - clock === 5 * 60000, '第 3 次冷卻 5 分鐘');
    const banAcc = { ...account, strike: async (x) => acc.strike(x), ban: async (x) => acc.banInfo(x) };
    const br = new Room('BANR', () => {}, { account: banAcc });
    const r1 = ws();
    br.onMessage(r1, JSON.stringify({ t: 'hello', id: 'r1', name: '跑', token: lgS.body.token }));
    await new Promise((res) => setTimeout(res, 20));
    assert(r1.sent.some((m) => m.t === 'error' && /中途離開/.test(m.msg)) && r1.sent.some((m) => m.t === 'lobby'), '冷卻中不能進房');
    assert.strictEqual(br.members.length, 0);
    clock += 5 * 60000 + 1;
    assert.strictEqual(acc.banInfo('runner').banned, false, '時間到解除');
    const b4 = acc.strike('runner');
    assert(b4.banned && b4.until - clock === 10 * 60000, '第 4 次冷卻加倍');
    const adm = await call('/api/register', { username: 'ureychang', password: 'adminpw1' });
    const users = (await call('/api/admin/users', null, adm.body.token)).body.users;
    assert(users.find((u) => u.username === 'runner').banUntil > 0, '管理員看得到冷卻');
    assert.strictEqual((await call('/api/admin/unban', { username: 'runner' }, adm.body.token)).status, 200);
    assert.strictEqual(acc.banInfo('runner').strikes, 0, '清除逃跑紀錄');
    assert.strictEqual((await call('/api/admin/unban', { username: 'runner' }, lgS.body.token)).status, 403, '一般玩家不能清除');
    const logs = (await call('/api/admin/log', null, adm.body.token)).body.logs;
    assert(logs[0].action === 'unban' && logs[0].target === 'runner' && logs[0].admin === 'ureychang', '管理操作留下紀錄');
    // 牌局中途離開記一次逃跑
    const lv = new Room('LEAV', () => {}, { account: banAcc });
    const l1 = ws();
    lv.onMessage(l1, JSON.stringify({ t: 'hello', id: 'l1', name: '跑', token: lgS.body.token }));
    await new Promise((res) => setTimeout(res, 20));
    lv.onMessage(l1, JSON.stringify({ t: 'start' }));
    lv.onMessage(l1, JSON.stringify({ t: 'leave' }));
    await new Promise((res) => setTimeout(res, 20));
    assert.strictEqual(acc.banInfo('runner').strikes, 1, '牌局中離開記逃跑');
    lv.destroy();
    br.destroy();
  }

  // 名次積分：有登入、整圈自己打完的人才算；被代打過或烙跑的人那圈不算，其他人照算
  {
    const S2 = require('../lib/stats');
    assert.deepStrictEqual(S2.placements([300, -100, 0, -200]).map((x) => x.points), [30, -10, 10, -30]);
    assert.deepStrictEqual(S2.placements([50, 50, -50, -50]).map((x) => x.points), [20, 20, -20, -20], '同分平分');
    const toks = [];
    for (const n of ['rate_a', 'rate_b', 'rate_c', 'rate_d']) toks.push((await call('/api/register', { username: n, password: 'secret1' })).body.token);
    const ratings = [];
    const ratingLv = [];
    const rr = new Room('RATE', () => {}, { account, onRating: (l, lv) => { ratings.push(l); ratingLv.push(lv); } });
    const ws4 = toks.map(() => ws());
    toks.forEach((tk, i) => rr.onMessage(ws4[i], JSON.stringify({ t: 'hello', id: `r${i}`, name: `p${i}`, token: tk })));
    await new Promise((res) => setTimeout(res, 20));
    const host = rr.members.findIndex((x) => x.id === rr.hostId);
    rr.onMessage(ws4[host], JSON.stringify({ t: 'level', level: 'hard' }));
    assert.strictEqual(rr.aiLevel, 'hard');
    rr.onMessage(ws4[host], JSON.stringify({ t: 'start' }));
    rr.matchEnd({ scores: [100, -50, -20, -30] });
    assert.strictEqual(ratings.length, 1, '一圈結束記積分');
    assert.strictEqual(ratingLv[0], 'hard', '四個真人同桌也照房間設定的難度算');
    const bySub = Object.fromEntries(ratings[0].map((x) => [x.sub, x]));
    const seatOf = (i) => rr.members[i].seat;
    assert.strictEqual(bySub.rate_a.points, [60, -60, 20, -20][seatOf(0)], '依座位得分給名次積分（困難 ×2）');
    assert(ws4[0].sent.some((m) => m.t === 'match'), '通知玩家名次');
    rr.table.seats[seatOf(1)].ai = true;
    rr.handEndChecks();
    rr.table.seats[seatOf(1)].ai = false;
    rr.matchEnd({ scores: [100, -50, -20, -30] });
    assert.strictEqual(ratings.length, 2, '有人被代打過，其他人照算');
    assert.strictEqual(ratings[1].length, 3, '被代打過的人那圈不算');
    assert(!ratings[1].some((x) => x.sub === 'rate_b'));
    assert.strictEqual(ratings[1].find((x) => x.sub === 'rate_a').points, [60, -60, 20, -20][seatOf(0)], '名次照四家得分排（困難 ×2）');
    // 局中斷線被代打、局結束前又連回來：這一局的戰績、金幣不算，這一圈也不算
    rr.markAi(seatOf(0));
    const recs = rr.accountRecords([0, 1, 2, 3].map((seat) => ({ seat, delta: 0, win: false, tsumo: false, dealin: false, tai: 0 })));
    assert(!recs.some((x) => x.sub === 'rate_a'), '局中被代打過的人這一局不算');
    assert.strictEqual(recs.length, 3);
    rr.handEndChecks();
    rr.nextHandAi();
    assert.strictEqual(rr.accountRecords([{ seat: seatOf(1), delta: 0, win: false, tsumo: false, dealin: false, tai: 0 }]).length, 1, '下一局正常的人照算');
    rr.matchEnd({ scores: [100, -50, -20, -30] });
    assert(!ratings[ratings.length - 1].some((x) => x.sub === 'rate_a'), '局中被代打過又連回來，這一圈也不算');
    ratings.pop();
    // 中途烙跑：座位變電腦，剩下的人照算
    rr.table.seats[seatOf(2)].ai = true;
    rr.matchEnd({ scores: [100, -50, -20, -30] });
    assert.strictEqual(ratings[2].length, 3, '烙跑變電腦的人不算');
    assert(!ratings[2].some((x) => x.sub === 'rate_c'));
    rr.table.seats[seatOf(2)].ai = false;
    // 一圈開始時沒登入的座位不算，其他有登入的人照算
    rr.matchSubs[seatOf(3)] = null;
    rr.matchEnd({ scores: [100, -50, -20, -30] });
    assert.strictEqual(ratings[3].length, 3, '開始時沒登入的人不算');
    assert(!ratings[3].some((x) => x.sub === 'rate_d'));
    // 電腦角色用貓咪名字
    const TableN = require('../public/shared/table');
    assert.strictEqual(TableN.AVATARS.filter((a) => TableN.CAT_NAMES[a]).length, 24, '24 隻貓都有名字');
    assert.strictEqual(new Set(Object.values(TableN.CAT_NAMES)).size, 24, '名字不重複');
    const st2 = new S2.MemoryStats();
    assert(st2.recordRating(ratings[0], 'hard'));
    assert(st2.recordRating(ratings[0], 'normal'));
    assert.strictEqual(st2.topRating()[0].rating, 120, '名次積分各難度合計（第一名每圈 +60，記兩次）');
    assert(st2.recordRating(ratings[1], 'hard'), '少於四個帳號也能記');
    assert(!st2.recordRating([]), '至少一個帳號');
    assert(!st2.recordRating([ratings[0][0], ratings[0][0]]), '帳號不能重複');
    rr.destroy();
    // 牌桌：莊家輪完一圈呼叫 onMatchEnd
    const Table2 = require('../public/shared/table');
    const ends = [];
    const tb = new Table2({ players: [0, 1, 2, 3].map((i) => ({ name: `p${i}`, ai: true })), dealer: 0, onMatchEnd: (r) => ends.push(r) });
    tb.game = { result: { type: 'win', winner: 1, delta: [-10, 30, -10, -10], tai: 0 }, phase: 'end' };
    for (let i = 0; i < 4; i++) { tb.game.result.winner = (tb.dealer + 1) % 4; tb.settle(); }
    assert.strictEqual(ends.length, 1, '四家都當過莊才算一圈');
    assert.strictEqual(ends[0].hands, 4);
    tb.destroy();
  }

  // 電腦出牌：溫度 0 一定選最高分；看得到全部 4 張的牌幾乎沒有危險
  {
    const pick = MJ.softmaxPick([{ score: 1 }, { score: 5 }, { score: 3 }], 0, Math.random);
    assert.strictEqual(pick.score, 5);
    let low = 0;
    for (let i = 0; i < 2000; i++) if (MJ.softmaxPick([{ score: 0 }, { score: -20 }], 20, Math.random).score === -20) low++;
    assert(low > 300 && low < 700, `溫度 20、差 20 分約 27% 選到低分（實際 ${low}）`);
    const g2 = new MJ.Game({ dealer: 0 });
    g2.start();
    const un = new Array(34).fill(4); un[27] = 0; un[0] = 3;
    assert(MJ.dangerOf(g2, 1, 27, un) < 0.05, '全部看得到的字牌很安全');
    assert(MJ.dangerOf(g2, 1, 4, un) > MJ.dangerOf(g2, 1, 0, un), '中張比么九危險');
  }

  // 開局後所有人都斷線：2 分鐘後收掉房間；10 分鐘沒人操作也關房送回大廳
  const realST = global.setTimeout, realCT = global.clearTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { if (ms === 120000 || ms === 600000) { const h = { fn, ms }; timers.push(h); return h; } return realST(fn, ms); };
  global.clearTimeout = (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); else realCT(h); };
  const only = (ms) => timers.filter((x) => x.ms === ms);
  try {
    const idle = new Room('IDLE', () => {});
    const w1 = ws();
    idle.onMessage(w1, JSON.stringify({ t: 'hello', id: 'x', name: '甲' }));
    idle.onMessage(w1, JSON.stringify({ t: 'start' }));
    idle.onClose(w1);
    assert.strictEqual(only(120000).length, 1);
    const w2 = ws();
    idle.onMessage(w2, JSON.stringify({ t: 'hello', id: 'x', name: '甲' }));
    assert.strictEqual(only(120000).length, 0, '重連就取消');
    idle.onClose(w2);
    only(120000)[0].fn();
    assert(idle.closed, '沒人回來就收掉');

    const lazy = new Room('LAZY', () => {});
    const w3 = ws();
    lazy.onMessage(w3, JSON.stringify({ t: 'hello', id: 'y', name: '乙' }));
    lazy.onMessage(w3, JSON.stringify({ t: 'start' }));
    assert.strictEqual(only(600000).length, 1);
    lazy.onMessage(w3, JSON.stringify({ t: 'ping' }));
    assert.strictEqual(only(600000).length, 1, '心跳不重新計時');
    const first = only(600000)[0];
    lazy.onMessage(w3, JSON.stringify({ t: 'ready' }));
    assert(!timers.includes(first) && only(600000).length === 1, '有操作就重新計時');
    only(600000)[0].fn();
    assert(lazy.closed, '10 分鐘沒操作就關房');
    assert(w3.sent.some((m) => m.t === 'lobby') && w3.sent.some((m) => m.t === 'error' && /太久/.test(m.msg)), '通知玩家並送回大廳');
  } finally { global.setTimeout = realST; global.clearTimeout = realCT; }
})();
asyncTests.catch((e) => { console.error(e); process.exit(1); });

const ms = Date.now() - t0;
console.log(`對局 ${N}：胡 ${wins}（自摸 ${tsumo}）、流局 ${draws}、最大台數 ${maxTai}`);
console.log(`平均每局 ${(ms / N).toFixed(1)} ms，每個動作 ${(ms / totalActs).toFixed(2)} ms`);
console.log('台型出現次數：', taiCount);
asyncTests.then(() => console.log(`全部測試通過 ✅（SEED=${SEED}）`));
