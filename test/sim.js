// 讓四個電腦自動打很多局，檢查引擎不會壞掉、牌數守恆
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
    assert(MJ.isComplete(MJ.countsOf(p.hand)), '胡牌手牌不完整');
  }
}
const ms = Date.now() - t0;
console.log(`對局 ${N}：胡 ${wins}（自摸 ${tsumo}）、流局 ${draws}、最大台數 ${maxTai}`);
console.log(`平均每局 ${(ms / N).toFixed(1)} ms，每個動作 ${(ms / totalActs).toFixed(2)} ms`);
console.log('台型出現次數：', taiCount);
console.log('全部測試通過 ✅');
