/*
 * 商店與錢包的共用設定：價格、新帳號起始金幣與道具、每局發多少金幣。
 * 前端（window.MJShop）顯示用，伺服器（require）以這份為準扣款、發金幣。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else root.MJShop = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  // 有價格的才買得到；沒有價格的是非賣品（只能從起始道具拿到）
  const PRICES = { hint: 300, time: 400, paw: 200, fish: 100, firework: 500, yarn: 100, heart: 100, can: 100 };
  const ITEM_IDS = ['hint', 'time', 'paw', 'fish', 'firework', 'yarn', 'heart', 'can'];
  // 牌局中按「使用」就用掉的道具（煙火是胡牌時自動施放）
  const FX_ITEMS = ['paw', 'fish', 'yarn', 'heart', 'can'];
  const START = { coins: 2000, items: { hint: 3, time: 1, paw: 2, yarn: 3, fish: 5, heart: 1, firework: 1, can: 2 } };
  // 好友場拿到的金幣和積分依電腦難度加權：簡單減半、困難加倍（普通是基準；一律照房間設定的難度，四個真人同桌也一樣，見 lib/room.js）
  const COIN_PER_HAND = 20;
  const COIN_PER_WIN = 100;
  const LEVEL_RATE = { easy: 0.5, normal: 1, hard: 2 };
  const levelRate = (level) => LEVEL_RATE[level] || 1;
  const coinGain = (level, win) => {
    const k = levelRate(level);
    return Math.round(COIN_PER_HAND * k) + (win ? Math.round(COIN_PER_WIN * k) : 0);
  };
  const MAX_QTY = 99; // 一次最多買幾個
  return { PRICES, ITEM_IDS, FX_ITEMS, START, COIN_PER_HAND, COIN_PER_WIN, LEVEL_RATE, levelRate, coinGain, MAX_QTY };
});
