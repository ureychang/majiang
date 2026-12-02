#!/usr/bin/env node
// 電腦難度驗證：兩個難度對打，固定亂數種子；同一副牌把座位對調再打一次（A B A B → B A B A），
// 抵銷牌運，看各難度的胡牌率、放槍率、平均得分是否真的有強弱差。
//
//   node tools/ai-eval.js            每組 300 副牌（×2 座位）
//   node tools/ai-eval.js 1000 42    牌數、起始種子
//   node tools/ai-eval.js --check    快速版（每組 120 副）；強弱順序不對就以非 0 結束（給 npm test 用）
const MJ = require('../public/shared/mahjong');

const args = process.argv.slice(2);
const check = args.includes('--check');
const nums = args.filter((x) => /^\d+$/.test(x)).map(Number);
const DEALS = nums[0] || (check ? 120 : 300);
const SEED = nums[1] || 20261203;
// 調參用：MJ_LEVELS='{"normal":{"temp":12}}' 覆蓋難度參數
if (process.env.MJ_LEVELS) for (const [k, v] of Object.entries(JSON.parse(process.env.MJ_LEVELS))) MJ.AI_LEVELS[k] = { ...(MJ.AI_LEVELS[k] || MJ.AI_LEVELS.hard), ...v };

// mulberry32：可重現的亂數
function rngOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 打一局：levels[s] 是每個座位的難度；回傳 result */
function playHand(seed, levels, dealer) {
  const g = new MJ.Game({ dealer, rng: rngOf(seed) });
  g.start();
  let guard = 0;
  while (g.phase === 'play' && guard++ < 2000) {
    let acted = false;
    for (let s = 0; s < 4; s++) {
      if (g.phase !== 'play' || !g.optionsFor(s)) continue;
      const r = g.act(s, MJ.aiDecide(g, s, levels[s]));
      if (!r || !r.ok) throw new Error(`種子 ${seed} 座位 ${s}（${levels[s]}）電腦做了不合法的動作：${(r && r.error) || '?'}`);
      acted = true;
    }
    if (!acted) throw new Error(`種子 ${seed} 牌局卡住：沒有人能動`);
  }
  if (!g.result) throw new Error(`種子 ${seed} 牌局沒有結束`);
  return g.result;
}

function versus(a, b) {
  const st = {};
  for (const lv of [a, b]) st[lv] = { hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0 };
  let draws = 0;
  for (let i = 0; i < DEALS; i++) {
    const seed = SEED + i * 7919;
    for (const lineup of [[a, b, a, b], [b, a, b, a]]) {
      const r = playHand(seed, lineup, i % 4);
      if (r.type === 'draw') draws++;
      lineup.forEach((lv, s) => {
        const x = st[lv];
        x.hands++;
        x.points += r.delta[s];
        if (r.type === 'win' && r.winner === s) { x.wins++; if (r.selfDraw) x.tsumo++; }
        if (r.type === 'win' && !r.selfDraw && r.from === s) x.dealin++;
      });
    }
  }
  return { st, draws, total: DEALS * 2 };
}

const pct = (n, d) => `${((100 * n) / Math.max(1, d)).toFixed(1)}%`;
const PAIRS = process.env.MJ_PAIRS ? JSON.parse(process.env.MJ_PAIRS) : [['easy', 'normal'], ['normal', 'hard'], ['easy', 'hard']];
const NAME = new Proxy({ easy: '簡單', normal: '普通', hard: '困難' }, { get: (o, k) => o[k] || k });
let bad = 0;
const t0 = Date.now();
console.log(`電腦難度驗證：每組 ${DEALS} 副牌 × 2 座位，種子 ${SEED}`);
for (const [a, b] of PAIRS) {
  const { st, draws, total } = versus(a, b);
  console.log(`\n${NAME[a]} vs ${NAME[b]}（流局 ${pct(draws, total)}）`);
  for (const lv of [a, b]) {
    const x = st[lv];
    console.log(`  ${NAME[lv]}  胡牌 ${pct(x.wins, x.hands)}  自摸 ${pct(x.tsumo, x.hands)}  放槍 ${pct(x.dealin, x.hands)}  每局平均 ${(x.points / x.hands).toFixed(1)} 分`);
  }
  // 兩個座位各打一半，每局得分總和為 0：強的一方平均得分應該是正的
  const gap = st[b].points / st[b].hands - st[a].points / st[a].hands;
  const ok = gap > 0;
  if (!ok) bad++;
  console.log(`  → ${ok ? '✅' : '❌'} ${NAME[b]}比${NAME[a]}每局多 ${gap.toFixed(1)} 分`);
}
console.log(`\n用時 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
if (check && bad) { console.error('難度強弱順序不對'); process.exit(1); }
