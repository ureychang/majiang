# 🀄 台灣麻將 Online

台灣十六張麻將網頁遊戲。線上試玩：<https://majiang.ureychang.workers.dev>

支援：

- **單機模式**：跟 3 個電腦對打，完全在瀏覽器內執行
- **線上多人**：建立房間 → 把邀請連結傳給朋友 → 2～4 人一起打，空位由電腦補上
- 電腦分 **簡單／普通／困難** 三種難度（預設普通）；多人模式由房主選
- 24 隻貓咪角色可選；**戰績與排行榜**依暱稱累計（存在 Cloudflare Durable Object 的 SQLite）
- 寬螢幕照設計稿（1672×941）等比例縮放，直向手機另有版面
- 斷線時電腦自動代打，重新整理或重新連線可接回座位
- 手機、平板、電腦都能玩

## 本機執行

需要 Node.js 18 以上。

```bash
npm install
npm start
```

打開 <http://localhost:3000>。也可以用 Cloudflare 的本機模擬環境（與線上相同）：

```bash
npm run dev
```

測試規則引擎（讓電腦自動對打）：

```bash
npm test
```

## 部署（Cloudflare Workers，免費、不休眠）

線上版跑在 Cloudflare Workers + Durable Objects：每個房間是一個 Durable Object，靜態網頁由 Workers Static Assets 提供。電腦關機也不影響，沒人玩時不佔資源，有人連進來時毫秒級啟動。

**自動部署**：Cloudflare 後台已連結 GitHub repo，推送到 `main` 分支就會自動重新部署。

手動部署：

```bash
npx wrangler login
npm run deploy
```

免費方案每天 10 萬次請求、13,000 GB-s 執行時間，超過不會扣款，只會暫停到隔天（UTC 0 點，台灣早上 8 點）重置。

> `server.js` 是 Node.js 版伺服器，可部署到任何 Node 主機（附 `Dockerfile`）。兩個版本共用 `lib/room.js`。

## 規則摘要

| 項目 | 規則 |
|---|---|
| 牌數 | 144 張（含 8 張花牌），每人 16 張，莊家 17 張 |
| 胡牌 | 5 組（順子/刻子/槓）＋ 1 對 |
| 動作 | 吃（只能吃上家）、碰、明槓、暗槓、加槓（可被搶槓），花牌自動補花 |
| 流局 | 牌牆剩 16 張時流局 |
| 連莊 | 莊家胡牌或流局連莊，其餘換下家坐莊，莊家輪完一圈換圈風 |
| 計分 | 底 50、每台 20；自摸三家付、放槍者單獨付 |
| 限時 | 多人模式出牌 25 秒、吃碰胡 12 秒，逾時自動處理 |

**台數**：莊家 1、連 N 拉 N（2N）、門清 1、自摸 1、門清自摸 3、圈風 1、門風 1、三元牌 1、正花 1、春夏秋冬 2、梅蘭竹菊 2、平胡 2、獨聽 1、全求人 2、三暗刻 2、四暗刻 5、五暗刻 8、碰碰胡 4、混一色 4、清一色 8、字一色 16、小三元 4、大三元 8、小四喜 8、大四喜 16、海底撈月 1、河底撈魚 1、槓上開花 1、搶槓 1。

底分與台分可在 `public/shared/mahjong.js` 開頭的 `BASE_POINTS`、`TAI_POINTS` 修改；限時在 `lib/room.js` 的 `TURN_TIMEOUT`、`CLAIM_TIMEOUT` 修改。

## 專案結構

```
worker/index.js          Cloudflare 版伺服器（Worker + Durable Object）
wrangler.jsonc           Cloudflare 設定
server.js                Node.js 版伺服器
lib/room.js              房間邏輯：成員、開局、斷線重連（兩種伺服器共用）
lib/stats.js             戰績資料檢查；Node 版的記憶體戰績
public/shared/mahjong.js 規則引擎、台數計算、電腦 AI（前後端共用）
public/shared/table.js   牌桌控制：多局、分數、莊家輪替、電腦出牌、逾時
public/                  前端（index.html / style.css / app.js）
test/sim.js              自動對局測試
```
