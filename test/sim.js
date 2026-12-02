// 讓四個電腦自動打很多局，檢查引擎不會壞掉、牌數守恆
// 亂數固定種子：失敗時印出種子，用 SEED=<種子> npm test 可以重現同一組牌局
const SEED = Number(process.env.SEED) >>> 0 || (Math.random() * 2 ** 32) >>> 0;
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

// 休閒場戰績：胡 0 台也要收
{
  const { sanitizeSolo } = require('../lib/stats');
  assert(sanitizeSolo({ name: 'A', delta: 50, win: true, tai: 0 }), '0 台胡應該通過');
  assert(!sanitizeSolo({ name: 'A', delta: -50, win: true, tai: 0 }), '胡牌卻扣分應該擋掉');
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
const ms = Date.now() - t0;
console.log(`對局 ${N}：胡 ${wins}（自摸 ${tsumo}）、流局 ${draws}、最大台數 ${maxTai}`);
console.log(`平均每局 ${(ms / N).toFixed(1)} ms，每個動作 ${(ms / totalActs).toFixed(2)} ms`);
console.log('台型出現次數：', taiCount);
console.log(`全部測試通過 ✅（SEED=${SEED}）`);
